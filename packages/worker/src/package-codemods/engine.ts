import { utf8ByteLength } from '@kody-internal/shared/backup-restore-safety.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { listOwnerIdsPendingDeletion } from '#worker/account/owner-deletion-state.ts'
import {
	listSavedPackagesByUserId,
	listSavedPackagesPage,
} from '#worker/package-registry/repo.ts'
import { planCodemodApplyWrites } from './apply-write-plan.ts'
import { isSavedPackageLocked } from '#worker/package-registry/package-publish-lock.ts'
import { refreshSavedPackageProjection } from '#worker/package-registry/service.ts'
import { loadPackageSourceBySourceId } from '#worker/package-registry/source.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { getPackageScopeByUserId } from '#worker/package-registry/user-scope.ts'
import {
	resolveArtifactSourceBranchTip,
	resolveArtifactSourceHead,
} from '#worker/repo/artifacts.ts'
import {
	getStagedJson,
	putStagedJson,
} from '#worker/repo/chunked-kv-staging.ts'
import {
	createSnapshotFilesWorkspace,
	repoCheckKinds,
	runRepoChecks,
	type RepoCheckRunResult,
} from '#worker/repo/checks.ts'
import {
	fastForwardPackageCodemodBranch,
	writePackageCodemodBranch,
} from '#worker/repo/source-sync.ts'
import {
	closeKodyPackageMergeRequest,
	openKodyPackageMergeRequest,
	recordKodyPackageMergeRequestHistory,
} from '#worker/package-capabilities/package-merge-requests.ts'
import { sourceSyncSessionIdPrefix } from '#worker/repo/repo-session-due.ts'
import { repoSessionRpc } from '#worker/repo/repo-session-rpc.ts'
import { publishedPublishChecksAreCurrent } from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	createPackageCodemodRun,
	getPackageCodemodRunById,
	insertPackageCodemodRunItem,
	listPackageCodemodRunItems,
	updatePackageCodemodRunItem,
	savePackageCodemodRunStep,
	PackageCodemodStepChangedError,
	type PackageCodemodRunItemRecord,
	type PackageCodemodRunRecord,
	getLatestPackageCodemodRunItemForCodemod,
	hasDeclinedPackageCodemodRunItem,
	countPackageCodemodRunItemsByStatus,
	getPackageCodemodRunItemForPackage,
} from './ledger.ts'
import { getPackageCodemodById } from './registry.ts'
import {
	createPackageCodemodSubscriptionCache,
	dispatchPackageCodemodSubscriptionEvent,
	packageCodemodAppliedTopic,
	packageCodemodRevertedTopic,
} from './subscription-events.ts'
import { computePackageAppCapabilityHostFacts } from './package-app-capability-closure.ts'
import { createLegacyCredentialPlacementCheck } from './legacy-credential-placement.ts'
import { isRepoCheckResourceLimitMessage } from '#worker/repo/isolated-runner-limit-message.ts'
import type {
	PackageCodemod,
	PackageCodemodContext,
	PackageCodemodFinding,
} from './types.ts'
import {
	parseJsonText,
	reportHandledError,
} from '#worker/outbound/typed-failure.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { notifyKodyMigrationOwners } from './migration-owner-notice.ts'

export type PackageCodemodRunMode = 'scan' | 'dry-run' | 'apply' | 'revert'

export type PackageCodemodRunScope =
	| { kind: 'user'; userId: OwnerId }
	| { kind: 'fleet' }

export type PackageCodemodRunFilters = {
	userIds?: Array<string>
	packageIds?: Array<string>
	/**
	 * Saved package ids that scan, dry-run, and apply record as needs_manual
	 * with a fixed finding instead of processing.
	 */
	excludePackageIds?: Array<string>
}

type PackageCodemodItemStatus =
	| 'detected'
	| 'clean'
	| 'dry_run_ok'
	| 'dry_run_new_failures'
	| 'needs_manual'
	| 'skipped_drift'
	| 'skipped_unpublished'
	| 'skipped_opted_out'
	| 'applied'
	| 'proposed'
	| 'declined'
	| 'reverted'
	| 'failed'

type PackageCodemodRunItemResult = {
	itemId: string
	userId: OwnerId
	packageId: string
	kodyId: string
	status: PackageCodemodItemStatus
	changedPaths: Array<string>
	findings: Array<PackageCodemodFinding>
	beforeCommit: string | null
	afterCommit: string | null
	proposedCommit?: string | null
	checkSummary: { ok: boolean; newFailures: Array<string> } | null
	error: string | null
}

type OperatorPackageCodemodRunItemResult = PackageCodemodRunItemResult & {
	ownerDetail?: Record<string, unknown>
}

export type PackageCodemodRunStepResult = {
	runId: string
	codemodId: string
	mode: PackageCodemodRunMode
	items: Array<PackageCodemodRunItemResult>
	nextCursor: string | null
	summary: Partial<Record<PackageCodemodItemStatus, number>>
	/** Page size this step used; can be below the requested limit. */
	limit: number
	/** Item counts by status for the whole run so far, read from the ledger. */
	runSummary: Partial<Record<PackageCodemodItemStatus, number>>
}

type OperatorPackageCodemodRunStepResult = Omit<
	PackageCodemodRunStepResult,
	'items'
> & { items: Array<OperatorPackageCodemodRunItemResult> }

type PackageCodemodPageResult = Omit<
	OperatorPackageCodemodRunStepResult,
	'runSummary'
>

type PersistedItemResult = PackageCodemodRunItemResult & {
	revertSnapshotKey?: string | null
	/** Owner-private detail, exposed only in operator dry runs. */
	ownerDetail?: Record<string, unknown> | null
}

const scanDefaultStepLimit = 20
const scanMaxStepLimit = 50
const heavyDefaultStepLimit = 5
const heavyMaxStepLimit = 10
const fleetScanPageSize = 50
const maxFleetPagesPerStep = 5
/**
 * Per-step work budget. A step stops taking new packages once it has spent
 * this long or loaded this much published source, and returns a cursor at the
 * last package it finished, so one step never outgrows the API isolate's CPU
 * or memory no matter how large the packages on its page are.
 */
const packageCodemodStepTimeBudgetMs = 15_000
const packageCodemodStepSourceByteBudget = 8 * 1024 * 1024
const revertSnapshotTtlSeconds = 90 * 24 * 60 * 60

type CodemodRevertSnapshot = {
	codemodId: string
	userId: OwnerId
	packageId: string
	beforeCommit: string | null
	files: Record<string, string>
}

export function buildPackageCodemodRevertSnapshotKvKey(input: {
	userId: OwnerId
	itemId: string
}) {
	return `package-codemod-revert:${input.userId}:${input.itemId}`
}

function compareBinaryIds(left: string, right: string) {
	if (left < right) return -1
	if (left > right) return 1
	return 0
}

function resolveStepLimit(mode: PackageCodemodRunMode, limit?: number) {
	if (mode === 'scan') {
		return Math.min(
			Math.max(limit ?? scanDefaultStepLimit, 1),
			scanMaxStepLimit,
		)
	}
	return Math.min(
		Math.max(limit ?? heavyDefaultStepLimit, 1),
		heavyMaxStepLimit,
	)
}

function normalizeFailureMessage(message: string) {
	return message.replace(/\d+/g, '#')
}

function failureKeys(result: RepoCheckRunResult): Set<string> {
	const keys = new Set<string>()
	for (const check of result.results) {
		if (check.ok) continue
		for (const line of failureLines(check.message)) {
			keys.add(`${check.kind}:${normalizeFailureMessage(line)}`)
		}
	}
	return keys
}

/**
 * Chunked checks join one line per failed chunk, so compare failures line by
 * line and drop lines that only say a chunk hit the runner limit.
 */
function failureLines(message: string) {
	const lines = message
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line && !isRepoCheckResourceLimitMessage(line))
	if (lines.length > 0 || isRepoCheckResourceLimitMessage(message)) return lines
	return [message]
}

/**
 * A check runner that hit its memory or CPU limit says nothing about the
 * change, so the comparison is inconclusive rather than a new failure.
 */
function hitCheckRunnerLimit(result: RepoCheckRunResult) {
	return result.results.some(
		(check) => !check.ok && isRepoCheckResourceLimitMessage(check.message),
	)
}

function computeCheckSummary(input: {
	before: RepoCheckRunResult
	after: RepoCheckRunResult
}) {
	const beforeFailures = failureKeys(input.before)
	const newFailures: Array<string> = []
	for (const key of failureKeys(input.after)) {
		if (!beforeFailures.has(key)) {
			newFailures.push(key)
		}
	}
	newFailures.sort((left, right) => left.localeCompare(right))
	return {
		ok: newFailures.length === 0,
		newFailures,
	}
}

function matchesCodemodTargetFilters(
	target: { userId: OwnerId; packageId: string },
	filters: PackageCodemodRunFilters | undefined,
) {
	if (!filters) return true
	if (
		filters.userIds != null &&
		filters.userIds.length > 0 &&
		!filters.userIds.includes(target.userId)
	) {
		return false
	}
	if (
		filters.packageIds != null &&
		filters.packageIds.length > 0 &&
		!filters.packageIds.includes(target.packageId)
	) {
		return false
	}
	return true
}

function matchesFilters(
	savedPackage: SavedPackageRecord,
	filters: PackageCodemodRunFilters | undefined,
) {
	return matchesCodemodTargetFilters(
		{ userId: savedPackage.userId, packageId: savedPackage.id },
		filters,
	)
}

