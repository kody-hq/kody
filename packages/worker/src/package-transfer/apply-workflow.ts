import * as Sentry from '@sentry/cloudflare'
import { jobClaimBlocksOwnerTransfer } from '@kody-internal/shared/jobs/repo.ts'
import {
	WorkflowEntrypoint,
	type WorkflowEvent,
	type WorkflowStep,
	type WorkflowStepConfig,
} from 'cloudflare:workers'
import {
	orgTransferCleanupWarning,
	runningTransferJobFinding,
	type OrgTransferFinding,
} from '#worker/org-transfer/findings.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { withPackageAppAdmissionWrites } from '#worker/package-runtime/package-app-admission-writes.ts'
import {
	resolveOrg,
	runOrgResourceTransfer,
} from '#worker/org-transfer/apply.ts'
import { defaultOrgTransferEffects } from '#worker/org-transfer/effects.ts'
import {
	logOrgTransferPhase,
	observeOrgTransferStep,
} from '#worker/org-transfer/diagnostics.ts'
import { reviewFilesInventory } from '#worker/org-transfer/files-inventory.ts'
import type { ReviewedFiles } from '#worker/org-transfer/files-apply.ts'
import {
	combinedFilesFingerprint,
	type FilesTransferSelection,
} from '#worker/org-transfer/files-plan.ts'
import type { EnablementTransferMode } from '#worker/org-transfer/plan.ts'
import {
	StagedStorageTargetNotEmptyError,
	stageOrgTransferStorage,
	projectedMinimumOrgTransferStorageSteps,
	verifyStagedOrgTransferStorage,
	type OrgTransferStorageApply,
	type OrgTransferStorageManifest,
} from '#worker/org-transfer/stage-storage.ts'
import {
	abortOrgTransferStaging,
	commitOrgTransferStagingStatements,
	markOrgTransferStagingVerified,
	recordOrgTransferJobUndo,
	startOrgTransferStaging,
} from '#worker/org-transfer/staging-journal.ts'
import {
	cleanupOrgTransferStaging,
	orgTransferCleanupPageSize,
} from '#worker/org-transfer/staging-cleanup.ts'
import { stageOrgTransferArtifacts } from './release-cutover.ts'
import { OrgTransferStagingError } from '#worker/org-transfer/staging-error.ts'
import { StagedTransferCredentialNeedsUnavailable } from './staged-credential-needs.ts'
import { verifyOrgTransferArtifactPayloads } from './staged-artifact-payload.ts'
import {
	saveOrgTransferArtifactPlans,
	type ArtifactPlanIndex,
} from './staged-artifact-journal.ts'
import { isActiveSiteAdmin } from '#worker/identity/permissions-db.ts'
import { buildSentryOptions } from '#worker/sentry-options.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'
import type { OrgTransferMcpConnection } from '#worker/org-transfer/post-commit-result.ts'
import {
	applyCredentialDigestPageSize,
	callerScopesDeferredReason,
	isCallerScopesDeferral,
	packageTransferCredentialUseBudget,
	workflowCredentialUseBudget,
	workflowCredentialUsePageSize,
} from './credential-use.ts'
import { createCredentialScanD1 } from './credential-scan-d1.ts'
import {
	withCallerScopePages,
	type CallerScopeCheckpoint,
	type CallerScopeEvidence,
} from './credential-caller-scopes.ts'
import {
	canReadCredentialTransferSource,
	callerScopesUnscannedFinding,
	credentialScopeStallPackage,
	createCredentialSourceUsagePass,
	credentialSourceUsageDryRunRefusals,
	credentialSourceUsagePage,
	driveCredentialSourceUsageScan,
	orgTransferApplyMaxScanPages,
	workflowCredentialUseMaxPages,
	scanCredentialSourceUsage,
	type CredentialSourceUsagePage,
	type CredentialSourceUsageScan,
} from './credentials.ts'
import type { PackageTransferDetails } from './review.ts'
import {
	PackageTransferPlanningDeadline,
	packageTransferSourceScanBudget,
	runPackageTransfer,
	scanPackageTransferSourceReferences,
	type PackageTransferSourceScan,
} from './run.ts'
import { reconcileTransferReleases } from './reconcile-releases.ts'
import type { SubscriptionRepoint } from './subscription-repoints.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import {
	DeadlineExceededError,
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import {
	getStagedJson,
	putStagedJson,
} from '#worker/repo/chunked-kv-staging.ts'
import { TransferCheckpointRefused } from './stage-release.ts'
import type { DependencyRewrite } from './dependency-rewrites.ts'
import { createPackageTransferTimings } from './timings.ts'
import {
	backgroundTransferStagingTtlSeconds,
	packageTransferPlanningWindows,
	transferCheckpointTimeoutMinutes,
} from './planning-windows.ts'

const inlineCheckpointMaxBytes = 384 * 1024

type DryRunCheckpoint = { completed: string } | { key: string; digest: string }

async function storeDryRunCheckpoint(
	env: Env,
	instanceId: string,
	value: unknown,
): Promise<DryRunCheckpoint> {
	const completed = JSON.stringify(value)
	if (
		new TextEncoder().encode(completed).byteLength <= inlineCheckpointMaxBytes
	)
		return { completed }
	const digest = await sha256Hex(completed)
	const key = `package-transfer:checkpoint:${instanceId}:${crypto.randomUUID()}`
	await putStagedJson({
		kv: env.BUNDLE_ARTIFACTS_KV,
		key,
		value: completed,
		expirationTtl: backgroundTransferStagingTtlSeconds,
	})
	return { key, digest }
}

async function readDryRunCheckpoint<T>(
	env: Env,
	result: DryRunCheckpoint,
	onMissing: () => Error,
): Promise<T> {
	if ('completed' in result) return JSON.parse(result.completed)
	const stored = await getStagedJson<string>({
		kv: env.BUNDLE_ARTIFACTS_KV,
		key: result.key,
	})
	if (stored === null || (await sha256Hex(stored)) !== result.digest)
		throw onMissing()
	return JSON.parse(stored)
}

async function readCredentialUseCheckpoint<T>(
	env: Env,
	result: DryRunCheckpoint,
): Promise<T> {
	if ('completed' in result) return JSON.parse(result.completed)
	for (let attempt = 0; attempt < 3; attempt++) {
		try {
			return await withDeadline(
				{
					label: 'package_transfer.credential_use_checkpoint',
					timeoutMs: outboundTimeoutMs.kv,
				},
				() =>
					readDryRunCheckpoint<T>(
						env,
						result,
						() => new Error(callerScopesDeferredReason),
					),
			)
		} catch (error) {
			if (attempt === 2)
				reportHandledError('transfer-credential-use-checkpoint', error)
		}
	}
	throw new Error(callerScopesDeferredReason)
}

/** Transfer selection and review metadata; credentials are referenced by ID. */
export type OrgTransferApplyPayload = {
	actor: { userId: string; username: string | null }
	baseUrl: string
	fromOrgId: string
	toOrgId: string
	packageIds: Array<string>
	credentialIds: Array<string>
	subscriptionRepoints?: ReadonlyArray<SubscriptionRepoint>
	dependencyRewrites?: ReadonlyArray<DependencyRewrite>
	enablements?: EnablementTransferMode
	expectedFingerprint: string
	dryRunJobId?: string
	wholeOrg?: { skipOrphans: boolean }
	reviewedFiles?: ReviewedFiles
}

