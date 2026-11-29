// effect-edge: Promise callbacks required by existing integrations
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Clock from 'effect/Clock'
import * as Cause from 'effect/Cause'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Exit from 'effect/Exit'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'

import {
	servingCommitForSource,
	toServingSourceView,
} from '#worker/repo/serving-commit.ts'
import { publishedArtifactNeedsPackageBindingRebuild } from '#worker/package-runtime/pre-binding-artifact-repair.ts'
import {
	changedJobFields,
	jobAuditActions,
	recordJobAudit,
} from './job-audit.ts'
import {
	optionalOrgAuditWriter,
	orgAuditCauseFromCaller,
} from '#worker/orgs/org-audit.ts'
import {
	type OwnerId,
	type PersonId,
	ownerIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { ExecuteResult } from '@cloudflare/codemode'
import {
	AccountDeletionInProgressError,
	withAccountWriteLease,
} from '#worker/account/deletion-state.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	backgroundRunBilledActor,
	parseRequestLineage,
	type RequestOrgBinding,
	type RequestSource,
} from '#worker/request-context/request-context.ts'
import { buildNoEnablementSkipError } from '#worker/enablements/enablement-agent-hints.ts'
import {
	ensureOwnerCronEnablementForJob,
	type EnablerCredential,
} from '#worker/enablements/owner-cron-enablement.ts'
import {
	planEnablementRuns,
	type EnablementSkip,
} from '#worker/enablements/run-gate.ts'
import {
	createMcpCallerContext,
	createMcpCallerContextWire,
	parseMcpCallerContextWire,
} from '#mcp/context.ts'
import { buildJobEmbedText } from '#mcp/jobs-embed.ts'
import { deleteJobVector, upsertJobVector } from '#mcp/jobs-vectorize.ts'
import { backgroundExecutorTimeoutMs } from '#mcp/executor-budgets.ts'
import { createNamedExecutionError } from '#mcp/executor.ts'
import { runBundledModuleWithRegistry } from '#mcp/run-kody-registry.ts'
import {
	abandonRunRecord,
	claimRunRecord,
	finishRunRecord,
	getJobRunObservability,
	getRunRecord,
	listRunRecords,
	upsertJobRunObservability,
} from '#worker/run-records/service.ts'
import {
	jobRunTriggerForContext,
	runPersistenceForContext,
	runRecordMaxPageSize,
	type RunRecordHandle,
} from '#worker/run-records/types.ts'
import {
	isWorkersHungRequestCanceledError,
	scheduledJobHungExecutionMessage,
	workersHungExecutionMessage,
} from '@kody-internal/shared/workers-hung-request.ts'
import { hydrateJobViewFromRunLog } from './job-run-observability-hydrate.ts'
import { notifyOwnersOfJobAutoDisabled } from './job-auto-disabled-notice.ts'
import {
	jobExpiredDisabledReason,
	rescheduleFailedDisabledReason,
} from '@kody-internal/shared/jobs/disabled-reason.ts'
import {
	automationToggleActor,
	manualDisabledReason,
	nextDisabledReason,
	normalizeToggleReason,
	recordEnablementToggle,
	recordToggleAudit,
	toggleActorFromRequest,
	toggleSourceFromRequest,
} from './toggle-audit.ts'
import { applyExecutionOutcome, processDueJobs } from './process-due-jobs.ts'
import { syncJobManagerAlarm } from './manager-client.ts'
import type { JobRow } from '@kody-internal/shared/jobs/repo.ts'
import { jobsData } from './jobs-data.ts'
import {
	buildScheduledJobIdempotencyKey,
	computeJobRetryAt,
	executeOrReplayScheduledJobRun,
	isTransientJobExecutionError,
	markPreExecutionTransientError,
	pendingJobBundleRetryWindowMs,
	resolveScheduledJobCallerContext,
	resolveScheduledJobRunRequest,
	TransientJobExecutionError,
} from './execution-safety.ts'
import {
	computeNextRunAt,
	computeNextRunAtAfterOccurrence,
	formatJobError,
	isJobExpired,
	normalizeJobExpiresAt,
	normalizeJobSchedule,
	normalizeJobTimezone,
	toJobView,
} from './schedule.ts'
import type {
	JobExecutionOutcome,
	JobExecutionResult,
	JobRepoCheckPolicy,
	JobRecord,
	JobUpdateInput,
	PersistedJobCallerContext,
} from './types.ts'
import { createJobStorageId } from '#worker/storage-runner.ts'
import { stampFirstJob } from '#worker/identity/activation-stamps.ts'
import {
	isBudgetLimitError,
	isComputeOverageLimitError,
	isEntitlementLimitError,
} from '#worker/entitlements/errors.ts'
import { orgBudgetForJobExecution } from '#worker/entitlements/budget-gate.ts'
import {
	assertWithinEntitlement,
	consumeDailyEntitlement,
	getCachedUserEntitlement,
} from '#worker/entitlements/service.ts'
import {
	getOrgById,
	loadOrgBindingForOrg,
	type OrgRecord,
} from '#worker/orgs/repo.ts'
import {
	assertJobScheduleIntervalFloor,
	packageJobNeedsIntervalFloor,
} from './package-job-interval-floor.ts'
import { resolveBackgroundMcpUser } from '#worker/identity/background-mcp-user.ts'
import { isAccountSuspendedError } from '#worker/account/account-suspension.ts'
import {
	assertPublishedSourceCanRebuildWithoutInstallingDeps,
	createPublishedRuntimeBundleMissingError,
	listMissingPublishedSourceInstalledDependencies,
} from '#worker/package-runtime/published-source-dependencies.ts'
import {
	normalizePackageWorkspacePath,
	type parseAuthoredPackageJson,
} from '#worker/package-registry/manifest.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import {
	recordUsage,
	usageErrorNameFromUnknown,
} from '#worker/usage/record-usage.ts'
import {
	entitlementEmailForOwner,
	ownerIdFromCaller,
} from '#worker/request-context/owner-id.ts'
import {
	getEntitySourceById,
	getEntitySourceByIdForUser,
} from '#worker/repo/entity-sources.ts'
import {
	isPublishedBundleArtifactCurrentForCommit,
	loadPublishedBundleArtifactByIdentity,
	persistPublishedBundleArtifact,
} from '#worker/package-runtime/published-bundle-artifacts.ts'
import { resolvePublishedJobSource } from './inspect-published-source.ts'
import {
	getJob,
	getJobInspection,
	inspectJobsForUser,
	listJobs,
} from './inspect.ts'
import {
	type PublishedBundleArtifact,
	bundleArtifactVersion,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	logJobSchedulerEvent,
	summarizeSchedulerJobOutcomes,
	type SchedulerJobOutcomeLog,
} from './scheduler-logging.ts'
import {
	buildPackageJobId,
	requirePackageIdFromJobId,
} from './package-job-id.ts'

export { getJob, getJobInspection, inspectJobsForUser, listJobs }

function requirePersistableJobCallerContext(
	callerContext: McpCallerContext,
): PersistedJobCallerContext {
	// The chain depth belongs to the run that saved the job, not to its
	// later scheduled runs.
	const {
		orgBinding: _derivedAtRequestTime,
		resourceEventDepth: _resourceEventDepth,
		...wire
	} = parseMcpCallerContextWire(callerContext)
	if (!wire.user) {
		throw new Error('Authenticated MCP user is required for job operations.')
	}
	return { ...wire, user: wire.user }
}

/**
 * The clicker's request reaches run-now through the jobs worker RPC, so its
 * lineage is re-validated, not trusted. Attribution (billing / actor) is the
 * clicker; package storage context comes from the job row, not this source.
 * A request with no person behind it runs nothing.
 */
function runNowRequestSource(
	callerContext: McpCallerContext | null | undefined,
	jobId: string,
): RequestSource {
	const lineage = callerContext
		? parseRequestLineage(callerContext.request)
		: null
	if (!lineage?.actor) {
		throw new McpCallerError(
			`Job "${jobId}" can only be run now by a signed-in person.`,
		)
	}
	return { kind: 'inherited', lineage }
}

export function serializeCallerContext(
	callerContext: PersistedJobCallerContext,
) {
	return JSON.stringify(callerContext)
}

function normalizeOptionalParams(
	params: Record<string, unknown> | null | undefined,
): Record<string, unknown> | undefined {
	return params === null || params === undefined ? undefined : params
}

const buildPublishedJobBundle = Effect.fn('service.buildPublishedJobBundle')(
	function* (input: {
		env: Env
		baseUrl: string
		userId: OwnerId
		sourceFiles: Record<string, string>
		entryPoint: string
		rootPackageId?: string | null
	}) {
		assertPublishedSourceCanRebuildWithoutInstallingDeps({
			sourceFiles: input.sourceFiles,
			bundleLabel: `Saved package job "${normalizePackageWorkspacePath(
				input.entryPoint,
			)}"`,
		})
		// Load the worker bundler lazily so registry-only/node test paths that import
		// jobs/service.ts do not eagerly pull the heavy bundler stack.
		const { buildKodyModuleBundle } = yield* outbound(
			'service.buildPublishedJobBundle.loadModule',
			() => import('#worker/package-runtime/module-graph.ts'),
			{ timeout: outboundTimeoutMs.http },
		).pipe(Effect.mapError(outboundCause))
		return yield* legacy(
			'service.buildPublishedJobBundle.buildKodyModuleBundle',
			() => buildKodyModuleBundle(input),
		)
	},
)

const persistPublishedJobBundleArtifact = Effect.fn(
	'service.persistPublishedJobBundleArtifact',
)(function* (input: {
	env: Env
	job: JobRecord
	callerContext: PersistedJobCallerContext
	sourceId: string
	sourceFiles: Record<string, string>
	entryPoint: string
	artifactName?: string | null
	packageContext?: {
		packageId: string
		kodyId: string
		sourceId: string
	} | null
}) {
	const row = yield* legacy(
		'service.persistPublishedJobBundleArtifact.getEntitySourceById',
		() => getEntitySourceById(input.env.APP_DB, input.sourceId),
	)
	const source = row ? toServingSourceView(row) : null
	if (!source?.published_commit) {
		return null
	}
	logJobSchedulerEvent({
		event: 'job_bundle_build_started',
		userId: input.job.userId,
		jobId: input.job.id,
		sourceId: input.sourceId,
		artifactEntryPoint: input.entryPoint,
		reason: 'bundle_missing_or_stale',
	})
	const bundle = yield* buildPublishedJobBundle({
		env: input.env,
		baseUrl: input.callerContext.baseUrl,
		userId: input.job.userId,
		sourceFiles: input.sourceFiles,
		entryPoint: input.entryPoint,
		rootPackageId: input.packageContext?.packageId ?? null,
	})
	const artifact: PublishedBundleArtifact = {
		version: bundleArtifactVersion,
		kind: 'job',
		artifactName: input.artifactName ?? null,
		sourceId: input.sourceId,
		publishedCommit: source.published_commit,
		entryPoint: input.entryPoint,
		mainModule: bundle.mainModule,
		modules: bundle.modules,
		dependencies: bundle.dependencies,
		dynamicDependencies: bundle.dynamicDependencies ?? [],
		packageContext: input.packageContext ?? null,
		createdAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
	}
	yield* legacy(
		'service.persistPublishedJobBundleArtifact.persistPublishedBundleArtifact',
		() =>
			persistPublishedBundleArtifact({
				env: input.env,
				userId: input.job.userId,
				source,
				kind: 'job',
				artifactName: input.artifactName,
				entryPoint: input.entryPoint,
				mainModule: bundle.mainModule,
				modules: bundle.modules,
				dependencies: bundle.dependencies,
				dynamicDependencies: bundle.dynamicDependencies,
				packageContext: input.packageContext ?? null,
			}),
	)
	logJobSchedulerEvent({
		event: 'job_bundle_build_completed',
		userId: input.job.userId,
		jobId: input.job.id,
		sourceId: input.sourceId,
		artifactEntryPoint: input.entryPoint,
		artifactCacheHit: false,
		dependencyCount: bundle.dependencies.length,
	})
	return artifact
})