function emptyItemResult(input: {
	itemId: string
	userId: OwnerId
	packageId: string
	kodyId: string
	status: PackageCodemodItemStatus
	error?: string | null
	findings?: Array<PackageCodemodFinding>
	changedPaths?: Array<string>
	beforeCommit?: string | null
	afterCommit?: string | null
	proposedCommit?: string | null
	checkSummary?: PackageCodemodRunItemResult['checkSummary']
	revertSnapshotKey?: string | null
	ownerDetail?: Record<string, unknown> | null
}): PersistedItemResult {
	return {
		itemId: input.itemId,
		userId: input.userId,
		packageId: input.packageId,
		kodyId: input.kodyId,
		status: input.status,
		changedPaths: input.changedPaths ?? [],
		findings: input.findings ?? [],
		beforeCommit: input.beforeCommit ?? null,
		afterCommit: input.afterCommit ?? null,
		proposedCommit: input.proposedCommit ?? null,
		checkSummary: input.checkSummary ?? null,
		error: input.error ?? null,
		revertSnapshotKey: input.revertSnapshotKey ?? null,
		ownerDetail: input.ownerDetail ?? null,
	}
}

function sourceByteLength(files: Record<string, string>) {
	let bytes = 0
	for (const content of Object.values(files)) bytes += utf8ByteLength(content)
	return bytes
}

function recordedItemToPublicItem(
	record: PackageCodemodRunItemRecord,
	includeOwnerDetail = false,
): OperatorPackageCodemodRunItemResult {
	const detail =
		includeOwnerDetail && record.ownerDetailJson != null
			? parseJsonText(record.ownerDetailJson)
			: null
	return {
		itemId: record.id,
		userId: record.userId,
		packageId: record.packageId,
		kodyId: record.kodyId,
		status: record.status as PackageCodemodItemStatus,
		changedPaths: record.changedPaths,
		findings: record.findings,
		beforeCommit: record.beforeCommit,
		afterCommit: record.afterCommit,
		...(record.proposedCommit != null
			? { proposedCommit: record.proposedCommit }
			: {}),
		checkSummary: parseRecordedCheckSummary(record.checkSummaryJson),
		error: record.error,
		...(detail?.kind === 'ok' &&
		detail.value != null &&
		typeof detail.value === 'object' &&
		!Array.isArray(detail.value)
			? { ownerDetail: detail.value as Record<string, unknown> }
			: {}),
	}
}

// The ledger clips oversized summaries, so a stored value may not parse.
function parseRecordedCheckSummary(
	json: string | null,
): PackageCodemodRunItemResult['checkSummary'] {
	if (json == null) return null
	const parsed = parseJsonText(json)
	if (parsed.kind === 'ok') {
		return parsed.value as PackageCodemodRunItemResult['checkSummary']
	}
	reportHandledError('package-codemod-recorded-check-summary', parsed.message)
	return null
}

function toPublicItem(
	item: PersistedItemResult,
	includeOwnerDetail = false,
): OperatorPackageCodemodRunItemResult {
	return {
		itemId: item.itemId,
		userId: item.userId,
		packageId: item.packageId,
		kodyId: item.kodyId,
		status: item.status,
		changedPaths: item.changedPaths,
		findings: item.findings,
		beforeCommit: item.beforeCommit,
		afterCommit: item.afterCommit,
		...(item.proposedCommit != null
			? { proposedCommit: item.proposedCommit }
			: {}),
		checkSummary: item.checkSummary,
		error: item.error,
		...(includeOwnerDetail && item.ownerDetail != null
			? { ownerDetail: item.ownerDetail }
			: {}),
	}
}

function incrementSummary(
	summary: Partial<Record<PackageCodemodItemStatus, number>>,
	status: PackageCodemodItemStatus,
) {
	summary[status] = (summary[status] ?? 0) + 1
}

function requestedScopeUserId(scope: PackageCodemodRunScope) {
	switch (scope.kind) {
		case 'user':
			return scope.userId
		case 'fleet':
			return null
		default: {
			const exhaustive: never = scope
			throw new Error(`Unknown package codemod scope: ${String(exhaustive)}`)
		}
	}
}

function normalizeFiltersJson(filters?: PackageCodemodRunFilters | null) {
	const userIds = [...(filters?.userIds ?? [])].sort((left, right) =>
		compareBinaryIds(left, right),
	)
	const packageIds = [...(filters?.packageIds ?? [])].sort((left, right) =>
		compareBinaryIds(left, right),
	)
	const normalized: PackageCodemodRunFilters = {}
	if (userIds.length > 0) normalized.userIds = userIds
	if (packageIds.length > 0) normalized.packageIds = packageIds
	const excludePackageIds = [...(filters?.excludePackageIds ?? [])].sort(
		(left, right) => compareBinaryIds(left, right),
	)
	if (excludePackageIds.length > 0) {
		normalized.excludePackageIds = excludePackageIds
	}
	return JSON.stringify(normalized)
}

function parseStoredFiltersJson(filtersJson: string): PackageCodemodRunFilters {
	try {
		const parsed: unknown = JSON.parse(filtersJson)
		if (!parsed || typeof parsed !== 'object') return {}
		const record = parsed as Record<string, unknown>
		const filters: PackageCodemodRunFilters = {}
		if (Array.isArray(record.userIds)) {
			filters.userIds = record.userIds.filter(
				(value): value is string => typeof value === 'string',
			)
		}
		if (Array.isArray(record.packageIds)) {
			filters.packageIds = record.packageIds.filter(
				(value): value is string => typeof value === 'string',
			)
		}
		if (Array.isArray(record.excludePackageIds)) {
			filters.excludePackageIds = record.excludePackageIds.filter(
				(value): value is string => typeof value === 'string',
			)
		}
		return filters
	} catch {
		return {}
	}
}

/**
 * True when `requested` keeps every stored filter and only adds package ids
 * to `excludePackageIds`.
 */
function widensExclusionsOnly(
	stored: PackageCodemodRunFilters,
	requested: PackageCodemodRunFilters,
) {
	const withoutExclusions = (filters: PackageCodemodRunFilters) =>
		normalizeFiltersJson({ ...filters, excludePackageIds: [] })
	if (withoutExclusions(stored) !== withoutExclusions(requested)) return false
	const requestedExclusions = new Set(requested.excludePackageIds ?? [])
	return (stored.excludePackageIds ?? []).every((id) =>
		requestedExclusions.has(id),
	)
}

async function ensureRun(input: {
	env: Env
	runId?: string
	codemodId: string
	mode: PackageCodemodRunMode
	scope: PackageCodemodRunScope
	initiatedByUserId: string
	filters?: PackageCodemodRunFilters
	revertOfRunId?: string
}): Promise<PackageCodemodRunRecord> {
	const scopeUserId = requestedScopeUserId(input.scope)
	const filtersJson = normalizeFiltersJson(input.filters)
	if (input.runId) {
		const existing = await getPackageCodemodRunById(
			input.env.APP_DB,
			input.runId,
		)
		if (!existing) {
			throw new McpCallerError(
				`Package codemod run "${input.runId}" was not found.`,
			)
		}
		if (existing.codemodId !== input.codemodId) {
			throw new McpCallerError(
				`Package codemod run "${input.runId}" belongs to codemod "${existing.codemodId}", not "${input.codemodId}".`,
			)
		}
		if (existing.mode !== input.mode) {
			throw new McpCallerError(
				`Package codemod run "${input.runId}" is mode "${existing.mode}", not "${input.mode}".`,
			)
		}
		if (existing.scopeUserId !== scopeUserId) {
			throw new McpCallerError(
				`Package codemod run "${input.runId}" scope does not match the requested scope.`,
			)
		}
		// Continuation steps may omit revertOfRunId; the stored run is the
		// source of truth. Only an explicit mismatched value is rejected.
		if (
			input.revertOfRunId != null &&
			(existing.revertOfRunId ?? null) !== input.revertOfRunId
		) {
			throw new McpCallerError(
				`Package codemod run "${input.runId}" revertOfRunId does not match the requested value.`,
			)
		}
		if (
			existing.mode !== 'revert' &&
			(JSON.parse(existing.filtersJson) as { scope?: unknown } | null)
				?.scope !== undefined
		) {
			throw new McpCallerError(
				'This run uses a retired fleet filter. Start a new run with explicit filters.',
			)
		}
		// Continuation steps may omit filters; the stored run is the source of
		// truth. Only an explicit mismatched value is rejected, except that an
		// operator may widen `excludePackageIds` to step past a package that
		// keeps failing mid-run (apply has no unfinished-attempt skip).
		if (input.filters !== undefined) {
			const stored = parseStoredFiltersJson(existing.filtersJson)
			if (!widensExclusionsOnly(stored, input.filters)) {
				throw new McpCallerError(
					`Package codemod run "${existing.id}" filters do not match the requested filters: the run stored ${normalizeFiltersJson(stored)}, this step sent ${filtersJson}. Continue with the stored filters (or omit filters and packageIds to inherit them), or omit runId and cursor to start a new run for different packages. A continuation may only add excludePackageIds.`,
				)
			}
		}
		// Fresh continuations may reopen failed and abandoned runs. A replay
		// of a completed run never reopens it.
		return await savePackageCodemodRunStep(
			input.env.APP_DB,
			existing,
			existing.status === 'completed' ? 'completed' : 'running',
			input.filters === undefined ? existing.filtersJson : filtersJson,
		)
	}
	return await createPackageCodemodRun(input.env.APP_DB, {
		id: crypto.randomUUID(),
		codemodId: input.codemodId,
		mode: input.mode,
		scopeUserId,
		initiatedByUserId: input.initiatedByUserId,
		filtersJson,
		status: 'running',
		revertOfRunId: input.revertOfRunId ?? null,
	})
}

/**
 * Drop packages whose owner is mid-deletion or deleted. Account deletion or
 * the purge lane owns their storage, so running a codemod there only records
 * noise failures (and could write to storage that is being removed).
 */
async function dropOwnersPendingDeletion(
	env: Env,
	packages: Array<SavedPackageRecord>,
) {
	if (packages.length === 0) return packages
	const pending = await listOwnerIdsPendingDeletion(
		env.APP_DB,
		packages.map((savedPackage) => savedPackage.userId),
	)
	if (pending.size === 0) return packages
	return packages.filter((savedPackage) => !pending.has(savedPackage.userId))
}

