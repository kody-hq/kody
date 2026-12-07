import * as Sentry from '@sentry/cloudflare'
import {
	WorkflowEntrypoint,
	type WorkflowEvent,
	type WorkflowStep,
} from 'cloudflare:workers'
import type { OrgTransferFinding } from '#worker/org-transfer/findings.ts'
import { runOrgResourceTransfer } from '#worker/org-transfer/apply.ts'
import { defaultOrgTransferEffects } from '#worker/org-transfer/effects.ts'
import { isActiveSiteAdmin } from '#worker/identity/permissions-db.ts'
import { buildSentryOptions } from '#worker/sentry-options.ts'
import { packageTransferCredentialUseBudget } from './credential-use.ts'
import {
	credentialSourceUsagePage,
	credentialUseUnknownFinding,
	driveCredentialSourceUsageScan,
	orgTransferApplyMaxScanPages,
	scanCredentialSourceUsage,
} from './credentials.ts'
import { runPackageTransfer } from './run.ts'
import { reconcileTransferReleases } from './reconcile-releases.ts'

/** Ids only: the workflow never holds a credential value. */
export type OrgTransferApplyPayload = {
	actor: { userId: string; username: string | null }
	baseUrl: string
	fromOrgId: string
	toOrgId: string
	packageIds: Array<string>
	credentialIds: Array<string>
	expectedFingerprint: string
	wholeOrg?: { skipOrphans: boolean }
}

export type OrgTransferApplyOutput = {
	outcome: 'refused' | 'failed' | 'applied'
	applied: boolean
	fingerprint: string
	refusals: Array<OrgTransferFinding>
	failure: { failed_step: string; message: string } | null
	backup_key: string | null
	parked_releases?: Array<{ source_id: string; reason: string }>
	/** `cached`: packages read from the scan cache instead of scanned. */
	scan: { pages: number; scanned: number; cached: number; rechecked: number }
}

export { orgTransferApplyMaxScanPages }

const scanStepConfig = {
	retries: { limit: 3, delay: '5 seconds', backoff: 'exponential' },
	timeout: '2 minutes',
} as const

/** The move is not idempotent once committed, so it never retries. */
const applyStepConfig = {
	retries: { limit: 0, delay: '1 second' },
	timeout: '10 minutes',
} as const

/** Bound on kody-platform, where MCP capabilities run. */
export function orgTransferWorkflows(env: Env) {
	const binding = (
		env as Env & {
			ORG_TRANSFER_WORKFLOWS?: Workflow<OrgTransferApplyPayload>
		}
	).ORG_TRANSFER_WORKFLOWS
	if (!binding) {
		throw new Error('ORG_TRANSFER_WORKFLOWS is not bound on this worker.')
	}
	return binding
}

export function orgTransferApplyInstanceId() {
	return `org-transfer-${crypto.randomUUID()}`
}

/**
 * adminCredentialTransfer apply: one durable step per credential-use scan
 * page (no overall time limit), then one step that rechecks only packages
 * whose input digest changed since their page and moves under both write
 * leases. The scan cache only skips work inside the steps.
 */