const rebuildAndExecuteJobArtifact = Effect.fn(
	'service.rebuildAndExecuteJobArtifact',
)(function* (input: {
	env: Env
	job: JobRecord
	callerContext: PersistedJobCallerContext
	source: RequestSource
	sourceFiles: Record<string, string>
	entryPoint: string
	artifactName?: string | null
	packageContext?: {
		packageId: string
		kodyId: string
		sourceId: string
	} | null
	waitUntil?: (promise: Promise<unknown>) => void
	runRecordHandle?: RunRecordHandle | null
	idempotencyKey?: string | null
}) {
	if (!input.job.sourceId) {
		return yield* Effect.fail(new Error('Repo-backed job source is missing.'))
	}
	const artifact = yield* Effect.catchCause(
		persistPublishedJobBundleArtifact({
			env: input.env,
			job: input.job,
			callerContext: input.callerContext,
			sourceId: input.job.sourceId,
			sourceFiles: input.sourceFiles,
			entryPoint: input.entryPoint,
			artifactName: input.artifactName,
			packageContext: input.packageContext ?? null,
		}),
		(cause) => Effect.fail(markPreExecutionTransientError(Cause.squash(cause))),
	)
	if (!artifact) {
		return yield* Effect.fail(
			new Error(
				`Published bundle artifact for job "${input.job.id}" could not be persisted.`,
			),
		)
	}
	return yield* executePublishedJobArtifact({
		env: input.env,
		job: input.job,
		callerContext: input.callerContext,
		source: input.source,
		artifact,
		bypassLogs: [],
		waitUntil: input.waitUntil,
		runRecordHandle: input.runRecordHandle,
		idempotencyKey: input.idempotencyKey,
	})
})

const executePublishedJobArtifact = Effect.fn(
	'service.executePublishedJobArtifact',
)(function* (input: {
	env: Env
	job: JobRecord
	callerContext: PersistedJobCallerContext
	source: RequestSource
	artifact: PublishedBundleArtifact
	bypassLogs: Array<string>
	waitUntil?: (promise: Promise<unknown>) => void
	runRecordHandle?: RunRecordHandle | null
	idempotencyKey?: string | null
}): Effect.fn.Return<ExecuteResult, unknown> {
	const row = yield* Effect.catchCause(
		legacy('service.executePublishedJobArtifact.getEntitySourceById', () =>
			getEntitySourceById(input.env.APP_DB, input.job.sourceId),
		),
		(cause) => Effect.fail(markPreExecutionTransientError(Cause.squash(cause))),
	)
	const source = row ? toServingSourceView(row) : null
	const callerContext = createMcpCallerContext({
		...input.callerContext,
		source: input.source,
		repoContext: source
			? {
					sourceId: source.id,
					repoId: source.repo_id,
					sessionId: null,
					baseCommit: source.published_commit,
					manifestPath: source.manifest_path,
					sourceRoot: source.source_root,
					publishedCommit: source.published_commit,
					entityKind: source.entity_kind,
					entityId: source.entity_id,
				}
			: null,
	})
	const packageContext = input.artifact.packageContext ?? null
	const runRecord = {
		surface: 'job' as const,
		name: input.job.name,
		jobId: input.job.id,
		storageId: input.job.storageId,
		sourceId: packageContext?.sourceId ?? input.job.sourceId,
		publishedCommit:
			input.artifact.publishedCommit ??
			source?.published_commit ??
			input.job.publishedCommit,
		...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
		metadata: {
			trigger: jobRunTriggerForContext({
				idempotencyKey: input.idempotencyKey,
			}),
		},
		...(packageContext
			? {
					packageId: packageContext.packageId,
					kodyId: packageContext.kodyId,
				}
			: {}),
	}
	// Avoid a top-level jobs -> package-invocations cycle during capability
	// registry initialization.
	const { resolvePackageAutomationRouting } = yield* outbound(
		'service.executePublishedJobArtifact.loadModule',
		() => import('#worker/package-invocations/automation-routing.ts'),
		{ timeout: outboundTimeoutMs.http },
	).pipe(Effect.mapError(outboundCause))
	const resolveExecutionRouting = packageContext
		? () =>
				resolvePackageAutomationRouting({
					env: input.env,
					orgId: input.job.userId,
					packageId: packageContext.packageId,
					sourceId: packageContext.sourceId ?? input.job.sourceId,
					target: { kind: 'job', name: input.job.name, jobId: input.job.id },
				})
		: null
	return yield* Effect.map(
		legacy(
			'service.executePublishedJobArtifact.runBundledModuleWithRegistry',
			() =>
				runBundledModuleWithRegistry(
					input.env,
					callerContext,
					{
						mainModule: input.artifact.mainModule,
						modules: input.artifact.modules,
						dependencies: input.artifact.dependencies,
						...(input.artifact.packageBindingRewrite === undefined
							? {}
							: {
									packageBindingRewrite: input.artifact.packageBindingRewrite,
								}),
					},
					input.job.params,
					{
						...(packageContext ? { packageContext } : {}),
						executorTimeoutMs: backgroundExecutorTimeoutMs,
						runRecord,
						runRecordHandle: input.runRecordHandle,
						...(resolveExecutionRouting ? { resolveExecutionRouting } : {}),
						// Keep waitUntil even when the caller pre-claimed the run record
						// (scheduled jobs). Terminal run-record writes stay awaited inside
						// finishRunRecord; waitUntil only owns deferred work such as
						// static-call meter finalization so a slow D1 rollup path cannot
						// lose events to the no-waitUntil two-second race.
						waitUntil: input.waitUntil,
					},
				),
		),
		(result) => ({
			...result,
			logs: [...input.bypassLogs, ...(result.logs ?? [])],
		}),
	)
})

export const createPackageJobCallerContext = Effect.fn(
	'service.createPackageJobCallerContext',
)(function* (input: {
	env: Env
	db: D1Database
	baseUrl: string
	/** Package storage OwnerId (person or team org). */
	userId: OwnerId
	packageId: string
}): Effect.fn.Return<PersistedJobCallerContext, unknown> {
	const user = yield* legacy(
		'service.createPackageJobCallerContext.resolveBackgroundMcpUser',
		() => resolveBackgroundMcpUser(input.db, input.userId),
	)
	const wire = createMcpCallerContextWire({
		baseUrl: input.baseUrl,
		executionOrigin: 'background',
		user,
		storageContext: {
			sessionId: null,
			appId: input.packageId,
			packageId: input.packageId,
			storageId: null,
		},
		repoContext: null,
	})
	return { ...wire, user }
})

class JobOrgAccessError extends Error {
	override readonly name = 'JobOrgAccessError'
}

/**
 * The org binding a run executes under, resolved from APP_DB at run time.
 * The persisted blob's binding (and role) is never authoritative: the job's
 * org must be live, and a run-now actor or enabler must still hold access to
 * it. Legacy schedule runs carry no actor, so their binding has no role,
 * exactly as a fresh schedule tick derives it.
 * Remove when: no org still has the legacy equal-id shape (`orgs.id` equals the person's stable user id, #3053).
 */
const resolveJobRunOrgBinding = Effect.fn('service.resolveJobRunOrgBinding')(
	function* (input: {
		db: D1Database
		job: JobRecord
		org: OrgRecord | null
		source: RequestSource
	}): Effect.fn.Return<RequestOrgBinding, unknown> {
		if (!input.org) {
			return yield* Effect.fail(
				new JobOrgAccessError(
					`Job "${input.job.id}" belongs to an organization that is no longer active.`,
				),
			)
		}
		const org = { id: ownerIdFromStored(input.org.id), slug: input.org.slug }
		const actor = backgroundRunBilledActor(input.source)
		if (!actor) return { org, role: null }
		const binding = yield* legacy(
			'service.resolveJobRunOrgBinding.loadOrgBindingForOrg',
			() => loadOrgBindingForOrg(input.db, actor.userId, org.id),
		)
		if (!binding) {
			return yield* Effect.fail(
				new JobOrgAccessError(
					`Job "${input.job.id}" cannot run: ${input.source.kind === 'inherited' ? 'the requesting person' : 'its enabler'} no longer has access to its organization.`,
				),
			)
		}
		return binding
	},
)

const resolveJobRuntimeCallerContext = Effect.fn(
	'service.resolveJobRuntimeCallerContext',
)(function* (input: {
	env: Env
	job: JobRecord
	callerContext: PersistedJobCallerContext
	backgroundUser: NonNullable<PersistedJobCallerContext['user']>
	orgBinding: RequestOrgBinding
}): Effect.fn.Return<
	PersistedJobCallerContext & { orgBinding: RequestOrgBinding },
	unknown
> {
	return yield* Effect.succeed({
		...input.callerContext,
		executionOrigin: 'background' as const,
		user: input.backgroundUser,
		orgBinding: input.orgBinding,
		storageContext: {
			sessionId: input.callerContext.storageContext?.sessionId ?? null,
			appId: input.callerContext.storageContext?.appId ?? null,
			packageId: input.callerContext.storageContext?.packageId ?? null,
			storageId: input.job.storageId,
		},
		repoContext: input.callerContext.repoContext ?? null,
	})
})

/**
 * Sync a package's jobs to one commit's manifest: the commit about to serve
 * (`commit`), or the serving commit. Jobs follow the code everyone runs, so a
 * build still running or held for approval never adds, removes, or rewrites
 * them.
 */
export const syncPublishedPackageJobs = Effect.fn(
	'service.syncPublishedPackageJobs',
)(function* (input: {
	env: Env
	userId: OwnerId
	baseUrl: string
	packageId: string
	sourceId: string
	commit?: string
	/**
	 * Only decide whether the sync may run (plan limits), writing nothing.
	 * A commit is checked before it serves and synced once it does.
	 */
	checkOnly?: boolean
	actorUserId?: PersonId
	actorCredential?: EnablerCredential | null
}) {
	const {
		loadPackageManifestBySourceId,
		loadServingPackageManifestBySourceId,
	} = yield* outbound(
		'service.syncPublishedPackageJobs.loadModule',
		() => import('#worker/package-registry/source.ts'),
		{ timeout: outboundTimeoutMs.http },
	).pipe(Effect.mapError(outboundCause))
	const loaded = input.commit
		? yield* legacy(
				'service.syncPublishedPackageJobs.loadPackageManifestBySourceId',
				() => loadPackageManifestBySourceId({ ...input, commit: input.commit }),
			)
		: yield* legacy(
				'service.syncPublishedPackageJobs.loadServingPackageManifestBySourceId',
				() => loadServingPackageManifestBySourceId(input),
			)
	const changed = yield* syncPackageJobsForPackage({
		env: input.env,
		userId: input.userId,
		baseUrl: input.baseUrl,
		packageId: input.packageId,
		sourceId: input.sourceId,
		manifest: loaded.manifest,
		publishedCommit: loaded.source.published_commit,
		checkOnly: input.checkOnly,
		actorUserId: input.actorUserId,
		actorCredential: input.actorCredential ?? null,
	})
	if (input.checkOnly) return false
	// A prior attempt can write the rows and fail before syncing the alarm.
	// Confirm the alarm even when those rows already match on retry.
	if (changed || Object.keys(loaded.manifest.kody.jobs ?? {}).length > 0) {
		yield* syncJobManagerAlarm({ env: input.env, userId: input.userId })
	}
	return changed
})

