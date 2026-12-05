import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { PackageSecretAccessDeniedError } from '#mcp/secrets/package-access.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import { listUsableCredentials } from '#worker/credentials/credential-candidates.ts'
import { noteCredentialMappingWritesCommitted } from '#worker/credentials/credential-mappings.ts'
import {
	loadPackageNeeds,
	mappedCredentialFitsNeed,
} from '#worker/credentials/credential-need-fit.ts'
import { webhookCredentialNeedRefs } from '#worker/credentials/credential-needs.ts'
import { canResolveMappedWebhookSecret } from '#worker/credentials/webhook-secret-lookup.ts'
import { loadEnablementRunIdentity } from '#worker/enablements/run-gate.ts'
import type { EnablementRecord } from '#worker/enablements/types.ts'
import { webhookOwnerScanConcurrency } from './delivery-outcomes.ts'
import {
	loadWebhookSecretNeedMapping,
	lookupLegacyWebhookSecret,
} from './secret-needs.ts'
import { loadWebhookVerificationInventory } from './verification-scan.ts'

type EndpointSummary = {
	ownerId: OwnerId
	ownerSlug: string | null
	endpointId: string
	packageId: string
	webhookName: string
}

export const webhookSecretBackfillStatuses = [
	'would_write',
	'written',
	'already_mapped',
	'conflict',
	'unresolved',
] as const

type BackfillStatus = (typeof webhookSecretBackfillStatuses)[number]

async function fitsEnablement(input: {
	env: Env
	enablement: EnablementRecord
	key: string
	credentialId: string
}) {
	const { env, enablement, key, credentialId } = input
	const identity = await loadEnablementRunIdentity(env.APP_DB, enablement)
	if (!identity) return false
	const { request } = identity
	const packageId = enablement.packageId
	const needs = await loadPackageNeeds({
		env,
		orgId: enablement.orgId,
		packageId,
		request,
	})
	const need = needs.find((need) => need.key === key)
	if (!need) return true
	const usable = await listUsableCredentials({ env, packageId, request })
	return usable.some(
		(credential) =>
			credential.id === credentialId &&
			!credential.expired &&
			mappedCredentialFitsNeed(credential, need),
	)
}