async function listCandidatePackages(input: {
	env: Env
	scope: PackageCodemodRunScope
	filters?: PackageCodemodRunFilters
	cursor: string | null
	limit: number
}): Promise<{
	packages: Array<SavedPackageRecord>
	nextCursor: string | null
}> {
	const packages: Array<SavedPackageRecord> = []
	let cursor = input.cursor
	switch (input.scope.kind) {
		case 'user': {
			const all = await listSavedPackagesByUserId(input.env.APP_DB, {
				userId: input.scope.userId,
			})
			const ordered = (
				await dropOwnersPendingDeletion(
					input.env,
					all.filter((savedPackage) =>
						matchesFilters(savedPackage, input.filters),
					),
				)
			).sort((left, right) => compareBinaryIds(left.id, right.id))
			const startIndex =
				cursor == null
					? 0
					: ordered.findIndex(
							(savedPackage) => compareBinaryIds(savedPackage.id, cursor!) > 0,
						)
			const sliceStart = startIndex < 0 ? ordered.length : startIndex
			const page = ordered.slice(sliceStart, sliceStart + input.limit)
			packages.push(...page)
			const last = page.at(-1)
			const exhausted =
				page.length < input.limit ||
				last == null ||
				ordered.every(
					(savedPackage) => compareBinaryIds(savedPackage.id, last.id) <= 0,
				)
			return {
				packages,
				nextCursor: exhausted ? null : (last?.id ?? null),
			}
		}
		case 'fleet': {
			let pagesScanned = 0
			for (;;) {
				pagesScanned += 1
				const page = await listSavedPackagesPage(input.env.APP_DB, {
					afterId: cursor,
					limit: fleetScanPageSize,
				})
				if (page.length === 0) {
					return { packages, nextCursor: null }
				}
				const matching = new Set(
					await dropOwnersPendingDeletion(
						input.env,
						page.filter((savedPackage) =>
							matchesFilters(savedPackage, input.filters),
						),
					),
				)
				for (const savedPackage of page) {
					cursor = savedPackage.id
					if (!matching.has(savedPackage)) continue
					packages.push(savedPackage)
					if (packages.length >= input.limit) {
						return {
							packages,
							nextCursor: savedPackage.id,
						}
					}
				}
				if (page.length < fleetScanPageSize) {
					return { packages, nextCursor: null }
				}
				if (pagesScanned >= maxFleetPagesPerStep) {
					return {
						packages,
						nextCursor: cursor,
					}
				}
			}
		}
		default: {
			const exhaustive: never = input.scope
			throw new Error(`Unknown package codemod scope: ${String(exhaustive)}`)
		}
	}
}

async function detectPublishedDrift(input: {
	env: Env
	repoId: string
	expectedCommit: string
}): Promise<boolean> {
	try {
		const head = await withDeadline(
			{
				label: 'artifacts.source_head',
				timeoutMs: outboundTimeoutMs.artifacts,
			},
			() => resolveArtifactSourceHead(input.env, input.repoId),
		)
		return head.commit !== input.expectedCommit
	} catch (error) {
		reportHandledError('detect-published-drift-resolve-head', error)
		return true
	}
}

async function persistItem(
	env: Env,
	result: PersistedItemResult,
	runId: string,
) {
	await insertPackageCodemodRunItem(env.APP_DB, {
		id: result.itemId,
		runId,
		userId: result.userId,
		packageId: result.packageId,
		kodyId: result.kodyId,
		status: result.status,
		beforeCommit: result.beforeCommit,
		afterCommit: result.afterCommit,
		proposedCommit: result.proposedCommit ?? null,
		changedPaths: result.changedPaths,
		findings: result.findings,
		checkSummaryJson:
			result.checkSummary == null ? null : JSON.stringify(result.checkSummary),
		error: result.error,
		revertSnapshotKey: result.revertSnapshotKey ?? null,
		ownerDetailJson:
			result.ownerDetail == null ? null : JSON.stringify(result.ownerDetail),
	})
}

async function runChecksOnFiles(input: {
	env: Env
	baseUrl: string
	userId: OwnerId
	sourceId: string
	files: Record<string, string>
	manifestPath: string
	sourceRoot: string
}) {
	return await runRepoChecks({
		workspace: createSnapshotFilesWorkspace(input.files),
		manifestPath: input.manifestPath,
		sourceRoot: input.sourceRoot,
		env: input.env,
		baseUrl: input.baseUrl,
		userId: input.userId,
		sourceId: input.sourceId,
		requirePackageDocs: false,
		// The engine already walked the import closure for host facts; the
		// warn-only capability check would walk it twice more per item.
		followCapabilityImports: false,
	})
}

/**
 * `saved_packages.name` mirrors the published `package.json`, so after an org
 * resource transfer (or a revert of a scope rewrite) it can still carry the
 * previous owner's scope. The registry scope always comes from the owner.
 */
async function buildCodemodContext(input: {
	env: Env
	baseUrl: string
	codemod: PackageCodemod
	files: Record<string, string>
	savedPackage: SavedPackageRecord
	manifestPath: string
	sourceRoot: string
}): Promise<PackageCodemodContext> {
	const ownerScope = await getPackageScopeByUserId(
		input.env.APP_DB,
		input.savedPackage.userId,
	)
	const name = input.savedPackage.name
	const leaf = name.slice(name.indexOf('/') + 1)
	return {
		packageName: `@${ownerScope}/${leaf}`,
		manifestPath: input.manifestPath,
		sourceRoot: input.sourceRoot,
		...(input.codemod.hostFacts?.includes('legacy-credential-placement')
			? {
					checkLegacyCredentialPlacement: createLegacyCredentialPlacementCheck({
						db: input.env.APP_DB,
						orgId: input.savedPackage.userId,
						packageId: input.savedPackage.id,
					}),
				}
			: {}),
		...(input.codemod.hostFacts?.includes('package-app-capabilities')
			? {
					packageAppCapabilities: await computePackageAppCapabilityHostFacts({
						env: input.env,
						baseUrl: input.baseUrl,
						savedPackage: input.savedPackage,
						files: input.files,
					}),
				}
			: {}),
	}
}

async function processScanItem(input: {
	codemod: PackageCodemod
	savedPackage: SavedPackageRecord
	context: PackageCodemodContext
	files: Record<string, string>
	beforeCommit: string | null
}): Promise<PersistedItemResult> {
	const findings = await input.codemod.detect(input.files, input.context)
	const status: PackageCodemodItemStatus =
		findings.length > 0 ? 'detected' : 'clean'
	return emptyItemResult({
		itemId: crypto.randomUUID(),
		userId: input.savedPackage.userId,
		packageId: input.savedPackage.id,
		kodyId: input.savedPackage.kodyId,
		status,
		findings,
		beforeCommit: input.beforeCommit,
	})
}

async function processTransformGates(input: {
	env: Env
	baseUrl: string
	codemod: PackageCodemod
	savedPackage: SavedPackageRecord
	context: PackageCodemodContext
	files: Record<string, string>
	beforeCommit: string | null
	manifestPath: string
	sourceRoot: string
}): Promise<
	| {
			kind: 'terminal'
			result: PersistedItemResult
	  }
	| {
			kind: 'ready'
			itemId: string
			transformedFiles: Record<string, string>
			changedPaths: Array<string>
			findings: Array<PackageCodemodFinding>
			checkSummary: { ok: boolean; newFailures: Array<string> }
			ownerDetail: Record<string, unknown> | null
	  }
> {
	const itemId = crypto.randomUUID()
	const { context } = input
	const transformed = await input.codemod.transform(input.files, context)
	if (!transformed.changed && transformed.needsManual.length > 0) {
		return {
			kind: 'terminal',
			result: emptyItemResult({
				itemId,
				userId: input.savedPackage.userId,
				packageId: input.savedPackage.id,
				kodyId: input.savedPackage.kodyId,
				status: 'needs_manual',
				findings: transformed.needsManual,
				beforeCommit: input.beforeCommit,
				ownerDetail: transformed.ownerDetail,
			}),
		}
	}
	if (!transformed.changed) {
		return {
			kind: 'terminal',
			result: emptyItemResult({
				itemId,
				userId: input.savedPackage.userId,
				packageId: input.savedPackage.id,
				kodyId: input.savedPackage.kodyId,
				status: 'clean',
				findings: transformed.needsManual,
				beforeCommit: input.beforeCommit,
				ownerDetail: transformed.ownerDetail,
			}),
		}
	}
	const secondPass = await input.codemod.transform(transformed.files, context)
	if (secondPass.changed) {
		return {
			kind: 'terminal',
			result: emptyItemResult({
				itemId,
				userId: input.savedPackage.userId,
				packageId: input.savedPackage.id,
				kodyId: input.savedPackage.kodyId,
				status: 'failed',
				findings: transformed.needsManual,
				changedPaths: transformed.changedPaths,
				beforeCommit: input.beforeCommit,
				ownerDetail: transformed.ownerDetail,
				error:
					'Codemod transform is not idempotent: a second transform pass still reported changes.',
			}),
		}
	}
	const beforeChecks = await runChecksOnFiles({
		env: input.env,
		baseUrl: input.baseUrl,
		userId: input.savedPackage.userId,
		sourceId: input.savedPackage.sourceId,
		files: input.files,
		manifestPath: input.manifestPath,
		sourceRoot: input.sourceRoot,
	})
	const afterChecks = await runChecksOnFiles({
		env: input.env,
		baseUrl: input.baseUrl,
		userId: input.savedPackage.userId,
		sourceId: input.savedPackage.sourceId,
		files: transformed.files,
		manifestPath: input.manifestPath,
		sourceRoot: input.sourceRoot,
	})
	const checkSummary = computeCheckSummary({
		before: beforeChecks,
		after: afterChecks,
	})
	if (checkSummary.ok && hitCheckRunnerLimit(afterChecks)) {
		return {
			kind: 'terminal',
			result: emptyItemResult({
				itemId,
				userId: input.savedPackage.userId,
				packageId: input.savedPackage.id,
				kodyId: input.savedPackage.kodyId,
				status: 'failed',
				findings: transformed.needsManual,
				changedPaths: transformed.changedPaths,
				beforeCommit: input.beforeCommit,
				ownerDetail: transformed.ownerDetail,
				error:
					'Repo checks on the transformed tree hit the check runner memory or CPU limits, so the change could not be verified.',
			}),
		}
	}
	if (!checkSummary.ok) {
		return {
			kind: 'terminal',
			result: emptyItemResult({
				itemId,
				userId: input.savedPackage.userId,
				packageId: input.savedPackage.id,
				kodyId: input.savedPackage.kodyId,
				status: 'dry_run_new_failures',
				findings: transformed.needsManual,
				changedPaths: transformed.changedPaths,
				beforeCommit: input.beforeCommit,
				ownerDetail: transformed.ownerDetail,
				checkSummary,
			}),
		}
	}
	return {
		kind: 'ready',
		itemId,
		transformedFiles: transformed.files,
		changedPaths: transformed.changedPaths,
		findings: transformed.needsManual,
		checkSummary,
		ownerDetail: transformed.ownerDetail ?? null,
	}
}