export const syncPackageJobsForPackage = Effect.fn(
	'service.syncPackageJobsForPackage',
)(function* (input: {
	env: Env
	userId: OwnerId
	baseUrl: string
	packageId: string
	sourceId: string
	manifest: Awaited<ReturnType<typeof parseAuthoredPackageJson>>
	/** The commit `manifest` was read at; package jobs record it. */
	publishedCommit: string | null
	/** Throw where the sync would be refused, and write nothing. */
	checkOnly?: boolean
	/** Publishing person when known; preferred enabler over earliest Owner. */
	actorUserId?: PersonId
	/** The publishing person's credential; their job runs stay within it. */
	actorCredential?: EnablerCredential | null
}) {
	return yield* Effect.gen(function* () {
		const argument3 = {
			db: input.env.APP_DB,
			stableUserId: input.userId,
			env: input.env,
			write() {
				return runEdge(
					Effect.gen(function* () {
						const desiredJobs = input.manifest.kody.jobs ?? {}
						const existingRows = yield* legacy(
							'service.syncPackageJobsForPackage.listJobsForUser',
							() =>
								jobsData(input.env).listJobsForUser({
									userId: input.userId,
								}),
						)
						const packageRows = existingRows.filter(
							(row) => row.source_id === input.sourceId,
						)
						// Nothing to create, update, or remove: skip the owner lookup.
						if (
							Object.keys(desiredJobs).length === 0 &&
							packageRows.length === 0
						) {
							return false
						}
						const callerContext = yield* createPackageJobCallerContext({
							env: input.env,
							db: input.env.APP_DB,
							baseUrl: input.baseUrl,
							userId: input.userId,
							packageId: input.packageId,
						})
						const callerContextJson = serializeCallerContext(callerContext)
						const { publishedCommit } = input
						const existingByName = new Map(
							packageRows.map((row) => [row.name, row] as const),
						)
						const desiredNames = new Set(Object.keys(desiredJobs))
						const jobsToCreate = [...desiredNames].filter(
							(name) => !existingByName.has(name),
						).length
						const jobsToRemove = packageRows.filter(
							(row) => !desiredNames.has(row.name),
						).length
						if (jobsToCreate > 0) {
							yield* Effect.gen(function* () {
								const argument1 = {
									db: input.env.APP_DB,
									userId: input.userId,
									email: entitlementEmailForOwner(callerContext, input.userId),
									resource: 'scheduled_jobs' as const,
									requested: jobsToCreate,
									getCurrent: () =>
										runEdge(
											Effect.gen(function* () {
												return Math.max(
													0,
													(yield* legacy(
														'service.syncPackageJobsForPackage.countJobsForUser',
														() =>
															jobsData(input.env).countJobsForUser({
																userId: input.userId,
															}),
													)) - jobsToRemove,
												)
											}),
										),
								}
								return yield* legacy(
									'service.syncPackageJobsForPackage.assertWithinEntitlement',
									() => assertWithinEntitlement(argument1),
								)
							})
						}
						const entitlement = yield* legacy(
							'service.syncPackageJobsForPackage.getCachedUserEntitlement',
							() =>
								getCachedUserEntitlement(input.env.APP_DB, {
									userId: input.userId,
									email: entitlementEmailForOwner(callerContext, input.userId),
								}),
						)
						const plan = entitlement.plan
						for (const [jobName, definition] of Object.entries(desiredJobs)) {
							const existing = existingByName.get(jobName)
							const schedule = normalizeJobSchedule(definition.schedule)
							const timezone = normalizeJobTimezone(definition.timezone)
							if (
								packageJobNeedsIntervalFloor({
									existingSchedule: existing?.record.schedule,
									existingTimezone: existing?.record.timezone,
									schedule,
									timezone,
								})
							) {
								assertJobScheduleIntervalFloor({
									plan,
									ladder: entitlement.ladder,
									creditWallet: entitlement.creditWallet,
									schedule,
									timezone,
								})
								// A schedule that cannot be placed is refused here, before
								// any row is written and before its commit serves.
								computeNextRunAt({ schedule, timezone })
							}
						}
						if (input.checkOnly) return false
						const now = new Date(yield* Clock.currentTimeMillis).toISOString()
						let schedulerStateChanged = false
						const jobAudits: Array<Parameters<typeof recordJobAudit>[1]> = []
						const ensureOwnerEnablement = Effect.fn(
							'service.ensureOwnerEnablement',
						)(function* (job: {
							id: string
							name: string
							enabled: boolean
							isCreate: boolean
						}) {
							// Create (including disabled): insert owner cron enablement so a
							// later job enable runs without a separate enablementEnable.
							// Existing rows: only repair enablements for jobs that are still
							// enabled. Never insert/reactivate enablements for a disabled
							// job on republish — that re-fired Kent's morning-briefing
							// crons after stamp migration (#3836).
							if (!job.isCreate && !job.enabled) return
							yield* legacy(
								'service.ensureOwnerEnablement.ensureOwnerCronEnablementForJob',
								() =>
									ensureOwnerCronEnablementForJob({
										db: input.env.APP_DB,
										orgId: input.userId,
										jobId: job.id,
										jobName: job.name,
										packageId: input.packageId,
										enablerUserId: input.actorUserId,
										enablerCredential: input.actorCredential ?? null,
										now,
									}),
							)
						})

						// Flush in finally: jobs before a failing one already committed.
						yield* Effect.ensuring(
							Effect.gen(function* () {
								for (const [jobName, definition] of Object.entries(
									desiredJobs,
								)) {
									const existing = existingByName.get(jobName)
									const schedule = normalizeJobSchedule(definition.schedule)
									const timezone = normalizeJobTimezone(definition.timezone)
									const enabled = resolvePackageJobEnabled({
										existingEnabled: existing?.record.enabled,
										manifestEnabled: definition.enabled,
									})
									if (existing) {
										const schedulerStateMatches =
											JSON.stringify(existing.record.schedule) ===
												JSON.stringify(schedule) &&
											existing.record.timezone === timezone &&
											existing.record.enabled === enabled
										if (schedulerStateMatches) {
											const refreshed = yield* legacy(
												'service.syncPackageJobsForPackage.refreshPackageJobIdentity',
												() =>
													jobsData(input.env).refreshPackageJobIdentity({
														userId: input.userId,
														jobId: existing.record.id,
														sourceId: input.sourceId,
														publishedCommit,
														callerContextJson,
														updatedAt: now,
													}),
											)
											if (!refreshed) {
												return yield* Effect.fail(
													new Error(
														`Package job "${existing.record.id}" identity could not be refreshed.`,
													),
												)
											}
											yield* ensureOwnerEnablement({
												id: existing.record.id,
												name: jobName,
												enabled,
												isCreate: false,
											})
											continue
										}
										if (
											JSON.stringify(existing.record.schedule) !==
												JSON.stringify(schedule) ||
											existing.record.timezone !== timezone
										) {
											assertJobScheduleIntervalFloor({
												plan,
												ladder: entitlement.ladder,
												creditWallet: entitlement.creditWallet,
												schedule,
												timezone,
											})
										}
										const updated: JobRecord = {
											...existing.record,
											name: jobName,
											sourceId: input.sourceId,
											publishedCommit,
											schedule,
											timezone,
											enabled,
											updatedAt: now,
											nextRunAt: computeNextRunAt({
												schedule,
												timezone,
											}),
										}
										yield* legacy(
											'service.syncPackageJobsForPackage.updateJob',
											() =>
												jobsData(input.env).updateJob({
													userId: input.userId,
													job: updated,
													callerContextJson,
												}),
										)
										const changedFields = changedJobFields(
											existing.record,
											updated,
										)
										if (changedFields.length > 0) {
											jobAudits.push({
												orgId: input.userId,
												jobId: updated.id,
												name: jobName,
												action: jobAuditActions.updated,
												fields: changedFields,
											})
										}
										yield* ensureOwnerEnablement({
											id: updated.id,
											name: jobName,
											enabled,
											isCreate: false,
										})
										schedulerStateChanged = true
										continue
									}

									assertJobScheduleIntervalFloor({
										plan,
										ladder: entitlement.ladder,
										creditWallet: entitlement.creditWallet,
										schedule,
										timezone,
									})
									const jobId = buildPackageJobId(input.packageId, jobName)
									const created: JobRecord = {
										version: 1,
										id: jobId,
										userId: input.userId,
										name: jobName,
										sourceId: input.sourceId,
										publishedCommit,
										storageId: createJobStorageId(jobId),
										schedule,
										timezone,
										enabled,
										killSwitchEnabled: false,
										expiresAt: null,
										createdAt: now,
										updatedAt: now,
										nextRunAt: computeNextRunAt({
											schedule,
											timezone,
										}),
										runCount: 0,
										successCount: 0,
										errorCount: 0,
									}
									// Provision the enablement first. If the insert fails, retry
									// reuses it. Once a disabled job row exists, republishing
									// deliberately leaves its enablements alone.
									yield* ensureOwnerEnablement({
										id: created.id,
										name: jobName,
										enabled,
										isCreate: true,
									})
									yield* legacy(
										'service.syncPackageJobsForPackage.insertJob',
										() =>
											jobsData(input.env).insertJob({
												userId: input.userId,
												job: created,
												callerContextJson,
											}),
									)
									jobAudits.push({
										orgId: input.userId,
										jobId: created.id,
										name: jobName,
										action: jobAuditActions.created,
										enabled,
									})
									yield* legacy(
										'service.syncPackageJobsForPackage.stampFirstJob',
										() =>
											stampFirstJob(
												input.env.APP_DB,
												{ stableUserId: input.userId, at: now },
												input.env,
											),
									)
									schedulerStateChanged = true
								}

								for (const row of packageRows) {
									if (desiredNames.has(row.name)) continue
									yield* legacy(
										'service.syncPackageJobsForPackage.deleteJob',
										() =>
											jobsData(input.env).deleteJob({
												userId: input.userId,
												jobId: row.id,
											}),
									)
									jobAudits.push({
										orgId: input.userId,
										jobId: row.id,
										name: row.name,
										action: jobAuditActions.deleted,
									})
									yield* legacy(
										'service.syncPackageJobsForPackage.deleteJobVector',
										() => deleteJobVector(input.env, row.id),
									)
									schedulerStateChanged = true
								}
							}),
							Effect.gen(function* () {
								const writer =
									jobAudits.length > 0
										? optionalOrgAuditWriter(input.env, {
												userId: input.actorUserId ?? null,
											})
										: null
								for (const audit of jobAudits)
									yield* recordJobAudit(writer, audit)
							}).pipe(Effect.orDie),
						)
						return schedulerStateChanged
					}),
				)
			},
		}
		return yield* legacy(
			'service.syncPackageJobsForPackage.withAccountWriteLease',
			() => withAccountWriteLease(argument3),
		)
	})
})