export async function runOrgTransferApply(input: {
	env: Env
	instanceId: string
	payload: OrgTransferApplyPayload
	step: Pick<WorkflowStep, 'do'>
	nowMs?: () => number
	transfer?: typeof runPackageTransfer
}): Promise<OrgTransferApplyOutput> {
	const { env, payload, step } = input
	const transfer =
		input.transfer ??
		(payload.wholeOrg
			? (args: Parameters<typeof runPackageTransfer>[0]) =>
					runOrgResourceTransfer({
						db: env.APP_DB,
						effects: defaultOrgTransferEffects({
							env,
							baseUrl: args.baseUrl,
							actor: args.actor,
						}),
						actorUserId: args.actor.userId,
						fromOrgId: args.fromOrgId,
						toOrgId: args.toOrgId,
						mode: args.mode,
						skipOrphans: payload.wholeOrg!.skipOrphans,
						expectedFingerprint: args.expectedFingerprint,
						transferId: args.transferId,
						applyGate: args.applyGate,
					})
			: runPackageTransfer)
	const credentialIds = new Set(payload.credentialIds)
	const packageIds = new Set(payload.packageIds)
	const refused = (
		refusals: Array<OrgTransferFinding>,
		fingerprint: string,
		scan: OrgTransferApplyOutput['scan'],
	): OrgTransferApplyOutput => ({
		outcome: 'refused',
		applied: false,
		fingerprint,
		refusals,
		failure: null,
		backup_key: null,
		scan,
	})
	const planned = await step.do('plan', scanStepConfig, async () => {
		const result = await transfer({
			env,
			baseUrl: payload.baseUrl,
			actor: payload.actor,
			fromOrgId: payload.fromOrgId,
			toOrgId: payload.toOrgId,
			packageIds: payload.packageIds,
			credentialIds: payload.credentialIds,
			mode: 'dry-run',
			expectedFingerprint: payload.expectedFingerprint,
			skipScans: true,
		})
		return {
			fingerprint: result.fingerprint,
			refusals: result.refusals,
			from: { id: result.summary.from.id, slug: result.summary.from.slug },
		}
	})
	const scan = { pages: 0, scanned: 0, cached: 0, rechecked: 0 }
	if (planned.refusals.length > 0) {
		return refused(planned.refusals, planned.fingerprint, scan)
	}
	const scanned =
		credentialIds.size > 0
			? await driveCredentialSourceUsageScan({
					from: planned.from,
					runPage: async (from, index) =>
						await step.do(`scan page ${index + 1}`, scanStepConfig, async () =>
							credentialSourceUsagePage(
								await scanCredentialSourceUsage({
									env,
									from: planned.from,
									credentialIds,
									packageIds,
									cursor: from,
									budget: packageTransferCredentialUseBudget,
									nowMs: input.nowMs,
								}),
							),
						),
				})
			: { digests: new Map<string, string>(), refusals: [], progress: scan }
	const digests = scanned.digests
	scan.pages = scanned.progress.pages
	scan.scanned = scanned.progress.scanned
	scan.cached = scanned.progress.cached
	if (scanned.refusals.length > 0) {
		return refused(scanned.refusals, planned.fingerprint, scan)
	}
	const result = await step.do('apply', applyStepConfig, async () => {
		// Steps run at least once: a replay after this instance's commit
		// finds the package_transfers record the commit batch wrote.
		const committed = await committedTransfer(env, input.instanceId)
		if (committed) {
			return {
				outcome: 'applied',
				applied: true,
				fingerprint: planned.fingerprint,
				refusals: [],
				failure: null,
				backup_key: committed.backup_key,
				scan,
			} satisfies OrgTransferApplyOutput
		}
		let rechecked = 0
		const result = await transfer({
			env,
			baseUrl: payload.baseUrl,
			actor: payload.actor,
			fromOrgId: payload.fromOrgId,
			toOrgId: payload.toOrgId,
			packageIds: payload.packageIds,
			credentialIds: payload.credentialIds,
			mode: 'apply',
			expectedFingerprint: payload.expectedFingerprint,
			transferId: input.instanceId,
			applyGate: async () => {
				// Under both write leases: the actor may have lost admin or
				// ownership since the request that started this instance.
				const denied = await actorDenied(env, payload)
				if (denied) return [denied]
				if (credentialIds.size === 0) return []
				const now = await scanCredentialSourceUsage({
					env,
					from: planned.from,
					credentialIds,
					packageIds,
					cursor: null,
					digestsOnly: true,
				})
				const changed = new Set(
					now.digests
						.filter(([id, digest]) => digests.get(id) !== digest)
						.map(([id]) => id),
				)
				rechecked = changed.size
				if (changed.size === 0) return []
				const recheck = await scanCredentialSourceUsage({
					env,
					from: planned.from,
					credentialIds,
					packageIds,
					cursor: null,
					onlyPackageIds: changed,
					budget: packageTransferCredentialUseBudget,
					nowMs: input.nowMs,
				})
				return [
					...recheck.blockers,
					...(recheck.unknown.length > 0
						? [credentialUseUnknownFinding(recheck.unknown, planned.from.slug)]
						: []),
					...(recheck.next_cursor !== null
						? [
								{
									code: 'credential_use_unscanned' as const,
									message: `${changed.size} package(s) in @${planned.from.slug} changed during the scan and could not all be rechecked under the write lease; nothing moved. Apply again.`,
									table: 'saved_packages',
									subject: `${changed.size} package(s) changed`,
								},
							]
						: []),
				]
			},
		})
		return {
			outcome:
				result.outcome === 'applied'
					? 'applied'
					: result.outcome === 'failed'
						? 'failed'
						: 'refused',
			applied: result.applied,
			fingerprint: result.fingerprint,
			refusals: result.refusals,
			failure: result.failure && {
				failed_step: result.failure.failed_step,
				message: result.failure.message,
			},
			backup_key: result.backupKey,
			scan: { ...scan, rechecked },
		} satisfies OrgTransferApplyOutput
	})
	if (!result.applied || !env.BUNDLE_ARTIFACTS_KV || !env.REPO_SESSION)
		return result
	const parked = await step.do(
		'reconcile staged releases',
		applyStepConfig,
		() => reconcileTransferReleases(env, input.instanceId),
	)
	return parked.length === 0 ? result : { ...result, parked_releases: parked }
}