/**
 * A publish can land and still report an error, for example when the
 * repo Durable Object is reset after it moved published_commit. The item
 * counts as applied only when the published tree now equals the transform.
 */
async function findLandedPublish(input: {
	env: Env
	baseUrl: string
	savedPackage: SavedPackageRecord
	beforeCommit: string
	transformedFiles: Record<string, string>
}): Promise<{ commit: string; attempt: number } | null> {
	try {
		const reloaded = await loadPackageSourceBySourceId({
			env: input.env,
			baseUrl: input.baseUrl,
			userId: input.savedPackage.userId,
			sourceId: input.savedPackage.sourceId,
		})
		const landedCommit = reloaded.source.published_commit
		if (landedCommit == null || landedCommit === input.beforeCommit) {
			return null
		}
		const expected = Object.entries(input.transformedFiles)
		const actual = reloaded.files
		const same =
			Object.keys(actual).length === expected.length &&
			expected.every(([path, content]) => actual[path] === content)
		return same
			? {
					commit: landedCommit,
					attempt: reloaded.source.published_attempt ?? 0,
				}
			: null
	} catch (error) {
		reportHandledError('find-landed-publish-reload', error)
		return null
	}
}

function codemodBranchName(codemodId: string) {
	return `kody/codemod-${codemodId}`
}

export async function publishCodemodBranchCommit(input: {
	env: Env
	baseUrl: string
	userId: OwnerId
	sourceId: string
	branch: string
	commit: string
	expectedPublishedCommit?: string
}) {
	const sessionId = `${sourceSyncSessionIdPrefix}${input.sourceId}-codemod-${crypto.randomUUID()}`
	return await withDeadline(
		{
			label: 'repo_session.publish_from_external_ref',
			timeoutMs: outboundTimeoutMs.durableObjectLongWork,
		},
		() =>
			repoSessionRpc(input.env, sessionId).publishFromExternalRef({
				sessionId,
				sourceId: input.sourceId,
				userId: input.userId,
				newCommit: input.commit,
				branch: input.branch,
				expectedHead: input.commit,
				expectedPublishedCommit: input.expectedPublishedCommit,
				baseUrl: input.baseUrl,
				credentialNeedsApproved: true,
				requirePackageDocs: false,

				enforceAppCapabilities: false,
			}),
	)
}

function codemodPublishFailure(
	prefix: string,
	result: Awaited<ReturnType<typeof publishCodemodBranchCommit>>,
) {
	const kinds =
		result.status === 'checks_failed'
			? repoCheckKinds.filter((kind) =>
					result.failed_checks.some((check) => check.kind === kind),
				)
			: []
	return `${prefix} returned ${result.status}${kinds.length ? ` (${kinds.join(', ')})` : ''}.`
}

/**
 * A codemod commit can be live with its publish unfinished: the publish moved
 * published_commit, then died before the credential needs and the publish
 * checks seal were written. Publishing that commit again finishes it; once it
 * is sealed this is a no-op. Returns the error when finishing failed.
 */
async function finishLandedCodemodPublish(input: {
	env: Env
	baseUrl: string
	userId: OwnerId
	sourceId: string
	branch: string
	commit: string
	publishedAttempt: number
}): Promise<string | null> {
	if (
		await publishedPublishChecksAreCurrent({
			env: input.env,
			sourceId: input.sourceId,
			publishedCommit: input.commit,
			publishedAttempt: input.publishedAttempt,
		})
	) {
		return null
	}
	try {
		const result = await publishCodemodBranchCommit({
			...input,
			expectedPublishedCommit: input.commit,
		})
		if (
			result.status === 'already_published' ||
			result.status === 'published'
		) {
			return null
		}
		return codemodPublishFailure('Finishing the landed publish', result)
	} catch (error) {
		reportHandledError('finish-landed-codemod-publish', error)
		return getErrorMessage(error)
	}
}

/**
 * A publish can also land after apply recorded it failed (a timed out call
 * that finished later, or a step killed mid-publish). A later apply then
 * finds nothing left to transform (clean, or only manual findings) with the
 * codemod branch tip live, and finishes it.
 */
async function finishLiveCodemodCommit(input: {
	env: Env
	baseUrl: string
	userId: OwnerId
	source: { id: string; repo_id: string; published_attempt?: number }
	branch: string
	publishedCommit: string
}): Promise<string | null> {
	if (
		await publishedPublishChecksAreCurrent({
			env: input.env,
			sourceId: input.source.id,
			publishedCommit: input.publishedCommit,
			publishedAttempt: input.source.published_attempt ?? 0,
		})
	) {
		return null
	}
	try {
		const branchTip = await resolveArtifactSourceBranchTip(
			input.env,
			input.source.repo_id,
			input.branch,
		)
		if (branchTip !== input.publishedCommit) return null
	} catch (error) {
		reportHandledError('finish-live-codemod-commit-branch-tip', error)
		return null
	}
	const failure = await finishLandedCodemodPublish({
		env: input.env,
		baseUrl: input.baseUrl,
		userId: input.userId,
		sourceId: input.source.id,
		branch: input.branch,
		commit: input.publishedCommit,
		publishedAttempt: input.source.published_attempt ?? 0,
	})
	return failure
		? `The migration is live at ${input.publishedCommit}, but finishing its publish failed: ${failure}`
		: null
}