function resolvePackageJobEnabled(input: {
	existingEnabled?: boolean
	manifestEnabled?: boolean
}) {
	const manifestEnabled = input.manifestEnabled ?? true
	if (input.existingEnabled === undefined) return manifestEnabled
	// Manifest `enabled` is create-time only. Once a job row exists, keep its
	// runtime enabled flag on republish (codemod / stamp migration / ordinary
	// publish). OR-ing with the manifest used to re-enable jobs Kent had
	// turned off and then insert owner cron enablements for them (#3836).
	// Use jobUpdate / enablementEnable (or a package pause-resume export) to
	// change enabled state after create.
	return input.existingEnabled
}

export const updateJob = Effect.fn('service.updateJob')(function* (input: {
	env: Env
	callerContext: McpCallerContext
	body: JobUpdateInput
}) {
	const callerContext = requirePersistableJobCallerContext(input.callerContext)
	// The job lives under the org the request is bound to (a team org for a
	// team member), not under the caller's personal org.
	const ownerId = ownerIdFromCaller(input.callerContext)
	return yield* Effect.gen(function* () {
		const argument4 = {
			db: input.env.APP_DB,
			stableUserId: ownerId,
			env: input.env,
			write() {
				return runEdge(
					Effect.gen(function* () {
						const existingRow = yield* legacy(
							'service.updateJob.getJobById',
							() =>
								jobsData(input.env).getJobById({
									userId: ownerId,
									jobId: input.body.id,
								}),
						)
						if (!existingRow) {
							return yield* Effect.fail(
								new McpCallerError(`Job "${input.body.id}" was not found.`),
							)
						}
						const existing = existingRow.record
						requirePackageIdFromJobId(existing.id)
						const nextSchedule =
							input.body.schedule !== undefined
								? normalizeJobSchedule(input.body.schedule)
								: existing.schedule
						const nextTimezone =
							input.body.timezone === null
								? normalizeJobTimezone(null)
								: normalizeJobTimezone(input.body.timezone ?? existing.timezone)
						const nextExpiresAt =
							input.body.expiresAt === undefined
								? (existing.expiresAt ?? null)
								: normalizeJobExpiresAt(input.body.expiresAt)
						const now = new Date(yield* Clock.currentTimeMillis)
						const nowIso = now.toISOString()
						const expired = isJobExpired({ expiresAt: nextExpiresAt }, now)
						const nextEnabled = expired
							? false
							: (input.body.enabled ?? existing.enabled)
						const scheduleChanged =
							JSON.stringify(nextSchedule) !== JSON.stringify(existing.schedule)
						const timezoneChanged = nextTimezone !== existing.timezone
						if (scheduleChanged || timezoneChanged) {
							assertJobScheduleIntervalFloor({
								...(yield* legacy(
									'service.updateJob.getCachedUserEntitlement',
									() =>
										getCachedUserEntitlement(input.env.APP_DB, {
											userId: ownerId,
											email: entitlementEmailForOwner(callerContext, ownerId),
										}),
								)),
								schedule: nextSchedule,
								timezone: nextTimezone,
							})
						}
						const forcedOffByExpiry =
							expired && input.body.enabled !== false && existing.enabled
						const toggleSource = toggleSourceFromRequest(
							input.callerContext.request,
						)
						const disabledReason = nextDisabledReason({
							wasEnabled: existing.enabled,
							enabled: nextEnabled,
							previousReason: existing.disabledReason,
							reason: input.body.reason,
							fallback: forcedOffByExpiry
								? jobExpiredDisabledReason
								: manualDisabledReason(toggleSource),
						})
						const shouldRecomputeNextRunAt =
							scheduleChanged ||
							nextTimezone !== existing.timezone ||
							(existing.enabled === false && nextEnabled === true)
						const updated: JobRecord = {
							...existing,
							params:
								input.body.params === undefined
									? existing.params
									: normalizeOptionalParams(input.body.params),
							schedule: nextSchedule,
							timezone: nextTimezone,
							enabled: nextEnabled,
							disabledReason,
							killSwitchEnabled:
								input.body.killSwitchEnabled ?? existing.killSwitchEnabled,
							expiresAt: nextExpiresAt,
							updatedAt: nowIso,
							nextRunAt: shouldRecomputeNextRunAt
								? computeNextRunAt({
										schedule: nextSchedule,
										timezone: nextTimezone,
									})
								: existing.nextRunAt,
						}
						const nextCallerContextJson = serializeCallerContext(callerContext)
						const didUpdate = yield* legacy('service.updateJob', () =>
							jobsData(input.env).updateJob({
								userId: ownerId,
								job: updated,
								callerContextJson: nextCallerContextJson,
							}),
						)
						if (!didUpdate) {
							return yield* Effect.fail(
								new Error(`Job "${updated.id}" could not be updated.`),
							)
						}
						const changedFields = changedJobFields(existing, updated)
						if (changedFields.length > 0) {
							yield* recordJobAudit(
								optionalOrgAuditWriter(
									input.env,
									input.callerContext.request ?? null,
									orgAuditCauseFromCaller(input.callerContext),
								),
								{
									orgId: ownerId,
									jobId: updated.id,
									name: updated.name,
									action: jobAuditActions.updated,
									fields: changedFields,
								},
							)
						}
						if (updated.enabled) {
							yield* legacy(
								'service.updateJob.ensureOwnerCronEnablementForJob',
								() =>
									ensureOwnerCronEnablementForJob({
										db: input.env.APP_DB,
										orgId: ownerId,
										jobId: updated.id,
										jobName: updated.name,
										enablerUserId: callerContext.user.userId,
										enablerCredential:
											input.callerContext.request?.credential ?? null,
										refreshEnablerCredential: existing.enabled === false,
										now: nowIso,
										onInserted: (enablement) =>
											runEdge(
												recordEnablementToggle({
													env: input.env,
													request: input.callerContext.request,
													enablement,
													from: 'off',
													to: 'on',
													reason: 'Turned on with its job.',
													cause: orgAuditCauseFromCaller(input.callerContext),
												}),
											),
									}),
							)
						}
						yield* legacy('service.updateJob.upsertJobVector', () =>
							upsertJobVector(input.env, {
								jobId: updated.id,
								userId: ownerId,
								embedText: buildJobEmbedText({
									name: updated.name,
									scheduleSummary: toJobView(updated).scheduleSummary,
									sourceId: updated.sourceId,
									publishedCommit: updated.publishedCommit,
								}),
							}),
						)
						yield* syncJobManagerAlarm({
							env: input.env,
							userId: ownerId,
						})
						if (existing.enabled !== updated.enabled) {
							yield* recordToggleAudit({
								env: input.env,
								orgId: ownerId,
								resource: 'job',
								resourceId: updated.id,
								name: updated.name,
								from: existing.enabled ? 'on' : 'off',
								to: updated.enabled ? 'on' : 'off',
								source: toggleSource,
								actor: toggleActorFromRequest(input.callerContext.request, {
									siteAdmin:
										callerContext.user.roles?.includes('admin') ?? false,
								}),
								reason:
									normalizeToggleReason(input.body.reason) ??
									(forcedOffByExpiry ? jobExpiredDisabledReason : null),
								disabledReason: {
									before: existing.disabledReason ?? null,
									after: updated.disabledReason ?? null,
								},
								cause: orgAuditCauseFromCaller(input.callerContext),
							})
						}
						return toJobView(updated)
					}),
				)
			},
		}
		return yield* legacy('service.updateJob.withAccountWriteLease', () =>
			withAccountWriteLease(argument4),
		)
	})
})

export const executeJobOnce = Effect.fn('service.executeJobOnce')(
	function* (input: {
		env: Env
		job: JobRecord
		callerContext: PersistedJobCallerContext | null
		/** A schedule tick, or the person who pressed "run now". */
		source: RequestSource
		repoCheckPolicyOverride?: JobRepoCheckPolicy | null
		waitUntil?: (promise: Promise<unknown>) => void
		runRecordHandle?: RunRecordHandle | null
		idempotencyKey?: string | null
	}): Effect.fn.Return<JobExecutionOutcome, unknown> {
		return yield* Effect.gen(function* () {
			const argument6 = {
				db: input.env.APP_DB,
				stableUserId: input.job.userId,
				env: input.env,
				write() {
					return runEdge(
						Effect.gen(function* () {
							const started = new Date(yield* Clock.currentTimeMillis)
							let execution: JobExecutionResult | undefined
							let outcome: 'success' | 'error' = 'success'
							let usageErrorName = ''
							let finished = started
							let durationMs = 0
							let completedOccurrence = false
							{
								const attempt5 = yield* Effect.exit(
									Effect.gen(function* () {
										if (!input.callerContext) {
											outcome = 'error'
											execution = {
												ok: false,
												error:
													'Job caller context is missing. Re-save the job to refresh its execution context.',
												logs: [],
											}
											usageErrorName = usageErrorNameFromUnknown(
												execution.error,
											)
											completedOccurrence = true
										} else {
											const backgroundUser = yield* Effect.catchCause(
												legacy(
													'service.executeJobOnce.resolveBackgroundMcpUser',
													() =>
														resolveBackgroundMcpUser(
															input.env.APP_DB,
															input.job.userId,
														),
												),
												(cause) =>
													Effect.fail(
														markPreExecutionTransientError(Cause.squash(cause)),
													),
											)
											const orgRecord = yield* Effect.catchCause(
												legacy('service.executeJobOnce.getOrgById', () =>
													getOrgById(input.env.APP_DB, input.job.userId),
												),
												(cause) =>
													Effect.fail(
														markPreExecutionTransientError(Cause.squash(cause)),
													),
											)
											const orgBinding = yield* resolveJobRunOrgBinding({
												db: input.env.APP_DB,
												job: input.job,
												org: orgRecord,
												source: input.source,
											})
											const runtimeCallerContext =
												yield* resolveJobRuntimeCallerContext({
													env: input.env,
													job: input.job,
													callerContext: input.callerContext,
													backgroundUser,
													orgBinding,
												})
											const orgSlug =
												orgRecord?.slug?.trim() ||
												backgroundUser.username?.trim() ||
												null
											// Daily job-run quota before sandbox work so over-limit
											// ticks cost nothing. Failed attempts still count.
											yield* legacy(
												'service.executeJobOnce.consumeDailyEntitlement',
												() =>
													consumeDailyEntitlement({
														db: input.env.APP_DB,
														env: input.env,
														userId: input.job.userId,
														email: entitlementEmailForOwner(
															{ user: backgroundUser },
															input.job.userId,
														),
														resource: 'job_runs_per_day',
														orgBudget: orgBudgetForJobExecution({
															orgId: input.job.userId,
															orgSlug,
															source: input.source,
														}),
													}),
											)
											const result = yield* runRepoBackedJob({
												env: input.env,
												job: input.job,
												callerContext: runtimeCallerContext,
												source: input.source,
												repoCheckPolicyOverride: input.repoCheckPolicyOverride,
												waitUntil: input.waitUntil,
												runRecordHandle: input.runRecordHandle,
												idempotencyKey: input.idempotencyKey,
											})
											if (result.error) {
												const errorMessage = formatScheduledJobExecutionError(
													result.error,
												)
												// Claimed scheduled occurrences already retry
												// TransientJobExecutionError (D1 blips, DO isolate
												// resets including "instance is no longer active",
												// storage-estimate misses). Sandbox paths return those
												// as result.error instead of throwing, so promote them
												// here. Run-now without a claimed handle still
												// surfaces the error immediately.
												if (
													input.runRecordHandle &&
													isTransientJobExecutionError(result.error)
												) {
													return yield* Effect.fail(
														new TransientJobExecutionError(errorMessage, {
															cause: result.error,
														}),
													)
												}
												outcome = 'error'
												const namedExecutionError = createNamedExecutionError(
													result.error,
												)
												usageErrorName = usageErrorNameFromUnknown(
													namedExecutionError.name === 'TimeoutError'
														? namedExecutionError
														: result.error,
												)
											}
											execution = result.error
												? {
														ok: false,
														error: formatScheduledJobExecutionError(
															result.error,
														),
														logs: result.logs ?? [],
													}
												: {
														ok: true,
														result: result.result,
														logs: result.logs ?? [],
													}
											completedOccurrence = true
										}
									}),
								)

								finished = new Date(yield* Clock.currentTimeMillis)
								durationMs = Math.max(0, finished.valueOf() - started.valueOf())
								const userId = input.job.userId
								if (userId && completedOccurrence) {
									const billedActor = backgroundRunBilledActor(input.source)
									yield* legacy('service.executeJobOnce.recordUsage', () =>
										recordUsage(input.env, {
											userId,
											eventType: 'job_run',
											entityId: input.job.id,
											durationMs,
											outcome,
											...(usageErrorName ? { errorName: usageErrorName } : {}),
											actorUserId: billedActor?.userId ?? '',
											automationSource: billedActor ? '' : 'schedule',
										}),
									)
								}

								if (Exit.isFailure(attempt5)) {
									const error = Cause.squash(attempt5.cause)

									if (error instanceof TransientJobExecutionError) {
										return yield* Effect.fail(error)
									}
									if (
										input.runRecordHandle &&
										isTransientJobExecutionError(error)
									) {
										return yield* Effect.fail(
											new TransientJobExecutionError(
												formatScheduledJobExecutionError(error),
												{
													cause: error,
												},
											),
										)
									}
									outcome = 'error'
									usageErrorName = usageErrorNameFromUnknown(error)
									execution = {
										ok: false,
										error: formatScheduledJobExecutionError(error),
										logs: [],
									}
									// Daily job-run quota denials, account suspension, and org
									// access checks happen before sandbox work. Still return an
									// error outcome so schedules advance, but do not emit job_run
									// usage or else every denied tick inflates rollups.
									if (
										!isEntitlementLimitError(error) &&
										!isComputeOverageLimitError(error) &&
										!isBudgetLimitError(error) &&
										!isAccountSuspendedError(error) &&
										!(error instanceof JobOrgAccessError)
									) {
										completedOccurrence = true
									}
								}
							}
							if (!execution)
								return yield* Effect.die(
									new Error('A completed job must have an execution result.'),
								)
							return {
								execution,
								startedAt: started.toISOString(),
								finishedAt: finished.toISOString(),
								durationMs,
							}
						}),
					)
				},
			}
			return yield* legacy('service.executeJobOnce.withAccountWriteLease', () =>
				withAccountWriteLease(argument6),
			)
		})
	},
)

