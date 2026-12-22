import { getAppBaseUrl } from '#worker/app-base-url.ts'
import {
	assertCanUseIntegration,
	IntegrationPackageAccessDeniedError,
} from '#worker/integrations/package-access.ts'
import { getIntegrationFillPlacement } from '#worker/integrations/repo.ts'
import { getJoinedIntegration } from '#worker/integrations/service.ts'
import { getIntegrationAllowedHosts } from '#worker/integrations/integration-host-allowlist.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import {
	parseIntegrationTokenPlaceholders,
	parseSecretPlaceholders,
} from '#worker/secrets/placeholders.ts'
import { packageHasImplicitUserSecretReadAccess } from '#worker/secrets/package-access.ts'
import { findSecretUseMetadata } from '#worker/secrets/service.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { findCredentialById } from './credential-candidates.ts'
import { loadAllCredentialMappingsForPackage } from './credential-mappings.ts'
import { mappedCredentialFitsNeed } from './credential-need-fit.ts'
import { readCredentialInject } from './credential-fields.ts'
import { packageSourceFiles } from './credential-needs-closure.ts'
import { ownCredentialNeeds, savedCredentialNeeds } from './credential-needs.ts'
import {
	fillPlacementAllows,
	fillSiteFromCredentialInject,
} from './fill-placement.ts'
import { resolveEffectiveFillPlacement } from './fill-placement-enforcement.ts'
import {
	grandfatheredCredentialBindingSchema,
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

type Snapshot = NonNullable<
	Awaited<ReturnType<typeof readLegacyPlaceholderBaseline>>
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
	kind: 'secret' | 'oauth'
	legacyNeed: string
	legacyMapped: boolean
	restriction: GrandfatheredCredentialBinding
}

const bearer = {
	kind: 'header',
	name: 'Authorization',
	format: 'Bearer {value}',
} as const