async function processPackageForMode(input: {
	env: Env
	baseUrl: string
	mode: PackageCodemodRunMode
	codemod: PackageCodemod
	savedPackage: SavedPackageRecord
	runId: string
	waitUntil?: (promise: Promise<unknown>) => void
	subscriptionCache: ReturnType<typeof createPackageCodemodSubscriptionCache>
	chargeSourceBytes: (bytes: number) => void
}): Promise<PersistedItemResult> {
	if (
		(input.mode === 'scan' || input.mode === 'apply') &&
		(await hasDeclinedPackageCodemodRunItem(input.env.APP_DB, {
			packageId: input.savedPackage.id,
			codemodId: input.codemod.id,
		}))
	) {
		return emptyItemResult({
			itemId: crypto.randomUUID(),
			userId: input.savedPackage.userId,
			packageId: input.savedPackage.id,
			kodyId: input.savedPackage.kodyId,
			status: 'declined',
		})
	}
	const loaded = await loadPackageSourceBySourceId({
		env: input.env,
		baseUrl: input.baseUrl,
		userId: input.savedPackage.userId,
		sourceId: input.savedPackage.sourceId,
	})
	input.chargeSourceBytes(sourceByteLength(loaded.files))
	const publishedCommit = loaded.source.published_commit
	if (publishedCommit == null) {
		return emptyItemResult({
			itemId: crypto.randomUUID(),
			userId: input.savedPackage.userId,
			packageId: input.savedPackage.id,
			kodyId: input.savedPackage.kodyId,
			status: 'skipped_unpublished',
		})
	}
	if (input.mode !== 'scan' && input.savedPackage.codemodsOptedOutAt != null) {
		return emptyItemResult({
			itemId: crypto.randomUUID(),
			userId: input.savedPackage.userId,
			packageId: input.savedPackage.id,
			kodyId: input.savedPackage.kodyId,
			status: 'skipped_opted_out',
			beforeCommit: publishedCommit,
		})
	}

	const context = await buildCodemodContext({
		env: input.env,
		baseUrl: input.baseUrl,
		codemod: input.codemod,
		files: loaded.files,
		savedPackage: input.savedPackage,
		manifestPath: loaded.source.manifest_path,
		sourceRoot: loaded.source.source_root,
	})
	switch (input.mode) {
		case 'scan':
			if (
				await detectPublishedDrift({
					env: input.env,
					repoId: loaded.source.repo_id,
					expectedCommit: publishedCommit,
				})
			) {
				return emptyItemResult({
					itemId: crypto.randomUUID(),
					userId: input.savedPackage.userId,
					packageId: input.savedPackage.id,
					kodyId: input.savedPackage.kodyId,
					status: 'skipped_drift',
					beforeCommit: publishedCommit,
				})
			}
			return await processScanItem({
				codemod: input.codemod,
				savedPackage: input.savedPackage,
				context,
				files: loaded.files,
				beforeCommit: publishedCommit,
			})
		case 'dry-run': {
			const gated = await processTransformGates({
				env: input.env,
				baseUrl: input.baseUrl,
				codemod: input.codemod,
				savedPackage: input.savedPackage,
				context,
				files: loaded.files,
				beforeCommit: publishedCommit,
				manifestPath: loaded.source.manifest_path,
				sourceRoot: loaded.source.source_root,
			})
			if (gated.kind === 'terminal') return gated.result
			return emptyItemResult({
				itemId: gated.itemId,
				userId: input.savedPackage.userId,
				packageId: input.savedPackage.id,
				kodyId: input.savedPackage.kodyId,
				status: 'dry_run_ok',
				changedPaths: gated.changedPaths,
				findings: gated.findings,
				ownerDetail: gated.ownerDetail,
				beforeCommit: publishedCommit,
				checkSummary: gated.checkSummary,
			})
		}
		case 'apply': {
			const gated = await processTransformGates({
				env: input.env,
				baseUrl: input.baseUrl,
				codemod: input.codemod,
				savedPackage: input.savedPackage,
				context,
				files: loaded.files,
				beforeCommit: publishedCommit,
				manifestPath: loaded.source.manifest_path,
				sourceRoot: loaded.source.source_root,
			})
			if (
				gated.kind === 'terminal' &&
				(gated.result.status === 'clean' ||
					gated.result.status === 'needs_manual')
			) {
				return {
					...gated.result,
					error: await finishLiveCodemodCommit({
						env: input.env,
						baseUrl: input.baseUrl,
						userId: input.savedPackage.userId,
						source: loaded.source,
						branch: codemodBranchName(input.codemod.id),
						publishedCommit,
					}),
				}
			}
			if (gated.kind === 'terminal') return gated.result

			const prePublishDrift = await detectPublishedDrift({
				env: input.env,
				repoId: loaded.source.repo_id,
				expectedCommit: publishedCommit,
			})
			const revertSnapshotKey = buildPackageCodemodRevertSnapshotKvKey({
				userId: input.savedPackage.userId,
				itemId: gated.itemId,
			})
			const migrationChangeDescription = gated.ownerDetail
				? (JSON.stringify(gated.ownerDetail, null, 2) ?? '')
				: gated.findings.map((finding) => finding.message).join('\n')
			const snapshot: CodemodRevertSnapshot = {
				codemodId: input.codemod.id,
				userId: input.savedPackage.userId,
				packageId: input.savedPackage.id,
				beforeCommit: publishedCommit,
				files: loaded.files,
			}
			await putStagedJson({
				kv: input.env.BUNDLE_ARTIFACTS_KV,
				key: revertSnapshotKey,
				value: snapshot,
				expirationTtl: revertSnapshotTtlSeconds,
			})

			const locked = isSavedPackageLocked(input.savedPackage.lockedAt)
			const branch = codemodBranchName(input.codemod.id)
			const commitMessage = `codemod(${input.codemod.id}): ${input.codemod.description}\n\nKody-Migration: ${input.codemod.id}`
			const previousItem = await getLatestPackageCodemodRunItemForCodemod(
				input.env.APP_DB,
				{
					packageId: input.savedPackage.id,
					codemodId: input.codemod.id,
				},
			)
			if (
				previousItem?.proposedCommit &&
				previousItem.beforeCommit === publishedCommit &&
				(previousItem.status === 'proposed' ||
					previousItem.status === 'applied')
			) {
				const branchTip = await resolveArtifactSourceBranchTip(
					input.env,
					loaded.source.repo_id,
					branch,
				)
				if (branchTip === previousItem.proposedCommit) {
					return emptyItemResult({
						itemId: gated.itemId,
						userId: input.savedPackage.userId,
						packageId: input.savedPackage.id,
						kodyId: input.savedPackage.kodyId,
						status: previousItem.status === 'proposed' ? 'proposed' : 'applied',
						changedPaths: gated.changedPaths,
						findings: gated.findings,
						ownerDetail: gated.ownerDetail,
						beforeCommit: publishedCommit,
						...(previousItem.afterCommit
							? { afterCommit: previousItem.afterCommit }
							: {}),
						proposedCommit: branchTip,
						checkSummary: gated.checkSummary,
						revertSnapshotKey,
					})
				}
			}
			let afterCommit: string | null = null
			let proposedCommit: string | null = null
			let publishError: string | null = null
			let needsMergeRequest = prePublishDrift
			const branchFirstPath = !locked && !prePublishDrift
			try {
				if (locked || prePublishDrift) {
					const branchCommit = await writePackageCodemodBranch({
						env: input.env,
						userId: input.savedPackage.userId,
						sourceId: input.savedPackage.sourceId,
						files: gated.transformedFiles,
						editPaths: planCodemodApplyWrites({
							before: loaded.files,
							after: gated.transformedFiles,
							expectedChangedPaths: gated.changedPaths,
						}),
						expectedPublishedCommit: publishedCommit,
						branch,
						commitMessage,
					})
					proposedCommit = branchCommit
					if (locked) {
						await openKodyPackageMergeRequest({
							env: input.env,
							ownerUserId: input.savedPackage.userId,
							packageId: input.savedPackage.id,
							branch,
							codemodId: input.codemod.id,
							title: `Kody migration ${input.codemod.id}: ${input.codemod.description}`,
							description: [
								'What changes:',
								migrationChangeDescription,
								'',
								'If this is never merged, the package may stop working as the platform evolves.',
							].join('\n'),
						})
						return emptyItemResult({
							itemId: gated.itemId,
							userId: input.savedPackage.userId,
							packageId: input.savedPackage.id,
							kodyId: input.savedPackage.kodyId,
							status: 'proposed',
							changedPaths: gated.changedPaths,
							findings: gated.findings,
							ownerDetail: gated.ownerDetail,
							beforeCommit: publishedCommit,
							proposedCommit,
							checkSummary: gated.checkSummary,
							revertSnapshotKey,
						})
					}
					const published = await publishCodemodBranchCommit({
						env: input.env,
						baseUrl: input.baseUrl,
						userId: input.savedPackage.userId,
						sourceId: loaded.source.id,
						branch,
						commit: branchCommit,
					})
					afterCommit =
						published.status === 'published' ||
						published.status === 'already_published'
							? published.published_commit
							: null
					if (!afterCommit) {
						throw new Error(
							codemodPublishFailure('Codemod branch publish', published),
						)
					}
				} else {
					const branchCommit = await writePackageCodemodBranch({
						env: input.env,
						userId: input.savedPackage.userId,
						sourceId: input.savedPackage.sourceId,
						files: gated.transformedFiles,
						editPaths: planCodemodApplyWrites({
							before: loaded.files,
							after: gated.transformedFiles,
							expectedChangedPaths: gated.changedPaths,
						}),
						expectedPublishedCommit: publishedCommit,
						branch,
						commitMessage,
					})
					proposedCommit = branchCommit
					const published = await publishCodemodBranchCommit({
						env: input.env,
						baseUrl: input.baseUrl,
						userId: input.savedPackage.userId,
						sourceId: loaded.source.id,
						branch,
						commit: branchCommit,
					})
					afterCommit =
						published.status === 'published' ||
						published.status === 'already_published'
							? published.published_commit
							: null
					if (!afterCommit) {
						throw new Error(
							codemodPublishFailure('Codemod branch publish', published),
						)
					}
					const fastForward = await fastForwardPackageCodemodBranch({
						env: input.env,
						userId: input.savedPackage.userId,
						sourceId: loaded.source.id,
						branch,
						commit: branchCommit,
						expectedDefaultBranchCommit: publishedCommit,
					})
					needsMergeRequest = fastForward === 'main_moved'
				}
			} catch (error) {
				reportHandledError('process-package-for-mode-publish', error)
				publishError = getErrorMessage(error)
			}
			const landed =
				afterCommit === null || publishError
					? await findLandedPublish({
							env: input.env,
							baseUrl: input.baseUrl,
							savedPackage: input.savedPackage,
							beforeCommit: publishedCommit,
							transformedFiles: gated.transformedFiles,
						})
					: null
			afterCommit = landed?.commit ?? afterCommit
			if (branchFirstPath && publishError) {
				if (!afterCommit) {
					return emptyItemResult({
						itemId: gated.itemId,
						userId: input.savedPackage.userId,
						packageId: input.savedPackage.id,
						kodyId: input.savedPackage.kodyId,
						status: 'failed',
						changedPaths: gated.changedPaths,
						findings: gated.findings,
						ownerDetail: gated.ownerDetail,
						beforeCommit: publishedCommit,
						proposedCommit,
						checkSummary: gated.checkSummary,
						revertSnapshotKey,
						error: publishError,
					})
				}
				needsMergeRequest = true
			}
			let finishError: string | null = null
			if (afterCommit != null && publishError) {
				const failure = await finishLandedCodemodPublish({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: input.savedPackage.userId,
					sourceId: loaded.source.id,
					branch,
					commit: afterCommit,
					publishedAttempt: landed?.attempt ?? 0,
				})
				finishError = failure
					? `The migration is live at ${afterCommit}, but finishing its publish failed: ${failure} A later apply run retries it.`
					: null
			}
			if (afterCommit == null) {
				return emptyItemResult({
					itemId: gated.itemId,
					userId: input.savedPackage.userId,
					packageId: input.savedPackage.id,
					kodyId: input.savedPackage.kodyId,
					status: 'failed',
					changedPaths: gated.changedPaths,
					findings: gated.findings,
					ownerDetail: gated.ownerDetail,
					beforeCommit: publishedCommit,
					checkSummary: gated.checkSummary,
					revertSnapshotKey,
					error: publishError
						? `${publishError} The repo HEAD may be ahead of the published snapshot. A revert snapshot was retained.`
						: 'Codemod publish returned no published commit.',
				})
			}
			if (needsMergeRequest && proposedCommit) {
				try {
					await openKodyPackageMergeRequest({
						env: input.env,
						ownerUserId: input.savedPackage.userId,
						packageId: input.savedPackage.id,
						branch,
						codemodId: input.codemod.id,
						title: `Bring Kody migration ${input.codemod.id} into main`,
						description:
							'This migration is already live. Merge it into main before the next publish.',
					})
				} catch (error) {
					reportHandledError('open-kody-package-migration-request', error)
					publishError = getErrorMessage(error)
				}
			} else if (!needsMergeRequest && afterCommit) {
				try {
					await recordKodyPackageMergeRequestHistory({
						env: input.env,
						ownerUserId: input.savedPackage.userId,
						packageId: input.savedPackage.id,
						branch,
						codemodId: input.codemod.id,
						baseCommit: publishedCommit,
						headCommit: afterCommit,
						mergedCommit: afterCommit,
						title: `Kody migration ${input.codemod.id}: ${input.codemod.description}`,
						description: migrationChangeDescription,
					})
					proposedCommit = afterCommit
				} catch (error) {
					reportHandledError('record-kody-package-migration-history', error)
				}
			}
			try {
				await refreshSavedPackageProjection({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: input.savedPackage.userId,
					packageId: input.savedPackage.id,
					sourceId: input.savedPackage.sourceId,
					audit: null,
				})
			} catch (error) {
				console.error(
					JSON.stringify({
						message: 'package-codemod projection refresh failed',
						packageId: input.savedPackage.id,
						error: getErrorMessage(error),
					}),
				)
			}
			try {
				await dispatchPackageCodemodSubscriptionEvent({
					env: input.env,
					userId: input.savedPackage.userId,
					topic: packageCodemodAppliedTopic,
					codemodId: input.codemod.id,
					codemodDescription: input.codemod.description,
					packageId: input.savedPackage.id,
					kodyId: input.savedPackage.kodyId,
					runId: input.runId,
					itemId: gated.itemId,
					changedPaths: gated.changedPaths,
					beforeCommit: publishedCommit,
					afterCommit,
					waitUntil: input.waitUntil,
					subscriptionCache: input.subscriptionCache,
				})
			} catch (error) {
				console.error(
					JSON.stringify({
						message: 'package-codemod applied event dispatch failed',
						packageId: input.savedPackage.id,
						error: getErrorMessage(error),
					}),
				)
			}
			return emptyItemResult({
				itemId: gated.itemId,
				userId: input.savedPackage.userId,
				packageId: input.savedPackage.id,
				kodyId: input.savedPackage.kodyId,
				status: 'applied',
				changedPaths: gated.changedPaths,
				findings: gated.findings,
				ownerDetail: gated.ownerDetail,
				beforeCommit: publishedCommit,
				afterCommit,
				proposedCommit,
				checkSummary: gated.checkSummary,
				revertSnapshotKey,
				error: finishError,
			})
		}
		case 'revert':
			throw new Error('processPackageForMode does not handle revert mode.')
		default: {
			const exhaustive: never = input.mode
			throw new Error(`Unknown package codemod mode: ${String(exhaustive)}`)
		}
	}
}

