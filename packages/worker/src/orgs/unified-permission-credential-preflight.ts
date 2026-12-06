import { computeNextRunAt } from '@kody-internal/shared/jobs/schedule.ts'
import {
	withoutDerivedAccessCache,
	withoutUnifiedPermissionLegacyFloor,
} from '#worker/authorization/access-compile.ts'
import {
	checkPermission,
	computeEffectivePermissions,
} from '#worker/authorization/authorize.ts'
import {
	credentialPermissionFamily,
	credentialResource,
	listOrgCredentialsByIds,
} from '#worker/credentials/credential-ids.ts'
import { loadCredentialMappings } from '#worker/credentials/credential-mappings.ts'
import { loadPackageNeeds } from '#worker/credentials/credential-need-fit.ts'
import { packageHasVerifiableCredentialStamp } from '#worker/credentials/credential-stamp-presence.ts'
import { loadPersonalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { loadEnablementRunIdentity } from '#worker/enablements/run-gate.ts'
import type { EnablementRecord } from '#worker/enablements/types.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { insertBackfillGrant } from './access-writes.ts'
import {
	auditDatabaseFromEnvOrThrow,
	orgAuditWriterForPerson,
} from './org-audit.ts'
import { classifyCredentialCutoverDependency } from './unified-permission-credential-policy.ts'

const observationWindowMs = 30 * 24 * 60 * 60 * 1000
const maxEvidenceRows = 250
const maxDependencies = 100

export async function preflightEnablementCredentials(
	env: Env,
	enablement: EnablementRecord,
	epoch: number,
) {
	const db = env.APP_DB
	const { orgId, id, enablerUserId, packageId } = enablement
	const identity = await loadEnablementRunIdentity(db, enablement)
	let verified = identity !== null
	let observedGranted = 0
	let configuredUnobserved = 0
	let memberDependency = false
	let unresolved = 0
	const atRisk: Array<{ credentialId: string }> = []
	if (
		identity &&
		(identity.run.role === 'owner' || identity.run.role === 'admin')
	) {
		const { role } = identity.run
		verified = await packageHasVerifiableCredentialStamp({
			env,
			packageId,
		})
		const endMs = Date.now()
		const startMs = endMs - observationWindowMs
		const mappings = await loadCredentialMappings({
			db,
			orgId,
			packageId,
			personId: enablerUserId,
			enablementIds: [id],
			includeInvalid: true,
		})
		const needs = await loadPackageNeeds({
			env,
			orgId,
			packageId,
			requireCompleteInventory: true,
		}).catch((error: unknown) => {
			verified = false
			reportHandledError('credential-preflight-package-inventory', error)
			return []
		})
		const ids = new Set<string>()
		for (const need of needs) {
			const rows = mappings.filter((row) => row.needKey === need.key)
			const configured =
				rows.find((row) => row.target.target === 'enablement') ??
				rows.find((row) => row.target.target === 'mine') ??
				rows.find((row) => row.target.target === 'org')
			if (
				configured?.invalidIds ||
				!configured ||
				(need.supplier === 'executor' && configured.target.target === 'org')
			)
				verified = false
			for (const credentialId of configured?.credentialIds ?? [])
				ids.add(credentialId)
		}
		const { results } = await auditDatabaseFromEnvOrThrow(env)
			.prepare(`SELECT resource_id, max(created_at) AS created_at FROM org_audit_events
				WHERE org_id = ?1 AND actor_user_id = ?2 AND action = 'credential.resolve'
				AND result = 'success' AND resource_id IS NOT NULL
				AND created_at BETWEEN ?3 AND ?4
				AND CASE WHEN json_valid(details_json) THEN json_extract(details_json, '$.enablementId') END = ?5
				GROUP BY resource_id ORDER BY resource_id LIMIT ?6`)
			.bind(
				orgId,
				enablerUserId,
				new Date(startMs).toISOString(),
				new Date(endMs).toISOString(),
				id,
				maxEvidenceRows + 1,
			)
			.all<{ resource_id: string; created_at: string }>()
		if (results.length > maxEvidenceRows) verified = false
		const evidence = results.map((row) => ({
			orgId,
			automationId: id,
			actorUserId: enablerUserId,
			credentialId: row.resource_id,
			action: 'credential.resolve',
			result: 'success',
			occurredAtMs: Date.parse(row.created_at),
		}))
		for (const row of results) ids.add(row.resource_id)
		let cadenceMs: number | null = null
		if (ids.size > 0 && enablement.triggerKind === 'cron') {
			const job = await jobsData(env).getJobById({
				userId: orgId,
				jobId: enablement.instanceId,
			})
			if (!job) verified = false
			else {
				const first = Date.parse(
					computeNextRunAt({ ...job.record, from: new Date(startMs) }),
				)
				const second = Date.parse(
					computeNextRunAt({ ...job.record, from: new Date(first) }),
				)
				cadenceMs = Math.max(first - startMs, second - first)
			}
		}
		if (ids.size > maxDependencies) verified = false
		const credentialIds = [...ids].slice(0, maxDependencies)
		const orgCredentials = await listOrgCredentialsByIds(
			db,
			orgId,
			credentialIds,
		)
		const personalOrg = await loadPersonalOrgIdForPerson(db, enablerUserId)
		const personal =
			personalOrg && personalOrg !== orgId
				? await listOrgCredentialsByIds(db, personalOrg, credentialIds)
				: new Map()
		if (
			credentialIds.some(
				(credentialId) =>
					!orgCredentials.get(credentialId)?.live &&
					!personal.get(credentialId)?.live,
			)
		)
			verified = false
		const legacy = await withoutDerivedAccessCache(() =>
			computeEffectivePermissions({ env, request: identity.request }),
		)
		const strictIdentity = await loadEnablementRunIdentity(db, enablement)
		if (!strictIdentity) return { verified: false, applied: 0 }
		const strict = await withoutUnifiedPermissionLegacyFloor(() =>
			withoutDerivedAccessCache(() =>
				computeEffectivePermissions({ env, request: strictIdentity.request }),
			),
		)
		for (const credentialId of credentialIds) {
			const credential = orgCredentials.get(credentialId)
			if (!credential?.live) {
				if (personal.get(credentialId)?.live) memberDependency = true
				else verified = false
				continue
			}
			const permission =
				credentialPermissionFamily(credential.kind) === 'secret'
					? 'secret:use'
					: 'integration:use'
			const resource = credentialResource(orgId, credential)
			if (!checkPermission(legacy, permission, resource).allowed) continue
			const covered = checkPermission(strict, permission, resource).allowed
			const classification = classifyCredentialCutoverDependency({
				dependency: {
					orgId,
					automationId: id,
					actorUserId: enablerUserId,
					role,
					credentialId,
					ownership: 'organization',
					cadenceMs,
				},
				inventoryVerified: verified,
				window: { startMs, endMs },
				evidence,
			})
			if (classification === 'observed') {
				if (covered) observedGranted++
				else {
					const { changed } = await insertBackfillGrant({
						db,
						orgId,
						resourceType: 'credential',
						resourceId: credentialId,
						subject: { type: 'user', id: enablerUserId },
						permissions: [permission],
						backfillSource: 'unified-resource-permissions',
						expectedRole: role,
						expectedEpoch: epoch,
						createdByUserId: 'migration',
						audit: orgAuditWriterForPerson(env, {
							userId: null,
							username: 'migration',
						}),
					})
					if (changed) return { verified, applied: 1, unresolved }
				}
			} else if (classification === 'configured_unobserved')
				configuredUnobserved++
			if (!covered) {
				unresolved++
				atRisk.push({ credentialId })
			}
		}
	}
	await db
		.prepare(`INSERT INTO unified_permission_credential_preflight
		(org_id, enablement_id, access_epoch, inventory_verified, observed_granted, configured_unobserved, member_dependency, unresolved, at_risk_json)
		SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9 FROM orgs WHERE id = ?1 AND access_epoch = ?3
		ON CONFLICT (org_id, enablement_id) DO UPDATE SET access_epoch = excluded.access_epoch,
			inventory_verified = excluded.inventory_verified, observed_granted = excluded.observed_granted,
			configured_unobserved = excluded.configured_unobserved, member_dependency = excluded.member_dependency,
			unresolved = excluded.unresolved, at_risk_json = excluded.at_risk_json`)
		.bind(
			orgId,
			id,
			epoch,
			Number(verified),
			observedGranted,
			configuredUnobserved,
			Number(memberDependency),
			unresolved,
			JSON.stringify(atRisk),
		)
		.run()
	return { verified, applied: 0, unresolved }
}
