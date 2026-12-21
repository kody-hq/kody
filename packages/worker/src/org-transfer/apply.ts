import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { jobClaimBlocksOwnerTransfer } from '@kody-internal/shared/jobs/repo.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { requirePackageIdFromJobId } from '#worker/jobs/package-job-id.ts'
import type { TransferReleaseReview } from '#worker/package-transfer/release-plan.ts'
import type { PackageTransferTimings } from '#worker/package-transfer/timings.ts'
import type { prepareTransferReleaseCutover } from '#worker/package-transfer/release-cutover.ts'
import { StagedTransferCredentialNeedsUnavailable } from '#worker/package-transfer/staged-credential-needs.ts'
import type {
	McpHubServerImportResult,
	McpHubServerTransfer,
} from '#worker/mcp-client/hub-transfer.ts'
import { buildOrgTransferBackup, orgTransferBackupKey } from './backup.ts'
import { logOrgTransferPhase } from './diagnostics.ts'
import { OrgTransferStagingError } from './staging-error.ts'
import { buildOrgTransferStatements, pendingOAuthSourcesSql } from './batch.ts'
import {
	orgTransferCleanupWarning,
	runningTransferJobFinding,
	type OrgTransferFinding,
} from './findings.ts'
import {
	type EnablementTransferMode,
	type OrgTransferLogoCopy,
	type OrgTransferPlan,
	planOrgTransfer,
} from './plan.ts'
import type { OrgTransferSealedColumns } from './reencrypt.ts'
import type { OrgTransferSnapshot, OrgTransferOrg } from './snapshot.ts'
import { stageOrgTransferLogos } from './stage-logos.ts'
import type { OrgTransferStorageApply } from './stage-storage.ts'
import {
	readOrgTransferJobFence,
	startDirectOrgTransfer,
} from './staging-journal.ts'
import type {
	OrgTransferMcpConnection,
	OrgTransferPostCommitResult,
} from './post-commit-result.ts'
import type { StorageCopyResult } from './storage-copy.ts'
import {
	fingerprintOrgTransferSummary,
	type OrgTransferSummary,
	summarizeOrgTransferPlan,
} from './report.ts'

export type OrgTransferMode = 'dry-run' | 'apply'

export type OrgTransferAuditEvent = {
	orgId: string
	action: string
	details: Record<string, unknown>
	credentialId?: string
	packageId?: string
}

/**
 * Everything outside APP_DB the transfer touches. Production wires these to
 * Durable Objects, R2, and the jobs worker; tests replace them to drive
 * failures at each step.
 */
export type OrgTransferEffects = {
	prepareReleaseCutover?(input: {
		from: OwnerId
		to: OwnerId
		actorUserId: string
		now: string
		review: TransferReleaseReview
		transferId: string
		stagedArtifacts?: true
	}): ReturnType<typeof prepareTransferReleaseCutover>
	reviewReleases?(input: {
		plan: OrgTransferPlan
		snapshot: OrgTransferSnapshot
		actorUserId: string
		expectedFingerprint?: string
		canStage: boolean
		details: Record<string, unknown>
	}): Promise<TransferReleaseReview>
	withWriteLease<T>(ownerId: OwnerId, write: () => Promise<T>): Promise<T>
	loadSnapshot(input: {
		from: OrgTransferOrg
		to: OrgTransferOrg
	}): Promise<OrgTransferSnapshot>
	reseal(plan: OrgTransferPlan): Promise<OrgTransferSealedColumns>
	writeBackup(input: {
		key: string
		backup: ReturnType<typeof buildOrgTransferBackup>
	}): Promise<void>
	copyLogo(copy: OrgTransferLogoCopy): Promise<void>
	deleteLogo(key: string): Promise<void>
	isStorageEmpty(input: {
		userId: OwnerId
		storageId: string
	}): Promise<boolean>
	/** Hold both buckets for this attempt through cutover and verify every page. */
	copyStorage(input: {
		fromUserId: OwnerId
		toUserId: OwnerId
		storageId: string
		transferId: string
		expiresAt: number
	}): Promise<StorageCopyResult>
	exportMcpServer(input: {
		userId: OwnerId
		serverId: string
	}): Promise<McpHubServerTransfer | null>
	importMcpServer(input: {
		userId: OwnerId
		transferId: string
		stageId: string
		transfer: McpHubServerTransfer
	}): Promise<McpHubServerImportResult>
	discardMcpServerImport(input: {
		userId: OwnerId
		serverId: string
		stageId: string
	}): Promise<void>
	jobCallerContextJson(input: {
		userId: OwnerId
		packageId: string
	}): Promise<string>
	transferJobs(input: {
		fromUserId: OwnerId
		toUserId: OwnerId
		jobs: Array<{
			jobId: string
			expectedCallerContextJson: string
			callerContextJson: string
		}>
		transferId: string
		updatedAt: string
	}): Promise<{ transferred: number }>
	cleanupTransfer(input: {
		transferId: string
		storageCount: number
		abort?: true
	}): Promise<void>
	/**
	 * Plans the wipe of members' personal connections pinned to the org's
	 * moving OAuth apps: their grants are to this org, and the apps leave it
	 * (ADR 0068 amendment 2026-10-29). The deletes commit in the transfer
	 * batch; upstream revoke and audit run after commit.
	 */
	planPinnedMemberWipes(input: {
		orgId: OwnerId
		appSlugs: Array<string>
	}): Promise<{
		statements: Array<D1PreparedStatement>
		afterCommit(): Promise<unknown>
	}>
	/** Org audit outbox rows for the batch, and delivery after commit. */
	planAudit(events: Array<OrgTransferAuditEvent>): {
		statements: Array<D1PreparedStatement>
		deliver(): Promise<void>
	}
	/** Best-effort cleanup and reindex after commit; returns warnings. */
	afterCommit(input: {
		plan: OrgTransferPlan
		cleanupOrphans: boolean
		scoped: boolean
	}): Promise<OrgTransferPostCommitResult>
}