export type PackageTransferDryRunPayload = Omit<
	OrgTransferApplyPayload,
	| 'credentialIds'
	| 'expectedFingerprint'
	| 'wholeOrg'
	| 'dryRunJobId'
	| 'reviewedFiles'
> & {
	dryRun: true
	files?: FilesTransferSelection
	/** Credentials to move in the same batch, as adminCredentialTransfer. */
	credentialIds?: Array<string>
	sourceReferenceCursor?: string
	credentialUseCursor?: string
}

type DryRunCredentialUseScan = Pick<
	CredentialSourceUsageScan,
	'scanned' | 'next_cursor' | 'source_users' | 'unknown' | 'stopped_at'
> & {
	pages: number
	blockers: Array<OrgTransferFinding>
	warnings: Array<OrgTransferFinding>
	refusals: Array<OrgTransferFinding>
}

/**
 * Pages the credential-use scan on from the plan's first page, one durable
 * step a page, until it ends, stalls, or reaches `scanUntil`. A replay
 * resumes from the last completed page.
 */
async function pageDryRunCredentialUse(input: {
	env: Env
	instanceId: string
	step: Pick<WorkflowStep, 'do'>
	from: { id: string; slug: string }
	credentialIds: ReadonlySet<string>
	credentialNames: Array<string>
	packageIds: ReadonlySet<string>
	cursor: string | null
	first: CredentialSourceUsageScan
	scanUntil: number
}): Promise<DryRunCredentialUseScan> {
	const blockers = [...input.first.blockers]
	const unknown = [...input.first.unknown]
	const sourceUsers = [...input.first.source_users]
	const unknownWarning = (finding: OrgTransferFinding) =>
		finding.code !== 'credential_use_unknown'
	const warnings = input.first.warnings.filter(unknownWarning)
	let scanned = input.first.scanned
	let pages = 1
	let from = input.cursor
	let page = input.first
	let evidence: CallerScopeEvidence | undefined
	while (
		page.next_cursor !== null &&
		page.next_cursor !== from &&
		pages < workflowCredentialUseMaxPages &&
		Date.now() < input.scanUntil
	) {
		const cursor: string = page.next_cursor
		from = cursor
		const previous = page
		page = await withCallerScopePages({
			env: input.env,
			name: `credential use page ${pages + 1}`,
			checkpoint: scanPageCheckpoint(input),
			retryUntil: () => input.scanUntil,
			evidence,
			onEvidence: (value) => {
				evidence = value
			},
			work: async (callerScopePaging) => {
				const scanned = {
					...(await scanCredentialSourceUsage({
						env: input.env,
						from: input.from,
						credentialIds: input.credentialIds,
						packageIds: input.packageIds,
						cursor,
						callerScopePaging,
						budget: workflowCredentialUseBudget,
						maxPackages: workflowCredentialUsePageSize,
					})),
					digests: [],
				}
				// Throwing retries the step, which recomputes the scopes.
				if (
					scanned.next_cursor === cursor &&
					isCallerScopesDeferral(scanned.stopped_at?.reason)
				)
					throw new Error(callerScopesDeferredReason)
				return scanned
			},
		}).catch(async (error: unknown): Promise<CredentialSourceUsageScan> => {
			if (!(error instanceof Error) || !isCallerScopesDeferral(error.message))
				throw error
			const packageName = await credentialScopeStallPackage(
				input.env,
				input.from.id,
				cursor,
				input.packageIds,
			)
			return {
				scanned: 0,
				next_cursor: cursor,
				source_users: [],
				unknown: [],
				blockers: [],
				warnings: [],
				digests: [],
				cached: 0,
				cache_bound: previous.cache_bound,
				stopped_at: {
					...previous.stopped_at,
					package_id: cursor,
					package: packageName ?? previous.stopped_at?.package ?? cursor,
					reason: `${callerScopesDeferredReason}; credentials under review: ${input.credentialNames.join(', ') || 'undetermined'}`,
				},
			}
		})
		pages += 1
		scanned += page.scanned
		blockers.push(...page.blockers)
		unknown.push(...page.unknown)
		sourceUsers.push(...page.source_users)
		warnings.push(...page.warnings.filter(unknownWarning))
	}
	const merged: CredentialSourceUsageScan = {
		...page,
		scanned,
		source_users: sourceUsers,
		unknown,
		blockers,
		warnings,
		digests: [],
	}
	return {
		pages,
		scanned,
		next_cursor: page.next_cursor,
		source_users: sourceUsers,
		unknown,
		stopped_at: page.stopped_at,
		blockers,
		warnings,
		refusals: credentialSourceUsageDryRunRefusals(
			merged,
			input.from.slug,
			from,
		),
	}
}

export async function packageTransferDryRunIdPrefix(actorId: string) {
	return `package-dry-run-${(await sha256Hex(actorId)).slice(0, 32)}-`
}

async function pageDryRunSourceReferences(input: {
	env: Env
	instanceId: string
	step: Pick<WorkflowStep, 'do'>
	from: { id: string; slug: string }
	packageIds: ReadonlyArray<string>
	cursor: string | null
	deadline: number
}): Promise<PackageTransferSourceScan> {
	const references = new Map<
		string,
		PackageTransferSourceScan['references'][number]
	>()
	const warnings = new Map<string, OrgTransferFinding>()
	let scanned = 0
	let cursor = input.cursor
	for (let index = 1; index <= orgTransferApplyMaxScanPages; index++) {
		const remaining = input.deadline - Date.now()
		if (remaining <= 0) break
		const from = cursor
		const result = await input.step.do(
			`source reference page ${index}`,
			scanStepConfig,
			async () => {
				const page = await scanPackageTransferSourceReferences({
					env: input.env,
					fromOrgId: input.from.id,
					fromSlug: input.from.slug,
					packageIds: input.packageIds,
					cursor: from,
					budget: {
						...packageTransferSourceScanBudget,
						budgetMs: Math.max(
							0,
							Math.min(
								packageTransferSourceScanBudget.budgetMs,
								input.deadline - Date.now(),
							),
						),
					},
				})
				return await storeDryRunCheckpoint(input.env, input.instanceId, page)
			},
		)
		const page = await readDryRunCheckpoint<PackageTransferSourceScan>(
			input.env,
			result,
			() =>
				new McpCallerError(
					'Incomplete scan evidence: a source reference page is missing or changed.',
				),
		)
		scanned += page.scanned
		for (const reference of page.references)
			references.set(
				JSON.stringify([reference.importer_id, reference.package_id]),
				reference,
			)
		for (const warning of page.warnings)
			warnings.set(warning.subject ?? warning.message, warning)
		cursor = page.next_cursor
		if (cursor === null || cursor === from) {
			return {
				scanned,
				next_cursor: cursor,
				references: [...references.values()],
				warnings: [...warnings.values()],
			}
		}
	}
	return {
		scanned,
		next_cursor: cursor ?? ':start',
		references: [...references.values()],
		warnings: [...warnings.values()],
	}
}

