import { reportedCallerModulesForArtifact } from '#worker/package-runtime/module-graph-artifacts.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { ContextRunDeferral } from '#worker/execution-contexts/automation-execution.ts'
import {
	servingCommitForSource,
	toServingSourceView,
} from '#worker/repo/serving-commit.ts'
import { publishedArtifactNeedsPackageBindingRebuild } from '#worker/package-runtime/pre-binding-artifact-repair.ts'
import {
	changedJobFields,
	jobAuditActions,
	recordJobAudit,
	recordJobRunAudit,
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
import { McpCallerError } from '#worker/errors/caller-error.ts'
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
import { areCronEnablementsOff } from '#worker/enablements/repo.ts'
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
	createRunRecordHandle,
	ensureRunRecordStarted,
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
import {
	maxDueJobsPerAlarm,
	type JobRow,
} from '@kody-internal/shared/jobs/repo.ts'
import { jobsData } from './jobs-data.ts'
import {
	committedJobTransfers,
	jobOwnershipCommitted,
	pendingJobTransfersForTarget,
} from '#worker/org-transfer/staging-journal.ts'
import {
	buildScheduledJobIdempotencyKey,
	computeJobRetryAt,
	executeOrReplayScheduledJobRun,
	isTransientJobExecutionError,
	markPreExecutionTransientError,
	pendingJobBundleRetryWindowMs,
	resolveScheduledJobCallerContext,
	resolveScheduledJobRunRequestForOwner,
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
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { entitlementEmailForOwner } from '#worker/request-context/owner-id.ts'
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
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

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

async function buildPublishedJobBundle(input: {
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
	const { buildKodyModuleBundle } =
		await import('#worker/package-runtime/module-graph.ts')
	return await buildKodyModuleBundle({
		...input,
		recordCredentialImports: true,
	})
}

async function persistPublishedJobBundleArtifact(input: {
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
	const row = await getEntitySourceById(input.env.APP_DB, input.sourceId)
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
	const bundle = await buildPublishedJobBundle({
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
		...(bundle.credentialImports !== undefined && {
			credentialImports: bundle.credentialImports,
		}),
		packageContext: input.packageContext ?? null,
		createdAt: new Date().toISOString(),
	}
	await persistPublishedBundleArtifact({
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
		credentialImports: bundle.credentialImports,
		packageContext: input.packageContext ?? null,
	})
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
}

async function rebuildAndExecuteJobArtifact(input: {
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
		throw new Error('Repo-backed job source is missing.')
	}
	const artifact = await persistPublishedJobBundleArtifact({
		env: input.env,
		job: input.job,
		callerContext: input.callerContext,
		sourceId: input.job.sourceId,
		sourceFiles: input.sourceFiles,
		entryPoint: input.entryPoint,
		artifactName: input.artifactName,
		packageContext: input.packageContext ?? null,
	}).catch((error: unknown) => {
		throw markPreExecutionTransientError(error)
	})
	if (!artifact) {
		throw new Error(
			`Published bundle artifact for job "${input.job.id}" could not be persisted.`,
		)
	}
	return await executePublishedJobArtifact({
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
}

async function executePublishedJobArtifact(input: {
	env: Env
	job: JobRecord
	callerContext: PersistedJobCallerContext
	source: RequestSource
	artifact: PublishedBundleArtifact
	bypassLogs: Array<string>
	waitUntil?: (promise: Promise<unknown>) => void
	runRecordHandle?: RunRecordHandle | null
	idempotencyKey?: string | null
}): Promise<ExecuteResult> {
	const row = await getEntitySourceById(
		input.env.APP_DB,
		input.job.sourceId,
	).catch((error: unknown) => {
		throw markPreExecutionTransientError(error)
	})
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
	if (input.runRecordHandle?.context.metadata?.trigger === 'manual') {
		Object.assign(input.runRecordHandle.context, runRecord)
	}
	// Avoid a top-level jobs -> package-invocations cycle during capability
	// registry initialization.
	const { resolvePackageAutomationRouting } =
		await import('#worker/package-invocations/automation-routing.ts')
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
	return await runBundledModuleWithRegistry(
		input.env,
		callerContext,
		{
			mainModule: input.artifact.mainModule,
			modules: input.artifact.modules,
			reportedCallerModules: reportedCallerModulesForArtifact(input.artifact),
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
			packageRealtime: true,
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
	).then((result) => ({
		...result,
		logs: [...input.bypassLogs, ...(result.logs ?? [])],
	}))
}

export async function createPackageJobCallerContext(input: {
	env: Env
	db: D1Database
	baseUrl: string
	/** Package storage OwnerId (person or team org). */
	userId: OwnerId
	packageId: string
}): Promise<PersistedJobCallerContext> {
	const user = await resolveBackgroundMcpUser(input.db, input.userId)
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
}

class JobOrgAccessError extends Error {
	override readonly name = 'JobOrgAccessError'
}

/**
 * The org binding a run executes under, resolved from APP_DB at run time.
 * The persisted blob's binding (and role) is never authoritative: the job's
 * org must be live, and a run-now actor or enabler must still hold access to
 * it. Legacy schedule runs carry no actor, so their binding has no role,
 * exactly as a fresh schedule tick derives it.
 * Permanent: legacy equal-id orgs stay keyed at their stable user id indefinitely (ADR 0063).
 */
async function resolveJobRunOrgBinding(input: {
	db: D1Database
	job: JobRecord
	org: OrgRecord | null
	source: RequestSource
}): Promise<RequestOrgBinding> {
	if (!input.org) {
		throw new JobOrgAccessError(
			`Job "${input.job.id}" belongs to an organization that is no longer active.`,
		)
	}
	const org = { id: ownerIdFromStored(input.org.id), slug: input.org.slug }
	const actor = backgroundRunBilledActor(input.source)
	if (!actor) return { org, role: null }
	const binding = await loadOrgBindingForOrg(input.db, actor.userId, org.id)
	if (!binding) {
		throw new JobOrgAccessError(
			`Job "${input.job.id}" cannot run: ${input.source.kind === 'inherited' ? 'the requesting person' : 'its enabler'} no longer has access to its organization.`,
		)
	}
	return binding
}

async function resolveJobRuntimeCallerContext(input: {
	env: Env
	job: JobRecord
	callerContext: PersistedJobCallerContext
	backgroundUser: NonNullable<PersistedJobCallerContext['user']>
	orgBinding: RequestOrgBinding
}): Promise<PersistedJobCallerContext & { orgBinding: RequestOrgBinding }> {
	return {
		...input.callerContext,
		executionOrigin: 'background',
		user: input.backgroundUser,
		orgBinding: input.orgBinding,
		storageContext: {
			sessionId: input.callerContext.storageContext?.sessionId ?? null,
			appId: input.callerContext.storageContext?.appId ?? null,
			packageId: input.callerContext.storageContext?.packageId ?? null,
			storageId: input.job.storageId,
		},
		repoContext: input.callerContext.repoContext ?? null,
	}
}

/**
 * Sync a package's jobs to one commit's manifest: the commit about to serve
 * (`commit`), or the serving commit. Jobs follow the code everyone runs, so a
 * build still running or held for approval never adds, removes, or rewrites
 * them.
 */
export async function syncPublishedPackageJobs(input: {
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
	} = await import('#worker/package-registry/source.ts')
	const loaded = input.commit
		? await loadPackageManifestBySourceId({ ...input, commit: input.commit })
		: await loadServingPackageManifestBySourceId(input)
	const changed = await syncPackageJobsForPackage({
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
		await syncJobManagerAlarm({ env: input.env, userId: input.userId })
	}
	return changed
}

export async function syncPackageJobsForPackage(input: {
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
	return await withAccountWriteLease({
		db: input.env.APP_DB,
		ownerId: input.userId,
		env: input.env,
		async write() {
			const desiredJobs = input.manifest.kody.jobs ?? {}
			const existingRows = await jobsData(input.env).listJobsForUser({
				userId: input.userId,
			})
			const packageRows = existingRows.filter(
				(row) => row.source_id === input.sourceId,
			)
			if (
				!(await jobOwnershipCommitted(
					input.env.APP_DB,
					input.userId,
					packageRows,
				))
			) {
				throw new Error(
					'Package jobs are moving between organizations. Retry publishing after the transfer finishes.',
				)
			}
			// Nothing to create, update, or remove: skip the owner lookup.
			if (Object.keys(desiredJobs).length === 0 && packageRows.length === 0) {
				return false
			}
			const callerContext = await createPackageJobCallerContext({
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
				await assertWithinEntitlement({
					db: input.env.APP_DB,
					userId: input.userId,
					email: entitlementEmailForOwner(callerContext, input.userId),
					resource: 'scheduled_jobs',
					requested: jobsToCreate,
					getCurrent: async () =>
						Math.max(
							0,
							(await jobsData(input.env).countJobsForUser({
								userId: input.userId,
							})) - jobsToRemove,
						),
				})
			}
			const entitlement = await getCachedUserEntitlement(input.env.APP_DB, {
				userId: input.userId,
				email: entitlementEmailForOwner(callerContext, input.userId),
			})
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
			const now = new Date().toISOString()
			let schedulerStateChanged = false
			const jobAudits: Array<Parameters<typeof recordJobAudit>[1]> = []
			const ensureOwnerEnablement = async (job: {
				id: string
				name: string
				enabled: boolean
				isCreate: boolean
			}) => {
				// Create (including disabled): insert owner cron enablement so a
				// later job enable runs without a separate enablementEnable.
				// Existing rows: only repair enablements for jobs that are still
				// enabled. Never insert/reactivate enablements for a disabled
				// job on republish — that re-fired Kent's morning-briefing
				// crons after stamp migration (#3836).
				if (!job.isCreate && !job.enabled) return
				await ensureOwnerCronEnablementForJob({
					db: input.env.APP_DB,
					orgId: input.userId,
					jobId: job.id,
					jobName: job.name,
					packageId: input.packageId,
					enablerUserId: input.actorUserId,
					enablerCredential: input.actorCredential ?? null,
					now,
				})
			}

			// Flush in finally: jobs before a failing one already committed.
			try {
				for (const [jobName, definition] of Object.entries(desiredJobs)) {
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
							const refreshed = await jobsData(
								input.env,
							).refreshPackageJobIdentityIfCurrent({
								expected: existing,
								userId: input.userId,
								jobId: existing.record.id,
								sourceId: input.sourceId,
								publishedCommit,
								callerContextJson,
								updatedAt: now,
							})
							if (!refreshed) {
								throw new Error(
									`Package job "${existing.record.id}" changed during publish. Retry publishing.`,
								)
							}
							await ensureOwnerEnablement({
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
						const didUpdate = await jobsData(input.env).updateJobIfCurrent({
							expected: existing,
							userId: input.userId,
							job: updated,
							callerContextJson,
						})
						if (!didUpdate) {
							throw new Error(
								`Package job "${updated.id}" changed during publish. Retry publishing.`,
							)
						}
						const changedFields = changedJobFields(existing.record, updated)
						if (changedFields.length > 0) {
							jobAudits.push({
								orgId: input.userId,
								jobId: updated.id,
								name: jobName,
								action: jobAuditActions.updated,
								fields: changedFields,
							})
						}
						await ensureOwnerEnablement({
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
					await ensureOwnerEnablement({
						id: created.id,
						name: jobName,
						enabled,
						isCreate: true,
					})
					await jobsData(input.env).insertJob({
						userId: input.userId,
						job: created,
						callerContextJson,
					})
					jobAudits.push({
						orgId: input.userId,
						jobId: created.id,
						name: jobName,
						action: jobAuditActions.created,
						enabled,
					})
					await stampFirstJob(
						input.env.APP_DB,
						{ stableUserId: input.userId, at: now },
						input.env,
					)
					schedulerStateChanged = true
				}

				for (const row of packageRows) {
					if (desiredNames.has(row.name)) continue
					const deleted = await jobsData(input.env).deleteJobIfCurrent({
						userId: input.userId,
						jobId: row.id,
						expected: row,
					})
					if (!deleted) {
						throw new Error(
							`Package job "${row.id}" changed during publish. Retry publishing.`,
						)
					}
					jobAudits.push({
						orgId: input.userId,
						jobId: row.id,
						name: row.name,
						action: jobAuditActions.deleted,
					})
					await deleteJobVector(input.env, row.id, input.userId)
					schedulerStateChanged = true
				}
			} finally {
				const writer =
					jobAudits.length > 0
						? optionalOrgAuditWriter(input.env, {
								userId: input.actorUserId ?? null,
							})
						: null
				for (const audit of jobAudits) await recordJobAudit(writer, audit)
			}
			return schedulerStateChanged
		},
	})
}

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

export async function updateJob(input: {
	env: Env
	callerContext: McpCallerContext
	body: JobUpdateInput
}) {
	const callerContext = requirePersistableJobCallerContext(input.callerContext)
	// The job lives under the org the request is bound to (a team org for a
	// team member), not under the caller's personal org.
	const ownerId = requireMcpRequest(input.callerContext).org.id
	return await withAccountWriteLease({
		db: input.env.APP_DB,
		ownerId,
		env: input.env,
		async write() {
			const existingRow = await jobsData(input.env).getJobById({
				userId: ownerId,
				jobId: input.body.id,
			})
			if (!existingRow) {
				throw new McpCallerError(`Job "${input.body.id}" was not found.`)
			}
			if (
				!(await jobOwnershipCommitted(input.env.APP_DB, ownerId, [existingRow]))
			) {
				throw new McpCallerError(
					`Job "${input.body.id}" is moving between organizations. Retry after the transfer finishes.`,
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
			const now = new Date()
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
					...(await getCachedUserEntitlement(input.env.APP_DB, {
						userId: ownerId,
						email: entitlementEmailForOwner(callerContext, ownerId),
					})),
					schedule: nextSchedule,
					timezone: nextTimezone,
				})
			}
			const forcedOffByExpiry =
				expired && input.body.enabled !== false && existing.enabled
			const toggleSource = toggleSourceFromRequest(input.callerContext.request)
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
			const didUpdate = await jobsData(input.env).updateJobIfCurrent({
				expected: existingRow,
				userId: ownerId,
				job: updated,
				callerContextJson: nextCallerContextJson,
			})
			if (!didUpdate) {
				throw new McpCallerError(
					`Job "${updated.id}" changed during the update. Reload the job and retry.`,
				)
			}
			const changedFields = changedJobFields(existing, updated)
			if (changedFields.length > 0) {
				await recordJobAudit(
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
				await ensureOwnerCronEnablementForJob({
					db: input.env.APP_DB,
					orgId: ownerId,
					jobId: updated.id,
					jobName: updated.name,
					enablerUserId: callerContext.user.userId,
					enablerCredential: input.callerContext.request?.credential ?? null,
					refreshEnablerCredential: existing.enabled === false,
					now: nowIso,
					onInserted: (enablement) =>
						recordEnablementToggle({
							env: input.env,
							request: input.callerContext.request,
							enablement,
							from: 'off',
							to: 'on',
							reason: 'Turned on with its job.',
							cause: orgAuditCauseFromCaller(input.callerContext),
						}),
				})
			}
			await upsertJobVector(input.env, {
				jobId: updated.id,
				userId: ownerId,
				embedText: buildJobEmbedText({
					name: updated.name,
					scheduleSummary: toJobView(updated).scheduleSummary,
					sourceId: updated.sourceId,
					publishedCommit: updated.publishedCommit,
				}),
			})
			await syncJobManagerAlarm({
				env: input.env,
				userId: ownerId,
			})
			if (existing.enabled !== updated.enabled) {
				await recordToggleAudit({
					env: input.env,
					orgId: ownerId,
					resource: 'job',
					resourceId: updated.id,
					name: updated.name,
					from: existing.enabled ? 'on' : 'off',
					to: updated.enabled ? 'on' : 'off',
					source: toggleSource,
					actor: toggleActorFromRequest(input.callerContext.request, {
						siteAdmin: callerContext.user.roles?.includes('admin') ?? false,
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
		},
	})
}

export async function executeJobOnce(input: {
	env: Env
	job: JobRecord
	callerContext: PersistedJobCallerContext | null
	/** A schedule tick, or the person who pressed "run now". */
	source: RequestSource
	repoCheckPolicyOverride?: JobRepoCheckPolicy | null
	waitUntil?: (promise: Promise<unknown>) => void
	runRecordHandle?: RunRecordHandle | null
	idempotencyKey?: string | null
}): Promise<JobExecutionOutcome> {
	return await withAccountWriteLease({
		db: input.env.APP_DB,
		ownerId: input.job.userId,
		env: input.env,
		async write() {
			const started = new Date()
			let execution: JobExecutionResult
			let outcome: 'success' | 'error' = 'success'
			let usageErrorName = ''
			let finished = started
			let durationMs = 0
			let completedOccurrence = false
			try {
				if (!input.callerContext) {
					outcome = 'error'
					execution = {
						ok: false,
						error:
							'Job caller context is missing. Re-save the job to refresh its execution context.',
						logs: [],
					}
					usageErrorName = usageErrorNameFromUnknown(execution.error)
					completedOccurrence = true
				} else {
					const backgroundUser = await resolveBackgroundMcpUser(
						input.env.APP_DB,
						input.job.userId,
					).catch((error: unknown) => {
						throw markPreExecutionTransientError(error)
					})
					const orgRecord = await getOrgById(
						input.env.APP_DB,
						input.job.userId,
					).catch((error: unknown) => {
						throw markPreExecutionTransientError(error)
					})
					const orgBinding = await resolveJobRunOrgBinding({
						db: input.env.APP_DB,
						job: input.job,
						org: orgRecord,
						source: input.source,
					})
					const runtimeCallerContext = await resolveJobRuntimeCallerContext({
						env: input.env,
						job: input.job,
						callerContext: input.callerContext,
						backgroundUser,
						orgBinding,
					})
					const orgSlug =
						orgRecord?.slug?.trim() || backgroundUser.username?.trim() || null
					// Daily job-run quota before sandbox work so over-limit
					// ticks cost nothing. Failed attempts still count.
					await consumeDailyEntitlement({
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
					})
					const result = await runRepoBackedJob({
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
						const errorMessage = formatScheduledJobExecutionError(result.error)
						// Claimed scheduled occurrences already retry
						// TransientJobExecutionError (D1 blips, DO isolate
						// resets including "instance is no longer active",
						// storage-estimate misses). Sandbox paths return those
						// as result.error instead of throwing, so promote them
						// here. Run-now without a claimed handle still
						// surfaces the error immediately.
						if (
							input.runRecordHandle &&
							input.runRecordHandle.context.metadata?.trigger !== 'manual' &&
							isTransientJobExecutionError(result.error)
						) {
							throw new TransientJobExecutionError(errorMessage, {
								cause: result.error,
							})
						}
						outcome = 'error'
						const namedExecutionError = createNamedExecutionError(result.error)
						usageErrorName = usageErrorNameFromUnknown(
							namedExecutionError.name === 'TimeoutError'
								? namedExecutionError
								: result.error,
						)
					}
					execution = result.error
						? {
								ok: false,
								error: formatScheduledJobExecutionError(result.error),
								logs: result.logs ?? [],
							}
						: {
								ok: true,
								result: result.result,
								logs: result.logs ?? [],
								...(result.executionContext ? { deferred: true } : {}),
							}
					completedOccurrence = true
				}
			} catch (error) {
				if (error instanceof TransientJobExecutionError) {
					throw error
				}
				if (
					input.runRecordHandle &&
					input.runRecordHandle.context.metadata?.trigger !== 'manual' &&
					isTransientJobExecutionError(error)
				) {
					throw new TransientJobExecutionError(
						formatScheduledJobExecutionError(error),
						{
							cause: error,
						},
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
			} finally {
				finished = new Date()
				durationMs = Math.max(0, finished.valueOf() - started.valueOf())
				const userId = input.job.userId
				if (userId && completedOccurrence) {
					const billedActor = backgroundRunBilledActor(input.source)
					await recordUsage(input.env, {
						userId,
						eventType: 'job_run',
						entityId: input.job.id,
						durationMs,
						outcome,
						...(usageErrorName ? { errorName: usageErrorName } : {}),
						actorUserId: billedActor?.userId ?? '',
						automationSource: billedActor ? '' : 'schedule',
					})
				}
			}
			return {
				execution,
				startedAt: started.toISOString(),
				finishedAt: finished.toISOString(),
				durationMs,
			}
		},
	})
}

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
		Date.now() - publishedAtMs <= pendingJobBundleRetryWindowMs
	if (!input.retryable || !publishIsRecent) return error
	return new TransientJobExecutionError(error.message, { cause: error })
}

async function runRepoBackedJob(input: {
	env: Env
	job: JobRecord
	callerContext: PersistedJobCallerContext
	source: RequestSource
	repoCheckPolicyOverride?: JobRepoCheckPolicy | null
	waitUntil?: (promise: Promise<unknown>) => void
	runRecordHandle?: RunRecordHandle | null
	idempotencyKey?: string | null
}): Promise<ExecuteResult & { executionContext?: ContextRunDeferral }> {
	const resolved = await resolvePublishedJobSource({
		env: input.env,
		userId: input.job.userId,
		job: input.job,
	}).catch((error: unknown) => {
		if (isTransientJobExecutionError(error)) {
			throw markPreExecutionTransientError(error)
		}
		return {
			error: formatJobError(error),
		}
	})
	if ('error' in resolved) {
		return {
			error: resolved.error,
			result: null,
			logs: [],
		}
	}
	const loadedArtifact = await loadPublishedBundleArtifactByIdentity({
		env: input.env,
		userId: input.job.userId,
		sourceId: input.job.sourceId,
		kind: 'job',
		artifactName: resolved.artifactName,
		entryPoint: resolved.entryPoint,
		commit: resolved.source.published_commit,
	}).catch((error: unknown) => {
		throw markPreExecutionTransientError(error)
	})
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
	if (
		loadedArtifact?.artifact &&
		isPublishedBundleArtifactCurrentForCommit({
			artifact: loadedArtifact.artifact,
			rowPublishedCommit: loadedArtifact.row?.publishedCommit,
			currentPublishedCommit: resolved.source.published_commit,
		}) &&
		// Pre-fix bundles that inline other packages rebuild once so each
		// package's fetch acts as that package (GHSA-5fv3-qv7j-rqf5). Without
		// this, a scheduled job keeps running the stored bundle and an inlined
		// dependency's fetch acts as the job's package.
		!(await publishedArtifactNeedsPackageBindingRebuild({
			artifact: loadedArtifact.artifact,
			sourceFiles: resolved.files,
		}))
	) {
		return await executeArtifact(loadedArtifact.artifact)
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
			loadedArtifact?.artifact == null && resolved.source.serving_commit == null
				? await loadPublishedBundleArtifactByIdentity({
						env: input.env,
						userId: input.job.userId,
						sourceId: input.job.sourceId,
						kind: 'job',
						artifactName: resolved.artifactName,
						entryPoint: resolved.entryPoint,
					}).catch((error: unknown) => {
						throw markPreExecutionTransientError(error)
					})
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
			return await executeArtifact(lastSavedArtifact.artifact)
		}
		throw pendingPublishedJobBundleError({
			entryPoint: resolved.entryPoint,
			missingDependencies,
			snapshotCreatedAt: resolved.snapshotCreatedAt,
			retryable:
				input.runRecordHandle != null &&
				input.runRecordHandle.context.metadata?.trigger !== 'manual',
		})
	}
	return await rebuildAndExecuteJobArtifact({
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
}

const staleJobRecordWarning =
	'Kody could not update or re-read the job record after this run, so its last run and next run time may be out of date. The run result is correct; do not run the job again to fix the record.'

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
export async function runJobNow(input: {
	env: Env
	userId: OwnerId
	jobId: string
	callerContext?: McpCallerContext | null
	repoCheckPolicyOverride?: JobRepoCheckPolicy | null
	waitUntil?: (promise: Promise<unknown>) => void
	onStarted?: (runId: string) => Promise<void>
}) {
	return await withAccountWriteLease({
		db: input.env.APP_DB,
		ownerId: input.userId,
		env: input.env,
		async write() {
			const row = await jobsData(input.env).getJobById({
				userId: input.userId,
				jobId: input.jobId,
			})
			if (!row) {
				throw new McpCallerError(`Job "${input.jobId}" was not found.`)
			}
			if (isJobExpired(row.record)) {
				throw new McpCallerError(
					`Job "${input.jobId}" expired at ${row.record.expiresAt} and cannot be run.`,
				)
			}
			// Clicker lineage for attribution only; never for storage context.
			const source = runNowRequestSource(input.callerContext, row.record.id)
			const storedCallerContext = row.callerContext
			if (!storedCallerContext) {
				throw new McpCallerError(
					`Job "${input.jobId}" has no stored execution context. Re-publish the package to refresh it.`,
				)
			}
			const handle = input.onStarted
				? await startManualJobRun({ ...input, job: row.record })
				: null
			let outcome: JobExecutionOutcome
			try {
				if (handle) await input.onStarted?.(handle.id)
				outcome = await executeJobOnce({
					env: input.env,
					job: row.record,
					callerContext: storedCallerContext,
					source,
					repoCheckPolicyOverride: input.repoCheckPolicyOverride,
					waitUntil: input.waitUntil,
					runRecordHandle: handle,
				})
			} catch (error) {
				if (!handle) throw error
				const now = new Date().toISOString()
				outcome = {
					execution: { ok: false, error: formatJobError(error), logs: [] },
					startedAt: handle.startedAt,
					finishedAt: now,
					durationMs: Date.parse(now) - Date.parse(handle.startedAt),
				}
			}
			const execution = outcome.execution
			const deferred = Boolean(execution.ok && execution.deferred)
			if (handle) {
				if (!deferred) {
					await finishRunRecord({
						env: input.env,
						handle,
						status: execution.ok ? 'success' : 'error',
						logs: execution.logs,
						...(execution.ok
							? { result: execution.result }
							: { error: execution.error }),
						onlyIfRunning: true,
						waitUntil: input.waitUntil,
					})
				}
				await recordJobRunAudit(
					optionalOrgAuditWriter(
						input.env,
						input.callerContext?.request ?? null,
						input.callerContext
							? orgAuditCauseFromCaller(input.callerContext)
							: null,
					),
					{
						orgId: input.userId,
						jobId: row.id,
						name: row.record.name,
						ok: execution.ok,
					},
				)
			}
			// The run is over, so nothing below may hide its result: a caller that
			// sees an error runs the job again and repeats its side effects. Run now
			// holds no claim, so a lost outcome write leaves the job due at its old
			// time. The surrounding account lease still fails a run that lost it.
			let saved = row.record
			let recordWarning: string | undefined
			try {
				const updated = applyExecutionOutcome(row.record, outcome, {
					nextRunAt: computeNextRunAt({
						schedule: row.record.schedule,
						timezone: row.record.timezone,
						from: outcome.finishedAt,
					}),
				})
				// Outcome only: the run can take minutes, and saving the row read
				// before it would undo a turn-off, edit, or publish made meanwhile.
				// Deferred execution-context runs advance nextRunAt immediately while
				// preserving lastRunStatus/lastRunAt for terminal context settlement.
				await jobsData(input.env).recordJobRunNowOutcome({
					userId: input.userId,
					jobId: input.jobId,
					lastRunAt: outcome.finishedAt,
					lastRunStatus: updated.lastRunStatus,
					updatedAt: updated.updatedAt,
					nextRunAt: updated.nextRunAt,
					scheduleJson: JSON.stringify(row.record.schedule),
					timezone: row.record.timezone,
					...(deferred ? { preserveLastRun: true } : {}),
				})
				saved = updated
			} catch (error) {
				reportHandledError('run-job-now-record-outcome', error)
				recordWarning = staleJobRecordWarning
			}
			try {
				const current = await jobsData(input.env).getJobById({
					userId: input.userId,
					jobId: input.jobId,
				})
				if (current) saved = current.record
			} catch (error) {
				reportHandledError('run-job-now-read-job', error)
				recordWarning = staleJobRecordWarning
			}
			const job = await hydrateJobViewFromRunLog({
				env: input.env,
				userId: input.userId,
				job: toJobView(saved),
			})
			return {
				job,
				execution: outcome.execution,
				...(recordWarning ? { recordWarning } : {}),
			}
		},
	})
}

async function startManualJobRun(input: {
	env: Env
	userId: OwnerId
	job: JobRecord
	callerContext?: McpCallerContext | null
}) {
	const handle = createRunRecordHandle({
		env: input.env,
		userId: input.userId,
		request: input.callerContext?.request,
		context: {
			surface: 'job',
			name: input.job.name,
			jobId: input.job.id,
			storageId: input.job.storageId,
			sourceId: input.job.sourceId,
			packageId: requirePackageIdFromJobId(input.job.id),
			publishedCommit: input.job.publishedCommit,
			metadata: { trigger: 'manual' },
		},
	})
	if (!handle || !(await ensureRunRecordStarted({ env: input.env, handle }))) {
		throw new Error('Could not record the job run. The job was not started.')
	}
	return handle
}

async function resolveScheduledJobRunAttribution(input: {
	env: Env
	job: JobRecord
}) {
	const packageId = requirePackageIdFromJobId(input.job.id)
	const source = await getEntitySourceByIdForUser(input.env.APP_DB, {
		id: input.job.sourceId,
		userId: input.job.userId,
	})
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
	const savedPackage = await getSavedPackageById(input.env.APP_DB, {
		userId: input.job.userId,
		packageId,
	})
	return {
		sourceId: source.id,
		publishedCommit,
		packageId,
		kodyId: savedPackage?.kodyId ?? null,
	}
}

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
async function planScheduledJobRuns(input: { env: Env; job: JobRecord }) {
	const plan = await planEnablementRuns({
		env: input.env,
		orgId: input.job.userId,
		packageId: requirePackageIdFromJobId(input.job.id),
		trigger: { kind: 'cron', instanceId: input.job.id },
	})
	if (plan.runs.length === 0) {
		console.info('job-tick-skipped-no-enablement', {
			orgId: input.job.userId,
			jobId: input.job.id,
			skipped: plan.skipped,
		})
	}
	return plan
}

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

async function executeClaimedScheduledJob(input: {
	env: Env
	row: JobRow
	claimToken: string
	scheduledFor: string
	waitUntil?: (promise: Promise<unknown>) => void
}): Promise<{
	outcome: JobExecutionOutcome | null
	skipped: Array<EnablementSkip>
}> {
	const plan = await planScheduledJobRuns({
		env: input.env,
		job: input.row.record,
	}).catch((error: unknown) => {
		throw markPreExecutionTransientError(error)
	})
	if (plan.runs.length === 0) {
		return { outcome: null, skipped: plan.skipped }
	}
	const key = buildScheduledJobIdempotencyKey({
		jobId: input.row.record.id,
		scheduledFor: input.scheduledFor,
	})
	const { isCurrent, skipped } = plan
	let selected: JobExecutionOutcome | null = null
	for (const [index, run] of plan.runs.entries()) {
		// Enablement runs share one claim, and several background-budget runs
		// can outlast a single lease. Stop once another runner owns the slot;
		// finalization is fenced on the same token.
		if (index > 0) {
			const renewed = await jobsData(input.env).renewClaimedJob({
				userId: input.row.record.userId,
				jobId: input.row.id,
				claimToken: input.claimToken,
				nowMs: Date.now(),
			})
			if (!renewed) break
		}
		const outcome = await executeClaimedScheduledJobRun({
			...input,
			source: { kind: 'schedule', jobId: input.row.record.id, enablement: run },
			idempotencyKey: `${key}:enablement:${run.id}`,
			isCurrent: isCurrent && (() => isCurrent(run)),
		})
		if (!outcome) {
			skipped.push({
				enablementId: run.id,
				enablerUserId: run.enabler.userId,
				reason: 'changed',
			})
			continue
		}
		if (!selected || selected.execution.ok) selected = outcome
	}
	return { outcome: selected, skipped }
}

/**
 * Nothing is on for this slot, so no package run is started. Advance past
 * intentionally off enablements without changing job history. Missing or
 * paused enablements still surface in job observability.
 *
 * Order: renew the claim (fence superseded leases), record observability keyed
 * by the claimed slot, then settle. When RunLog is configured and the upsert
 * fails, retry shortly instead of advancing a recurring slot with a status-only
 * D1 row. Re-entry for the same slot does not increment counters again.
 */
async function deferClaimedJobWithoutEnablement(input: {
	env: Env
	userId: OwnerId
	row: JobRow
	claimToken: string
	now: Date
	skipped: Array<EnablementSkip>
}): Promise<{
	settled: boolean
	nextRunAt: string
	error: string | null
}> {
	const { row } = input
	const store = jobsData(input.env)
	const scheduledFor = row.claimed_scheduled_for
	const nowIso = input.now.toISOString()
	const slotAt = scheduledFor ?? nowIso
	const stillHeld = await store.renewClaimedJob({
		userId: input.userId,
		jobId: row.id,
		claimToken: input.claimToken,
		// Use wall clock: input.now is from runDueJobsForUser start and can lag.
		nowMs: Date.now(),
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
			error: null,
		}
	}
	const intentionallyOff = await areCronEnablementsOff({
		db: input.env.APP_DB,
		orgId: input.userId,
		jobId: row.id,
	}).catch((error: unknown) => {
		throw markPreExecutionTransientError(error)
	})
	const error = intentionallyOff
		? null
		: noEnablementSkipError({
				jobId: row.id,
				jobName: row.record.name,
				skipped: input.skipped,
			})
	const existing =
		error === null
			? null
			: await getJobRunObservability({
					env: input.env,
					userId: input.userId,
					jobId: row.id,
				})
	const alreadyRecordedForSlot =
		existing?.lastRunAt === slotAt &&
		existing.lastRunStatus === 'error' &&
		existing.lastRunError === error
	const recorded =
		error === null || alreadyRecordedForSlot
			? existing
			: await upsertJobRunObservability({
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
	if (error !== null && runLogConfigured && !recorded) {
		const nextRunAt = computeJobRetryAt({
			now: input.now,
			retryCount: row.retry_count,
		})
		const settled = await store.retryClaimedJob({
			userId: input.userId,
			jobId: row.id,
			claimToken: input.claimToken,
			nextRunAt,
		})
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
		? await store.retryClaimedJob({
				userId: input.userId,
				jobId: row.id,
				claimToken: input.claimToken,
				nextRunAt,
			})
		: await store.finalizeClaimedJob({
				userId: input.userId,
				job: {
					...row.record,
					updatedAt: nowIso,
					...(error !== null
						? { lastRunAt: slotAt, lastRunStatus: 'error', lastRunError: error }
						: {}),
					nextRunAt,
				},
				claimToken: input.claimToken,
				scheduledFor,
				...(intentionallyOff ? { preserveLastRun: true } : {}),
			})
	logJobSchedulerEvent({
		event: settled
			? 'scheduled_job_skipped'
			: 'claim_lost_before_skip_transition',
		userId: input.userId,
		jobId: row.id,
		scheduleType: row.record.schedule.type,
		reason: !settled
			? 'fenced_claim_superseded'
			: intentionallyOff
				? 'enablements_off'
				: 'no_enablement_on',
		errorMessage: settled ? (error ?? undefined) : undefined,
	})
	return { settled, nextRunAt, error }
}

async function executeClaimedScheduledJobRun(input: {
	isCurrent?: () => Promise<boolean>
	env: Env
	row: JobRow
	scheduledFor: string
	source: RequestSource
	idempotencyKey: string
	waitUntil?: (promise: Promise<unknown>) => void
}): Promise<JobExecutionOutcome | null> {
	const { idempotencyKey } = input
	const attribution = await resolveScheduledJobRunAttribution({
		env: input.env,
		job: input.row.record,
	}).catch((error: unknown) => {
		throw markPreExecutionTransientError(error)
	})
	const jobRequest = await resolveScheduledJobRunRequestForOwner({
		db: input.env.APP_DB,
		ownerId: input.row.record.userId,
		callerContext: input.row.callerContext,
		source: input.source,
	})
	// Another enablement may have run for a full lease since planning.
	// Recheck after the async lookups, before reserving this run's key.
	if (
		input.isCurrent &&
		!(await input.isCurrent().catch((error: unknown) => {
			throw markPreExecutionTransientError(error)
		}))
	)
		return null
	const claim = await claimRunRecord({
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
	try {
		const outcome = await executeOrReplayScheduledJobRun({
			claim,
			execute: async (handle) =>
				executeJobOnce({
					env: input.env,
					job: input.row.record,
					source: input.source,
					callerContext: resolveScheduledJobCallerContext({
						callerContext: input.row.callerContext,
					}),
					waitUntil: input.waitUntil,
					runRecordHandle: handle,
					idempotencyKey,
				}),
		})
		if (claim?.claimed) {
			const retained = await withDeadline(
				{
					label: 'run_log.get_run',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					getRunRecord({
						env: input.env,
						userId: claim.handle.userId,
						runId: claim.handle.id,
					}),
			).catch((error: unknown) => {
				reportHandledError('read-retained-job-run-record', error)
				return null
			})
			const deferred =
				outcome.execution.ok && outcome.execution.deferred === true
			if (!deferred && (!retained || retained.run.status === 'running')) {
				await finishRunRecord({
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
	} catch (error) {
		if (claim?.claimed && error instanceof TransientJobExecutionError) {
			await abandonRunRecord({
				env: input.env,
				handle: claim.handle,
			})
		}
		throw error
	}
}

export async function runDueJobsForUser(input: {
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
	try {
		return await runDueJobsForUserUnderLease(input, autoDisabledNotices)
	} catch (error) {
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
		throw error
	} finally {
		if (autoDisabledNotices.length > 0) {
			const sending = Promise.all(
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
			)
			if (input.waitUntil) input.waitUntil(sending)
			else await sending
		}
	}
}

// The jobs database can expose a new owner before its enablements move.
// A committed decision is terminal. claimJob compares the same transfer id.
async function listClaimableDueJobs(env: Env, userId: OwnerId, nowIso: string) {
	const jobs = jobsData(env)
	const read = async (excludeOwnerTransferIds?: Array<string>) => {
		const rows = await jobs.listDueJobs({
			userId,
			nowIso,
			...(excludeOwnerTransferIds ? { excludeOwnerTransferIds } : {}),
		})
		const committed = await committedJobTransfers(env.APP_DB, userId, rows)
		// Older workers omit the marker. Only an explicit null proves that
		// this is an untagged job, including after an aborted move.
		const ready = rows.filter(
			(row) =>
				row.owner_transfer_id === null || committed.has(row.owner_transfer_id),
		)
		return { rows, ready }
	}
	const { rows, ready } = await read()
	if (ready.length || rows.length < maxDueJobsPerAlarm) return ready
	if (!rows.some((row) => row.owner_transfer_id)) return []
	// Filter before the SQL LIMIT on one bounded retry. A move could have
	// started since this query, so check the second page's decisions as well.
	const exclude = await pendingJobTransfersForTarget(env.APP_DB, userId)
	for (const row of rows) {
		if (row.owner_transfer_id) exclude.add(row.owner_transfer_id)
	}
	return (await read([...exclude])).ready
}

async function runDueJobsForUserUnderLease(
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
	return await withAccountWriteLease({
		db: input.env.APP_DB,
		ownerId: input.userId,
		env: input.env,
		async write() {
			const now = input.now ?? new Date()
			const nowIso = now.toISOString()
			await jobsData(input.env).disableExpiredJobsForUser({
				userId: input.userId,
				nowIso,
			})
			const dueRows = await listClaimableDueJobs(
				input.env,
				input.userId,
				nowIso,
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
				const handoff = dueRow.owner_transfer_id
				const claimToken = crypto.randomUUID()
				const claimNow = input.now ?? new Date()
				const row = await jobsData(input.env).claimJob({
					userId: input.userId,
					jobId: dueRow.id,
					expectedOwnerTransferId: handoff,
					nowMs: claimNow.valueOf(),
					claimToken,
				})
				if (!row?.claimed_scheduled_for) {
					continue
				}
				// A jobs worker still rolling out may not compare the handoff.
				// Leave that claim for expiry without consuming the occurrence.
				if (row.owner_transfer_id !== handoff) continue
				claimedJobCount += 1
				try {
					const claimed = await executeClaimedScheduledJob({
						env: input.env,
						row,
						claimToken,
						scheduledFor: row.claimed_scheduled_for,
						waitUntil: input.waitUntil,
					})
					const scheduledOutcome = claimed.outcome
					if (!scheduledOutcome) {
						const skipped = await deferClaimedJobWithoutEnablement({
							env: input.env,
							userId: input.userId,
							row,
							claimToken,
							now,
							skipped: claimed.skipped,
						})
						if (skipped.settled && skipped.error !== null) {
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
						continue
					}
					const result = await processDueJobs({
						jobs: [row.record],
						now,
						scheduledFor: row.claimed_scheduled_for,
						async executeJob() {
							return scheduledOutcome
						},
					})
					const updated = result.saveJobs[0]
					if (!updated) {
						throw new Error(
							`Scheduled job "${row.id}" produced no final job state.`,
						)
					}
					const deferred = Boolean(
						scheduledOutcome.execution.ok &&
						scheduledOutcome.execution.deferred,
					)
					const finalized = await jobsData(input.env).finalizeClaimedJob({
						userId: input.userId,
						job: updated,
						claimToken,
						scheduledFor: row.claimed_scheduled_for,
						...(deferred ? { preserveLastRun: true } : {}),
					})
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
						continue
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
				} catch (error) {
					if (isWorkersHungRequestCanceledError(error)) {
						// A never-settling job emptied the sandbox event loop;
						// Cloudflare canceled the host request. Prefer settling
						// this claim as a visible failure over aborting the alarm
						// (which strands `running` rows and CF-retries the hang).
						const settled = await settleClaimedScheduledJobAsHungFailure({
							env: input.env,
							userId: input.userId,
							row,
							claimToken,
							now: input.now ?? new Date(),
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
						throw error
					}
					const retryAt = computeJobRetryAt({
						now: input.now ?? new Date(),
						retryCount: row.retry_count,
					})
					const retried = await jobsData(input.env).retryClaimedJob({
						userId: input.userId,
						jobId: row.id,
						claimToken,
						nextRunAt: retryAt,
					})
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
				}
			}
			return {
				dueJobCount: claimedJobCount,
				successCount,
				errorCount,
				jobOutcomes,
			}
		},
	})
}

/**
 * After Cloudflare cancels a hung HOST request, JobManager calls this on a
 * fresh RPC so actively claimed scheduled jobs are recorded as failures,
 * stranded `running` run rows are finished, and the next alarm can arm.
 */
export async function settleHungDueJobsForUser(input: {
	env: Env
	userId: OwnerId
	now?: Date
}): Promise<{
	settledCount: number
	jobOutcomes: Array<SchedulerJobOutcomeLog>
}> {
	return await withAccountWriteLease({
		db: input.env.APP_DB,
		ownerId: input.userId,
		env: input.env,
		async write() {
			const now = input.now ?? new Date()
			const rows = await jobsData(input.env).listJobsForUser({
				userId: input.userId,
			})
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
				const settled = await settleClaimedScheduledJobAsHungFailure({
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
					settledCount === 0 ? 'no_claimed_jobs' : 'settled_hung_claimed_jobs',
				...summarizeSchedulerJobOutcomes(jobOutcomes),
			})
			return { settledCount, jobOutcomes }
		},
	})
}

async function settleClaimedScheduledJobAsHungFailure(input: {
	env: Env
	userId: OwnerId
	row: JobRow
	claimToken: string
	now: Date
}): Promise<{ settled: boolean; nextRunAt: string; error: string }> {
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
		try {
			do {
				const page = await listRunRecords({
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
					const finished = await finishRunRecord({
						env: input.env,
						handle,
						status: 'error',
						error,
					}).catch((finishError: unknown) => {
						console.warn('scheduled-job-hung-run-finish-failed', finishError)
						return false
					})
					if (finished) finishedOccurrenceRun = true
					else unfinishedOccurrenceRun = true
				}
				cursor = page.nextCursor
			} while (cursor)
		} catch (listError: unknown) {
			console.warn('scheduled-job-hung-run-list-failed', listError)
			return {
				settled: false,
				nextRunAt: scheduledFor ?? nowIso,
				error,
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
		await upsertJobRunObservability({
			env: input.env,
			userId: input.userId,
			outcome: {
				jobId: row.id,
				status: 'error',
				ranAt: slotAt,
				error,
				durationMs,
			},
		}).catch((observabilityError: unknown) => {
			console.warn(
				'scheduled-job-hung-observability-failed',
				observabilityError,
			)
		})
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
		const settled = await jobsData(input.env).retryClaimedJob({
			userId: input.userId,
			jobId: row.id,
			claimToken,
			nextRunAt,
		})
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
	const finalized = await jobsData(input.env).finalizeClaimedJob({
		userId: input.userId,
		job: updated,
		claimToken,
		scheduledFor,
	})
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
}

export async function getNextRunnableJob(input: {
	env: Env
	userId: OwnerId
	now?: Date
}) {
	const now = input.now ?? new Date()
	const nowIso = now.toISOString()
	await jobsData(input.env).disableExpiredJobsForUser({
		userId: input.userId,
		nowIso,
	})
	const row = await jobsData(input.env).getNextRunnableJob({
		userId: input.userId,
		nowIso,
	})
	return row
		? {
				...row.record,
				nextRunAt: row.schedulerWakeAt,
			}
		: null
}