/**
 * Narrows a transfer to part of the source org (adminPackageTransfer). The
 * planner, backup, storage copy, job hand-off, batch, and post-commit stay
 * shared; the scope picks rows, adds findings, and adds batch statements.
 */
export type OrgTransferScope = {
	/**
	 * Reads only the rows the scope can move or clash with, instead of
	 * `effects.loadSnapshot`'s whole source and target orgs. Dry run and apply
	 * both plan from it, so the fingerprint covers the same rows.
	 */
	loadSnapshot?(input: {
		from: OrgTransferOrg
		to: OrgTransferOrg
		actorUserId: string
	}): Promise<OrgTransferSnapshot>
	narrow(snapshot: OrgTransferSnapshot): OrgTransferSnapshot
	enablementMode?: EnablementTransferMode
	/** Extra findings plus details folded into the fingerprinted summary. */
	review(input: {
		plan: OrgTransferPlan
		snapshot: OrgTransferSnapshot
	}): Promise<{
		clashes: Array<OrgTransferFinding>
		blockers: Array<OrgTransferFinding>
		warnings: Array<OrgTransferFinding>
		details: Record<string, unknown>
	}>
	/** Rows the narrowed plan orphans are the moved packages' own; delete them. */
	cleanupOrphans: boolean
	/** Keep `saved_packages.is_internet_visible` instead of clearing it. */
	keepInternetVisibility: boolean
	statements(input: {
		db: D1Database
		plan: OrgTransferPlan
		details: Record<string, unknown>
		backupKey: string | null
		actorUserId: string
		fingerprint: string
		now: string
	}): Array<D1PreparedStatement>
	auditActions: { out: string; in: string }
	fenceIntegrationRefresh?: boolean
	/**
	 * Apply-only checks outside the fingerprint (budget-bound scans). Any
	 * finding refuses the apply under the write lease.
	 */
	gate?(input: {
		plan: OrgTransferPlan
		details: Record<string, unknown>
	}): Promise<Array<OrgTransferFinding>>
	beforeCommit?(): Promise<OrgTransferFinding | null>
}

type OrgTransferOutcome = 'planned' | 'refused' | 'failed' | 'applied'

/** Apply's pre-commit steps, in order. */
export const orgTransferSteps = [
	'reseal',
	'backup',
	'logo_copy',
	'storage_copy',
	'mcp_import',
	'jobs_transfer',
	'commit',
] as const

type OrgTransferStep = (typeof orgTransferSteps)[number]

/**
 * A failure before the batch committed: nothing moved. `failed_undo` lists
 * side copies that could not be undone (the source still holds its data;
 * the target may hold stray copies). `backup_key` is null when the failure
 * came before the backup step; when the backup step itself failed, the
 * object may or may not exist.
 */
type OrgTransferFailure = {
	committed: false
	failed_step: OrgTransferStep
	failed_undo?: Array<string>
	backup_key: string | null
	message: string
	code?: string
	recovery?: string
}

export type OrgTransferResult = {
	mode: OrgTransferMode
	outcome: OrgTransferOutcome
	applied: boolean
	summary: OrgTransferSummary
	/** Hash of `summary`; pass it back as `expectedFingerprint` to apply. */
	fingerprint: string
	/** Why apply refuses (or, on dry-run, would refuse) this plan. */
	refusals: Array<OrgTransferFinding>
	failure: OrgTransferFailure | null
	stagingFailure?: {
		failed_step: string
		code: string
		message: string
		recovery: string
	}
	backupKey: string | null
	storage: Array<StorageCopyResult>
	leftovers: Record<string, number>
	postCommitWarnings: Array<OrgTransferFinding>
	mcpConnections: Array<OrgTransferMcpConnection>
}

