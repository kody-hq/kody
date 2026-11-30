import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { requirePackageIdFromJobId } from '#worker/jobs/package-job-id.ts'
import type {
	McpHubServerImportResult,
	McpHubServerTransfer,
} from '#worker/mcp-client/hub-transfer.ts'
import { buildOrgTransferBackup, orgTransferBackupKey } from './backup.ts'
import { buildOrgTransferStatements } from './batch.ts'
import type { OrgTransferFinding } from './findings.ts'
import {
	type OrgTransferLogoCopy,
	type OrgTransferPlan,
	planOrgTransfer,
} from './plan.ts'
import type { OrgTransferSealedColumns } from './reencrypt.ts'
import type { OrgTransferSnapshot, OrgTransferOrg } from './snapshot.ts'
import type {
	OrgTransferMcpConnection,
	OrgTransferPostCommitResult,
} from './post-commit-result.ts'
import {
	OrgTransferStorageNotEmptyError,
	type StorageCopyResult,
} from './storage-copy.ts'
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
}

/**
 * Everything outside APP_DB the transfer touches. Production wires these to
 * Durable Objects, R2, and the jobs worker; tests replace them to drive
 * failures at each step.
 */
export type OrgTransferEffects = {
	withWriteLease<T>(
		ownerId: OwnerId,
		write: () => Effect.Effect<T, unknown>,
	): Effect.Effect<T, unknown>
	loadSnapshot(input: {
		from: OrgTransferOrg
		to: OrgTransferOrg
	}): Effect.Effect<OrgTransferSnapshot, unknown>
	reseal(
		plan: OrgTransferPlan,
	): Effect.Effect<OrgTransferSealedColumns, unknown>
	writeBackup(input: {
		key: string
		backup: ReturnType<typeof buildOrgTransferBackup>
	}): Effect.Effect<void, unknown>
	copyLogo(copy: OrgTransferLogoCopy): Effect.Effect<void, unknown>
	deleteLogo(key: string): Effect.Effect<void, unknown>
	isStorageEmpty(input: {
		userId: OwnerId
		storageId: string
	}): Effect.Effect<boolean, unknown>
	/** Throws `OrgTransferStorageNotEmptyError` before writing to a full target. */
	copyStorage(input: {
		fromUserId: OwnerId
		toUserId: OwnerId
		storageId: string
	}): Effect.Effect<StorageCopyResult, unknown>
	clearStorage(input: {
		userId: OwnerId
		storageId: string
	}): Effect.Effect<void, unknown>
	exportMcpServer(input: {
		userId: OwnerId
		serverId: string
	}): Effect.Effect<McpHubServerTransfer | null, unknown>
	importMcpServer(input: {
		userId: OwnerId
		transfer: McpHubServerTransfer
	}): Effect.Effect<McpHubServerImportResult, unknown>
	discardMcpServerImport(input: {
		userId: OwnerId
		serverId: string
	}): Effect.Effect<void, unknown>
	jobCallerContextJson(input: {
		userId: OwnerId
		packageId: string
	}): Effect.Effect<string, unknown>
	transferJobs(input: {
		fromUserId: OwnerId
		toUserId: OwnerId
		jobs: Array<{ jobId: string; callerContextJson: string }>
		updatedAt: string
	}): Effect.Effect<{ transferred: number }, unknown>
	/**
	 * Plans the wipe of members' personal connections pinned to the org's
	 * moving OAuth apps: their grants are to this org, and the apps leave it
	 * (ADR 0068 amendment 2026-10-29). The deletes commit in the transfer
	 * batch; upstream revoke and audit run after commit.
	 */
	planPinnedMemberWipes(input: {
		orgId: OwnerId
		appSlugs: Array<string>
	}): Effect.Effect<
		{
			statements: Array<D1PreparedStatement>
			afterCommit(): Effect.Effect<unknown, unknown>
		},
		unknown
	>
	/** Org audit outbox rows for the batch, and delivery after commit. */
	planAudit(events: Array<OrgTransferAuditEvent>): Effect.Effect<
		{
			statements: Array<D1PreparedStatement>
			deliver(): Effect.Effect<void, unknown>
		},
		unknown
	>
	/** Best-effort cleanup and reindex after commit; returns warnings. */
	afterCommit(input: {
		plan: OrgTransferPlan
		cleanupOrphans: boolean
	}): Effect.Effect<OrgTransferPostCommitResult, unknown>
}