export async function runPackageTransferDryRunJob(input: {
	env: Env
	instanceId: string
	payload: PackageTransferDryRunPayload
	step: Pick<WorkflowStep, 'do'>
	startedAt: number
}) {
	const { env, instanceId, payload, step } = input
	const review = {
		fromOrgId: payload.fromOrgId,
		toOrgId: payload.toOrgId,
		enablements: payload.enablements ?? 'move',
	}
	const windows = packageTransferPlanningWindows(
		input.startedAt,
		backgroundTransferStagingTtlSeconds * 1_000,
	)
	const { deadline } = windows
	const authorizationLabel = 'package_transfer.dry_run.authorize'
	const timings = createPackageTransferTimings()
	try {
		const timeoutMs = deadline - Date.now()
		const denied = await withDeadline(
			{ label: authorizationLabel, timeoutMs },
			() =>
				step.do(
					'authorize dry run',
					{
						timeout: `${Math.max(1, Math.ceil(timeoutMs / 1_000))} seconds`,
						retries: { limit: 0, delay: '1 second' },
					},
					() => actorDenied(env, payload),
				),
		)
		if (denied) throw new McpCallerError(denied.message)
		const checkpointWith =
			(config: WorkflowStepConfig, label: 'staging' | 'credential use') =>
			async <T>(name: string, work: () => Promise<T>) => {
				const result = await step.do(name, config, async () => {
					const denial = await actorDenied(env, payload)
					if (denial) return { refused: denial.message }
					try {
						return await storeDryRunCheckpoint(env, instanceId, await work())
					} catch (error) {
						if (error instanceof TransferCheckpointRefused)
							return { refused: error.message }
						throw error
					}
				})
				if ('refused' in result)
					throw new TransferCheckpointRefused(result.refused)
				const value =
					label === 'credential use'
						? await readCredentialUseCheckpoint<T>(env, result)
						: await readDryRunCheckpoint<T>(
								env,
								result,
								() =>
									new TransferCheckpointRefused(
										`Transfer refused: an oversized ${label} checkpoint is missing or changed. No fingerprint was issued.`,
									),
							)
				windows.checkpointCompleted()
				return value
			}
		const credentialUseCheckpoint = checkpointWith(
			scanStepConfig,
			'credential use',
		)
		const plan = await runPackageTransfer({
			...payload,
			env,
			transferId: instanceId,
			dryRunJobId: instanceId,
			stagingTtlSeconds: backgroundTransferStagingTtlSeconds,
			mode: 'dry-run',
			deferSourceReferenceScan: true,
			background: {
				get deadline() {
					return windows.deadline
				},
				clock: windows.clock,
				timings,
				checkpoint: checkpointWith(
					{
						timeout: `${transferCheckpointTimeoutMinutes} minutes`,
						retries: { limit: 2, delay: '3 seconds' },
					},
					'staging',
				),
				credentialUseCheckpoint,
			},
		})
		const scope = plan.summary.scope as PackageTransferDetails | undefined
		const sourceReferenceScan =
			payload.packageIds.length > 0 && plan.refusals.length === 0
				? await pageDryRunSourceReferences({
						env,
						instanceId,
						step,
						from: plan.summary.from,
						packageIds: payload.packageIds,
						cursor: payload.sourceReferenceCursor ?? null,
						deadline: windows.deadline,
					})
				: null
		const credentialUseScan = plan.credentialUseScan
			? await pageDryRunCredentialUse({
					env,
					instanceId,
					step,
					from: plan.summary.from,
					credentialIds: new Set(
						scope?.credential_transfer?.credentials.map(({ id }) => id),
					),
					credentialNames:
						scope?.credential_transfer?.credentials.map(({ name }) => name) ??
						[],
					packageIds: new Set(payload.packageIds),
					cursor: payload.credentialUseCursor ?? null,
					first: plan.credentialUseScan,
					scanUntil: windows.credentialScanCutoff,
				})
			: null
		const files = payload.files
			? await reviewFilesInventory({
					env,
					fromOrgId: payload.fromOrgId,
					toOrgId: payload.toOrgId,
					selection: payload.files,
					otherApplySteps: payload.credentialIds?.length
						? workflowCredentialUseMaxPages
						: 0,
					checkpoint: checkpointWith(scanStepConfig, 'staging'),
				})
			: null
		const incomplete = [
			sourceReferenceScan?.next_cursor != null &&
				'source reference scan did not finish',
			credentialUseScan?.next_cursor != null &&
				(isCallerScopesDeferral(credentialUseScan.stopped_at?.reason)
					? `credential caller scopes could not be determined for ${credentialUseScan.stopped_at?.package} (${credentialUseScan.stopped_at?.reason})`
					: 'source credential-use scan did not finish'),
			(Boolean(credentialUseScan?.unknown.length) ||
				plan.credentialUse?.warnings.some(
					({ code }) => code === 'credential_use_unknown',
				)) &&
				'credential use could not be fully determined',
		].filter(Boolean)
		const complete =
			incomplete.length === 0 &&
			plan.refusals.length === 0 &&
			(credentialUseScan?.refusals.length ?? 0) === 0 &&
			(!files || files.fingerprint !== null)
		const fingerprint = files
			? complete
				? await combinedFilesFingerprint(plan.fingerprint, files.fingerprint)
				: ''
			: plan.fingerprint
		return {
			...review,
			outcome: complete ? ('complete' as const) : ('refused' as const),
			reason: incomplete.length
				? `Incomplete scan evidence: ${incomplete.join('; ')}.`
				: null,
			...(complete &&
				files?.fingerprint &&
				payload.files && {
					reviewedFiles: {
						selection: payload.files,
						fingerprint: files.fingerprint,
						packageFingerprint: plan.fingerprint,
					} satisfies ReviewedFiles,
				}),
			// Its pages are folded into credential_use_scan, without digests.
			plan: {
				...plan,
				fingerprint,
				sourceReferenceScan,
				credentialUseScan: null,
				...(files && { files: files.report }),
			},
			credential_use_scan: credentialUseScan,
		}
	} catch (error) {
		const timedOut =
			error instanceof DeadlineExceededError &&
			error.label === authorizationLabel
		const incompleteScopes =
			error instanceof Error && isCallerScopesDeferral(error.message)
		if (!timedOut && !incompleteScopes && !(error instanceof McpCallerError))
			throw error
		return {
			...review,
			outcome: 'refused' as const,
			reason: timedOut
				? 'Transfer refused: authorization did not complete within the background planning budget. No fingerprint was issued.'
				: incompleteScopes
					? `Incomplete scan evidence: credential caller scopes could not be determined. ${error instanceof Error ? error.message : ''}`
					: error instanceof McpCallerError
						? error.message
						: null,
			plan: null,
			...((timedOut || error instanceof PackageTransferPlanningDeadline) && {
				progress: timings.stagingProgress(new Set(payload.packageIds).size),
			}),
			timings: timings.report(),
		}
	}
}

export type OrgTransferApplyOutput = {
	outcome: 'refused' | 'failed' | 'applied'
	applied: boolean
	fingerprint: string
	refusals: Array<OrgTransferFinding>
	failure: {
		failed_step: string
		message: string
		code?: string
		recovery?: string
	} | null
	backup_key: string | null
	parked_releases?: Array<{ source_id: string; reason: string }>
	post_commit_warnings?: Array<OrgTransferFinding>
	mcp_connections?: Array<OrgTransferMcpConnection>
	/** `cached`: packages read from the scan cache instead of scanned. */
	scan: { pages: number; scanned: number; cached: number; rechecked: number }
}

export { orgTransferApplyMaxScanPages }

/** Room for the caller-scope budget plus a page's lead budget. */
const scanStepConfig = {
	retries: { limit: 3, delay: '5 seconds', backoff: 'exponential' },
	timeout: '3 minutes',
} as const