async function committedTransfer(env: Env, instanceId: string) {
	return await env.APP_DB.prepare(
		`SELECT backup_key FROM package_transfers WHERE id = ?1`,
	)
		.bind(instanceId)
		.first<{ backup_key: string | null }>()
}

async function actorDenied(
	env: Env,
	payload: OrgTransferApplyPayload,
): Promise<OrgTransferFinding | null> {
	if (payload.wholeOrg) {
		return (await isActiveSiteAdmin(env.APP_DB, payload.actor.userId))
			? null
			: {
					code: 'actor_not_authorized',
					message:
						'The admin who started this transfer is no longer a site admin; nothing moved.',
				}
	}
	const [admin, owners] = await Promise.all([
		isActiveSiteAdmin(env.APP_DB, payload.actor.userId),
		env.APP_DB.prepare(
			`SELECT org_id FROM org_memberships
			 WHERE user_id = ?1 AND role = 'owner' AND deleted_at IS NULL
			   AND org_id IN (?2, ?3)`,
		)
			.bind(payload.actor.userId, payload.fromOrgId, payload.toOrgId)
			.all<{ org_id: string }>(),
	])
	const owned = new Set(owners.results.map((row) => row.org_id))
	if (admin && owned.has(payload.fromOrgId) && owned.has(payload.toOrgId)) {
		return null
	}
	return {
		code: 'actor_not_authorized',
		message:
			'The admin who started this transfer is no longer a site admin and Owner of both orgs; nothing moved.',
		table: 'org_memberships',
		subject: payload.actor.userId,
	}
}

class OrgTransferApplyWorkflowBase extends WorkflowEntrypoint<
	Env,
	OrgTransferApplyPayload
> {
	override async run(
		event: WorkflowEvent<OrgTransferApplyPayload>,
		step: WorkflowStep,
	) {
		return await runOrgTransferApply({
			env: this.env,
			instanceId: event.instanceId,
			payload: event.payload,
			step,
		})
	}
}

export const OrgTransferApplyWorkflow = Sentry.instrumentWorkflowWithSentry(
	(env: Env) => buildSentryOptions(env),
	OrgTransferApplyWorkflowBase,
)