/**
 * No bundle exists yet for a job whose package needs npm dependencies. Right
 * after a publish that is the build still running, so claimed (scheduled)
 * runs retry; past the window it is a failed build and the run fails.
 */
function pendingPublishedJobBundleError(input: {
	entryPoint: string
	missingDependencies: ReadonlyArray<string>
	snapshotCreatedAt: string | null
	retryable: boolean
}) {
	const error = createPublishedRuntimeBundleMissingError({
		missingDependencies: input.missingDependencies,
		bundleLabel: `Saved package job "${input.entryPoint}"`,
	})
	const publishedAtMs = Date.parse(input.snapshotCreatedAt ?? '')
	const publishIsRecent =
		!Number.isFinite(publishedAtMs) ||
		Clock.Clock.defaultValue().currentTimeMillisUnsafe() - publishedAtMs <=
			pendingJobBundleRetryWindowMs
	if (!input.retryable || !publishIsRecent) return error
	return new TransientJobExecutionError(error.message, { cause: error })
}

const runRepoBackedJob = Effect.fn('service.runRepoBackedJob')(
	function* (input: {
		env: Env
		job: JobRecord
		callerContext: PersistedJobCallerContext
		source: RequestSource
		repoCheckPolicyOverride?: JobRepoCheckPolicy | null
		waitUntil?: (promise: Promise<unknown>) => void
		runRecordHandle?: RunRecordHandle | null
		idempotencyKey?: string | null
	}): Effect.fn.Return<ExecuteResult, unknown> {
		const resolved = yield* Effect.catchCause(
			resolvePublishedJobSource({
				env: input.env,
				userId: input.job.userId,
				job: input.job,
			}),
			(cause) =>
				Effect.sync(() =>
					((error: unknown) => {
						if (isTransientJobExecutionError(error)) {
							throw markPreExecutionTransientError(error)
						}
						return {
							error: formatJobError(error),
						}
					})(Cause.squash(cause)),
				),
		)
		if ('error' in resolved) {
			return {
				error: resolved.error,
				result: null,
				logs: [],
			}
		}
		const loadedArtifact = yield* Effect.catchCause(
			legacy(
				'service.runRepoBackedJob.loadPublishedBundleArtifactByIdentity',
				() =>
					loadPublishedBundleArtifactByIdentity({
						env: input.env,
						userId: input.job.userId,
						sourceId: input.job.sourceId,
						kind: 'job',
						artifactName: resolved.artifactName,
						entryPoint: resolved.entryPoint,
						commit: resolved.source.published_commit,
					}),
			),
			(cause) =>
				Effect.fail(markPreExecutionTransientError(Cause.squash(cause))),
		)
		const executeArtifact = (artifact: PublishedBundleArtifact) =>
			executePublishedJobArtifact({
				env: input.env,
				job: input.job,
				callerContext: input.callerContext,
				source: input.source,
				artifact,
				bypassLogs: [],
				waitUntil: input.waitUntil,
				runRecordHandle: input.runRecordHandle,
				idempotencyKey: input.idempotencyKey,
			})
		const artifact = loadedArtifact?.artifact
		if (
			artifact &&
			isPublishedBundleArtifactCurrentForCommit({
				artifact,
				rowPublishedCommit: loadedArtifact?.row?.publishedCommit,
				currentPublishedCommit: resolved.source.published_commit,
			}) &&
			// Pre-fix bundles that inline other packages rebuild once so each
			// package's fetch acts as that package (GHSA-5fv3-qv7j-rqf5). Without
			// this, a scheduled job keeps running the stored bundle and an inlined
			// dependency's fetch acts as the job's package.
			!(yield* legacy(
				'service.runRepoBackedJob.publishedArtifactNeedsPackageBindingRebuild',
				() =>
					publishedArtifactNeedsPackageBindingRebuild({
						artifact,
						sourceFiles: resolved.files,
					}),
			))
		) {
			return yield* executeArtifact(artifact)
		}
		// npm dependencies are only installed by publish, so the job cannot be
		// rebuilt here. A source without a serving pointer yet (publish has not
		// completed a rebuild since it was added) serves `published_commit`, which
		// moves before its targets are built: keep running the last saved bundle
		// for this job until publish replaces it.
		const missingDependencies = listMissingPublishedSourceInstalledDependencies(
			resolved.files,
		)
		if (missingDependencies.length > 0) {
			const lastSavedArtifact =
				loadedArtifact?.artifact == null &&
				resolved.source.serving_commit == null
					? yield* Effect.catchCause(
							legacy(
								'service.runRepoBackedJob.loadPublishedBundleArtifactByIdentity',
								() =>
									loadPublishedBundleArtifactByIdentity({
										env: input.env,
										userId: input.job.userId,
										sourceId: input.job.sourceId,
										kind: 'job',
										artifactName: resolved.artifactName,
										entryPoint: resolved.entryPoint,
									}),
							),
							(cause) =>
								Effect.fail(
									markPreExecutionTransientError(Cause.squash(cause)),
								),
						)
					: loadedArtifact
			if (lastSavedArtifact?.artifact) {
				logJobSchedulerEvent({
					event: 'job_bundle_previous_commit_served',
					userId: input.job.userId,
					jobId: input.job.id,
					sourceId: input.job.sourceId,
					artifactEntryPoint: lastSavedArtifact.row.entryPoint,
					artifactCacheHit: true,
					artifactPublishedCommit: lastSavedArtifact.artifact.publishedCommit,
					reason: 'bundle_pending_for_published_commit',
				})
				return yield* executeArtifact(lastSavedArtifact.artifact)
			}
			return yield* Effect.fail(
				pendingPublishedJobBundleError({
					entryPoint: resolved.entryPoint,
					missingDependencies,
					snapshotCreatedAt: resolved.snapshotCreatedAt,
					retryable: input.runRecordHandle != null,
				}),
			)
		}
		return yield* rebuildAndExecuteJobArtifact({
			env: input.env,
			job: input.job,
			callerContext: input.callerContext,
			source: input.source,
			sourceFiles: resolved.files,
			entryPoint: resolved.entryPoint,
			artifactName: resolved.artifactName,
			packageContext: resolved.packageContext,
			waitUntil: input.waitUntil,
			runRecordHandle: input.runRecordHandle,
			idempotencyKey: input.idempotencyKey,
		})
	},
)

/**
 * Run a job immediately for a signed-in clicker.
 *
 * Authorization (owner or a grant with `job:execute`) must already have
 * passed at the call site. Execution uses the job row's stored package
 * storage context so package secrets fill like a scheduled run. The clicker
 * is only attribution (`source`); their interactive callerContext must never
 * be written back onto the job row — that used to strip
 * `storageContext.packageId` and break every later scheduled tick until
 * republish.
 */