function scanPageCheckpoint(input: {
	env: Env
	instanceId: string
	step: Pick<WorkflowStep, 'do'>
}): CallerScopeCheckpoint {
	const { env, instanceId, step } = input
	return async <T>(name: string, work: () => Promise<T>) => {
		const result = await step.do(
			name,
			scanStepConfig,
			observeOrgTransferStep(name, async () => {
				const value = await work()
				if (
					name.includes(' caller scopes ') ||
					(value && typeof value === 'object' && 'callerScopeRequest' in value)
				)
					return {
						scopeCheckpoint: await storeDryRunCheckpoint(
							env,
							instanceId,
							value,
						),
					}
				return value as CredentialSourceUsagePage
			}),
		)
		if ('scopeCheckpoint' in result)
			return readCredentialUseCheckpoint<T>(env, result.scopeCheckpoint)
		return result as unknown as T
	}
}

/** Do not retry the move; a replay checks the instance's commit record. */
const applyStepConfig = {
	retries: { limit: 0, delay: '1 second' },
	timeout: '10 minutes',
} as const

const reconcileStepConfig = {
	retries: { limit: 2, delay: '1 second', backoff: 'exponential' },
	timeout: '2 minutes',
} as const

// Reserve steps for plan, apply, reconciliation and its failure handler.
const applyScanStepLimit = 10_000 - 4
const gateCredentialUseMaxPages =
	workflowCredentialUseMaxPages * workflowCredentialUsePageSize

async function observeGatePage(
	phase: string,
	index: number,
	work: () => Promise<CredentialSourceUsagePage>,
	d1: ReturnType<typeof createCredentialScanD1>,
	fromSlug: string,
	remainingMs?: () => number,
) {
	const started = Date.now()
	const page = index + 1
	logOrgTransferPhase(`${phase} start`, { page })
	d1.begin(remainingMs)
	const result = await work().catch((error: unknown) => {
		if (!d1.failure()) throw error
		return null
	})
	const failure = d1.failure()
	if (failure) {
		console.warn(
			JSON.stringify({
				message: 'org transfer credential scan D1 retry exhausted',
				phase,
				page,
				...failure,
			}),
		)
		return {
			next_cursor: null,
			scanned: 0,
			cached: 0,
			cache_bound: true,
			digests: [],
			unknown: [],
			stopped_at: null,
			blockers: [
				{
					code: 'credential_use_unscanned',
					message: `The credential-use scan of @${fromSlug} could not finish page ${page} because D1 remained unavailable after retrying. Nothing moved. Apply again.`,
					table: 'saved_packages',
				},
			],
		} satisfies CredentialSourceUsagePage
	}
	if (!result) throw new Error('Credential scan failed without D1 diagnostics')
	logOrgTransferPhase(`${phase} complete`, {
		page,
		durationMs: Date.now() - started,
		packages: result.scanned,
		digests: result.digests.length,
		blockers: result.blockers.length,
		unknown: result.unknown.length,
	})
	return result
}

class ApplyScanStepLimitReached extends Error {}

function stagingFailure(error: unknown) {
	if (error instanceof StagedTransferCredentialNeedsUnavailable)
		error = new OrgTransferStagingError('staged_credential_needs_unavailable')
	if (error instanceof StagedStorageTargetNotEmptyError)
		return {
			code: 'target_storage_not_empty',
			message: error.message,
			recovery:
				'Choose an empty destination or move its existing storage data, then run a fresh dry run.',
		}
	if (error instanceof ApplyScanStepLimitReached)
		return {
			code: 'staging_step_budget_exceeded',
			message: 'Transfer staging exceeds the workflow step budget.',
			recovery: 'Transfer fewer packages or reduce the amount of storage data.',
		}
	if (error instanceof OrgTransferStagingError)
		return {
			code: error.code,
			message: error.message,
			recovery: error.recovery,
		}
	return null
}

type StagingCheckpointFailure = {
	stagingFailure: NonNullable<ReturnType<typeof stagingFailure>>
}

function isStagingCheckpointFailure(
	result: object | null,
): result is StagingCheckpointFailure {
	return result !== null && 'stagingFailure' in result
}

async function runStagingAttempt<T>(
	work: () => Promise<T>,
	isFinalAttempt: boolean,
): Promise<T | StagingCheckpointFailure> {
	try {
		return await work()
	} catch (error) {
		const failure = stagingFailure(error)
		if (!failure || !isFinalAttempt) throw error
		reportHandledError('org-transfer-stage-resources', error)
		return { stagingFailure: failure }
	}
}

type TransferCompletion = Required<
	Pick<OrgTransferApplyOutput, 'post_commit_warnings' | 'mcp_connections'>
>

const completionUnavailable: OrgTransferFinding = {
	code: 'post_commit_step_failed',
	message: 'The move committed, but completion details could not be recovered.',
}

