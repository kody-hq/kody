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
import { findSecretForUse } from '#worker/secrets/service.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { findCredentialById } from './credential-candidates.ts'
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
	const beforeNeeds = ownCredentialNeeds(
		parseAuthoredPackageJson({ content: beforeManifest, mode: 'published' })
			.kody.credentials,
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
	const proofs = new Map<string, Proof>()
	const db = env.APP_DB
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
				const need = nextNeeds.get(key)
				if (
					!count ||
					!need ||
					!evidence.needKeys.includes(key) ||
					beforeNeeds.some((prior) => prior.key === key) ||
					need.multiple ||
					need.prefix ||
					need.supplier === 'executor' ||
					need.kind !== kind
				)
					return 'unverifiable'
				const profile = grandfatheredCredentialBindingSchema.safeParse({
					hosts: [approval.host],
					inject: kind === 'oauth' ? bearer : approval.inject,
				})
				if (!profile.success) return 'unverifiable'
				const [host] = profile.data.hosts
				const site = fillSiteFromCredentialInject(profile.data.inject)
				const owner = source.user_id
				const storageContext = {
					packageId: source.entity_id,
					appId: null,
					sessionId: null,
				}
				let credentialId: string | null
				if (kind === 'secret') {
					const { found, injectJson } = await findSecretForUse({
						env,
						userId: owner,
						name: key,
						storageContext,
					})
					if (
						!found.found ||
						!found.allowedHosts.includes(host!) ||
						// Require an explicit package binding, not a caller-dependent grant.
						(found.scope !== 'package' &&
							!found.allowedPackages.includes(source.entity_id)) ||
						!grandfatheredInjectionMatches(
							profile.data.inject,
							readCredentialInject(injectJson),
						)
					)
						return 'placement mismatch'
					credentialId = found.credentialId
					const placement = await resolveEffectiveFillPlacement({
						db,
						credentialId,
						stored: found.placement,
					})
					if (!fillPlacementAllows(placement, site)) return 'placement mismatch'
				} else {
					const lookup = await findIntegrationLookupByName({
						env,
						orgId: owner,
						actor: null,
						name: key,
					})
					credentialId = lookup.credentialId
					if (!credentialId) return 'unverifiable'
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
						!getIntegrationAllowedHosts({
							requiredHosts: joined.connection.requiredHosts,
							apiBaseUrl: joined.app.apiBaseUrl,
						}).includes(host!)
					)
						return 'unverifiable'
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
					if (!fillPlacementAllows(placement, site)) return 'placement mismatch'
				}
				if (!credentialId) return 'unverifiable'
				const candidate = await findCredentialById({
					db,
					ownerId: owner,
					id: credentialId,
					scope: 'org',
					packageId: source.entity_id,
				})
				if (
					candidate?.name !== key ||
					candidate.expired ||
					candidate.kind !== kind ||
					candidate.provider !== need.provider ||
					!candidate.hosts.includes(host!) ||
					candidate.hosts.some((value) => value.includes('*'))
				)
					return 'unverifiable'
				const matches = await db
					.prepare(
						'SELECT COUNT(*) AS count FROM credentials WHERE org_id = ? AND name = ? AND kind = ? AND deleted_at IS NULL',
					)
					.bind(owner, key, kind === 'oauth' ? 'integration' : 'secret')
					.first<{ count: number }>()
				if (matches?.count !== 1) return 'unverifiable'
				const table = kind === 'secret' ? 'secret_entries' : 'user_integrations'
				const version = await db
					.prepare(`SELECT updated_at FROM ${table} WHERE id = ?`)
					.bind(credentialId)
					.first<{ updated_at: string }>()
				const stamp = version?.updated_at
				if (!stamp || !(Date.parse(stamp) <= Date.parse(baseline.createdAt)))
					return 'unverifiable'
				const prior = proofs.get(key)
				if (
					prior &&
					(prior.credentialId !== credentialId ||
						!grandfatheredInjectionMatches(
							prior.restriction.inject,
							profile.data.inject,
						))
				)
					return 'unverifiable'
				if (prior) {
					if (!prior.restriction.hosts.includes(host!))
						prior.restriction.hosts.push(host!)
				} else {
					proofs.set(key, {
						needKey: key,
						kind,
						credentialName: key,
						credentialId,
						credentialUpdatedAt: stamp,
						restriction: profile.data,
					})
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
	const { files: expected } = packageSourceFiles({
		source: {
			manifest_path: baseline.manifestPath,
			source_root: baseline.sourceRoot,
		},
		files: result.files,
	})
	const { files: actual } = packageSourceFiles({
		source: { manifest_path: next.manifestPath, source_root: next.sourceRoot },
		files: next.files,
	})
	for (const path of new Set([
		...Object.keys(expected),
		...Object.keys(actual),
	])) {
		if (path === 'package.json') continue
		if (expected[path] !== actual[path]) return []
	}
	return [...proofs.values()]
}