export const runJobNow = Effect.fn('service.runJobNow')(function* (input: {
	env: Env
	userId: OwnerId
	jobId: string
	callerContext?: McpCallerContext | null
	repoCheckPolicyOverride?: JobRepoCheckPolicy | null
	waitUntil?: (promise: Promise<unknown>) => void
}) {
	return yield* Effect.gen(function* () {
		const argument7 = {
			db: input.env.APP_DB,
			stableUserId: input.userId,
			env: input.env,
			write() {
				return runEdge(
					Effect.gen(function* () {
						const row = yield* legacy('service.runJobNow.getJobById', () =>
							jobsData(input.env).getJobById({
								userId: input.userId,
								jobId: input.jobId,
							}),
						)
						if (!row) {
							return yield* Effect.fail(
								new McpCallerError(`Job "${input.jobId}" was not found.`),
							)
						}
						if (isJobExpired(row.record)) {
							return yield* Effect.fail(
								new McpCallerError(
									`Job "${input.jobId}" expired at ${row.record.expiresAt} and cannot be run.`,
								),
							)
						}
						// Clicker lineage for attribution only; never for storage context.
						const source = runNowRequestSource(
							input.callerContext,
							row.record.id,
						)
						const storedCallerContext = row.callerContext
						if (!storedCallerContext) {
							return yield* Effect.fail(
								new McpCallerError(
									`Job "${input.jobId}" has no stored execution context. Re-publish the package to refresh it.`,
								),
							)
						}
						const outcome = yield* executeJobOnce({
							env: input.env,
							job: row.record,
							callerContext: storedCallerContext,
							source,
							repoCheckPolicyOverride: input.repoCheckPolicyOverride,
							waitUntil: input.waitUntil,
						})
						const updated = applyExecutionOutcome(row.record, outcome, {
							nextRunAt: computeNextRunAt({
								schedule: row.record.schedule,
								timezone: row.record.timezone,
								from: outcome.finishedAt,
							}),
						})
						// Outcome only: the run can take minutes, and saving the row read
						// before it would undo a turn-off, edit, or publish made meanwhile.
						yield* legacy('service.runJobNow.recordJobRunNowOutcome', () =>
							jobsData(input.env).recordJobRunNowOutcome({
								userId: input.userId,
								jobId: input.jobId,
								lastRunAt: outcome.finishedAt,
								lastRunStatus: updated.lastRunStatus,
								updatedAt: updated.updatedAt,
								nextRunAt: updated.nextRunAt,
								scheduleJson: JSON.stringify(row.record.schedule),
								timezone: row.record.timezone,
							}),
						)
						const current = yield* legacy('service.runJobNow.getJobById', () =>
							jobsData(input.env).getJobById({
								userId: input.userId,
								jobId: input.jobId,
							}),
						)
						const job = yield* hydrateJobViewFromRunLog({
							env: input.env,
							userId: input.userId,
							job: toJobView(current?.record ?? updated),
						})
						return {
							job,
							execution: outcome.execution,
						}
					}),
				)
			},
		}
		return yield* legacy('service.runJobNow.withAccountWriteLease', () =>
			withAccountWriteLease(argument7),
		)
	})
})

const resolveScheduledJobRunAttribution = Effect.fn(
	'service.resolveScheduledJobRunAttribution',
)(function* (input: { env: Env; job: JobRecord }) {
	const packageId = requirePackageIdFromJobId(input.job.id)
	const source = yield* legacy(
		'service.resolveScheduledJobRunAttribution.getEntitySourceByIdForUser',
		() =>
			getEntitySourceByIdForUser(input.env.APP_DB, {
				id: input.job.sourceId,
				userId: input.job.userId,
			}),
	)
	const publishedCommit =
		(source ? servingCommitForSource(source) : null) ??
		input.job.publishedCommit ??
		null
	if (source?.entity_kind !== 'package' || source.entity_id !== packageId) {
		return {
			sourceId: input.job.sourceId,
			publishedCommit,
			packageId: null,
			kodyId: null,
		}
	}
	const savedPackage = yield* legacy(
		'service.resolveScheduledJobRunAttribution.getSavedPackageById',
		() =>
			getSavedPackageById(input.env.APP_DB, {
				userId: input.job.userId,
				packageId,
			}),
	)
	return {
		sourceId: source.id,
		publishedCommit,
		packageId,
		kodyId: savedPackage?.kodyId ?? null,
	}
})

/**
 * Map executor / platform hung cancel text to the scheduled-job owner message.
 * The executor returns {@link workersHungExecutionMessage} for all surfaces;
 * job Activity / jobGet should name the scheduler path.
 */
function formatScheduledJobExecutionError(error: unknown): string {
	if (isWorkersHungRequestCanceledError(error)) {
		return scheduledJobHungExecutionMessage
	}
	const message = typeof error === 'string' ? error : formatJobError(error)
	if (message === workersHungExecutionMessage) {
		return scheduledJobHungExecutionMessage
	}
	return message
}

/**
 * The runs one scheduled tick starts: once per on enablement, as
 * its enabler, each with its own idempotency key; with none, nothing runs.
 */
const planScheduledJobRuns = Effect.fn('service.planScheduledJobRuns')(
	function* (input: {
		env: Env
		job: JobRecord
		idempotencyKey: string
	}): Effect.fn.Return<
		{
			runs: Array<{ source: RequestSource; idempotencyKey: string }>
			skipped: Array<EnablementSkip>
		},
		unknown
	> {
		const plan = yield* legacy(
			'service.planScheduledJobRuns.planEnablementRuns',
			() =>
				planEnablementRuns({
					env: input.env,
					orgId: input.job.userId,
					packageId: requirePackageIdFromJobId(input.job.id),
					trigger: { kind: 'cron', instanceId: input.job.id },
				}),
		)
		if (plan.runs.length === 0) {
			console.info('job-tick-skipped-no-enablement', {
				orgId: input.job.userId,
				jobId: input.job.id,
				skipped: plan.skipped,
			})
		}
		return {
			runs: plan.runs.map((enablement) => ({
				source: { kind: 'schedule', jobId: input.job.id, enablement },
				idempotencyKey: `${input.idempotencyKey}:enablement:${enablement.id}`,
			})),
			skipped: plan.skipped,
		}
	},
)

function noEnablementSkipError(input: {
	jobId: string
	jobName: string
	skipped: Array<EnablementSkip>
}): string {
	const pausedOnly =
		input.skipped.length > 0 &&
		input.skipped.every((skip) => skip.reason === 'paused')
	return buildNoEnablementSkipError({
		packageId: requirePackageIdFromJobId(input.jobId),
		jobName: input.jobName,
		reason: pausedOnly ? 'paused' : 'missing',
	})
}

const executeClaimedScheduledJob = Effect.fn(
	'service.executeClaimedScheduledJob',
)(function* (input: {
	env: Env
	row: JobRow
	claimToken: string
	scheduledFor: string
	waitUntil?: (promise: Promise<unknown>) => void
}): Effect.fn.Return<
	{
		outcome: JobExecutionOutcome | null
		skipped: Array<EnablementSkip>
	},
	unknown
> {
	const plan = yield* Effect.catchCause(
		planScheduledJobRuns({
			env: input.env,
			job: input.row.record,
			idempotencyKey: buildScheduledJobIdempotencyKey({
				jobId: input.row.record.id,
				scheduledFor: input.scheduledFor,
			}),
		}),
		(cause) => Effect.fail(markPreExecutionTransientError(Cause.squash(cause))),
	)
	if (plan.runs.length === 0) {
		return { outcome: null, skipped: plan.skipped }
	}
	let selected: JobExecutionOutcome | null = null
	for (const [index, run] of plan.runs.entries()) {
		// Enablement runs share one claim, and several background-budget runs
		// can outlast a single lease. Stop once another runner owns the slot;
		// finalization is fenced on the same token.
		if (index > 0) {
			const renewed = yield* Effect.gen(function* () {
				const argument8 = {
					userId: input.row.record.userId,
					jobId: input.row.id,
					claimToken: input.claimToken,
					nowMs: yield* Clock.currentTimeMillis,
				}
				return yield* legacy(
					'service.executeClaimedScheduledJob.renewClaimedJob',
					() => jobsData(input.env).renewClaimedJob(argument8),
				)
			})
			if (!renewed) break
		}
		const outcome = yield* executeClaimedScheduledJobRun({ ...input, ...run })
		if (!selected || selected.execution.ok) selected = outcome
	}
	if (!selected)
		return yield* Effect.fail(
			new Error('Expected at least one scheduled job run.'),
		)
	return { outcome: selected, skipped: [] }
})

/**
 * Nothing is on for this slot, so no package run is started. Surface the skip
 * on job observability (last_run_error / error_count) so jobGet does not look
 * armed and healthy.
 *
 * Order: renew the claim (fence superseded leases), record observability keyed
 * by the claimed slot, then settle. When RunLog is configured and the upsert
 * fails, retry shortly instead of advancing a recurring slot with a status-only
 * D1 row. Re-entry for the same slot does not increment counters again.
 */
const deferClaimedJobWithoutEnablement = Effect.fn(
	'service.deferClaimedJobWithoutEnablement',
)(function* (input: {
	env: Env
	userId: OwnerId
	row: JobRow
	claimToken: string
	now: Date
	skipped: Array<EnablementSkip>
}): Effect.fn.Return<
	{
		settled: boolean
		nextRunAt: string
		error: string
	},
	unknown
> {
	const { row } = input
	const store = jobsData(input.env)
	const scheduledFor = row.claimed_scheduled_for
	const nowIso = input.now.toISOString()
	const slotAt = scheduledFor ?? nowIso
	const error = noEnablementSkipError({
		jobId: row.id,
		jobName: row.record.name,
		skipped: input.skipped,
	})
	const stillHeld = yield* Effect.gen(function* () {
		const argument9 = {
			userId: input.userId,
			jobId: row.id,
			claimToken: input.claimToken,
			// Use wall clock: input.now is from runDueJobsForUser start and can lag.
			nowMs: yield* Clock.currentTimeMillis,
		}
		return yield* legacy(
			'service.deferClaimedJobWithoutEnablement.renewClaimedJob',
			() => store.renewClaimedJob(argument9),
		)
	})
	if (!stillHeld) {
		logJobSchedulerEvent({
			event: 'claim_lost_before_skip_transition',
			userId: input.userId,
			jobId: row.id,
			scheduleType: row.record.schedule.type,
			reason: 'fenced_claim_superseded',
		})
		return {
			settled: false,
			nextRunAt: row.record.nextRunAt,
			error,
		}
	}
	const existing = yield* getJobRunObservability({
		env: input.env,
		userId: input.userId,
		jobId: row.id,
	})
	const alreadyRecordedForSlot =
		existing?.lastRunAt === slotAt &&
		existing.lastRunStatus === 'error' &&
		existing.lastRunError === error
	const recorded = alreadyRecordedForSlot
		? existing
		: yield* upsertJobRunObservability({
				env: input.env,
				userId: input.userId,
				outcome: {
					jobId: row.id,
					status: 'error',
					ranAt: slotAt,
					error,
					durationMs: 0,
				},
			})
	const runLogConfigured = Boolean((input.env as Partial<Env>).RUN_LOG)
	if (runLogConfigured && !recorded) {
		const nextRunAt = computeJobRetryAt({
			now: input.now,
			retryCount: row.retry_count,
		})
		const settled = yield* legacy(
			'service.deferClaimedJobWithoutEnablement.retryClaimedJob',
			() =>
				store.retryClaimedJob({
					userId: input.userId,
					jobId: row.id,
					claimToken: input.claimToken,
					nextRunAt,
				}),
		)
		logJobSchedulerEvent({
			event: settled
				? 'scheduled_job_skip_observability_failed'
				: 'claim_lost_before_skip_transition',
			userId: input.userId,
			jobId: row.id,
			scheduleType: row.record.schedule.type,
			reason: settled
				? 'observability_upsert_failed'
				: 'fenced_claim_superseded',
			errorMessage: settled ? error : undefined,
		})
		return { settled, nextRunAt, error }
	}
	const nextRunAt = !scheduledFor
		? computeJobRetryAt({
				now: input.now,
				retryCount: row.retry_count,
			})
		: computeNextRunAtAfterOccurrence({
				schedule: row.record.schedule,
				timezone: row.record.timezone,
				scheduledFor,
			})
	const settled = !scheduledFor
		? yield* legacy(
				'service.deferClaimedJobWithoutEnablement.retryClaimedJob',
				() =>
					store.retryClaimedJob({
						userId: input.userId,
						jobId: row.id,
						claimToken: input.claimToken,
						nextRunAt,
					}),
			)
		: yield* legacy(
				'service.deferClaimedJobWithoutEnablement.finalizeClaimedJob',
				() =>
					store.finalizeClaimedJob({
						userId: input.userId,
						job: {
							...row.record,
							updatedAt: nowIso,
							lastRunAt: slotAt,
							lastRunStatus: 'error',
							lastRunError: error,
							nextRunAt,
						},
						claimToken: input.claimToken,
						scheduledFor,
					}),
			)
	logJobSchedulerEvent({
		event: settled
			? 'scheduled_job_skipped'
			: 'claim_lost_before_skip_transition',
		userId: input.userId,
		jobId: row.id,
		scheduleType: row.record.schedule.type,
		reason: settled ? 'no_enablement_on' : 'fenced_claim_superseded',
		errorMessage: settled ? error : undefined,
	})
	return { settled, nextRunAt, error }
})