export type OrgTransferOutcome = 'planned' | 'refused' | 'failed' | 'applied'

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

export type OrgTransferStep = (typeof orgTransferSteps)[number]

/**
 * A failure before the batch committed: nothing moved. `failed_undo` lists
 * side copies that could not be undone (the source still holds its data;
 * the target may hold stray copies). `backup_key` is null when the failure
 * came before the backup step; when the backup step itself failed, the
 * object may or may not exist.
 */
export type OrgTransferFailure = {
	committed: false
	failed_step: OrgTransferStep
	failed_undo?: Array<string>
	backup_key: string | null
	message: string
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
	backupKey: string | null
	storage: Array<StorageCopyResult>
	leftovers: Record<string, number>
	postCommitWarnings: Array<OrgTransferFinding>
	mcpConnections: Array<OrgTransferMcpConnection>
}

export class OrgTransferRefusedError extends Error {
	override readonly name = 'OrgTransferRefusedError'
}

type Compensation = { label: string; run: () => Effect.Effect<void, unknown> }

const resolveOrg = Effect.fn('org-transfer/apply.resolveOrg')(function* (
	db: D1Database,
	orgId: string,
	role: string,
) {
	const row = yield* d1('org-transfer/apply.resolveOrg.first', () =>
		db
			.prepare(
				`SELECT id, slug, suspended_at FROM orgs
			 WHERE id = ? AND deleted_at IS NULL AND deleting_at IS NULL`,
			)
			.bind(orgId)
			.first<{ id: string; slug: string; suspended_at: string | null }>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) {
		return yield* Effect.fail(
			new OrgTransferRefusedError(`The ${role} org ${orgId} is not live.`),
		)
	}
	if (row.suspended_at) {
		return yield* Effect.fail(
			new OrgTransferRefusedError(`The ${role} org @${row.slug} is suspended.`),
		)
	}
	return { id: row.id as OwnerId, slug: row.slug }
})

/** Target StorageRunners that already hold data become clashes. */
const addStorageClashes = Effect.fn('org-transfer/apply.addStorageClashes')(
	function* (effects: OrgTransferEffects, plan: OrgTransferPlan) {
		const full = yield* Effect.forEach(
			plan.storageCopies,
			Effect.fnUntraced(function* (copy) {
				return (yield* effects.isStorageEmpty({
					userId: plan.to.id,
					storageId: copy.storageId,
				}))
					? null
					: copy.storageId
			}),
			{ concurrency: 'unbounded' },
		)
		for (const storageId of full) {
			if (storageId) {
				plan.clashes.push({
					code: 'target_storage_not_empty',
					message: `storage: ${storageId} already holds data in @${plan.to.slug}`,
					table: 'user_storage_buckets',
					subject: storageId,
				})
			}
		}
		return plan
	},
)

const planWithFingerprint = Effect.fn('org-transfer/apply.planWithFingerprint')(
	function* (input: {
		effects: OrgTransferEffects
		from: OrgTransferOrg
		to: OrgTransferOrg
		skipOrphans: boolean
		expectedFingerprint: string | undefined
	}) {
		const plan = yield* addStorageClashes(
			input.effects,
			planOrgTransfer(
				yield* input.effects.loadSnapshot({ from: input.from, to: input.to }),
			),
		)
		const summary = summarizeOrgTransferPlan(plan)
		const fingerprint = yield* fingerprintOrgTransferSummary(summary)
		const refusals: Array<OrgTransferFinding> = [
			...plan.clashes,
			...plan.blockers,
		]
		if (plan.orphans.length > 0 && !input.skipOrphans) {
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
				message: `The plan changed since expectedFingerprint ${input.expectedFingerprint} (now ${fingerprint}); dry-run again and review it.`,
			})
		}
		return { plan, summary, fingerprint, refusals }
	},
)

function notApplied(input: {
	mode: OrgTransferMode
	outcome: OrgTransferOutcome
	summary: OrgTransferSummary
	fingerprint: string
	refusals: Array<OrgTransferFinding>
	failure?: OrgTransferFailure
}): OrgTransferResult {
	return {
		mode: input.mode,
		outcome: input.outcome,
		applied: false,
		summary: input.summary,
		fingerprint: input.fingerprint,
		refusals: input.refusals,
		failure: input.failure ?? null,
		backupKey: input.failure?.backup_key ?? null,
		storage: [],
		leftovers: {},
		postCommitWarnings: [],
		mcpConnections: [],
	}
}