class OrgTransferRefusedError extends Error {
	override readonly name = 'OrgTransferRefusedError'
}

type Compensation = { label: string; run: () => Promise<void> }

export async function resolveOrg(db: D1Database, orgId: string, role: string) {
	const row = await db
		.prepare(
			`SELECT id, slug, suspended_at FROM orgs
			 WHERE id = ? AND deleted_at IS NULL AND deleting_at IS NULL`,
		)
		.bind(orgId)
		.first<{ id: string; slug: string; suspended_at: string | null }>()
	if (!row) {
		throw new OrgTransferRefusedError(`The ${role} org ${orgId} is not live.`)
	}
	if (row.suspended_at) {
		throw new OrgTransferRefusedError(
			`The ${role} org @${row.slug} is suspended.`,
		)
	}
	return { id: row.id as OwnerId, slug: row.slug }
}

/** Target StorageRunners that already hold data become clashes. */
async function addStorageClashes(
	effects: OrgTransferEffects,
	plan: OrgTransferPlan,
) {
	for (const { storageId } of plan.storageCopies) {
		if (!(await effects.isStorageEmpty({ userId: plan.to.id, storageId }))) {
			plan.clashes.push({
				code: 'target_storage_not_empty',
				message: `storage: ${storageId} already holds data in @${plan.to.slug}`,
				table: 'user_storage_buckets',
				subject: storageId,
			})
		}
	}
}

async function planWithFingerprint(input: {
	db: D1Database
	effects: OrgTransferEffects
	from: OrgTransferOrg
	to: OrgTransferOrg
	actorUserId: string
	skipOrphans: boolean
	expectedFingerprint: string | undefined
	mode: OrgTransferMode
	scope?: OrgTransferScope
	planningSignal?: AbortSignal
	finishGraph?: () => void
	deferStorageCheck?: boolean
}) {
	const { from, to, actorUserId } = input
	const snapshot = await (input.scope?.loadSnapshot
		? input.scope.loadSnapshot({ from, to, actorUserId })
		: input.effects.loadSnapshot({ from, to }))
	input.planningSignal?.throwIfAborted()
	const plan = planOrgTransfer(
		input.scope ? input.scope.narrow(snapshot) : snapshot,
		input.scope?.enablementMode,
	)
	if (!input.deferStorageCheck) await addStorageClashes(input.effects, plan)
	if (plan.moves.user_integrations.length > 0) {
		const { results } = await input.db
			.prepare(pendingOAuthSourcesSql)
			.bind(
				from.id,
				JSON.stringify(plan.moves.user_integrations.map((row) => row['id'])),
			)
			.all<{ pending_source_id: string }>()
		const pendingSourceIds = new Set(
			results.map((row) => row.pending_source_id),
		)
		for (const row of plan.moves.user_integrations) {
			if (!pendingSourceIds.has(String(row['id']))) continue
			const name = String(row['name'])
			plan.blockers.push({
				code: 'credential_not_movable',
				message: `Credential ${name} cannot move while a pending OAuth copy refers to it. Finalize or delete the pending copy before transferring.`,
				table: 'user_integrations',
				subject: name,
			})
		}
	}
	input.planningSignal?.throwIfAborted()
	let details: Record<string, unknown> = {}
	if (input.scope) {
		const reviewed = await input.scope.review({ plan, snapshot })
		input.planningSignal?.throwIfAborted()
		plan.clashes.push(...reviewed.clashes)
		plan.blockers.push(...reviewed.blockers)
		plan.warnings.push(...reviewed.warnings)
		details = reviewed.details
	}
	const packageIds = plan.moves.saved_packages.map((row) => String(row['id']))
	const appHostnames = packageIds.length
		? await input.db
				.prepare(`SELECT COUNT(*) AS count FROM package_app_custom_hostnames
					WHERE binding_kind = 'app' AND package_id IN (SELECT value FROM json_each(?))`)
				.bind(JSON.stringify(packageIds))
				.first<{ count: number }>()
		: null
	const summary = summarizeOrgTransferPlan(plan, appHostnames?.count ?? 0)
	if (input.scope) summary.scope = details
	input.finishGraph?.()
	const review =
		plan.moves.saved_packages.length > 0
			? await input.effects.reviewReleases?.({
					plan,
					snapshot,
					actorUserId: input.actorUserId,
					expectedFingerprint: input.expectedFingerprint,
					canStage:
						input.mode === 'dry-run' && input.expectedFingerprint === undefined,
					details,
				})
			: undefined
	input.planningSignal?.throwIfAborted()
	if (review) {
		summary.package_releases = review.reports
		const carriedApprovalIds = new Set(
			review.reviewed.flatMap((pkg) =>
				pkg.approvals.carried.map((approval) => String(approval['id'])),
			),
		)
		for (const orphan of summary.orphans) {
			if (
				orphan.table === 'package_capability_approvals' &&
				carriedApprovalIds.has(orphan.key)
			) {
				orphan.reason =
					'Source approval is replaced by a carried approval in the target organization.'
			}
		}
		const staged = new Set(
			review.reviewed.flatMap((pkg) =>
				'stage' in pkg.release ? [pkg.id] : [],
			),
		)
		const carried = new Set(
			review.reviewed
				.filter((pkg) => pkg.approvals.keepInternetVisible)
				.map((pkg) => pkg.id),
		)
		const packageIdByName = new Map(
			plan.moves.saved_packages.map((row) => [
				String(row['name']),
				String(row['id']),
			]),
		)
		summary.warnings = summary.warnings.filter((warning) => {
			const id = warning.subject
				? packageIdByName.get(warning.subject)
				: undefined
			return (
				id === undefined ||
				!(
					(warning.code === 'package_manifest_scope_stale' && staged.has(id)) ||
					(warning.code === 'internet_visibility_cleared' && carried.has(id))
				)
			)
		})
	}
	const fingerprint = await fingerprintOrgTransferSummary(summary)
	input.planningSignal?.throwIfAborted()
	const refusals: Array<OrgTransferFinding> = [
		...plan.clashes,
		...plan.blockers,
	]
	for (const pkg of review?.reviewed ?? []) {
		if ('failure' in pkg.release && pkg.release.message) {
			refusals.push({
				code:
					pkg.release.failure === 'pinned_dependency_stays_in_source' ||
					pkg.release.failure === 'transfer_dependency_cycle'
						? pkg.release.failure
						: 'plan_drifted',
				message: pkg.release.message,
			})
		}
	}
	if (
		review &&
		!(input.mode === 'dry-run' && input.expectedFingerprint === undefined) &&
		!review.hasReviewedPlan
	) {
		refusals.push({
			code: 'plan_drifted',
			message:
				'The staged transfer plan is missing or expired. Run a fresh dry run.',
		})
	}
	if (
		plan.orphans.length > 0 &&
		!input.skipOrphans &&
		!input.scope?.cleanupOrphans
	) {
		refusals.push({
			code: 'orphans_present',
			message: `${plan.orphans.length} orphaned row(s) found; pass skipOrphans to leave them out and clean them up.`,
		})
	}
	if (
		input.expectedFingerprint !== undefined &&
		input.expectedFingerprint !== fingerprint
	) {
		refusals.push({
			code: 'plan_drifted',
			message: `The plan changed since expectedFingerprint ${input.expectedFingerprint} (now ${fingerprint}). Run a fresh dry run and review it.`,
		})
	}
	if (
		review &&
		input.mode === 'dry-run' &&
		input.expectedFingerprint === undefined &&
		refusals.length === 0
	) {
		await review.remember(fingerprint)
	}
	return { plan, summary, fingerprint, refusals, details, review }
}