const executeClaimedScheduledJobRun = Effect.fn(
	'service.executeClaimedScheduledJobRun',
)(function* (input: {
	env: Env
	row: JobRow
	scheduledFor: string
	source: RequestSource
	idempotencyKey: string
	waitUntil?: (promise: Promise<unknown>) => void
}): Effect.fn.Return<JobExecutionOutcome, unknown> {
	const { idempotencyKey } = input
	const attribution = yield* Effect.catchCause(
		resolveScheduledJobRunAttribution({
			env: input.env,
			job: input.row.record,
		}),
		(cause) => Effect.fail(markPreExecutionTransientError(Cause.squash(cause))),
	)
	const jobRequest = resolveScheduledJobRunRequest({
		callerContext: input.row.callerContext,
		source: input.source,
	})
	const claim = yield* claimRunRecord({
		env: input.env,
		userId: input.row.record.userId,
		request: jobRequest,
		context: {
			surface: 'job',
			name: input.row.record.name,
			jobId: input.row.record.id,
			storageId: input.row.record.storageId,
			sourceId: attribution.sourceId,
			publishedCommit: attribution.publishedCommit,
			packageId: attribution.packageId,
			kodyId: attribution.kodyId,
			idempotencyKey,
			metadata: {
				trigger: jobRunTriggerForContext({ idempotencyKey }),
				scheduledFor: input.scheduledFor,
			},
		},
	})
	{
		const attempt10 = yield* Effect.exit(
			Effect.gen(function* () {
				const outcome = yield* executeOrReplayScheduledJobRun({
					claim,
					execute: (handle) =>
						runEdge(
							Effect.gen(function* () {
								return yield* executeJobOnce({
									env: input.env,
									job: input.row.record,
									source: input.source,
									callerContext: resolveScheduledJobCallerContext({
										callerContext: input.row.callerContext,
									}),
									waitUntil: input.waitUntil,
									runRecordHandle: handle,
									idempotencyKey,
								})
							}),
						),
				})
				if (claim?.claimed) {
					const retained = yield* Effect.catchCause(
						getRunRecord({
							env: input.env,
							userId: claim.handle.userId,
							runId: claim.handle.id,
						}),
						() => Effect.succeed(null),
					)
					if (!retained || retained.run.status === 'running') {
						yield* finishRunRecord({
							env: input.env,
							handle: claim.handle,
							status: outcome.execution.ok ? 'success' : 'error',
							logs: outcome.execution.logs,
							...(outcome.execution.ok
								? { result: outcome.execution.result }
								: { error: outcome.execution.error }),
						})
					}
				}
				return outcome
			}),
		)
		if (Exit.isFailure(attempt10)) {
			const error = Cause.squash(attempt10.cause)

			if (claim?.claimed && error instanceof TransientJobExecutionError) {
				yield* abandonRunRecord({
					env: input.env,
					handle: claim.handle,
				})
			}
			return yield* Effect.fail(error)
		}
		return attempt10.value
	}
})

export const runDueJobsForUser = Effect.fn('service.runDueJobsForUser')(
	function* (input: {
		env: Env
		userId: OwnerId
		now?: Date
		waitUntil?: (promise: Promise<unknown>) => void
	}) {
		// Owner notices for jobs the scheduler turned off. Sent after the account
		// write lease is released so email delivery never holds it.
		const autoDisabledNotices: Array<
			Parameters<typeof notifyOwnersOfJobAutoDisabled>[0]
		> = []
		{
			const attempt11 = yield* Effect.exit(
				Effect.gen(function* () {
					return {
						kind: 'return' as const,
						value: yield* runDueJobsForUserUnderLease(
							input,
							autoDisabledNotices,
						),
					}
				}),
			)

			if (autoDisabledNotices.length > 0) {
				const sending = Effect.all(
					autoDisabledNotices.flatMap((notice) => [
						notifyOwnersOfJobAutoDisabled(notice),
						recordToggleAudit({
							env: notice.env,
							orgId: notice.ownerId,
							resource: 'job',
							resourceId: notice.jobId,
							name: notice.jobName,
							from: 'on',
							to: 'off',
							source: 'scheduler',
							actor: automationToggleActor(),
							reason: notice.reason,
						}),
					]),
					{ concurrency: 'unbounded' },
				)
				if (input.waitUntil) input.waitUntil(runEdge(sending))
				else yield* sending
			}

			if (Exit.isFailure(attempt11)) {
				const error = Cause.squash(attempt11.cause)

				// Deletion fences user-owned writes, so there is nothing to run. Report
				// a skip so the JobManager defers instead of Cloudflare retrying.
				if (error instanceof AccountDeletionInProgressError) {
					logJobSchedulerEvent({
						event: 'run_due_jobs_skipped',
						userId: input.userId,
						dueJobCount: 0,
						reason: 'account_deleted',
					})
					return {
						dueJobCount: 0,
						successCount: 0,
						errorCount: 0,
						jobOutcomes: [] satisfies Array<SchedulerJobOutcomeLog>,
						skippedReason: 'account_deleted' as const,
					}
				}
				return yield* Effect.fail(error)
			}
			return attempt11.value.value
		}
	},
)

const runDueJobsForUserUnderLease = Effect.fn(
	'service.runDueJobsForUserUnderLease',
)(function* (
	input: {
		env: Env
		userId: OwnerId
		now?: Date
		waitUntil?: (promise: Promise<unknown>) => void
	},
	autoDisabledNotices: Array<
		Parameters<typeof notifyOwnersOfJobAutoDisabled>[0]
	>,
) {
	return yield* Effect.gen(function* () {
		const argument14 = {
			db: input.env.APP_DB,
			stableUserId: input.userId,
			env: input.env,
			write() {
				return runEdge(
					Effect.gen(function* () {
						const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
						const nowIso = now.toISOString()
						yield* legacy(
							'service.runDueJobsForUserUnderLease.disableExpiredJobsForUser',
							() =>
								jobsData(input.env).disableExpiredJobsForUser({
									userId: input.userId,
									nowIso,
								}),
						)
						const dueRows = yield* legacy(
							'service.runDueJobsForUserUnderLease.listDueJobs',
							() =>
								jobsData(input.env).listDueJobs({
									userId: input.userId,
									nowIso,
								}),
						)
						if (dueRows.length === 0) {
							logJobSchedulerEvent({
								event: 'run_due_jobs_empty',
								userId: input.userId,
								dueJobCount: 0,
								reason: 'no_due_jobs',
							})
							return {
								dueJobCount: 0,
								successCount: 0,
								errorCount: 0,
								jobOutcomes: [] satisfies Array<SchedulerJobOutcomeLog>,
							}
						}
						let claimedJobCount = 0
						let successCount = 0
						let errorCount = 0
						const jobOutcomes: Array<SchedulerJobOutcomeLog> = []
						for (const dueRow of dueRows) {
							const claimToken = crypto.randomUUID()
							const claimNow =
								input.now ?? new Date(yield* Clock.currentTimeMillis)
							const row = yield* legacy(
								'service.runDueJobsForUserUnderLease.claimJob',
								() =>
									jobsData(input.env).claimJob({
										userId: input.userId,
										jobId: dueRow.id,
										nowMs: claimNow.valueOf(),
										claimToken,
									}),
							)
							const scheduledFor = row?.claimed_scheduled_for
							if (!row || !scheduledFor) continue
							claimedJobCount += 1
							{
								const attempt12 = yield* Effect.exit(
									Effect.gen(function* () {
										const claimed = yield* executeClaimedScheduledJob({
											env: input.env,
											row,
											claimToken,
											scheduledFor,
											waitUntil: input.waitUntil,
										})
										const scheduledOutcome = claimed.outcome
										if (!scheduledOutcome) {
											const skipped = yield* deferClaimedJobWithoutEnablement({
												env: input.env,
												userId: input.userId,
												row,
												claimToken,
												now,
												skipped: claimed.skipped,
											})
											if (skipped.settled) {
												errorCount += 1
												jobOutcomes.push({
													jobId: row.id,
													scheduleType: row.record.schedule.type,
													outcome: 'failure',
													nextRunAt: skipped.nextRunAt,
													deleted: false,
													error: skipped.error,
												})
											}
											return { kind: 'continue' as const }
										}
										const result = yield* processDueJobs({
											jobs: [row.record],
											now,
											scheduledFor,
											executeJob() {
												return runEdge(
													Effect.sync(() => {
														return scheduledOutcome
													}),
												)
											},
										})
										const updated = result.saveJobs[0]
										if (!updated) {
											return yield* Effect.fail(
												new Error(
													`Scheduled job "${row.id}" produced no final job state.`,
												),
											)
										}
										const finalized = yield* legacy(
											'service.runDueJobsForUserUnderLease.finalizeClaimedJob',
											() =>
												jobsData(input.env).finalizeClaimedJob({
													userId: input.userId,
													job: updated,
													claimToken,
													scheduledFor: row.claimed_scheduled_for,
												}),
										)
										if (!finalized) {
											// Ordinary edits clear claim_token; lease reclaim can
											// also supersede this runner. The fence worked — do not
											// fail the alarm or abort remaining due jobs.
											logJobSchedulerEvent({
												event: 'claim_lost_before_finalization',
												userId: input.userId,
												jobId: row.id,
												scheduleType: row.record.schedule.type,
												reason: 'fenced_claim_superseded',
											})
											return { kind: 'continue' as const }
										}
										successCount += result.successCount
										errorCount += result.errorCount
										jobOutcomes.push(...result.jobOutcomes)
										if (!updated.enabled) {
											// The scheduler turned a recurring job off (it could not
											// compute the next run). Nobody on the account did this, so
											// say why and tell the owners.
											const rescheduleError = result.jobOutcomes.find(
												(entry) => entry.rescheduleError,
											)?.rescheduleError
											autoDisabledNotices.push({
												env: input.env,
												ownerId: input.userId,
												jobId: row.id,
												jobName: row.record.name,
												reason: rescheduleFailedDisabledReason(rescheduleError),
											})
										}
									}),
								)
								if (Exit.isFailure(attempt12)) {
									const error = Cause.squash(attempt12.cause)

									if (isWorkersHungRequestCanceledError(error)) {
										// A never-settling job emptied the sandbox event loop;
										// Cloudflare canceled the host request. Prefer settling
										// this claim as a visible failure over aborting the alarm
										// (which strands `running` rows and CF-retries the hang).
										const settled = yield* Effect.gen(function* () {
											const argument13 = {
												env: input.env,
												userId: input.userId,
												row,
												claimToken,
												now:
													input.now ?? new Date(yield* Clock.currentTimeMillis),
											}
											return yield* settleClaimedScheduledJobAsHungFailure(
												argument13,
											)
										})
										if (settled.settled) {
											errorCount += 1
											jobOutcomes.push({
												jobId: row.id,
												scheduleType: row.record.schedule.type,
												outcome: 'failure',
												nextRunAt: settled.nextRunAt,
												deleted: false,
												error: settled.error,
											})
										}
										continue
									}
									if (!(error instanceof TransientJobExecutionError)) {
										return yield* Effect.fail(error)
									}
									const retryAt = computeJobRetryAt({
										now: input.now ?? new Date(yield* Clock.currentTimeMillis),
										retryCount: row.retry_count,
									})
									const retried = yield* legacy(
										'service.runDueJobsForUserUnderLease.retryClaimedJob',
										() =>
											jobsData(input.env).retryClaimedJob({
												userId: input.userId,
												jobId: row.id,
												claimToken,
												nextRunAt: retryAt,
											}),
									)
									if (!retried) {
										logJobSchedulerEvent({
											event: 'claim_lost_before_retry_transition',
											userId: input.userId,
											jobId: row.id,
											scheduleType: row.record.schedule.type,
											reason: 'fenced_claim_superseded',
										})
										continue
									}
									errorCount += 1
									jobOutcomes.push({
										jobId: row.id,
										scheduleType: row.record.schedule.type,
										outcome: 'failure',
										nextRunAt: retryAt,
										deleted: false,
										error: error.message,
									})
								} else {
									if (attempt12.value?.kind === 'continue') {
										continue
									}
								}
							}
						}
						return {
							dueJobCount: claimedJobCount,
							successCount,
							errorCount,
							jobOutcomes,
						}
					}),
				)
			},
		}
		return yield* legacy(
			'service.runDueJobsForUserUnderLease.withAccountWriteLease',
			() => withAccountWriteLease(argument14),
		)
	})
})