const runCompensations = Effect.fn('org-transfer/apply.runCompensations')(
	function* (compensations: Array<Compensation>) {
		const failures: Array<string> = []
		for (const compensation of compensations.toReversed()) {
			yield* Effect.gen(function* () {
				yield* compensation.run()
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.sync(function () {
						void cause

						failures.push(compensation.label)
					}),
				),
			)
		}
		return failures
	},
)

/**
 * Move every live resource of one org to another: dry-run reports the plan;
 * apply holds both orgs' write leases, backs up every touched row, copies
 * side storage, then re-points APP_DB in one batch. Any failure before the
 * batch commits undoes the side copies, so the source org stays whole, and
 * returns outcome `failed` instead of throwing.
 */
export const runOrgResourceTransfer = Effect.fn(
	'org-transfer/apply.runOrgResourceTransfer',
)(function* (input: {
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
}): Effect.fn.Return<OrgTransferResult, unknown> {
	const { db, effects } = input
	const now = input.now
		? () => Effect.sync(input.now!)
		: () => Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms))
	if (input.fromOrgId === input.toOrgId) {
		return yield* Effect.fail(
			new OrgTransferRefusedError('Source and target org are the same.'),
		)
	}
	const from = yield* resolveOrg(db, input.fromOrgId, 'source')
	const to = yield* resolveOrg(db, input.toOrgId, 'target')

	if (input.mode === 'dry-run') {
		const planned = yield* planWithFingerprint({
			effects,
			from,
			to,
			skipOrphans: input.skipOrphans,
			expectedFingerprint: input.expectedFingerprint,
		})
		return notApplied({ mode: 'dry-run', outcome: 'planned', ...planned })
	}

	// A fixed lock order keeps two opposite transfers from deadlocking.
	const [first, second] = [from.id, to.id].toSorted()
	return yield* effects.withWriteLease(first!, () =>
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
})

