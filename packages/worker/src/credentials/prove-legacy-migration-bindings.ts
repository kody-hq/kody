import { canonicalJsonStringify } from '@kody-internal/shared/canonical-json.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { assertCanUseIntegration } from '#worker/integrations/package-access.ts'
import { getIntegrationFillPlacement } from '#worker/integrations/repo.ts'
import { getJoinedIntegration } from '#worker/integrations/service.ts'
import { getIntegrationAllowedHosts } from '#worker/integrations/integration-host-allowlist.ts'
import { migrateLegacyCredentialsCodemod } from '#worker/package-codemods/codemods/0022-migrate-legacy-credentials.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import {
	parseIntegrationTokenPlaceholders,
	parseSecretPlaceholders,
} from '#worker/secrets/placeholders.ts'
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
	grandfatheredInjectionMatches,
	type GrandfatheredCredentialBinding,
} from './grandfathered-credential-binding.ts'
import type {
	readLegacyMigrationEvidence,
	readLegacyPlaceholderBaseline,
} from './legacy-migration-sites.ts'
import { matchLegacyMigrationSiteRewrites } from './legacy-migration-site-rewrites.ts'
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
	credentialUpdatedAt: string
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

function manifestWithoutNeeds(content: string) {
	const manifest = JSON.parse(content)
	delete manifest.kody.credentials
	return canonicalJsonStringify(manifest)
}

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
		evidence.oauthHelpers.length ||
		baseline.manifestPath !== next.manifestPath ||
		baseline.sourceRoot !== next.sourceRoot
	)
		return []
	const beforeManifest = baseline.files[baseline.manifestPath]
	const afterManifest = next.files[next.manifestPath]
	if (
		!beforeManifest ||
		!afterManifest ||
		manifestWithoutNeeds(beforeManifest) !== manifestWithoutNeeds(afterManifest)
	)
		return []
	const beforeNeeds = new Map(
		savedCredentialNeeds(
			ownCredentialNeeds(
				parseAuthoredPackageJson({ content: beforeManifest, mode: 'published' })
					.kody.credentials,
			),
		).map((need) => [need.key, need]),
	)
	const nextNeeds = new Map(
		savedCredentialNeeds(
			ownCredentialNeeds(
				parseAuthoredPackageJson({ content: afterManifest, mode: 'published' })
					.kody.credentials,
			),
		).map((need) => [need.key, need]),
	)
	const removed = new Map<string, number>()
	for (const { site, count } of evidence.placeholders) {
		const [, token] = JSON.parse(site) as [string, string]
		const [secret] = parseSecretPlaceholders(token)
		const [oauth] = parseIntegrationTokenPlaceholders(token)
		if ((!secret && !oauth) || secret?.scope || token.includes('|ref='))
			return []
		const name = secret?.name ?? oauth!
		const key = JSON.stringify([name, secret ? 'secret' : 'oauth'])
		removed.set(key, (removed.get(key) ?? 0) + count)
	}
	const sites = new Map<
		string,
		{
			kind: Proof['kind']
			restriction: GrandfatheredCredentialBinding
		}
	>()
	const result = await migrateLegacyCredentialsCodemod.transform(
		baseline.files,
		{
			packageName: source.entity_id,
			manifestPath: baseline.manifestPath,
			sourceRoot: baseline.sourceRoot,
			async checkLegacyCredentialPlacement({ mappings, approval }) {
				const [mapping] = mappings
				if (
					mappings.length !== 1 ||
					!mapping ||
					(mapping.kind !== 'secret' && mapping.kind !== 'oauth')
				)
					return 'unverifiable'
				const { key, kind } = mapping
				const token = JSON.stringify([key, kind])
				const count = removed.get(token) ?? 0
				if (!count) return 'unverifiable'
				const profile = grandfatheredCredentialBindingSchema.safeParse({
					hosts: [approval.host],
					inject: kind === 'oauth' ? bearer : approval.inject,
				})
				if (!profile.success) return 'unverifiable'
				const prior = sites.get(key)
				if (
					prior &&
					(prior.kind !== kind ||
						!grandfatheredInjectionMatches(
							prior.restriction.inject,
							profile.data.inject,
						))
				)
					return 'unverifiable'
				if (prior) {
					for (const host of profile.data.hosts) {
						if (!prior.restriction.hosts.includes(host))
							prior.restriction.hosts.push(host)
					}
				} else {
					sites.set(key, { kind, restriction: profile.data })
				}
				removed.set(token, count - 1)
				return 'match'
			},
		},
	)
	if (
		!result.changed ||
		result.needsManual.length ||
		[...removed.values()].some(Boolean)
	)
		return []
	const normalFiles = (snapshot: Snapshot, files = snapshot.files) =>
		packageSourceFiles({
			source: {
				manifest_path: snapshot.manifestPath,
				source_root: snapshot.sourceRoot,
			},
			files,
		}).files
	const expected = normalFiles(baseline, result.files)
	const original = normalFiles(baseline)
	const keys = await matchLegacyMigrationSiteRewrites({
		expected,
		actual: normalFiles(next),
		rewrittenPaths: new Set(
			Object.keys(expected).filter((path) => expected[path] !== original[path]),
		),
	})
	if (
		!keys ||
		keys.size !== sites.size ||
		new Set(keys.values()).size !== keys.size
	)
		return []
	const db = env.APP_DB
	const rows = await loadAllCredentialMappingsForPackage({
		db,
		orgId: source.user_id,
		packageId: source.entity_id,
		includeInvalid: true,
	})
	const proofs: Array<Proof> = []
	for (const [key, { kind, restriction }] of sites) {
		const needKey = keys.get(key)
		const need = needKey && nextNeeds.get(needKey)
		if (
			!needKey ||
			!need ||
			!evidence.needKeys.includes(needKey) ||
			need.multiple ||
			need.prefix ||
			need.supplier === 'executor' ||
			need.kind !== kind ||
			rows.some((row) => row.needKey === needKey)
		)
			continue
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
		const site = fillSiteFromCredentialInject(restriction.inject)
		const owner = source.user_id
		const storageContext = {
			packageId: source.entity_id,
			appId: null,
			sessionId: null,
		}
		let credentialId: string | null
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
				!restriction.hosts.every((host) => found.allowedHosts.includes(host)) ||
				// Require an explicit package binding, not a caller-dependent grant.
				(found.scope !== 'package' &&
					!found.allowedPackages.includes(source.entity_id)) ||
				!grandfatheredInjectionMatches(
					restriction.inject,
					readCredentialInject(found.injectJson),
				)
			)
				continue
			credentialId = found.credentialId
			const placement = await resolveEffectiveFillPlacement({
				db,
				credentialId,
				stored: found.placement,
			})
			if (!fillPlacementAllows(placement, site)) continue
		} else {
			const lookup = await findIntegrationLookupByName({
				env,
				orgId: owner,
				actor: null,
				name: key,
			})
			credentialId = lookup.credentialId
			if (!credentialId) continue
			await assertCanUseIntegration({
				env,
				userId: owner,
				name: key,
				packageId: source.entity_id,
				baseUrl: getAppBaseUrl({ env }),
			})
			const joined = await getJoinedIntegration({
				env,
				userId: owner,
				name: key,
			})
			if (
				!joined ||
				joined.connection.credentialId !== credentialId ||
				!restriction.hosts.every((host) =>
					getIntegrationAllowedHosts({
						requiredHosts: joined.connection.requiredHosts,
						apiBaseUrl: joined.app.apiBaseUrl,
					}).includes(host),
				)
			)
				continue
			const stored = await getIntegrationFillPlacement({
				db,
				userId: owner,
				name: key,
			})
			const placement = await resolveEffectiveFillPlacement({
				db,
				credentialId,
				stored,
			})
			if (!fillPlacementAllows(placement, site)) continue
		}
		if (!credentialId) continue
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
			candidate.kind !== kind ||
			candidate.provider !== need.provider ||
			!restriction.hosts.every((host) => candidate.hosts.includes(host)) ||
			candidate.hosts.some((value) => value.includes('*'))
		)
			continue
		const matches = await db
			.prepare(
				'SELECT COUNT(*) AS count FROM credentials WHERE org_id = ? AND name = ? AND kind = ? AND deleted_at IS NULL',
			)
			.bind(owner, candidate.name, kind === 'oauth' ? 'integration' : 'secret')
			.first<{ count: number }>()
		if (matches?.count !== 1) continue
		const table = kind === 'secret' ? 'secret_entries' : 'user_integrations'
		const version = await db
			.prepare(`SELECT updated_at FROM ${table} WHERE id = ?`)
			.bind(credentialId)
			.first<{ updated_at: string }>()
		const stamp = version?.updated_at
		if (!stamp || !(Date.parse(stamp) <= Date.parse(baseline.createdAt)))
			continue
		proofs.push({
			needKey,
			kind,
			legacyNeed: key,
			legacyMapped,
			credentialName: candidate.name,
			credentialId,
			credentialUpdatedAt: stamp,
			restriction,
		})
	}
	return proofs
}
