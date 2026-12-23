import { getAppBaseUrl } from '#worker/app-base-url.ts'
import {
	assertCanUseIntegration,
	IntegrationPackageAccessDeniedError,
} from '#worker/integrations/package-access.ts'
import { getIntegrationFillPlacement } from '#worker/integrations/repo.ts'
import { getJoinedIntegration } from '#worker/integrations/service.ts'
import { getIntegrationAllowedHosts } from '#worker/integrations/integration-host-allowlist.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { isFetchCapableCredentialKind } from '#worker/package-registry/types.ts'
import {
	parseIntegrationTokenPlaceholders,
	parseSecretPlaceholders,
} from '#worker/secrets/placeholders.ts'
import { packageHasImplicitUserSecretReadAccess } from '#worker/secrets/package-access.ts'
import { findSecretUseMetadata } from '#worker/secrets/service.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { findCredentialById } from './credential-candidates.ts'
import {
	loadAllCredentialMappingsForPackage,
	type CredentialMappingRow,
} from './credential-mappings.ts'
import {
	grandfatheredCredentialFitsNeed,
	mappedCredentialFitsNeed,
} from './credential-need-fit.ts'
import { readCredentialInject } from './credential-fields.ts'
import { packageSourceFiles } from './credential-needs-closure.ts'
import {
	ownCredentialNeeds,
	savedCredentialNeeds,
	type SavedCredentialNeed,
} from './credential-needs.ts'
import {
	fillPlacementAllows,
	fillSiteFromCredentialInject,
} from './fill-placement.ts'
import { resolveEffectiveFillPlacement } from './fill-placement-enforcement.ts'
import {
	grandfatheredCredentialBindingSchema,
	readGrandfatheredBinding,
	type GrandfatheredCredentialBinding,
} from './grandfathered-credential-binding.ts'
import {
	scanLiteralLegacyOAuthNames,
	scanProvenMigrationOperations,
} from './legacy-migration-operations.ts'
import {
	scanLegacyPlaceholderSites,
	type readLegacyMigrationEvidence,
	type readLegacyPlaceholderBaseline,
} from './legacy-migration-sites.ts'
import { findIntegrationLookupByName } from './oauth-resolvers.ts'
import type { LegacyMigrationRefusal } from './legacy-migration-outcomes.ts'
import { resolveDeclaredCredentialNeed } from './resolve-declared-credential-need.ts'

type Snapshot = NonNullable<
	Awaited<ReturnType<typeof readLegacyPlaceholderBaseline>>
>
export type LegacyMigrationCandidate = Pick<
	Snapshot,
	'files' | 'manifestPath' | 'sourceRoot'
>
type Evidence = Extract<
	Awaited<ReturnType<typeof readLegacyMigrationEvidence>>,
	{ status: 'compared' }
>
type Proof = {
	needKey: string
	credentialId: string
	credentialName: string
	credentialWriteFence: string
	baselineAt: string
	kind: 'secret' | 'oauth'
	legacyNeed: string
	legacyMapped: boolean
	restriction: GrandfatheredCredentialBinding
}

function readPolicyVersion(
	db: D1Database,
	kind: 'secret' | 'oauth',
	credentialId: string,
) {
	const table = kind === 'secret' ? 'secret_entries' : 'user_integrations'
	return db
		.prepare(
			`SELECT created_at AS createdAt, policy_changed_at AS policyChangedAt
		FROM ${table} WHERE id = ? AND deleted_at IS NULL`,
		)
		.bind(credentialId)
		.first<{ createdAt: string; policyChangedAt: string | null }>()
}

async function hasLaterPolicyHistory(
	db: D1Database,
	orgId: string,
	credentialId: string,
	baselineAt: string,
) {
	return Boolean(
		await db
			.prepare(
				`SELECT 1 FROM credential_policy_history
		WHERE org_id = ? AND credential_id = ? AND changed_at > julianday(?)`,
			)
			.bind(orgId, credentialId, baselineAt)
			.first(),
	)
}

const bearer = {
	kind: 'header',
	name: 'Authorization',
	format: 'Bearer {value}',
} as const