function notApplied(input: {
	mode: OrgTransferMode
	outcome: OrgTransferOutcome
	summary: OrgTransferSummary
	fingerprint: string
	refusals: Array<OrgTransferFinding>
	failure?: OrgTransferFailure
	backupKey?: string | null
}): OrgTransferResult {
	return {
		mode: input.mode,
		outcome: input.outcome,
		applied: false,
		summary: input.summary,
		fingerprint: input.fingerprint,
		refusals: input.refusals,
		failure: input.failure ?? null,
		backupKey: input.backupKey ?? input.failure?.backup_key ?? null,
		storage: [],
		leftovers: {},
		postCommitWarnings: [],
		mcpConnections: [],
	}
}

async function runCompensations(compensations: Array<Compensation>) {
	const failures: Array<string> = []
	for (const compensation of compensations.toReversed()) {
		try {
			await compensation.run()
		} catch {
			failures.push(compensation.label)
		}
	}
	return failures
}

/**
 * Move every live resource of one org to another: dry-run reports the plan;
 * apply holds both orgs' write leases, backs up every touched row, copies
 * side storage, then re-points APP_DB in one batch. Any failure before the
 * batch commits undoes the side copies, so the source org stays whole, and
 * returns outcome `failed` instead of throwing.
 */
export async function runOrgResourceTransfer(input: {
	db: D1Database
	effects: OrgTransferEffects
	actorUserId: string
	fromOrgId: string
	toOrgId: string
	mode: OrgTransferMode
	skipOrphans: boolean
	/** Apply refuses unless the plan still hashes to this. */
	expectedFingerprint?: string
	now?: () => Date
	scope?: OrgTransferScope
	transferId?: string
	applyGate?: () => Promise<Array<OrgTransferFinding>>
	beforeCommit?: () => Promise<OrgTransferFinding | null>
	storageApply?: OrgTransferStorageApply
	addCutoverStatements?: (now: string) => Array<D1PreparedStatement>
	planningSignal?: AbortSignal
	timings?: PackageTransferTimings
	/** Workflow preflight only; apply rechecks every target under the leases. */
	deferStorageCheck?: boolean
}): Promise<OrgTransferResult> {
	const { db, effects } = input
	const now = input.now ?? (() => new Date())
	if (input.fromOrgId === input.toOrgId) {
		throw new OrgTransferRefusedError('Source and target org are the same.')
	}
	const finishGraph = input.timings?.start('graph')
	const from = await resolveOrg(db, input.fromOrgId, 'source')
	input.planningSignal?.throwIfAborted()
	const to = await resolveOrg(db, input.toOrgId, 'target')
	input.planningSignal?.throwIfAborted()

	if (input.mode === 'dry-run') {
		const planned = await planWithFingerprint({
			db,
			effects,
			from,
			to,
			actorUserId: input.actorUserId,
			skipOrphans: input.skipOrphans,
			expectedFingerprint: input.expectedFingerprint,
			mode: 'dry-run',
			scope: input.scope,
			planningSignal: input.planningSignal,
			finishGraph,
			deferStorageCheck:
				input.deferStorageCheck && input.expectedFingerprint !== undefined,
		})
		return notApplied({
			mode: 'dry-run',
			outcome: planned.refusals.some(
				(refusal) =>
					refusal.code === 'pinned_dependency_stays_in_source' ||
					refusal.code === 'dependency_rewrite_invalid' ||
					refusal.code === 'dependency_rewrite_target_unavailable',
			)
				? 'refused'
				: 'planned',
			...planned,
		})
	}

	// A fixed lock order keeps two opposite transfers from deadlocking.
	const [first, second] = [from.id, to.id].toSorted()
	return await effects.withWriteLease(first!, () =>
		effects.withWriteLease(second!, () =>
			applyUnderLease({
				...input,
				expectedFingerprint: input.expectedFingerprint,
				from,
				to,
				now,
			}),
		),
	)
}