/** Bound on kody-platform, where MCP capabilities run. */
export function orgTransferWorkflows(env: Env) {
	const binding = (
		env as Env & {
			ORG_TRANSFER_WORKFLOWS?: Workflow<
				OrgTransferApplyPayload | PackageTransferDryRunPayload
			>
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
 * Applies a reviewed selective or whole-org transfer. Selective credential
 * moves page the usage scan, then recheck changed inputs under the leases.
 * Branch reconciliation runs separately after the move.
 */
export async function runOrgTransferApply(input: {
	env: Env
	instanceId: string
	payload: OrgTransferApplyPayload
	step: Pick<WorkflowStep, 'do'>
	nowMs?: () => number
	maxScanSteps?: number
	transfer?: typeof runPackageTransfer
}): Promise<OrgTransferApplyOutput> {
	const { env, payload, step } = input
	logOrgTransferPhase('workflow input', {
		payloadBytes: new TextEncoder().encode(JSON.stringify(payload)).byteLength,
		packages: payload.packageIds.length,
		credentials: payload.credentialIds.length,
	})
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
							stagingTtlSeconds: args.stagingTtlSeconds,
						}),
						actorUserId: args.actor.userId,
						fromOrgId: args.fromOrgId,
						toOrgId: args.toOrgId,
						mode: args.mode,
						skipOrphans: payload.wholeOrg!.skipOrphans,
						expectedFingerprint: args.expectedFingerprint,
						transferId: args.transferId,
						applyGate: args.applyGate,
						beforeCommit: args.beforeCommit,
						storageApply: args.storageApply,
						addCutoverStatements: args.addCutoverStatements,
						deferStorageCheck: args.deferStorageCheck,
					})
			: runPackageTransfer)
	const credentialIds = new Set(payload.credentialIds)
	const packageIds = new Set(payload.packageIds)
	const filesFingerprint =
		payload.reviewedFiles?.packageFingerprint ?? payload.expectedFingerprint
	const files =
		payload.reviewedFiles &&
		(await import('#worker/org-transfer/files-apply.ts')).filesTransferApply({
			env,
			transferId: input.instanceId,
			fromOrgId: payload.fromOrgId,
			toOrgId: payload.toOrgId,
			review: payload.reviewedFiles,
			otherApplySteps: credentialIds.size ? workflowCredentialUseMaxPages : 0,
			checkpoint: async (name, work) => {
				const stored = await step.do(name, scanStepConfig, async () =>
					storeDryRunCheckpoint(env, input.instanceId, await work()),
				)
				return readDryRunCheckpoint(
					env,
					stored,
					() =>
						new Error(
							'Files transfer checkpoint evidence is missing or changed.',
						),
				)
			},
		})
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
	const planTransfer = async () => {
		if (payload.packageIds.length > 0 || payload.wholeOrg) {
			const denied = await actorDenied(env, payload)
			if (denied)
				return {
					from: { id: payload.fromOrgId, slug: payload.fromOrgId },
					fingerprint: filesFingerprint,
					refusals: [denied],
				}
			const jobs = await jobsData(env).listJobsForUser({
				userId: payload.fromOrgId,
			})
			const nowIso = new Date(input.nowMs?.() ?? Date.now()).toISOString()
			const running = jobs.filter((job) =>
				jobClaimBlocksOwnerTransfer(job, nowIso),
			)
			if (running.length > 0) {
				const { results } = await env.APP_DB.prepare(
					`SELECT source_id FROM saved_packages
					 WHERE user_id = ? AND deleted_at IS NULL AND source_id IS NOT NULL
					   AND (? = 1 OR id IN (SELECT value FROM json_each(?)))`,
				)
					.bind(
						payload.fromOrgId,
						payload.wholeOrg ? 1 : 0,
						JSON.stringify(payload.packageIds),
					)
					.all<{ source_id: string }>()
				const sources = new Set(results.map(({ source_id }) => source_id))
				const job = running.find((job) => sources.has(job.record.sourceId))
				if (job)
					return {
						from: { id: payload.fromOrgId, slug: payload.fromOrgId },
						fingerprint: filesFingerprint,
						refusals: [runningTransferJobFinding(job.id)],
					}
			}
		}
		if (payload.dryRunJobId && !payload.wholeOrg) {
			// The starter verified the completed dry run. The full plan and
			// fingerprint are rechecked under the leases before any write.
			const from = await resolveOrg(env.APP_DB, payload.fromOrgId, 'source')
			const denied = await actorDenied(env, payload)
			return {
				from,
				fingerprint: filesFingerprint,
				refusals: denied ? [denied] : [],
			}
		}
		const result = await transfer({
			env,
			baseUrl: payload.baseUrl,
			actor: payload.actor,
			fromOrgId: payload.fromOrgId,
			toOrgId: payload.toOrgId,
			packageIds: payload.packageIds,
			credentialIds: payload.credentialIds,
			subscriptionRepoints: payload.subscriptionRepoints,
			dependencyRewrites: payload.dependencyRewrites,
			enablements: payload.enablements,
			mode: 'dry-run',
			expectedFingerprint: filesFingerprint,
			dryRunJobId: payload.dryRunJobId,
			stagingTtlSeconds: backgroundTransferStagingTtlSeconds,
			skipScans: true,
			deferStorageCheck: true,
		})
		return {
			fingerprint: result.fingerprint,
			refusals: result.refusals,
			from: { id: result.summary.from.id, slug: result.summary.from.slug },
		}
	}
	const planned = await step.do(
		'plan',
		scanStepConfig,
		observeOrgTransferStep('plan', planTransfer),
	)
	const scan = { pages: 0, scanned: 0, cached: 0, rechecked: 0 }
	if (planned.refusals.length > 0) {
		return refused(planned.refusals, planned.fingerprint, scan)
	}
	let remainingScanSteps = input.maxScanSteps ?? applyScanStepLimit
	const scanCheckpoint = scanPageCheckpoint(input)
	const checkpoint: CallerScopeCheckpoint = (name, work) => {
		if (remainingScanSteps <= 0) throw new ApplyScanStepLimitReached()
		remainingScanSteps--
		return scanCheckpoint(name, work)
	}
	let callerScopeEvidence: CallerScopeEvidence | undefined
	const scanned =
		credentialIds.size > 0
			? await driveCredentialSourceUsageScan({
					from: planned.from,
					maxPages: workflowCredentialUseMaxPages,
					runPage: async (from, index) => {
						try {
							return await withCallerScopePages({
								env,
								name: `scan page ${index + 1}`,
								checkpoint,
								evidence: callerScopeEvidence,
								onEvidence: (evidence) => {
									callerScopeEvidence = evidence
								},
								work: async (callerScopePaging) => {
									const page = credentialSourceUsagePage(
										await scanCredentialSourceUsage({
											env,
											from: planned.from,
											credentialIds,
											packageIds,
											cursor: from,
											callerScopePaging,
											budget: workflowCredentialUseBudget,
											maxPackages: workflowCredentialUsePageSize,
											nowMs: input.nowMs,
										}),
									)
									// Throwing retries the step, which recomputes the scopes.
									if (
										page.next_cursor === from &&
										isCallerScopesDeferral(page.stopped_at?.reason)
									)
										throw new Error(callerScopesDeferredReason)
									return page
								},
							})
						} catch (error) {
							const stepLimitReached =
								error instanceof ApplyScanStepLimitReached
							if (
								!stepLimitReached &&
								(!(error instanceof Error) ||
									!isCallerScopesDeferral(error.message))
							)
								throw error
							return {
								next_cursor: null,
								scanned: 0,
								blockers: [
									stepLimitReached
										? {
												code: 'credential_use_unscanned',
												message:
													'The credential-use scan reached the workflow step limit before finishing. Nothing moved.',
												table: 'saved_packages',
												subject: from ?? undefined,
											}
										: callerScopesUnscannedFinding(planned.from.slug),
								],
								unknown: [],
								digests: [],
								cached: 0,
								cache_bound: true,
								stopped_at: null,
							}
						}
					},
				})
			: { digests: new Map<string, string>(), refusals: [], progress: scan }
	const digests = scanned.digests
	scan.pages = scanned.progress.pages
	scan.scanned = scanned.progress.scanned
	scan.cached = scanned.progress.cached
	if (scanned.refusals.length > 0) {
		return refused(scanned.refusals, planned.fingerprint, scan)
	}
	let evidence:
		| Awaited<ReturnType<NonNullable<typeof files>['review']>>
		| undefined
	let finalEvidence: typeof evidence
	const cleanFiles = async () => {
		try {
			if (files && evidence) await files.clean(evidence)
			return true
		} catch (error) {
			reportHandledError('files-transfer-cleanup-failed', error)
			return false
		}
	}
	const finishApply = async (
		result: OrgTransferApplyOutput,
		storageCleaned = true,
	) => {
		const warnings: Array<OrgTransferFinding> = []
		if (!storageCleaned) warnings.push(orgTransferCleanupWarning)
		if (!(await cleanFiles())) {
			warnings.push({
				code: 'post_commit_step_failed',
				message: 'Files moved, but post-commit cleanup did not finish.',
			})
		}
		return reconcileApplyReleases(
			env,
			step,
			input.instanceId,
			warnings.length && result.applied
				? {
						...result,
						post_commit_warnings: [
							...(result.post_commit_warnings ?? []),
							...warnings,
						],
					}
				: result,
		)
	}
	const committedResult = async (
		fingerprint: string,
	): Promise<OrgTransferApplyOutput | null> => {
		const committed = await committedTransfer(env, input.instanceId)
		return (
			committed && {
				outcome: 'applied',
				applied: true,
				fingerprint,
				refusals: [],
				failure: null,
				backup_key: committed.backup_key,
				...(committed.completion_json
					? (JSON.parse(committed.completion_json) as TransferCompletion)
					: { post_commit_warnings: [completionUnavailable] }),
				scan,
			}
		)
	}
	if (files && payload.reviewedFiles) {
		try {
			if (
				(await combinedFilesFingerprint(
					planned.fingerprint,
					payload.reviewedFiles.fingerprint,
				)) !== payload.expectedFingerprint
			)
				throw new Error(
					'The Files review fingerprint does not match this transfer.',
				)
			const denied = await step.do(
				'Authorize Files apply',
				scanStepConfig,
				() => actorDenied(env, payload),
			)
			if (denied) return refused([denied], payload.expectedFingerprint, scan)
			evidence = await files.review()
			finalEvidence = await files.stage(evidence)
		} catch (error) {
			reportHandledError('files-transfer-stage-refused', error)
			const committed = await committedResult(payload.expectedFingerprint)
			if (committed) return finishApply(committed)
			await cleanFiles()
			return refused(
				[
					{
						code: 'plan_drifted',
						message: error instanceof Error ? error.message : String(error),
					},
				],
				payload.expectedFingerprint,
				scan,
			)
		}
	}
	const applyFingerprint = payload.reviewedFiles
		? payload.expectedFingerprint
		: planned.fingerprint
	const applyTransfer = async (storageApply?: OrgTransferStorageApply) => {
		// Steps run at least once: a replay after this instance's commit
		// finds the package_transfers record the commit batch wrote.
		const committed = await committedResult(applyFingerprint)
		if (committed) return committed
		let rechecked = 0
		const scanD1 = createCredentialScanD1(env.APP_DB)
		const scanEnv = { ...env, APP_DB: scanD1.db }
		let ownerMetadataDigest: string | null = null
		let callerScopePass: OwnerMetadataPass['callerScopes'] | undefined
		const ownerMetadataRefusal = (): OrgTransferFinding => ({
			code: 'credential_use_unscanned',
			message: `Credential-use metadata in @${planned.from.slug} changed or could not be verified under the write lease; nothing moved. Apply again.`,
			table: 'saved_packages',
		})
		type OwnerMetadataPass = ReturnType<typeof createCredentialSourceUsagePass>
		const verifyMetadata = <T>(label: string, read: () => Promise<T>) => {
			const deadline = Date.now() + outboundTimeoutMs.d1
			return withDeadline(
				{ label, timeoutMs: outboundTimeoutMs.d1 },
				(signal) => {
					scanD1.begin(() => deadline - Date.now(), signal)
					return read()
				},
			)
		}
		const readCurrentOwnerDigest = (pass: OwnerMetadataPass) =>
			verifyMetadata('package_transfer.verify_owner_credential_metadata', () =>
				pass.currentDigest(),
			).catch((error: unknown) => {
				reportHandledError(
					'package-transfer-verify-owner-credential-metadata',
					error,
				)
				return null
			})
		const verifyCallerScopes = (pass: OwnerMetadataPass['callerScopes']) =>
			verifyMetadata('package_transfer.verify_caller_scopes', () =>
				pass.unchanged(),
			).catch((error: unknown) => {
				reportHandledError('package-transfer-verify-caller-scopes', error)
				return false
			})
		const result = await transfer({
			env,
			baseUrl: payload.baseUrl,
			actor: payload.actor,
			fromOrgId: payload.fromOrgId,
			toOrgId: payload.toOrgId,
			packageIds: payload.packageIds,
			credentialIds: payload.credentialIds,
			subscriptionRepoints: payload.subscriptionRepoints,
			dependencyRewrites: payload.dependencyRewrites,
			enablements: payload.enablements,
			mode: 'apply',
			expectedFingerprint: filesFingerprint,
			addCutoverStatements:
				files && finalEvidence
					? (now) => files.cutover(finalEvidence!, planned.from.slug, now)
					: undefined,
			dryRunJobId: payload.dryRunJobId,
			stagingTtlSeconds: backgroundTransferStagingTtlSeconds,
			transferId: input.instanceId,
			storageApply,
			beforeCommit: async () => {
				if (ownerMetadataDigest === null) return null
				const pass = createCredentialSourceUsagePass(scanEnv, planned.from.id)
				return (await readCurrentOwnerDigest(pass)) === ownerMetadataDigest &&
					(!callerScopePass || (await verifyCallerScopes(callerScopePass)))
					? null
					: ownerMetadataRefusal()
			},
			applyGate: async () => {
				// Under both write leases: the actor may have lost admin or
				// ownership since the request that started this instance.
				const authStarted = Date.now()
				logOrgTransferPhase('under-lease reauthorize start')
				const denied = await actorDenied(env, payload)
				logOrgTransferPhase('under-lease reauthorize complete', {
					durationMs: Date.now() - authStarted,
					refusals: Number(denied !== null),
				})
				if (denied) return [denied]
				if (credentialIds.size === 0) return []
				const digestStartedAt = Date.now()
				logOrgTransferPhase('under-lease credential digest scan start')
				const changed = new Set<string>()
				const digestPass = createCredentialSourceUsagePass(
					scanEnv,
					planned.from.id,
				)
				callerScopePass = digestPass.callerScopes
				const now = await driveCredentialSourceUsageScan({
					from: planned.from,
					maxPages: gateCredentialUseMaxPages,
					keepDigests: false,
					onPage: (page) => {
						for (const [id, digest] of page.digests)
							if (digests.get(id) !== digest) changed.add(id)
					},
					runPage: (cursor, index) =>
						observeGatePage(
							'under-lease credential digest page',
							index,
							async () =>
								credentialSourceUsagePage(
									await scanCredentialSourceUsage({
										env: scanEnv,
										from: planned.from,
										credentialIds,
										packageIds,
										cursor,
										maxPackages: applyCredentialDigestPageSize,
										digestsOnly: true,
										pass: digestPass,
										callerScopePaging: {
											mode: 'reuse',
											evidence: callerScopeEvidence,
										},
									}),
								),
							scanD1,
							planned.from.slug,
						),
				})
				logOrgTransferPhase('under-lease credential digest scan complete', {
					durationMs: Date.now() - digestStartedAt,
					pages: now.progress.pages,
					packages: now.progress.scanned,
					refusals: now.refusals.length,
				})
				if (now.refusals.length > 0) return now.refusals
				ownerMetadataDigest = await digestPass.snapshotDigest()
				if (
					ownerMetadataDigest !== null &&
					((await readCurrentOwnerDigest(digestPass)) !== ownerMetadataDigest ||
						!(await verifyCallerScopes(digestPass.callerScopes)))
				)
					return [ownerMetadataRefusal()]
				rechecked = changed.size
				if (changed.size === 0) return []
				const nowMs = input.nowMs ?? Date.now
				const startedAt = nowMs()
				const budget = packageTransferCredentialUseBudget
				const remainingMs = () => budget.leadBudgetMs - (nowMs() - startedAt)
				const unreached = new Set(changed)
				const expired = async (): Promise<OrgTransferFinding | null> => {
					if (remainingMs() > 0) return null
					const names: Array<string> = []
					if (unreached.size > 0) {
						try {
							if (
								await canReadCredentialTransferSource(
									env.APP_DB,
									planned.from.id,
									payload.actor.userId,
								)
							) {
								const { results } = await env.APP_DB.prepare(
									`SELECT name FROM saved_packages
									 WHERE user_id = ? AND deleted_at IS NULL
									   AND id IN (SELECT value FROM json_each(?))
									 ORDER BY name, id LIMIT 10`,
								)
									.bind(planned.from.id, JSON.stringify([...unreached]))
									.all<{ name: string }>()
								names.push(...results.map(({ name }) => name))
							}
						} catch (error) {
							reportHandledError(
								'package-transfer-unreached-package-lookup',
								error,
							)
						}
					}
					const unnamed = unreached.size - names.length
					const missing = names.length
						? ` Unreached packages: ${names.join(', ')}${unnamed > 0 ? ` and ${unnamed} more` : ''}.`
						: unnamed > 0
							? ` ${unnamed} package(s) were not reached.`
							: ''
					return {
						code: 'credential_use_unscanned',
						message: `The credential-use recheck of @${planned.from.slug} hit its time budget under the write lease.${missing} Nothing moved. Apply again.`,
						table: 'saved_packages',
						subject: `${rechecked} package(s) changed`,
					}
				}
				const recheckPass = createCredentialSourceUsagePass(
					scanEnv,
					planned.from.id,
				)
				const recheck = await driveCredentialSourceUsageScan({
					from: planned.from,
					maxPages: gateCredentialUseMaxPages,
					keepDigests: false,
					stop: expired,
					onPage: ({ digests }) => {
						for (const [id] of digests) unreached.delete(id)
					},
					runPage: (cursor, index) =>
						observeGatePage(
							'under-lease changed credential page',
							index,
							async () => {
								const left = Math.max(1, remainingMs())
								return credentialSourceUsagePage(
									await scanCredentialSourceUsage({
										env: scanEnv,
										from: planned.from,
										credentialIds,
										packageIds,
										cursor,
										maxPackages: 1,
										onlyPackageIds: changed,
										pass: recheckPass,
										callerScopePaging: {
											mode: 'reuse',
											evidence: callerScopeEvidence,
										},
										budget: {
											...budget,
											budgetMs: Math.min(budget.budgetMs, left),
											leadBudgetMs: left,
										},
										nowMs,
									}),
								)
							},
							scanD1,
							planned.from.slug,
							remainingMs,
						),
				})
				if (
					recheck.refusals.some(
						({ code }) => code === 'credential_use_unscanned',
					)
				)
					return recheck.refusals
				if (ownerMetadataDigest !== null) {
					const snapshot = await recheckPass.snapshotDigest()
					if (
						snapshot !== ownerMetadataDigest ||
						(await readCurrentOwnerDigest(recheckPass)) !==
							ownerMetadataDigest ||
						recheckPass.callerScopes.key() !== digestPass.callerScopes.key() ||
						!(await verifyCallerScopes(recheckPass.callerScopes))
					)
						return [...recheck.refusals, ownerMetadataRefusal()]
				}
				if (recheck.refusals.length > 0) return recheck.refusals
				const pastDeadline = await expired()
				return pastDeadline ? [pastDeadline] : []
			},
		})
		const completion: TransferCompletion = {
			post_commit_warnings: result.postCommitWarnings,
			mcp_connections: result.mcpConnections,
		}
		if (result.applied) {
			try {
				await env.APP_DB.prepare(
					'UPDATE package_transfers SET completion_json = ? WHERE id = ?',
				)
					.bind(JSON.stringify(completion), input.instanceId)
					.run()
			} catch (error) {
				reportHandledError('transfer-record-completion', error)
			}
		}
		return {
			outcome:
				result.outcome === 'applied'
					? 'applied'
					: result.outcome === 'failed'
						? 'failed'
						: 'refused',
			applied: result.applied,
			fingerprint: payload.reviewedFiles
				? payload.expectedFingerprint
				: result.fingerprint,
			refusals: result.refusals,
			failure:
				result.stagingFailure ??
				(result.failure && {
					failed_step: result.failure.failed_step,
					message: result.failure.message,
					...(result.failure.code ? { code: result.failure.code } : {}),
					...(result.failure.recovery
						? { recovery: result.failure.recovery }
						: {}),
				}),
			backup_key: result.backupKey,
			...completion,
			scan: { ...scan, rechecked },
		} satisfies OrgTransferApplyOutput
	}
	type StagedStorage = OrgTransferStorageManifest & {
		expiresAt: number
		artifactPlans: Array<ArtifactPlanIndex>
	}
	let stagedStorage: StagedStorage | null = null
	let artifactWritersFinished: true | undefined
	const storageInputs = { env, transferId: input.instanceId }
	const finishStorage = async (applied = false) => {
		if (input.transfer) return true
		let cleaned = true
		// On an early abort only one cleanup step may still fit. The janitor
		// picks up remaining resources as soon as the journal is terminal.
		const storageIds = applied ? (stagedStorage?.storageIds ?? []) : []
		const groupCount = Math.max(
			1,
			Math.ceil(storageIds.length / orgTransferCleanupPageSize),
		)
		for (let group = 0; group < groupCount; group++) {
			try {
				await step.do(
					group === 0
						? 'finish staged storage'
						: `finish staged storage ${group + 1}`,
					scanStepConfig,
					async () => {
						const first = group * orgTransferCleanupPageSize
						await cleanupOrgTransferStaging({
							...storageInputs,
							abort: true,
							artifactWritersFinished,
							now: Date.now(),
							storageIds:
								groupCount > 1
									? storageIds.slice(first, first + orgTransferCleanupPageSize)
									: undefined,
						})
						return true
					},
				)
			} catch (error) {
				cleaned = false
				reportHandledError(
					`org-transfer-finish-staged-storage:${input.instanceId}`,
					error,
				)
			}
		}
		return cleaned
	}
	if (!input.transfer) {
		let stagingStep = 'prepare staged storage'
		let checkpointFailure: ReturnType<typeof stagingFailure> = null
		const readStagingResult = <T extends object | null>(
			result: T | StagingCheckpointFailure,
		): T => {
			if (isStagingCheckpointFailure(result)) {
				checkpointFailure = result.stagingFailure
				throw new Error(checkpointFailure.message)
			}
			return result
		}
		try {
			const preparation = await step.do(
				stagingStep,
				applyStepConfig,
				async () =>
					runStagingAttempt(
						async (): Promise<{
							budgetExceeded: boolean
							manifest: StagedStorage | null
							result: OrgTransferApplyOutput
						}> => {
							let manifest: StagedStorage | null = null
							let budgetExceeded = false
							const result = await applyTransfer({
								phase: 'stage',
								async start(plan, review) {
									const availableSteps =
										remainingScanSteps -
										1 -
										Math.max(
											1,
											Math.ceil(
												plan.storageIds.length / orgTransferCleanupPageSize,
											),
										)
									const minimumSteps =
										await projectedMinimumOrgTransferStorageSteps({
											env,
											...plan,
											availableSteps,
										})
									if (minimumSteps > availableSteps) {
										budgetExceeded = true
										return
									}
									const journal = await startOrgTransferStaging(env.APP_DB, {
										...plan,
										transferId: input.instanceId,
									})
									const artifactPlans = await saveOrgTransferArtifactPlans({
										db: env.APP_DB,
										transferId: input.instanceId,
										review,
									})
									manifest = { ...plan, ...journal, artifactPlans }
								},
							})
							return { manifest, result, budgetExceeded }
						},
						true,
					),
			)
			const prepared = readStagingResult(preparation)
			if (prepared.budgetExceeded) throw new ApplyScanStepLimitReached()
			stagedStorage = prepared.manifest
			if (!stagedStorage) return finishApply(prepared.result)
			const reservedSteps =
				1 +
				Math.max(
					1,
					Math.ceil(
						stagedStorage.storageIds.length / orgTransferCleanupPageSize,
					),
				)
			if (remainingScanSteps < reservedSteps)
				throw new ApplyScanStepLimitReached()
			await stageOrgTransferStorage({
				...stagedStorage,
				...storageInputs,
				checkpoint: async (name, work) => {
					stagingStep = name
					if (remainingScanSteps <= reservedSteps)
						throw new ApplyScanStepLimitReached()
					remainingScanSteps--
					const result = await step.do(name, scanStepConfig, (ctx) =>
						runStagingAttempt(
							work,
							ctx?.attempt > scanStepConfig.retries.limit,
						),
					)
					return readStagingResult(result)
				},
			})
			let allFirstAttempts = true
			await stageOrgTransferArtifacts({
				...storageInputs,
				plans: stagedStorage.artifactPlans,
				checkpoint: async (name, work) => {
					stagingStep = name
					if (remainingScanSteps <= reservedSteps)
						throw new ApplyScanStepLimitReached()
					remainingScanSteps--
					const result = await step.do(name, scanStepConfig, async (ctx) => {
						return runStagingAttempt(async () => {
							await work()
							return { firstAttempt: ctx?.attempt === 1 }
						}, ctx?.attempt > scanStepConfig.retries.limit)
					})
					const completed = readStagingResult(result)
					// A retried step may have timed out with a write still in flight.
					allFirstAttempts &&= completed?.firstAttempt === true
					return true
				},
			})
			if (allFirstAttempts) artifactWritersFinished = true
		} catch (error) {
			if (!checkpointFailure)
				reportHandledError('org-transfer-stage-resources', error)
			const cause = checkpointFailure ??
				stagingFailure(error) ?? {
					code: 'staging_checkpoint_failed',
					message: 'The checkpoint did not complete.',
					recovery:
						'Check workflow logs for this checkpoint before retrying with a fresh dry run.',
				}
			const message = `${stagingStep}: ${cause.message} Nothing moved. ${cause.recovery}`
			await finishStorage()
			return finishApply({
				...refused(
					[
						error instanceof StagedStorageTargetNotEmptyError
							? {
									code: 'target_storage_not_empty',
									message: error.message,
									table: 'user_storage_buckets',
									subject: error.storageId,
								}
							: {
									code: 'plan_drifted',
									message,
								},
					],
					applyFingerprint,
					scan,
				),
				failure: { failed_step: stagingStep, ...cause },
			})
		}
	}
	const manifest = stagedStorage
	const storageApply: OrgTransferStorageApply | undefined = manifest
		? {
				phase: 'commit',
				stagedArtifacts: true,
				manifest: {
					from: manifest.from,
					to: manifest.to,
					fingerprint: manifest.fingerprint,
					storageIds: manifest.storageIds,
				},
				async verify() {
					await verifyOrgTransferArtifactPayloads(env, input.instanceId)
					const copies = await verifyStagedOrgTransferStorage({
						...manifest,
						...storageInputs,
					})
					await markOrgTransferStagingVerified(env.APP_DB, {
						fingerprint: manifest.fingerprint,
						transferId: input.instanceId,
					})
					return copies
				},
				statements: () =>
					commitOrgTransferStagingStatements(env.APP_DB, {
						transferId: input.instanceId,
						fingerprint: manifest.fingerprint,
					}),
				recordJobUndo: (jobs) =>
					recordOrgTransferJobUndo(env.APP_DB, input.instanceId, jobs),
				committed: async () => {
					const aborted = await runD1WithRetry(() =>
						abortOrgTransferStaging(env.APP_DB, input.instanceId),
					)
					if (aborted) return false
					return (
						(await runD1WithRetry(() => committedResult(applyFingerprint))) !==
						null
					)
				},
			}
		: undefined
	const applied = step.do(
		'apply',
		applyStepConfig,
		observeOrgTransferStep('apply', () => applyTransfer(storageApply)),
	)
	const result = await applied.catch(async (error: unknown) => {
		const committed = await runD1WithRetry(() =>
			committedResult(applyFingerprint),
		)
		if (committed) return committed
		await finishStorage()
		await cleanFiles()
		throw error
	})
	const storageCleaned = await finishStorage(result.applied)
	return finishApply(result, storageCleaned)
}