async function processRevertPackage(input: {
	env: Env
	baseUrl: string
	codemod: PackageCodemod
	run: PackageCodemodRunRecord
	priorItem: PackageCodemodRunItemRecord
	waitUntil?: (promise: Promise<unknown>) => void
	subscriptionCache: ReturnType<typeof createPackageCodemodSubscriptionCache>
}): Promise<PersistedItemResult> {
	const { priorItem } = input
	const itemId = crypto.randomUUID()
	const branch = `kody/codemod-${input.codemod.id}`
	if (priorItem.status === 'proposed') {
		await closeKodyPackageMergeRequest({
			env: input.env,
			ownerUserId: priorItem.userId,
			packageId: priorItem.packageId,
			branch,
			codemodId: input.codemod.id,
		})
		await updatePackageCodemodRunItem(input.env.APP_DB, {
			id: priorItem.id,
			status: 'reverted',
		})
		return emptyItemResult({
			itemId,
			userId: priorItem.userId,
			packageId: priorItem.packageId,
			kodyId: priorItem.kodyId,
			status: 'reverted',
			beforeCommit: priorItem.beforeCommit,
			afterCommit: priorItem.beforeCommit,
		})
	}
	if (priorItem.status !== 'applied' || priorItem.afterCommit == null) {
		return emptyItemResult({
			itemId,
			userId: priorItem.userId,
			packageId: priorItem.packageId,
			kodyId: priorItem.kodyId,
			status: 'failed',
			error: `Applied item "${priorItem.id}" is missing afterCommit for revert.`,
		})
	}
	const snapshotKey =
		priorItem.revertSnapshotKey ??
		buildPackageCodemodRevertSnapshotKvKey({
			userId: priorItem.userId,
			itemId: priorItem.id,
		})
	const kv = input.env.BUNDLE_ARTIFACTS_KV
	let snapshot = await getStagedJson<CodemodRevertSnapshot>({
		kv,
		key: snapshotKey,
	})
	// Remove after 2027-03-08 or 90 days after rollout, whichever is later.
	if (!snapshot) {
		const legacy = await kv.get<CodemodRevertSnapshot>(snapshotKey, 'json')
		if (typeof legacy?.codemodId === 'string') snapshot = legacy
	}
	if (!snapshot) {
		return emptyItemResult({
			itemId,
			userId: priorItem.userId,
			packageId: priorItem.packageId,
			kodyId: priorItem.kodyId,
			status: 'failed',
			beforeCommit: priorItem.afterCommit,
			error: `Missing revert snapshot for item "${priorItem.id}".`,
		})
	}
	if (
		snapshot.userId !== priorItem.userId ||
		snapshot.packageId !== priorItem.packageId
	) {
		return emptyItemResult({
			itemId,
			userId: priorItem.userId,
			packageId: priorItem.packageId,
			kodyId: priorItem.kodyId,
			status: 'failed',
			beforeCommit: priorItem.afterCommit,
			error: `Revert snapshot ownership mismatch for item "${priorItem.id}".`,
		})
	}
	const savedPackage = (
		await listSavedPackagesByUserId(input.env.APP_DB, {
			userId: priorItem.userId,
		})
	).find((candidate) => candidate.id === priorItem.packageId)
	if (!savedPackage) {
		return emptyItemResult({
			itemId,
			userId: priorItem.userId,
			packageId: priorItem.packageId,
			kodyId: priorItem.kodyId,
			status: 'failed',
			error: `Saved package "${priorItem.packageId}" was not found for revert.`,
		})
	}
	const loaded = await loadPackageSourceBySourceId({
		env: input.env,
		baseUrl: input.baseUrl,
		userId: priorItem.userId,
		sourceId: savedPackage.sourceId,
	})
	const currentPublished = loaded.source.published_commit
	if (currentPublished == null) {
		return emptyItemResult({
			itemId,
			userId: priorItem.userId,
			packageId: priorItem.packageId,
			kodyId: priorItem.kodyId,
			status: 'skipped_unpublished',
		})
	}
	const locked = isSavedPackageLocked(savedPackage.lockedAt)
	if (currentPublished !== priorItem.afterCommit) {
		return emptyItemResult({
			itemId,
			userId: priorItem.userId,
			packageId: priorItem.packageId,
			kodyId: priorItem.kodyId,
			status: 'skipped_drift',
			beforeCommit: priorItem.afterCommit,
		})
	}
	if (!locked) {
		const head = await withDeadline(
			{
				label: 'artifacts.source_head',
				timeoutMs: outboundTimeoutMs.artifacts,
			},
			() => resolveArtifactSourceHead(input.env, loaded.source.repo_id),
		)
		if (head.commit !== priorItem.afterCommit) {
			return emptyItemResult({
				itemId,
				userId: priorItem.userId,
				packageId: priorItem.packageId,
				kodyId: priorItem.kodyId,
				status: 'skipped_drift',
				beforeCommit: priorItem.afterCommit,
			})
		}
	}
	await closeKodyPackageMergeRequest({
		env: input.env,
		ownerUserId: priorItem.userId,
		packageId: priorItem.packageId,
		branch,
		codemodId: input.codemod.id,
		updateLedger: false,
	})
	const revertBranch = `kody/revert-${input.codemod.id}`
	const revertCommit = await writePackageCodemodBranch({
		env: input.env,
		userId: priorItem.userId,
		sourceId: savedPackage.sourceId,
		files: snapshot.files,
		editPaths: planCodemodApplyWrites({
			before: loaded.files,
			after: snapshot.files,
		}),
		expectedPublishedCommit: currentPublished,
		branch: revertBranch,
		commitMessage: `revert codemod(${input.codemod.id}): ${input.codemod.description}\n\nKody-Migration: ${input.codemod.id}`,
	})
	if (locked) {
		await openKodyPackageMergeRequest({
			env: input.env,
			ownerUserId: priorItem.userId,
			packageId: priorItem.packageId,
			branch: revertBranch,
			codemodId: input.codemod.id,
			title: `Revert Kody migration ${input.codemod.id}: ${input.codemod.description}`,
			description: 'Review this revert of a merged Kody migration.',
		})
		const notice = notifyKodyMigrationOwners({
			env: input.env,
			baseUrl: input.baseUrl,
			codemodId: input.codemod.id,
			items: [
				{
					userId: priorItem.userId,
					kodyId: priorItem.kodyId,
					packageId: priorItem.packageId,
				},
			],
		}).catch((error) => {
			reportHandledError('notify-kody-migration-owners', error)
		})
		if (input.waitUntil) input.waitUntil(notice)
		else await notice
		return emptyItemResult({
			itemId,
			userId: priorItem.userId,
			packageId: priorItem.packageId,
			kodyId: priorItem.kodyId,
			status: 'proposed',
			changedPaths: planCodemodApplyWrites({
				before: loaded.files,
				after: snapshot.files,
			}),
			beforeCommit: currentPublished,
			proposedCommit: revertCommit,
		})
	}
	const sessionId = `${sourceSyncSessionIdPrefix}${loaded.source.id}-codemod-revert-${crypto.randomUUID()}`
	const published = await withDeadline(
		{
			label: 'repo_session.publish_from_external_ref',
			timeoutMs: outboundTimeoutMs.durableObjectLongWork,
		},
		() =>
			repoSessionRpc(input.env, sessionId).publishFromExternalRef({
				sessionId,
				sourceId: loaded.source.id,
				userId: priorItem.userId,
				newCommit: revertCommit,
				branch: revertBranch,
				expectedHead: revertCommit,
				baseUrl: input.baseUrl,
				credentialNeedsApproved: true,
				requirePackageDocs: false,

				enforceAppCapabilities: false,
				requestedByUserId: priorItem.userId,
			}),
	)
	const afterCommit =
		published.status === 'published' || published.status === 'already_published'
			? published.published_commit
			: null
	if (!afterCommit) {
		throw new Error(codemodPublishFailure('Codemod revert publish', published))
	}
	await openKodyPackageMergeRequest({
		env: input.env,
		ownerUserId: priorItem.userId,
		packageId: priorItem.packageId,
		branch: revertBranch,
		codemodId: input.codemod.id,
		title: `Bring Kody migration revert ${input.codemod.id} into main`,
		description:
			'This revert is already live. Merge it into main before the next publish.',
	})
	const notice = notifyKodyMigrationOwners({
		env: input.env,
		baseUrl: input.baseUrl,
		codemodId: input.codemod.id,
		items: [
			{
				userId: priorItem.userId,
				kodyId: priorItem.kodyId,
				packageId: priorItem.packageId,
			},
		],
	}).catch((error) => {
		reportHandledError('notify-kody-migration-owners', error)
	})
	if (input.waitUntil) input.waitUntil(notice)
	else await notice
	await updatePackageCodemodRunItem(input.env.APP_DB, {
		id: priorItem.id,
		status: 'reverted',
		afterCommit,
	})
	try {
		await dispatchPackageCodemodSubscriptionEvent({
			env: input.env,
			userId: priorItem.userId,
			topic: packageCodemodRevertedTopic,
			codemodId: input.codemod.id,
			codemodDescription: input.codemod.description,
			packageId: priorItem.packageId,
			kodyId: priorItem.kodyId,
			runId: input.run.id,
			itemId,
			changedPaths: priorItem.changedPaths,
			beforeCommit: priorItem.afterCommit,
			afterCommit,
			waitUntil: input.waitUntil,
			subscriptionCache: input.subscriptionCache,
		})
	} catch (error) {
		reportHandledError('dispatch-package-codemod-reverted-event', error)
	}
	return emptyItemResult({
		itemId,
		userId: priorItem.userId,
		packageId: priorItem.packageId,
		kodyId: priorItem.kodyId,
		status: 'reverted',
		changedPaths: priorItem.changedPaths,
		beforeCommit: currentPublished,
		afterCommit,
		proposedCommit: revertCommit,
	})
}