async function applyUnderLease(input: {
	db: D1Database
	effects: OrgTransferEffects
	from: OrgTransferOrg
	to: OrgTransferOrg
	actorUserId: string
	skipOrphans: boolean
	expectedFingerprint: string | undefined
	now: () => Date
	scope?: OrgTransferScope
	transferId?: string
	applyGate?: () => Promise<Array<OrgTransferFinding>>
	beforeCommit?: () => Promise<OrgTransferFinding | null>
	storageApply?: OrgTransferStorageApply
	addCutoverStatements?: (now: string) => Array<D1PreparedStatement>
}): Promise<OrgTransferResult> {
	const { db, effects, from, to, scope } = input
	const stagedStorage =
		input.storageApply?.phase === 'commit' ? input.storageApply : undefined
	const planStarted = Date.now()
	logOrgTransferPhase('under-lease plan start')
	const cleanupOrphans = input.skipOrphans || scope?.cleanupOrphans === true
	const jobFence = await readOrgTransferJobFence(
		db,
		from.id,
		to.id,
		stagedStorage && input.transferId
			? {
					transferId: input.transferId,
					fingerprint: stagedStorage.manifest.fingerprint,
				}
			: undefined,
	)
	const {
		plan,
		summary,
		fingerprint,
		refusals,
		details: scopeDetails,
		review,
	} = await planWithFingerprint({
		db,
		effects,
		from,
		to,
		actorUserId: input.actorUserId,
		skipOrphans: input.skipOrphans,
		expectedFingerprint: input.expectedFingerprint,
		mode: 'apply',
		scope,
		deferStorageCheck: input.storageApply !== undefined,
	})
	logOrgTransferPhase('under-lease plan complete', {
		durationMs: Date.now() - planStarted,
		packages: plan.moves.saved_packages.length,
		jobs: plan.jobs.length,
		storageCopies: plan.storageCopies.length,
		bundleArtifacts: plan.moves.published_bundle_artifacts.length,
	})
	const nowIso = input.now().toISOString()
	const runningJob = plan.jobs.find((job) =>
		jobClaimBlocksOwnerTransfer(job, nowIso),
	)
	if (jobFence.pending)
		refusals.push({
			code: 'job_running',
			table: 'jobs',
			message:
				'A previous job transfer is still being resolved. Retry after it finishes.',
		})
	else if (runningJob) refusals.push(runningTransferJobFinding(runningJob.id))
	if (refusals.length === 0 && scope?.gate) {
		const started = Date.now()
		logOrgTransferPhase('under-lease scope gate start')
		refusals.push(...(await scope.gate({ plan, details: scopeDetails })))
		logOrgTransferPhase('under-lease scope gate complete', {
			durationMs: Date.now() - started,
			refusals: refusals.length,
		})
	}
	if (refusals.length === 0 && input.applyGate) {
		logOrgTransferPhase('under-lease apply gate start')
		refusals.push(...(await input.applyGate()))
	}
	logOrgTransferPhase('under-lease gates complete', {
		refusals: refusals.length,
	})
	const storageIds = [
		...new Set(plan.storageCopies.map(({ storageId }) => storageId)),
	].sort()
	const storageManifest = { from: from.id, to: to.id, fingerprint, storageIds }
	if (
		stagedStorage &&
		JSON.stringify(storageManifest) !== JSON.stringify(stagedStorage.manifest)
	)
		refusals.push({
			code: 'plan_drifted',
			message: 'The staged storage plan no longer matches the transfer.',
		})
	if (refusals.length === 0 && input.storageApply?.phase === 'stage') {
		await input.storageApply.start(storageManifest, review)
		return notApplied({
			mode: 'apply',
			outcome: 'planned',
			summary,
			fingerprint,
			refusals,
		})
	}
	let cutover:
		| Awaited<ReturnType<typeof prepareTransferReleaseCutover>>
		| undefined
	let stagingFailure: OrgTransferResult['stagingFailure']
	if (
		refusals.length === 0 &&
		review?.reviewed.some((pkg) => 'stage' in pkg.release)
	) {
		try {
			const started = Date.now()
			logOrgTransferPhase('staged cutover start')
			if (!effects.prepareReleaseCutover)
				throw new Error('Staged release cutover is unavailable.')
			cutover = await effects.prepareReleaseCutover({
				from: from.id,
				to: to.id,
				actorUserId: input.actorUserId,
				now: input.now().toISOString(),
				review,
				transferId: input.transferId ?? fingerprint,
				stagedArtifacts: stagedStorage?.stagedArtifacts,
			})
			logOrgTransferPhase('staged cutover prepared', {
				durationMs: Date.now() - started,
				statements: cutover.statements.length,
			})
		} catch (error) {
			reportHandledError('verify-staged-transfer-release', error)
			const cause =
				error instanceof StagedTransferCredentialNeedsUnavailable
					? new OrgTransferStagingError('staged_credential_needs_unavailable')
					: error
			if (stagedStorage) {
				stagingFailure = {
					failed_step: 'verify_staged_release',
					...(cause instanceof OrgTransferStagingError
						? {
								code: cause.code,
								message: cause.message,
								recovery: cause.recovery,
							}
						: {
								code: 'staging_checkpoint_failed',
								message: 'The staged release could not be verified.',
								recovery:
									'Check workflow logs for this step before retrying with a fresh dry run.',
							}),
				}
			}
			refusals.push({
				code: 'plan_drifted',
				message: stagingFailure
					? `${stagingFailure.message} Nothing moved. ${stagingFailure.recovery}`
					: error instanceof StagedTransferCredentialNeedsUnavailable
						? error.message
						: 'The staged release expired or no longer matches the reviewed plan. Run a fresh dry run.',
			})
		}
	}
	if (refusals.length > 0) {
		return {
			...notApplied({
				mode: 'apply',
				outcome: 'refused',
				summary,
				fingerprint,
				refusals,
			}),
			...(stagingFailure ? { stagingFailure } : {}),
		}
	}

	let step: OrgTransferStep = 'reseal'
	let backupKey: string | null = null
	const compensations: Array<Compensation> = []
	const storage: Array<StorageCopyResult> = []
	let directTransferId: string | undefined
	let commitOutcomeUnknown = false
	try {
		const resealStarted = Date.now()
		logOrgTransferPhase('reseal start')
		const sealed = await effects.reseal(plan)
		logOrgTransferPhase('reseal complete', {
			durationMs: Date.now() - resealStarted,
		})

		step = 'backup'
		const backupStarted = Date.now()
		logOrgTransferPhase('backup start')
		const startedAt = input.now()
		const key = orgTransferBackupKey({
			fromOrgId: from.id,
			toOrgId: to.id,
			now: startedAt,
		})
		backupKey = key
		await effects.writeBackup({
			key,
			backup: buildOrgTransferBackup({
				plan,
				actorUserId: input.actorUserId,
				createdAt: startedAt.toISOString(),
			}),
		})
		logOrgTransferPhase('backup complete', {
			durationMs: Date.now() - backupStarted,
		})
		const journal =
			stagedStorage ?? (await startDirectOrgTransfer(db, storageManifest))
		if (!('verify' in journal)) {
			const { transferId } = journal
			directTransferId = transferId
			// Register cleanup before the first upload or storage hold.
			compensations.push({
				label: 'transfer staging',
				run: () =>
					effects.cleanupTransfer({
						transferId,
						storageCount: storageIds.length,
						abort: true,
					}),
			})
		}
		step = 'logo_copy'
		const commitLogos = await stageOrgTransferLogos(
			db,
			directTransferId ?? input.transferId,
			plan.logoCopies,
			async (copy) => {
				// Compensations run in reverse. Release storage and jobs first.
				compensations.unshift({
					label: `logo ${copy.toKey}`,
					run: () => effects.deleteLogo(copy.toKey),
				})
				await effects.copyLogo(copy)
			},
		)
		step = 'storage_copy'
		const storageStarted = Date.now()
		logOrgTransferPhase('storage copy start', {
			storageCopies: plan.storageCopies.length,
		})
		if ('verify' in journal) {
			storage.push(...(await journal.verify()))
		} else {
			const { transferId, expiresAt } = journal
			for (const copy of plan.storageCopies) {
				const copyStarted = Date.now()
				logOrgTransferPhase('storage bucket copy start', {
					index: storage.length + 1,
				})
				const result = await effects.copyStorage({
					fromUserId: from.id,
					toUserId: to.id,
					storageId: copy.storageId,
					transferId,
					expiresAt,
				})
				storage.push(result)
				logOrgTransferPhase('storage bucket copy complete', {
					index: storage.length,
					durationMs: Date.now() - copyStarted,
					kvEntries: result.kvEntries,
					sqlRows: Object.values(result.sqlRows).reduce((a, b) => a + b, 0),
				})
			}
			await journal.markVerified()
		}
		logOrgTransferPhase('storage copy complete', {
			durationMs: Date.now() - storageStarted,
			storageCopies: storage.length,
		})
		step = 'mcp_import'
		for (const row of plan.moves.mcp_server_settings) {
			const transferId = directTransferId ?? input.transferId
			if (!transferId) throw new Error('Missing MCP transfer journal.')
			const serverId = String(row['id'])
			const transfer = await effects.exportMcpServer({
				userId: from.id,
				serverId,
			})
			if (!transfer) {
				throw new Error(
					`MCP server ${String(row['name'])} has no connection in @${from.slug}'s hub.`,
				)
			}
			// The hub can persist the stage and lose the reply. Scope rollback
			// to this RPC attempt, even across retries of the same workflow.
			const stageId = crypto.randomUUID()
			compensations.push({
				label: `MCP server ${String(row['name'])}`,
				run: () =>
					effects.discardMcpServerImport({ userId: to.id, serverId, stageId }),
			})
			const imported = await effects.importMcpServer({
				userId: to.id,
				transferId,
				stageId,
				transfer,
			})
			if (!imported.ok) {
				// A definite refusal did not write a stage.
				compensations.pop()
				throw new Error(
					`MCP server ${String(row['name'])} could not move: ${imported.reason}.`,
				)
			}
		}
		step = 'jobs_transfer'
		let movingJobs: { transferId: string; fingerprint: string } | undefined
		if (plan.jobs.length > 0) {
			const jobs = await Promise.all(
				plan.jobs.map(async (job) => ({
					jobId: job.id,
					expectedCallerContextJson: job.callerContextJson,
					callerContextJson: await effects.jobCallerContextJson({
						userId: to.id,
						packageId: requirePackageIdFromJobId(job.id),
					}),
				})),
			)
			const undo = jobs.map((job) => ({
				jobId: job.jobId,
				previousContext: job.expectedCallerContextJson,
			}))
			const transferId = await journal.recordJobUndo?.(undo)
			if (!transferId) throw new Error('Missing staged job rollback journal.')
			movingJobs = {
				transferId,
				fingerprint: stagedStorage?.manifest.fingerprint ?? fingerprint,
			}
			await effects.transferJobs({
				fromUserId: from.id,
				toUserId: to.id,
				jobs,
				transferId,
				updatedAt: input.now().toISOString(),
			})
		}

		step = 'commit'
		const batchBuildStarted = Date.now()
		logOrgTransferPhase('commit batch build start')
		const pinnedWipes = await effects.planPinnedMemberWipes({
			orgId: from.id,
			appSlugs: plan.moves.user_oauth_apps.map((row) => String(row['slug'])),
		})
		const details = {
			from_org_id: from.id,
			from_slug: from.slug,
			to_org_id: to.id,
			to_slug: to.slug,
			backup_key: backupKey,
			counts: summary.counts,
			orphans_cleaned: plan.orphans.length,
		}
		const auditActions = scope?.auditActions ?? {
			out: 'org.resources_transferred_out',
			in: 'org.resources_transferred_in',
		}
		const auditDetails = scope ? { ...details, ...scopeDetails } : details
		const audit = effects.planAudit([
			{ orgId: from.id, action: auditActions.out, details: auditDetails },
			{ orgId: to.id, action: auditActions.in, details: auditDetails },
			...(cutover?.audit ?? []),
			...(scope?.fenceIntegrationRefresh
				? plan.moves.user_integrations.flatMap((row) => {
						const credentialId = String(row['id'])
						const connection = { from_org_id: from.id, to_org_id: to.id }
						return [
							{
								orgId: from.id,
								action: 'credential.transferred_out',
								credentialId,
								details: connection,
							},
							{
								orgId: to.id,
								action: 'credential.transferred_in',
								credentialId,
								details: connection,
							},
						]
					})
				: []),
		])
		const statements = buildOrgTransferStatements({
			db,
			plan,
			sealed,
			cleanupOrphans,
			now: input.now().toISOString(),
			keepInternetVisibility: scope?.keepInternetVisibility === true,
			fenceIntegrationRefresh: scope?.fenceIntegrationRefresh === true,
			auditStatements: audit.statements,
			pinnedWipeStatements: pinnedWipes.statements,
			releaseStatements: [
				...(cutover?.statements ?? []),
				...(input.addCutoverStatements?.(input.now().toISOString()) ?? []),
			],
			scopeStatements:
				!scope && input.transferId
					? [
							db
								.prepare(`INSERT INTO package_transfers (
						id, from_org_id, to_org_id, actor_user_id, package_ids_json, redirects_json,
						fingerprint, backup_key, created_at
					) VALUES (?, ?, ?, ?, ?, '[]', ?, ?, ?)`)
								.bind(
									input.transferId,
									from.id,
									to.id,
									input.actorUserId,
									JSON.stringify(summary.packages.map(({ id }) => id)),
									fingerprint,
									backupKey,
									input.now().toISOString(),
								),
						]
					: scope?.statements({
							db,
							plan,
							details: scopeDetails,
							backupKey,
							actorUserId: input.actorUserId,
							fingerprint,
							now: input.now().toISOString(),
						}),
		})
		const commitRefusal =
			(await scope?.beforeCommit?.()) ?? (await input.beforeCommit?.())
		if (commitRefusal) {
			const failedUndo = await runCompensations(compensations)
			return notApplied({
				mode: 'apply',
				outcome: 'refused',
				summary,
				fingerprint,
				refusals: [commitRefusal],
				backupKey,
				...(failedUndo.length > 0 && {
					failure: {
						committed: false,
						failed_step: step,
						failed_undo: failedUndo,
						backup_key: backupKey,
						message: commitRefusal.message,
					},
				}),
			})
		}
		logOrgTransferPhase('commit batch start', {
			statements: statements.length,
			buildDurationMs: Date.now() - batchBuildStarted,
		})
		const batchStarted = Date.now()
		try {
			// The account write leases prevent deletion but permit other transfers.
			await db.batch([
				jobFence.guard(movingJobs),
				...journal.statements(),
				...commitLogos,
				...statements,
			])
		} catch (error) {
			commitOutcomeUnknown = true
			const committed = await journal.committed()
			commitOutcomeUnknown = false
			if (!committed) throw error
		}
		logOrgTransferPhase('commit batch complete', {
			statements: statements.length,
			durationMs: Date.now() - batchStarted,
		})
		await audit
			.deliver()
			.catch((error: unknown) =>
				reportHandledError('deliver-org-transfer-audit', error),
			)
		await pinnedWipes
			.afterCommit()
			.catch((error: unknown) =>
				reportHandledError('wipe-org-transfer-pinned-connections', error),
			)
	} catch (error) {
		reportHandledError('apply-org-transfer-step', error)
		if (commitOutcomeUnknown) throw error
		const failedUndo = await runCompensations(compensations)
		return notApplied({
			mode: 'apply',
			outcome: 'failed',
			summary,
			fingerprint,
			refusals: [],
			failure: {
				committed: false,
				failed_step: step,
				...(failedUndo.length > 0 ? { failed_undo: failedUndo } : {}),
				backup_key: backupKey,
				...(error instanceof OrgTransferStagingError
					? {
							code: error.code,
							message: error.message,
							recovery: error.recovery,
						}
					: {
							message: error instanceof Error ? error.message : String(error),
						}),
			},
		})
	}

	// The move is durable now: an unexpected failure here must still return
	// the committed result and backup key.
	const warnings: Array<OrgTransferFinding> = []
	if (directTransferId) {
		try {
			await effects.cleanupTransfer({
				transferId: directTransferId,
				storageCount: storageIds.length,
			})
		} catch (error) {
			reportHandledError('cleanup-committed-org-transfer', error)
			warnings.push(orgTransferCleanupWarning)
		}
	}
	const after = await effects
		.afterCommit({
			plan,
			cleanupOrphans,
			scoped: input.scope !== undefined,
		})
		.catch((error: unknown): OrgTransferPostCommitResult => ({
			leftovers: {},
			warnings: [
				{
					code: 'post_commit_step_failed',
					message: `post-commit: ${error instanceof Error ? error.message : String(error)}`,
					subject: 'post-commit',
				},
			],
			mcpConnections: [],
		}))
	return {
		mode: 'apply',
		outcome: 'applied',
		applied: true,
		summary,
		fingerprint,
		refusals: [],
		failure: null,
		backupKey,
		storage,
		leftovers: after.leftovers,
		postCommitWarnings: [...warnings, ...after.warnings],
		mcpConnections: after.mcpConnections,
	}
}