async function reconcileApplyReleases(
	env: Env,
	step: Pick<WorkflowStep, 'do'>,
	instanceId: string,
	result: OrgTransferApplyOutput,
): Promise<OrgTransferApplyOutput> {
	if (!result.applied || !env.BUNDLE_ARTIFACTS_KV || !env.REPO_SESSION)
		return result
	try {
		const parked = await step.do(
			'reconcile staged releases',
			reconcileStepConfig,
			observeOrgTransferStep('reconcile staged releases', () =>
				reconcileTransferReleases(env, instanceId),
			),
		)
		return parked.length === 0 ? result : { ...result, parked_releases: parked }
	} catch (error) {
		reportHandledError('transfer-reconcile-step-exhausted', error)
		const reason =
			'Could not confirm branch reconciliation after bounded retries; inspect the staged releases before writing.'
		Sentry.captureMessage('Package transfer reconciliation step exhausted', {
			level: 'error',
			extra: { transferId: instanceId, reason },
		})
		let parked: Array<{ source_id: string; reason: string }> | undefined
		try {
			parked = await step.do(
				'park unresolved releases',
				reconcileStepConfig,
				observeOrgTransferStep('park unresolved releases', async () => {
					await env.APP_DB.prepare(
						`UPDATE package_transfer_staged_releases SET state = 'parked', reason = ?
					 WHERE transfer_id = ? AND state = 'pending'`,
					)
						.bind(reason, instanceId)
						.run()
					const rows = await env.APP_DB.prepare(
						`SELECT source_id, reason FROM package_transfer_staged_releases
					 WHERE transfer_id = ? AND state = 'parked'`,
					)
						.bind(instanceId)
						.all<{ source_id: string; reason: string }>()
					return rows.results
				}),
			)
		} catch (parkError) {
			reportHandledError('transfer-park-unresolved-releases', parkError)
		}
		return {
			...result,
			...(parked ? { parked_releases: parked } : {}),
			post_commit_warnings: [
				...(result.post_commit_warnings ?? []),
				{ code: 'post_commit_step_failed', message: reason },
			],
		}
	}
}

async function committedTransfer(env: Env, instanceId: string) {
	return await env.APP_DB.prepare(
		`SELECT backup_key, completion_json FROM package_transfers WHERE id = ?1`,
	)
		.bind(instanceId)
		.first<{ backup_key: string | null; completion_json: string | null }>()
}

async function actorDenied(
	env: Env,
	payload: OrgTransferApplyPayload | PackageTransferDryRunPayload,
): Promise<OrgTransferFinding | null> {
	if ('wholeOrg' in payload && payload.wholeOrg) {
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
	OrgTransferApplyPayload | PackageTransferDryRunPayload
> {
	constructor(ctx: ExecutionContext, env: Env) {
		super(
			ctx,
			withPackageAppAdmissionWrites(env, (work) => ctx.waitUntil(work)),
		)
	}

	override async run(
		event: WorkflowEvent<
			OrgTransferApplyPayload | PackageTransferDryRunPayload
		>,
		step: WorkflowStep,
	) {
		if ('dryRun' in event.payload) {
			return await runPackageTransferDryRunJob({
				env: this.env,
				instanceId: event.instanceId,
				payload: event.payload,
				step,
				startedAt: event.timestamp.getTime(),
			})
		}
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