export async function backfillWebhookSecretNeeds(input: {
	env: Env
	dryRun: boolean
	adminUserId: string | null
}) {
	const { env, dryRun } = input
	const inventory = await loadWebhookVerificationInventory({ env })
	const unreadableManifests: Array<EndpointSummary> = []
	const undeclaredEndpoints: Array<EndpointSummary> = []
	const candidates = (
		await mapWithConcurrency(
			inventory,
			webhookOwnerScanConcurrency,
			async ({ row, declared, endpoint, manifestAvailable }) => {
				const summary = {
					ownerId: endpoint.userId,
					ownerSlug: row.owner_slug,
					endpointId: endpoint.id,
					packageId: endpoint.packageId,
					webhookName: row.webhook_name,
				}
				if (!manifestAvailable) {
					unreadableManifests.push(summary)
					return []
				}
				if (!declared) {
					undeclaredEndpoints.push(summary)
					return []
				}
				return await Promise.all(
					webhookCredentialNeedRefs(declared).map(async (ref) => {
						const [mapping, legacy] = await Promise.all([
							loadWebhookSecretNeedMapping({ env, endpoint, key: ref.key }),
							lookupLegacyWebhookSecret(
								{ env, endpoint, ref },
								'presence',
							).catch((error: unknown) => {
								if (error instanceof PackageSecretAccessDeniedError) return null
								throw error
							}),
						])
						const legacyCredentialId = legacy?.found
							? legacy.credentialId
							: null
						const ineligible = Boolean(
							!mapping.row &&
							legacyCredentialId &&
							(!(await canResolveMappedWebhookSecret({
								env,
								orgId: endpoint.userId,
								packageId: endpoint.packageId,
								credentialId: legacyCredentialId,
								name: ref.key,
							})) ||
								(mapping.enablement &&
									!(await fitsEnablement({
										env,
										enablement: mapping.enablement,
										key: ref.key,
										credentialId: legacyCredentialId,
									})))),
						)
						return {
							summary,
							endpoint,
							ref,
							...mapping,
							legacyCredentialId,
							ineligible,
						}
					}),
				)
			},
		)
	).flat()
	type Candidate = (typeof candidates)[number]
	const byTarget = new Map<string, Array<Candidate>>()
	for (const candidate of candidates) {
		if (candidate.row) continue
		const { endpoint, target, ref } = candidate
		const key = JSON.stringify([
			endpoint.userId,
			endpoint.packageId,
			target,
			ref.key,
		])
		const group = byTarget.get(key) ?? []
		group.push(candidate)
		byTarget.set(key, group)
	}
	const results: Array<
		EndpointSummary & {
			key: string
			source: 'verification' | 'prove'
			layer: 'enablement' | 'org'
			legacyCredentialId: string | null
			mappedCredentialIds: Array<string> | null
			status: BackfillStatus
		}
	> = []
	const now = new Date().toISOString()
	function append(
		candidate: Candidate,
		status: BackfillStatus,
		mappedCredentialIds: Array<string> | null,
	) {
		results.push({
			...candidate.summary,
			...candidate.ref,
			layer:
				(candidate.row?.target ?? candidate.target).target === 'enablement'
					? 'enablement'
					: 'org',
			legacyCredentialId: candidate.legacyCredentialId,
			mappedCredentialIds,
			status,
		})
	}
	for (const candidate of candidates) {
		const { row, legacyCredentialId } = candidate
		if (!row) {
			if (candidate.ineligible) append(candidate, 'conflict', null)
			continue
		}
		append(
			candidate,
			!legacyCredentialId
				? 'unresolved'
				: !row.invalidIds &&
					  row.credentialIds.length === 1 &&
					  row.credentialIds[0] === legacyCredentialId
					? 'already_mapped'
					: 'conflict',
			row.credentialIds,
		)
	}
	let mappingsWritten = 0
	const groups = [...byTarget.values()].sort(
		(left, right) =>
			Number(left[0]!.target.target === 'org') -
			Number(right[0]!.target.target === 'org'),
	)
	for (const group of groups) {
		const first = group[0]!
		const { endpoint, target, ref } = first
		const ids = [
			...new Set(group.map((candidate) => candidate.legacyCredentialId)),
		]
		if (group.some((candidate) => candidate.ineligible)) continue
		const proposedId = ids.length === 1 ? ids[0] : null
		const otherUnmapped =
			target.target === 'org' &&
			proposedId &&
			candidates.some(
				(candidate) =>
					candidate.endpoint.userId === endpoint.userId &&
					candidate.endpoint.packageId === endpoint.packageId &&
					candidate.ref.key === ref.key &&
					!candidate.row &&
					(candidate.legacyCredentialId !== proposedId ||
						candidate.ineligible) &&
					!results.some(
						(result) =>
							result.endpointId === candidate.endpoint.id &&
							result.source === candidate.ref.source &&
							(result.status === 'written' ||
								result.status === 'would_write' ||
								result.status === 'already_mapped'),
					),
			)
		const credentialId = otherUnmapped ? null : proposedId
		if (!credentialId || dryRun) {
			for (const candidate of group) {
				append(
					candidate,
					!candidate.legacyCredentialId
						? 'unresolved'
						: !credentialId
							? 'conflict'
							: 'would_write',
					null,
				)
			}
			continue
		}
		const result = await env.APP_DB.prepare(
			`INSERT INTO credential_mappings (
				id, org_id, package_id, need_key, target, person_user_id, enablement_id,
				credential_ids_json, updated_by_user_id, created_at, updated_at
			) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
			WHERE NOT EXISTS (
				SELECT 1 FROM credential_mappings
				WHERE org_id = ? AND package_id = ? AND need_key = ?
					AND (target = 'org' OR (target = 'enablement' AND enablement_id = ?))
			)
			ON CONFLICT (org_id, package_id, target, person_user_id, enablement_id, need_key) DO NOTHING`,
		)
			.bind(
				crypto.randomUUID(),
				endpoint.userId,
				endpoint.packageId,
				ref.key,
				target.target,
				target.target === 'enablement' ? target.personId : '',
				target.target === 'enablement' ? target.enablementId : '',
				JSON.stringify([credentialId]),
				input.adminUserId,
				now,
				now,
				endpoint.userId,
				endpoint.packageId,
				ref.key,
				target.target === 'enablement' ? target.enablementId : '',
			)
			.run()
		if (result.meta.changes === 1) {
			mappingsWritten += 1
			noteCredentialMappingWritesCommitted(env.APP_DB)
			for (const candidate of group)
				append(candidate, 'written', [credentialId])
		} else {
			const { row } = await loadWebhookSecretNeedMapping({
				env,
				endpoint,
				key: ref.key,
			})
			const ids = row?.credentialIds ?? null
			for (const candidate of group) {
				append(
					candidate,
					!row?.invalidIds && ids?.length === 1 && ids[0] === credentialId
						? 'already_mapped'
						: 'conflict',
					ids,
				)
			}
		}
	}
	return {
		dryRun,
		endpointsScanned: inventory.length,
		ownersWithNeeds: new Set(
			candidates.map((candidate) => candidate.endpoint.userId),
		).size,
		mappingsWritten,
		needs: results,
		unreadableManifests,
		undeclaredEndpoints,
	}
}