export async function proveLegacyMigrationBindings(input: {
	env: Env
	source: EntitySourceRow
	baseline: Snapshot
	next: Snapshot
	evidence: Evidence
}): Promise<Array<Proof>> {
	const { env, source, baseline, next, evidence } = input
	if (
		!evidence.complete ||
		evidence.triggerChanged ||
		!evidence.needKeys.length
	)
		return []
	const beforeManifest = baseline.files[baseline.manifestPath]
	const afterManifest = next.files[next.manifestPath]
	if (!beforeManifest || !afterManifest) return []
	const beforeNeeds = new Map(
		savedCredentialNeeds(
			ownCredentialNeeds(
				parseAuthoredPackageJson({ content: beforeManifest, mode: 'published' })
					.kody.credentials,
			),
		).map((need) => [need.key, need]),
	)
	const nextSlots = parseAuthoredPackageJson({
		content: afterManifest,
		mode: 'published',
	}).kody.credentials
	const nextNeeds = new Map(
		savedCredentialNeeds(ownCredentialNeeds(nextSlots)).map((need) => [
			need.key,
			need,
		]),
	)
	const snapshotFiles = (snapshot: Snapshot) =>
		packageSourceFiles({
			source: {
				manifest_path: snapshot.manifestPath,
				source_root: snapshot.sourceRoot,
			},
			files: snapshot.files,
		}).files
	const baselineFiles = snapshotFiles(baseline)
	const [{ sites }, oauthNames, operations] = await Promise.all([
		scanLegacyPlaceholderSites(baselineFiles),
		scanLiteralLegacyOAuthNames(baselineFiles),
		scanProvenMigrationOperations(snapshotFiles(next)),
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
	if (!secretNames.size && !oauthNames.size) return []
	const db = env.APP_DB
	const rows = await loadAllCredentialMappingsForPackage({
		db,
		orgId: source.user_id,
		packageId: source.entity_id,
		includeInvalid: true,
	})
	const candidates: Array<
		Omit<Proof, 'needKey'> & { provider: string | null }
	> = []
	const references = [
		...[...secretNames].map((key) => ({ key, kind: 'secret' as const })),
		...[...oauthNames].map((key) => ({ key, kind: 'oauth' as const })),
	]
	for (const { key, kind } of references) {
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
		)
			continue
		const owner = source.user_id
		const storageContext = {
			packageId: source.entity_id,
			appId: null,
			sessionId: null,
		}
		let credentialId: string | null
		let identity: { createdAt: string; updatedAt: string }
		let legacyHosts: Array<string>
		let inject: unknown
		let storedPlacement: Awaited<ReturnType<typeof getIntegrationFillPlacement>>
		if (kind === 'secret') {
			const found = await findSecretUseMetadata({
				env,
				userId: owner,
				name: key,
				...(legacyMapped ? { credentialId: legacyRow!.credentialIds[0] } : {}),
				storageContext,
			})
			if (
				!found ||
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
			)
				continue
			credentialId = found.credentialId
			identity = found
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
			if (!credentialId) continue
			const version = await db
				.prepare(
					'SELECT created_at AS createdAt, updated_at AS updatedAt FROM user_integrations WHERE id = ? AND deleted_at IS NULL',
				)
				.bind(credentialId)
				.first<typeof identity>()
			if (!version) continue
			identity = version
			try {
				await assertCanUseIntegration({
					env,
					userId: owner,
					name: key,
					packageId: source.entity_id,
					baseUrl: getAppBaseUrl({ env }),
				})
			} catch (error) {
				if (error instanceof IntegrationPackageAccessDeniedError) continue
				throw error
			}
			const joined = await getJoinedIntegration({
				env,
				userId: owner,
				name: key,
			})
			if (!joined || joined.connection.credentialId !== credentialId) continue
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
		if (
			!credentialId ||
			!(Date.parse(identity.createdAt) <= Date.parse(baseline.createdAt))
		)
			continue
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
		)
			continue
		const profile = grandfatheredCredentialBindingSchema.safeParse({
			hosts: [...new Set(legacyHosts)].filter(
				(host) => /^[a-z0-9.-]+$/.test(host) && candidate.hosts.includes(host),
			),
			inject,
		})
		if (!profile.success) continue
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
		)
			continue
		const matches = await db
			.prepare(
				'SELECT COUNT(*) AS count FROM credentials WHERE org_id = ? AND name = ? AND kind = ? AND deleted_at IS NULL',
			)
			.bind(owner, candidate.name, kind === 'oauth' ? 'integration' : 'secret')
			.first<{ count: number }>()
		if (matches?.count !== 1) continue
		candidates.push({
			provider: candidate.provider,
			kind,
			legacyNeed: key,
			legacyMapped,
			credentialName: candidate.name,
			credentialId,
			credentialWriteFence: identity.updatedAt,
			restriction,
		})
	}
	const proofs: Array<Proof> = []
	for (const needKey of evidence.needKeys) {
		const need = nextNeeds.get(needKey)
		if (
			!need ||
			need.multiple ||
			need.prefix ||
			need.supplier === 'executor' ||
			rows.some((row) => row.needKey === needKey)
		)
			continue
		const compatible = candidates.filter(
			(candidate) =>
				candidate.kind === need.kind &&
				(candidate.provider === need.provider ||
					(candidate.kind === 'secret' &&
						!candidate.legacyMapped &&
						candidate.credentialName === needKey &&
						candidate.provider === null &&
						nextSlots?.[needKey]?.provider === undefined)),
		)
		const exact = compatible.filter(
			(candidate) => candidate.credentialName === needKey,
		)
		const matches = exact.length ? exact : compatible
		const [candidate] = matches
		if (!candidate || matches.length !== 1) continue
		const operation = operations.get(needKey)
		if (
			operation?.unsupported ||
			[...(operation?.hosts ?? [])].some(
				(host) => !candidate.restriction.hosts.includes(host),
			)
		)
			continue
		proofs.push({ ...candidate, needKey })
	}
	return proofs
}