/**
 * After Cloudflare cancels a hung HOST request, JobManager calls this on a
 * fresh RPC so actively claimed scheduled jobs are recorded as failures,
 * stranded `running` run rows are finished, and the next alarm can arm.
 */
export const settleHungDueJobsForUser = Effect.fn(
	'service.settleHungDueJobsForUser',
)(function* (input: {
	env: Env
	userId: OwnerId
	now?: Date
}): Effect.fn.Return<
	{
		settledCount: number
		jobOutcomes: Array<SchedulerJobOutcomeLog>
	},
	unknown
> {
	return yield* Effect.gen(function* () {
		const argument15 = {
			db: input.env.APP_DB,
			stableUserId: input.userId,
			env: input.env,
			write() {
				return runEdge(
					Effect.gen(function* () {
						const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
						const rows = yield* legacy(
							'service.settleHungDueJobsForUser.listJobsForUser',
							() =>
								jobsData(input.env).listJobsForUser({
									userId: input.userId,
								}),
						)
						const claimedRows = rows.filter(
							(row) =>
								typeof row.claim_token === 'string' &&
								row.claim_token.length > 0 &&
								typeof row.claimed_scheduled_for === 'string' &&
								row.claimed_scheduled_for.length > 0,
						)
						const jobOutcomes: Array<SchedulerJobOutcomeLog> = []
						let settledCount = 0
						for (const row of claimedRows) {
							const settled = yield* settleClaimedScheduledJobAsHungFailure({
								env: input.env,
								userId: input.userId,
								row,
								claimToken: row.claim_token!,
								now,
							})
							if (!settled.settled) continue
							settledCount += 1
							jobOutcomes.push({
								jobId: row.id,
								scheduleType: row.record.schedule.type,
								outcome: 'failure',
								nextRunAt: settled.nextRunAt,
								deleted: false,
								error: settled.error,
							})
						}
						logJobSchedulerEvent({
							event: 'settle_hung_due_jobs',
							userId: input.userId,
							dueJobCount: claimedRows.length,
							errorCount: settledCount,
							reason:
								settledCount === 0
									? 'no_claimed_jobs'
									: 'settled_hung_claimed_jobs',
							...summarizeSchedulerJobOutcomes(jobOutcomes),
						})
						return { settledCount, jobOutcomes }
					}),
				)
			},
		}
		return yield* legacy(
			'service.settleHungDueJobsForUser.withAccountWriteLease',
			() => withAccountWriteLease(argument15),
		)
	})
})

const settleClaimedScheduledJobAsHungFailure = Effect.fn(
	'service.settleClaimedScheduledJobAsHungFailure',
)(function* (input: {
	env: Env
	userId: OwnerId
	row: JobRow
	claimToken: string
	now: Date
}): Effect.fn.Return<
	{ settled: boolean; nextRunAt: string; error: string },
	unknown
> {
	const { row, claimToken } = input
	const error = scheduledJobHungExecutionMessage
	const scheduledFor = row.claimed_scheduled_for
	const occurrenceIdempotencyKeyPrefix =
		scheduledFor == null
			? null
			: buildScheduledJobIdempotencyKey({
					jobId: row.id,
					scheduledFor,
				})
	const nowIso = input.now.toISOString()
	const startedAt = row.running_since ?? nowIso
	const durationMs = Math.max(
		0,
		input.now.valueOf() - new Date(startedAt).valueOf(),
	)
	const slotAt = scheduledFor ?? nowIso
	// finishRunRecord already increments job_run_observability for terminal
	// job runs. Only upsert when no occurrence run was finished, so a stranded
	// claim without a running row still gets lastRunError without double-count.
	let finishedOccurrenceRun = false
	if (occurrenceIdempotencyKeyPrefix) {
		// Scheduled ticks persist one run per enablement under
		// `${base}:enablement:${id}`; exact base-key lookup misses those.
		// Fail closed on list/finish errors: never finalize the claim while a
		// matching running row may still be open in Activity.
		let cursor: string | null = null
		let unfinishedOccurrenceRun = false
		{
			const attempt16 = yield* Effect.exit(
				Effect.gen(function* () {
					do {
						const page = yield* listRunRecords({
							env: input.env,
							userId: input.userId,
							filter: {
								surface: 'job',
								status: 'running',
								jobId: row.id,
							},
							limit: runRecordMaxPageSize,
							cursor,
						})
						for (const running of page.runs) {
							const runKey = running.idempotencyKey?.trim()
							if (
								runKey == null ||
								!(
									runKey === occurrenceIdempotencyKeyPrefix ||
									runKey.startsWith(`${occurrenceIdempotencyKeyPrefix}:`)
								)
							) {
								continue
							}
							const handle: RunRecordHandle = {
								id: running.id,
								userId: input.userId,
								startedAt: running.startedAt,
								persistence: runPersistenceForContext({
									surface: 'job',
									idempotencyKey: runKey,
								}),
								context: {
									surface: 'job',
									name: running.name,
									jobId: running.jobId ?? row.id,
									storageId: running.storageId,
									sourceId: running.sourceId,
									publishedCommit: running.publishedCommit,
									packageId: running.packageId,
									kodyId: running.kodyId,
									idempotencyKey: runKey,
									metadata: running.metadata,
								},
							}
							const finished = yield* Effect.catchCause(
								finishRunRecord({
									env: input.env,
									handle,
									status: 'error',
									error,
								}),
								(cause) =>
									Effect.sync(() =>
										((finishError: unknown) => {
											console.warn(
												'scheduled-job-hung-run-finish-failed',
												finishError,
											)
											return false
										})(Cause.squash(cause)),
									),
							)
							if (finished) finishedOccurrenceRun = true
							else unfinishedOccurrenceRun = true
						}
						cursor = page.nextCursor
					} while (cursor)
				}),
			)
			if (Exit.isFailure(attempt16)) {
				const listError = Cause.squash(attempt16.cause)

				console.warn('scheduled-job-hung-run-list-failed', listError)
				return {
					settled: false,
					nextRunAt: scheduledFor ?? nowIso,
					error,
				}
			}
		}
		if (unfinishedOccurrenceRun) {
			return {
				settled: false,
				nextRunAt: scheduledFor ?? nowIso,
				error,
			}
		}
	}
	if (!finishedOccurrenceRun) {
		yield* Effect.catchCause(
			upsertJobRunObservability({
				env: input.env,
				userId: input.userId,
				outcome: {
					jobId: row.id,
					status: 'error',
					ranAt: slotAt,
					error,
					durationMs,
				},
			}),
			(cause) =>
				Effect.sync(() =>
					((observabilityError: unknown) => {
						console.warn(
							'scheduled-job-hung-observability-failed',
							observabilityError,
						)
					})(Cause.squash(cause)),
				),
		)
	}
	const outcome: JobExecutionOutcome = {
		execution: { ok: false, error, logs: [] },
		startedAt,
		finishedAt: nowIso,
		durationMs,
	}
	if (!scheduledFor) {
		const nextRunAt = computeJobRetryAt({
			now: input.now,
			retryCount: row.retry_count,
		})
		const settled = yield* legacy(
			'service.settleClaimedScheduledJobAsHungFailure.retryClaimedJob',
			() =>
				jobsData(input.env).retryClaimedJob({
					userId: input.userId,
					jobId: row.id,
					claimToken,
					nextRunAt,
				}),
		)
		logJobSchedulerEvent({
			event: settled
				? 'scheduled_job_hung_settled'
				: 'claim_lost_before_hung_settle',
			userId: input.userId,
			jobId: row.id,
			scheduleType: row.record.schedule.type,
			reason: settled ? 'workers_hung_request' : 'fenced_claim_superseded',
			errorMessage: settled ? error : undefined,
		})
		return { settled, nextRunAt, error }
	}
	const updated = applyExecutionOutcome(row.record, outcome, {
		updatedAt: nowIso,
		nextRunAt: computeNextRunAtAfterOccurrence({
			schedule: row.record.schedule,
			timezone: row.record.timezone,
			scheduledFor,
		}),
	})
	const finalized = yield* legacy(
		'service.settleClaimedScheduledJobAsHungFailure.finalizeClaimedJob',
		() =>
			jobsData(input.env).finalizeClaimedJob({
				userId: input.userId,
				job: updated,
				claimToken,
				scheduledFor,
			}),
	)
	logJobSchedulerEvent({
		event: finalized
			? 'scheduled_job_hung_settled'
			: 'claim_lost_before_hung_settle',
		userId: input.userId,
		jobId: row.id,
		scheduleType: row.record.schedule.type,
		reason: finalized ? 'workers_hung_request' : 'fenced_claim_superseded',
		errorMessage: finalized ? error : undefined,
	})
	return {
		settled: Boolean(finalized),
		nextRunAt: updated.nextRunAt,
		error,
	}
})

export const getNextRunnableJob = Effect.fn('service.getNextRunnableJob')(
	function* (input: { env: Env; userId: OwnerId; now?: Date }) {
		const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
		const nowIso = now.toISOString()
		yield* legacy('service.getNextRunnableJob.disableExpiredJobsForUser', () =>
			jobsData(input.env).disableExpiredJobsForUser({
				userId: input.userId,
				nowIso,
			}),
		)
		const row = yield* legacy('service.getNextRunnableJob', () =>
			jobsData(input.env).getNextRunnableJob({
				userId: input.userId,
				nowIso,
			}),
		)
		return row
			? {
					...row.record,
					nextRunAt: row.schedulerWakeAt,
				}
			: null
	},
)