async function hasUsableOrgMapping(
	db: D1Database,
	source: EntitySourceRow,
	need: SavedCredentialNeed,
	rows: ReadonlyArray<CredentialMappingRow>,
) {
	const [row, duplicate] = rows.filter((entry) => entry.target.target === 'org')
	if (
		!row ||
		duplicate ||
		row.invalidIds ||
		row.credentialIds.length !== 1 ||
		(row.grandfatheredJson !== undefined &&
			!readGrandfatheredBinding(row.grandfatheredJson))
	)
		return false
	const credential = await findCredentialById({
		db,
		id: row.credentialIds[0]!,
		ownerId: source.user_id,
		packageId: source.entity_id,
		scope: 'org',
	})
	return Boolean(
		credential &&
		!credential.expired &&
		isFetchCapableCredentialKind(credential.kind) &&
		resolveDeclaredCredentialNeed(need, [credential], {
			org: row.credentialIds,
			grandfatheredJson: row.grandfatheredJson,
		}).mapping?.status === 'ready',
	)
}

export async function proveLegacyMigrationBindings(input: {
	env: Env
	source: EntitySourceRow
	baseline: Snapshot
	next: LegacyMigrationCandidate
	evidence: Evidence
	onRefusal?: (needKey: string, reason: LegacyMigrationRefusal) => void
}): Promise<Array<Proof>> {
	const { env, source, baseline, next, evidence } = input
	const refuse = (needKey: string, reason: LegacyMigrationRefusal) =>
		input.onRefusal?.(needKey, reason)
	if (!evidence.complete || evidence.triggerChanged) {
		for (const needKey of evidence.needKeys)
			refuse(
				needKey,
				evidence.complete ? 'triggers_changed' : 'incomplete_scan',
			)
		return []
	}
	if (!evidence.needKeys.length) return []
	const snapshotSource = (snapshot: LegacyMigrationCandidate) =>
		packageSourceFiles({
			source: {
				manifest_path: snapshot.manifestPath,
				source_root: snapshot.sourceRoot,
			},
			files: snapshot.files,
		})
	const before = snapshotSource(baseline)
	const after = snapshotSource(next)
	if (!before.manifestContent || !after.manifestContent) return []
	const beforeNeeds = new Map(
		savedCredentialNeeds(
			ownCredentialNeeds(
				parseAuthoredPackageJson({
					content: before.manifestContent,
					mode: 'published',
				}).kody.credentials,
			),
		).map((need) => [need.key, need]),
	)
	const nextSlots = parseAuthoredPackageJson({
		content: after.manifestContent,
		mode: 'published',
	}).kody.credentials
	const nextNeeds = new Map(
		savedCredentialNeeds(ownCredentialNeeds(nextSlots)).map((need) => [
			need.key,
			need,
		]),
	)
	const [{ sites }, oauthNames, operations] = await Promise.all([
		scanLegacyPlaceholderSites(before.files),
		scanLiteralLegacyOAuthNames(before.files),
		scanProvenMigrationOperations(after.files),
	])
	const secretNames = new Set<string>()
	for (const site of sites.keys()) {
		const [, token] = JSON.parse(site) as [string, string]
		const [secret] = parseSecretPlaceholders(token)
		if (secret && !secret.scope && !token.includes('|ref='))
			secretNames.add(secret.name)
		const [oauth] = parseIntegrationTokenPlaceholders(token)
		if (oauth) oauthNames.add(oauth)
	}
	if (!secretNames.size && !oauthNames.size) {
		for (const needKey of evidence.needKeys)
			refuse(needKey, 'no_literal_reference')
		return []
	}
	if (
		secretNames.size + oauthNames.size > 32 ||
		evidence.needKeys.length > 32
	) {
		for (const needKey of evidence.needKeys) refuse(needKey, 'incomplete_scan')
		return []
	}
	const db = env.APP_DB
	const rows = await loadAllCredentialMappingsForPackage({
		db,
		orgId: source.user_id,
		packageId: source.entity_id,
		includeInvalid: true,
		maxRows: 128,
	})
	const candidates: Array<
		Omit<Proof, 'needKey'> & { provider: string | null }
	> = []
	const referenceRefusals = new Map<string, LegacyMigrationRefusal>()
	let historyComplete: boolean | undefined
	const references = [
		...[...secretNames].map((key) => ({ key, kind: 'secret' as const })),
		...[...oauthNames].map((key) => ({ key, kind: 'oauth' as const })),
	]
	for (const { key, kind } of references) {
		const reject = (reason: LegacyMigrationRefusal) =>
			referenceRefusals.set(JSON.stringify([kind, key]), reason)
		const oldNeed = beforeNeeds.get(key)
		const legacyRows = rows.filter((row) => row.needKey === key)
		const [legacyRow] = legacyRows
		const legacyMapped = kind === 'secret' && legacyRows.length > 0
		if (
			legacyMapped &&
			(!oldNeed ||
				oldNeed.multiple ||
				oldNeed.prefix ||
				oldNeed.supplier === 'executor' ||
				legacyRows.length !== 1 ||
				legacyRow?.target.target !== 'org' ||
				legacyRow.invalidIds ||
				legacyRow.grandfatheredJson !== undefined ||
				legacyRow.credentialIds.length !== 1)
		) {
			reject('ineligible_credential')
			continue
		}
		const owner = source.user_id
		const storageContext = {
			packageId: source.entity_id,
			appId: null,
			sessionId: null,
		}
		let credentialId: string | null
		let identity: Awaited<ReturnType<typeof readPolicyVersion>>
		let legacyHosts: Array<string>
		let inject: unknown
		let storedPlacement: Awaited<ReturnType<typeof getIntegrationFillPlacement>>
		if (kind === 'secret') {
			const lookup = {
				env,
				userId: owner,
				name: key,
				...(legacyMapped ? { credentialId: legacyRow!.credentialIds[0] } : {}),
				storageContext,
			}
			credentialId = (await findSecretUseMetadata(lookup))?.credentialId ?? null
			if (!credentialId) {
				reject('credential_not_found')
				continue
			}
			identity = await readPolicyVersion(db, kind, credentialId)
			const found = await findSecretUseMetadata(lookup)
			if (
				!found ||
				found.credentialId !== credentialId ||
				(found.scope !== 'package' &&
					!found.allowedPackages.includes(source.entity_id) &&
					!(
						found.scope === 'user' &&
						found.allowedPackages.length === 0 &&
						(await packageHasImplicitUserSecretReadAccess({
							env,
							userId: owner,
							packageId: source.entity_id,
						}))
					))
			) {
				reject('package_access_denied')
				continue
			}
			legacyHosts = found.allowedHosts
			inject = readCredentialInject(found.injectJson)
			storedPlacement = found.placement
		} else {
			const lookup = await findIntegrationLookupByName({
				env,
				orgId: owner,
				actor: null,
				name: key,
			})
			credentialId = lookup.credentialId
			if (!credentialId) {
				reject('credential_not_found')
				continue
			}
			identity = await readPolicyVersion(db, kind, credentialId)
			try {
				await assertCanUseIntegration({
					env,
					userId: owner,
					name: key,
					packageId: source.entity_id,
					baseUrl: getAppBaseUrl({ env }),
				})
			} catch (error) {
				if (error instanceof IntegrationPackageAccessDeniedError) {
					reject('package_access_denied')
					continue
				}
				throw error
			}
			const joined = await getJoinedIntegration({
				env,
				userId: owner,
				name: key,
				persistPlatformHosts: false,
			})
			if (!joined || joined.connection.credentialId !== credentialId) {
				reject('ineligible_credential')
				continue
			}
			legacyHosts = getIntegrationAllowedHosts({
				requiredHosts: joined.connection.requiredHosts,
				apiBaseUrl: joined.app.apiBaseUrl,
			})
			inject = bearer
			storedPlacement = await getIntegrationFillPlacement({
				db,
				userId: owner,
				name: key,
			})
		}
		const baselineTime = Date.parse(baseline.createdAt)
		if (!identity || !(Date.parse(identity.createdAt) <= baselineTime)) {
			reject(
				identity && Number.isFinite(baselineTime)
					? 'credential_newer_than_baseline'
					: 'evidence_unavailable',
			)
			continue
		}
		if (
			!identity.policyChangedAt ||
			!(Date.parse(identity.policyChangedAt) <= baselineTime)
		) {
			reject(
				identity.policyChangedAt
					? 'policy_newer_than_baseline'
					: 'evidence_unavailable',
			)
			continue
		}
		const candidate = await findCredentialById({
			db,
			ownerId: owner,
			id: credentialId,
			scope: 'org',
			packageId: source.entity_id,
		})
		if (
			!candidate ||
			(!legacyMapped && candidate.name !== key) ||
			(legacyMapped &&
				(!oldNeed || !mappedCredentialFitsNeed(candidate, oldNeed))) ||
			candidate.expired ||
			candidate.kind !== kind
		) {
			reject('ineligible_credential')
			continue
		}
		const profile = grandfatheredCredentialBindingSchema.safeParse({
			hosts: [...new Set(legacyHosts)].filter(
				(host) => /^[a-z0-9.-]+$/.test(host) && candidate.hosts.includes(host),
			),
			inject,
		})
		if (!profile.success) {
			reject('unsupported_host_or_injection')
			continue
		}
		const restriction = profile.data
		const placement = await resolveEffectiveFillPlacement({
			db,
			credentialId,
			stored: storedPlacement,
		})
		if (
			!fillPlacementAllows(
				placement,
				fillSiteFromCredentialInject(restriction.inject),
			)
		) {
			reject('placement_not_allowed')
			continue
		}
		const matches = await db
			.prepare(
				`SELECT COUNT(*) AS count FROM (SELECT 1 FROM credentials
				WHERE org_id = ? AND name = ? AND kind = ? AND deleted_at IS NULL LIMIT 2)`,
			)
			.bind(owner, candidate.name, kind === 'oauth' ? 'integration' : 'secret')
			.first<{ count: number }>()
		if (matches?.count !== 1) {
			reject('ambiguous_credential')
			continue
		}
		try {
			historyComplete ??= Boolean(
				await db
					.prepare(
						`SELECT 1 FROM credential_mapping_history_coverage
				WHERE org_id = ? AND complete_at IS NOT NULL`,
					)
					.bind(owner)
					.first(),
			)
			if (
				historyComplete &&
				(await hasLaterPolicyHistory(
					db,
					owner,
					credentialId,
					baseline.createdAt,
				))
			) {
				reject('policy_audit_changed')
				continue
			}
		} catch (error) {
			for (const needKey of evidence.needKeys)
				refuse(needKey, 'audit_unavailable')
			throw error
		}
		candidates.push({
			provider: candidate.provider,
			kind,
			legacyNeed: key,
			legacyMapped,
			credentialName: candidate.name,
			credentialId,
			credentialWriteFence: identity.policyChangedAt,
			baselineAt: baseline.createdAt,
			restriction,
		})
	}
	const proofs: Array<Proof> = []
	for (const needKey of evidence.needKeys) {
		const need = nextNeeds.get(needKey)
		if (!need || need.multiple || need.prefix || need.supplier === 'executor') {
			refuse(needKey, 'unsupported_need')
			continue
		}
		const existing = rows.filter((row) => row.needKey === needKey)
		if (existing.length > 0) {
			refuse(
				needKey,
				(await hasUsableOrgMapping(db, source, need, existing))
					? 'existing_mapping'
					: 'ineligible_credential',
			)
			continue
		}
		const compatible = candidates.filter(
			(candidate) =>
				grandfatheredCredentialFitsNeed(
					{ ...candidate, name: candidate.credentialName },
					need,
				) &&
				(candidate.provider !== null ||
					(!candidate.legacyMapped &&
						nextSlots?.[needKey]?.provider === undefined)),
		)
		const hasExactReference =
			secretNames.has(needKey) || oauthNames.has(needKey)
		const exact = compatible.filter(
			(candidate) =>
				candidate.credentialName === needKey &&
				(!hasExactReference || candidate.legacyNeed === needKey),
		)
		const matches = exact.length || hasExactReference ? exact : compatible
		const [candidate] = matches
		if (!candidate || matches.length !== 1) {
			refuse(
				needKey,
				matches.length > 1
					? 'ambiguous_credential'
					: (referenceRefusals.get(JSON.stringify([need.kind, needKey])) ??
							'no_compatible_credential'),
			)
			continue
		}
		if (!historyComplete) {
			refuse(needKey, 'history_incomplete')
			continue
		}
		const operation = operations.get(needKey)
		if (operation?.unsupported) {
			refuse(needKey, 'unsupported_operation')
			continue
		}
		if (
			[...(operation?.hosts ?? [])].some(
				(host) => !candidate.restriction.hosts.includes(host),
			)
		) {
			refuse(needKey, 'wider_host')
			continue
		}
		proofs.push({ ...candidate, needKey })
	}
	return proofs
}