async function processRevertStep(input: {
	env: Env
	baseUrl: string
	codemod: PackageCodemod
	run: PackageCodemodRunRecord
	scope: PackageCodemodRunScope
	cursor: string | null
	limit: number
	waitUntil?: (promise: Promise<unknown>) => void
	subscriptionCache: ReturnType<typeof createPackageCodemodSubscriptionCache>
}): Promise<PackageCodemodPageResult> {
	if (!input.run.revertOfRunId) {
		throw new Error('revert mode requires revertOfRunId on the run.')
	}
	const items: Array<PackageCodemodRunItemResult> = []
	const summary: Partial<Record<PackageCodemodItemStatus, number>> = {}
	let cursor = input.cursor
	let pagesFetched = 0
	const scopeUserIdFilter =
		input.scope.kind === 'user' ? input.scope.userId : undefined
	const filters = parseStoredFiltersJson(input.run.filtersJson)
	const excluded = new Set(filters.excludePackageIds ?? [])
	for (;;) {
		pagesFetched += 1
		const page = await listPackageCodemodRunItems(input.env.APP_DB, {
			runId: input.run.revertOfRunId,
			afterId: cursor,
			limit: fleetScanPageSize,
			...(scopeUserIdFilter != null ? { userId: scopeUserIdFilter } : {}),
		})
		if (page.length === 0) {
			return {
				runId: input.run.id,
				codemodId: input.codemod.id,
				mode: 'revert',
				items,
				nextCursor: null,
				summary,
				limit: input.limit,
			}
		}
		const ownersPendingDeletion = await listOwnerIdsPendingDeletion(
			input.env.APP_DB,
			page.map((priorItem) => priorItem.userId),
		)
		for (const priorItem of page) {
			cursor = priorItem.id
			if (priorItem.status !== 'applied' && priorItem.status !== 'proposed') {
				continue
			}
			if (input.scope.kind !== 'user' && input.scope.kind !== 'fleet') {
				const exhaustive: never = input.scope
				throw new Error(`Unknown package codemod scope: ${String(exhaustive)}`)
			}
			if (
				!matchesCodemodTargetFilters(
					{
						userId: priorItem.userId,
						packageId: priorItem.packageId,
					},
					filters,
				)
			) {
				// Filter skips advance the cursor but do not count toward limit;
				// the fleet page ceiling still bounds work per step.
				continue
			}
			if (ownersPendingDeletion.has(priorItem.userId)) {
				// Owner is mid-deletion or deleted: account deletion removes this
				// package, so there is nothing to revert. Skip like a filter miss.
				continue
			}
			// The page came from the apply run. Check the revert run's heartbeat
			// and replay its recorded items before acting on widened exclusions.
			const recorded = await getPackageCodemodRunItemForPackage(
				input.env.APP_DB,
				{ run: input.run, packageId: priorItem.packageId },
			)
			let result: PersistedItemResult
			if (recorded) {
				result = recordedItemToPublicItem(recorded)
			} else if (excluded.has(priorItem.packageId)) {
				result = operatorExcludedItem(priorItem)
			} else {
				try {
					result = await processRevertPackage({
						env: input.env,
						baseUrl: input.baseUrl,
						codemod: input.codemod,
						run: input.run,
						priorItem,
						waitUntil: input.waitUntil,
						subscriptionCache: input.subscriptionCache,
					})
				} catch (error) {
					reportHandledError('process-revert-step-item', error)
					result = emptyItemResult({
						itemId: crypto.randomUUID(),
						userId: priorItem.userId,
						packageId: priorItem.packageId,
						kodyId: priorItem.kodyId,
						status: 'failed',
						error: getErrorMessage(error),
					})
				}
			}
			if (!recorded) await persistItem(input.env, result, input.run.id)
			items.push(toPublicItem(result))
			incrementSummary(summary, result.status)
			if (items.length >= input.limit) {
				return {
					runId: input.run.id,
					codemodId: input.codemod.id,
					mode: 'revert',
					items,
					nextCursor: cursor,
					summary,
					limit: input.limit,
				}
			}
		}
		if (page.length < fleetScanPageSize) {
			return {
				runId: input.run.id,
				codemodId: input.codemod.id,
				mode: 'revert',
				items,
				nextCursor: null,
				summary,
				limit: input.limit,
			}
		}
		if (pagesFetched >= maxFleetPagesPerStep) {
			return {
				runId: input.run.id,
				codemodId: input.codemod.id,
				mode: 'revert',
				items,
				nextCursor: cursor,
				summary,
				limit: input.limit,
			}
		}
	}
}

/**
 * A package whose processing kills the step (out of CPU or memory) never
 * reaches the per-item catch, so the same cursor would fail forever. Each
 * scan or dry-run attempt is counted before processing and cleared after;
 * past the limit the package is recorded as failed and paging moves on. A
 * retried page skips packages this run already recorded.
 */
const maxUnfinishedAttempts = 2
const unfinishedAttemptTtlSeconds = 7 * 24 * 60 * 60
const operatorExcludedFinding: PackageCodemodFinding = {
	path: null,
	message:
		'Excluded from this run by the operator; handle this package manually.',
}
const unfinishedAttemptsError =
	'Skipped: earlier attempts on this package did not finish (the step ran out of time or memory).'

function operatorExcludedItem(input: {
	userId: OwnerId
	packageId: string
	kodyId: string
}) {
	return emptyItemResult({
		itemId: crypto.randomUUID(),
		userId: input.userId,
		packageId: input.packageId,
		kodyId: input.kodyId,
		status: 'needs_manual',
		findings: [operatorExcludedFinding],
	})
}

function unfinishedAttemptKvKey(runId: string, packageId: string) {
	return `package-codemod-attempt:${runId}:${packageId}`
}

/**
 * A step marks its page open before processing and closed after. An open
 * mark on the next step means the previous one was killed (out of CPU or
 * memory), so the page size halves; each finished step doubles it back
 * toward the requested limit.
 */
type AdaptiveStepLimit = { limit: number; open: boolean }

function adaptiveStepLimitKvKey(runId: string) {
	return `package-codemod-step-limit:${runId}`
}

function parseAdaptiveStepLimit(raw: string | null): AdaptiveStepLimit | null {
	if (raw == null) return null
	try {
		const parsed = JSON.parse(raw) as Partial<AdaptiveStepLimit>
		if (typeof parsed.limit !== 'number' || parsed.limit < 1) return null
		return { limit: parsed.limit, open: parsed.open === true }
	} catch {
		return null
	}
}

async function openAdaptiveStepLimit(input: {
	env: Env
	runId: string
	requestedLimit: number
}): Promise<number> {
	const key = adaptiveStepLimitKvKey(input.runId)
	const prior = parseAdaptiveStepLimit(
		await input.env.BUNDLE_ARTIFACTS_KV.get(key),
	)
	const limit =
		prior == null
			? input.requestedLimit
			: prior.open
				? Math.max(
						1,
						Math.floor(Math.min(prior.limit, input.requestedLimit) / 2),
					)
				: Math.min(input.requestedLimit, prior.limit * 2)
	await input.env.BUNDLE_ARTIFACTS_KV.put(
		key,
		JSON.stringify({ limit, open: true } satisfies AdaptiveStepLimit),
		{ expirationTtl: unfinishedAttemptTtlSeconds },
	)
	return limit
}

async function closeAdaptiveStepLimit(input: {
	env: Env
	runId: string
	limit: number
}) {
	await input.env.BUNDLE_ARTIFACTS_KV.put(
		adaptiveStepLimitKvKey(input.runId),
		JSON.stringify({
			limit: input.limit,
			open: false,
		} satisfies AdaptiveStepLimit),
		{ expirationTtl: unfinishedAttemptTtlSeconds },
	)
}