const applyUnderLease = Effect.fn('org-transfer/apply.applyUnderLease')(
	function* (input: {
		db: D1Database
		effects: OrgTransferEffects
		from: OrgTransferOrg
		to: OrgTransferOrg
		actorUserId: string
		skipOrphans: boolean
		expectedFingerprint: string | undefined
		now: () => Effect.Effect<Date>
	}): Effect.fn.Return<OrgTransferResult, unknown> {
		const { db, effects, from, to } = input
		const { plan, summary, fingerprint, refusals } = yield* planWithFingerprint(
			{
				effects,
				from,
				to,
				skipOrphans: input.skipOrphans,
				expectedFingerprint: input.expectedFingerprint,
			},
		)
		if (refusals.length > 0) {
			return notApplied({
				mode: 'apply',
				outcome: 'refused',
				summary,
				fingerprint,
				refusals,
			})
		}

		let step: OrgTransferStep = 'reseal'
		let backupKey: string | null = null
		const compensations: Array<Compensation> = []
		const storage: Array<StorageCopyResult> = []
		{
			const outcome2 = yield* Effect.gen(function* () {
				const sealed = yield* effects.reseal(plan)

				step = 'backup'
				const startedAt = yield* input.now()
				const key = orgTransferBackupKey({
					fromOrgId: from.id,
					toOrgId: to.id,
					now: startedAt,
				})
				backupKey = key
				yield* effects.writeBackup({
					key,
					backup: buildOrgTransferBackup({
						plan,
						actorUserId: input.actorUserId,
						createdAt: startedAt.toISOString(),
					}),
				})

				step = 'logo_copy'
				for (const copy of plan.logoCopies) {
					yield* effects.copyLogo(copy)
					compensations.push({
						label: `logo ${copy.toKey}`,
						run: () => effects.deleteLogo(copy.toKey),
					})
				}
				step = 'storage_copy'
				for (const copy of plan.storageCopies) {
					const clearTarget: Compensation = {
						label: `storage ${copy.storageId}`,
						run: () =>
							effects.clearStorage({
								userId: to.id,
								storageId: copy.storageId,
							}),
					}
					yield* Effect.gen(function* () {
						storage.push(
							yield* effects.copyStorage({
								fromUserId: from.id,
								toUserId: to.id,
								storageId: copy.storageId,
							}),
						)
					}).pipe(
						Effect.catchCause((cause) =>
							Effect.gen(function* () {
								const error = Cause.squash(cause)

								// A copy that fails half way leaves rows to clear; a refused full
								// target was never written and must keep its data.
								if (!(error instanceof OrgTransferStorageNotEmptyError)) {
									compensations.push(clearTarget)
								}
								return yield* Effect.fail(error)
							}),
						),
					)
					compensations.push(clearTarget)
				}
				step = 'mcp_import'
				for (const row of plan.moves.mcp_server_settings) {
					const serverId = String(row['id'])
					const transfer = yield* effects.exportMcpServer({
						userId: from.id,
						serverId,
					})
					if (!transfer) {
						return yield* Effect.fail(
							new Error(
								`MCP server ${String(row['name'])} has no connection in @${from.slug}'s hub.`,
							),
						)
					}
					const imported = yield* effects.importMcpServer({
						userId: to.id,
						transfer,
					})
					if (!imported.ok) {
						return yield* Effect.fail(
							new Error(
								`MCP server ${String(row['name'])} could not move: ${imported.reason}.`,
							),
						)
					}
					compensations.push({
						label: `MCP server ${String(row['name'])}`,
						run: () =>
							effects.discardMcpServerImport({ userId: to.id, serverId }),
					})
				}
				step = 'jobs_transfer'
				if (plan.jobs.length > 0) {
					const updatedAt = (yield* input.now()).toISOString()
					const jobs = yield* Effect.forEach(
						plan.jobs,
						Effect.fnUntraced(function* (job) {
							return {
								jobId: job.id,
								callerContextJson: yield* effects.jobCallerContextJson({
									userId: to.id,
									packageId: requirePackageIdFromJobId(job.id),
								}),
							}
						}),
						{ concurrency: 'unbounded' },
					)
					yield* effects.transferJobs({
						fromUserId: from.id,
						toUserId: to.id,
						jobs,
						updatedAt,
					})
					compensations.push({
						label: 'jobs',
						run: Effect.fn('org-transfer/apply.run')(function* () {
							yield* effects.transferJobs({
								fromUserId: to.id,
								toUserId: from.id,
								jobs: plan.jobs.map((job) => ({
									jobId: job.id,
									callerContextJson: job.callerContextJson,
								})),
								updatedAt: (yield* input.now()).toISOString(),
							})
						}),
					})
				}

				step = 'commit'
				const pinnedWipes = yield* effects.planPinnedMemberWipes({
					orgId: from.id,
					appSlugs: plan.moves.user_oauth_apps.map((row) =>
						String(row['slug']),
					),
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
				const audit = yield* effects.planAudit([
					{ orgId: from.id, action: 'org.resources_transferred_out', details },
					{ orgId: to.id, action: 'org.resources_transferred_in', details },
				])
				yield* Effect.gen(function* () {
					const outboundArg1 = yield* buildOrgTransferStatements({
						db,
						plan,
						sealed,
						cleanupOrphans: input.skipOrphans,
						now: (yield* input.now()).toISOString(),
						auditStatements: audit.statements,
					})
					yield* d1('org-transfer/apply.applyUnderLease.batch', () =>
						db.batch(outboundArg1),
					).pipe(Effect.mapError(outboundCause))
					return yield* d1(
						'org-transfer/apply.applyUnderLease.pinnedWipes',
						() => db.batch(pinnedWipes.statements),
					).pipe(Effect.mapError(outboundCause))
				})
				yield* Effect.catch(
					audit.deliver(),
					Effect.fnUntraced(function* () {}),
				)
				yield* Effect.catch(
					pinnedWipes.afterCommit(),
					Effect.fnUntraced(function* () {}),
				)
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						const error = Cause.squash(cause)

						const failedUndo = yield* runCompensations(compensations)
						return {
							kind: 'return' as const,
							value: notApplied({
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
									message:
										error instanceof Error ? error.message : String(error),
								},
							}),
						}
					}),
				),
			)
			if (outcome2?.kind === 'return') return outcome2.value
		}

		// The move is durable now: an unexpected failure here must still return
		// the committed result and backup key.
		const after = yield* Effect.catch(
			effects.afterCommit({ plan, cleanupOrphans: input.skipOrphans }),
			(error: unknown) =>
				Effect.sync(() => {
					return {
						leftovers: {},
						warnings: [
							{
								code: 'post_commit_step_failed' as const,
								message: `post-commit: ${error instanceof Error ? error.message : String(error)}`,
								subject: 'post-commit',
							},
						],
						mcpConnections: [],
					}
				}),
		)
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
			postCommitWarnings: after.warnings,
			mcpConnections: after.mcpConnections,
		}
	},
)