type PackageCodemodStepInput = {
	env: Env
	baseUrl: string
	initiatedByUserId: string
	codemodId: string
	mode: PackageCodemodRunMode
	includeOperatorOwnerDetail?: boolean
	scope: PackageCodemodRunScope
	filters?: PackageCodemodRunFilters
	runId?: string
	cursor?: string | null
	limit?: number
	revertOfRunId?: string
	waitUntil?: (promise: Promise<unknown>) => void
}

export function runPackageCodemodStep(
	input: PackageCodemodStepInput & { includeOperatorOwnerDetail?: false },
): Promise<PackageCodemodRunStepResult>
export function runPackageCodemodStep(
	input: PackageCodemodStepInput,
): Promise<OperatorPackageCodemodRunStepResult>
export async function runPackageCodemodStep(
	input: PackageCodemodStepInput,
): Promise<OperatorPackageCodemodRunStepResult> {
	const page = await runPackageCodemodPage(input)
	const runSummary = (await countPackageCodemodRunItemsByStatus(
		input.env.APP_DB,
		page.runId,
	)) as PackageCodemodRunStepResult['runSummary']
	return { ...page, runSummary }
}

async function runPackageCodemodPage(
	input: PackageCodemodStepInput,
): Promise<PackageCodemodPageResult> {
	const includeOwnerDetail =
		input.mode === 'dry-run' && input.includeOperatorOwnerDetail === true
	const codemod = getPackageCodemodById(input.codemodId)
	if (!codemod) {
		throw new McpCallerError(`Unknown package codemod "${input.codemodId}".`)
	}
	switch (input.mode) {
		case 'scan':
		case 'dry-run':
		case 'apply':
		case 'revert':
			break
		default: {
			const exhaustive: never = input.mode
			throw new Error(`Unknown package codemod mode: ${String(exhaustive)}`)
		}
	}
	const limit = resolveStepLimit(input.mode, input.limit)
	if (input.mode === 'revert' && !input.revertOfRunId && !input.runId) {
		throw new McpCallerError('revert mode requires revertOfRunId.')
	}
	// A cursor is only meaningful when continuing an existing run; accepting
	// one on a fresh run would silently skip everything before the cursor.
	if (input.cursor != null && !input.runId) {
		throw new McpCallerError(
			'cursor requires runId to continue an existing run.',
		)
	}
	const run = await ensureRun({
		env: input.env,
		runId: input.runId,
		codemodId: input.codemodId,
		mode: input.mode,
		scope: input.scope,
		initiatedByUserId: input.initiatedByUserId,
		filters: input.filters,
		revertOfRunId: input.revertOfRunId,
	})
	let stepLimit: number | null = null
	const finishPage = async (page: PackageCodemodPageResult) => {
		// Do not hand the pager a continuation cursor after a concurrent stop.
		await savePackageCodemodRunStep(
			input.env.APP_DB,
			run,
			page.nextCursor === null || run.status === 'completed'
				? 'completed'
				: 'running',
		)
		return page
	}
	try {
		const subscriptionCache = createPackageCodemodSubscriptionCache()
		if (input.mode === 'revert') {
			const page = await processRevertStep({
				env: input.env,
				baseUrl: input.baseUrl,
				codemod,
				run,
				scope: input.scope,
				cursor: input.cursor ?? null,
				limit,
				waitUntil: input.waitUntil,
				subscriptionCache,
			})
			return await finishPage(page)
		}

		stepLimit = await openAdaptiveStepLimit({
			env: input.env,
			runId: run.id,
			requestedLimit: limit,
		})
		const filters = input.filters ?? parseStoredFiltersJson(run.filtersJson)
		const excluded = new Set(filters.excludePackageIds ?? [])
		const { packages, nextCursor: listedNextCursor } =
			await listCandidatePackages({
				env: input.env,
				scope: input.scope,
				filters,
				cursor: input.cursor ?? null,
				limit: stepLimit,
			})
		const items: Array<OperatorPackageCodemodRunItemResult> = []
		const summary: Partial<Record<PackageCodemodItemStatus, number>> = {}
		const startedAt = Date.now()
		let sourceBytes = 0
		const chargeSourceBytes = (bytes: number) => {
			sourceBytes += bytes
		}
		let lastFinishedPackageId: string | null = null
		let budgetCursor: string | null = null
		let stepChanged: PackageCodemodStepChangedError | null = null
		for (const savedPackage of packages) {
			if (
				lastFinishedPackageId != null &&
				(Date.now() - startedAt >= packageCodemodStepTimeBudgetMs ||
					sourceBytes >= packageCodemodStepSourceByteBudget)
			) {
				budgetCursor = lastFinishedPackageId
				break
			}
			lastFinishedPackageId = savedPackage.id
			let result: PersistedItemResult
			// Read-only modes only: an interrupted apply may already have
			// published, so it must not be recorded as a plain failure.
			const tracksAttempts = input.mode !== 'apply'
			// Verify this page still owns the run before starting fresh work.
			// Always record work already started, even if a stop arrives mid-item.
			let recorded: PackageCodemodRunItemRecord | null
			try {
				recorded = await getPackageCodemodRunItemForPackage(input.env.APP_DB, {
					run,
					packageId: savedPackage.id,
				})
			} catch (error) {
				if (!(error instanceof PackageCodemodStepChangedError)) throw error
				// Flush owner notices for proposals already made on this page.
				stepChanged = error
				break
			}
			if (recorded != null) {
				// A retried page returns what an earlier attempt recorded, so a
				// pager that counts items still sees every package once.
				const item = recordedItemToPublicItem(recorded, includeOwnerDetail)
				items.push(item)
				incrementSummary(summary, item.status)
				continue
			}
			if (excluded.has(savedPackage.id)) {
				result = operatorExcludedItem({
					userId: savedPackage.userId,
					packageId: savedPackage.id,
					kodyId: savedPackage.kodyId,
				})
				await persistItem(input.env, result, run.id)
				items.push(toPublicItem(result))
				incrementSummary(summary, result.status)
				continue
			}
			const attemptKey = unfinishedAttemptKvKey(run.id, savedPackage.id)
			const unfinishedAttempts = tracksAttempts
				? Number((await input.env.BUNDLE_ARTIFACTS_KV.get(attemptKey)) ?? 0)
				: 0
			if (unfinishedAttempts >= maxUnfinishedAttempts) {
				result = emptyItemResult({
					itemId: crypto.randomUUID(),
					userId: savedPackage.userId,
					packageId: savedPackage.id,
					kodyId: savedPackage.kodyId,
					status: 'failed',
					error: unfinishedAttemptsError,
				})
				await persistItem(input.env, result, run.id)
				await input.env.BUNDLE_ARTIFACTS_KV.delete(attemptKey)
				items.push(toPublicItem(result))
				incrementSummary(summary, result.status)
				continue
			}
			if (tracksAttempts) {
				await input.env.BUNDLE_ARTIFACTS_KV.put(
					attemptKey,
					String(unfinishedAttempts + 1),
					{ expirationTtl: unfinishedAttemptTtlSeconds },
				)
			}
			try {
				result = await processPackageForMode({
					env: input.env,
					baseUrl: input.baseUrl,
					mode: input.mode,
					codemod,
					savedPackage,
					runId: run.id,
					waitUntil: input.waitUntil,
					subscriptionCache,
					chargeSourceBytes,
				})
			} catch (error) {
				reportHandledError('run-package-codemod-step-item', error)
				result = emptyItemResult({
					itemId: crypto.randomUUID(),
					userId: savedPackage.userId,
					packageId: savedPackage.id,
					kodyId: savedPackage.kodyId,
					status: 'failed',
					error: getErrorMessage(error),
				})
			}
			try {
				await persistItem(input.env, result, run.id)
			} finally {
				if (tracksAttempts) {
					await input.env.BUNDLE_ARTIFACTS_KV.delete(attemptKey)
				}
			}
			items.push(toPublicItem(result, includeOwnerDetail))
			incrementSummary(summary, result.status)
		}
		if (input.mode === 'apply') {
			const noticedItems = items.filter(
				(item) =>
					item.status === 'proposed' ||
					(item.status === 'applied' && item.proposedCommit != null),
			)
			if (noticedItems.length > 0) {
				const notice = notifyKodyMigrationOwners({
					env: input.env,
					baseUrl: input.baseUrl,
					codemodId: input.codemodId,
					items: noticedItems,
				}).catch((error) => {
					reportHandledError('notify-kody-migration-owners', error)
				})
				if (input.waitUntil) input.waitUntil(notice)
				else await notice
			}
		}
		if (stepChanged) throw stepChanged
		await closeAdaptiveStepLimit({
			env: input.env,
			runId: run.id,
			limit: stepLimit,
		})
		const nextCursor = budgetCursor ?? listedNextCursor
		return await finishPage({
			runId: run.id,
			codemodId: input.codemodId,
			mode: input.mode,
			items,
			nextCursor,
			summary,
			limit: stepLimit,
		})
	} catch (error) {
		if (error instanceof PackageCodemodStepChangedError) throw error
		// Per-package failures are isolated above; only step-level failures
		// (paging, ledger writes, unexpected throws) reach here. Without this
		// the run would sit in `running` forever, since the caller never gets
		// a cursor back to continue with. A later continuation step reopens
		// the run via the ensureRun heartbeat.
		try {
			// A thrown step finished; only a killed step leaves the page open.
			if (stepLimit != null) {
				await closeAdaptiveStepLimit({
					env: input.env,
					runId: run.id,
					limit: stepLimit,
				})
			}
			await savePackageCodemodRunStep(input.env.APP_DB, run, 'failed')
		} catch (statusError) {
			if (!(statusError instanceof PackageCodemodStepChangedError))
				reportHandledError('run-package-codemod-step-mark-failed', statusError)
			// Best-effort: surface the original step error, not the status write.
		}
		throw error
	}
}
