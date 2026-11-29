import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	d1,
	durableObject,
	kv,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { fileStoreRpc } from '#worker/files/client.ts'
import { linkedArtifactSourceKvPrefix } from '#worker/package-runtime/linked-artifact-store.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import {
	personalOrgId,
	personIdFromStored,
	type OwnerId,
	type PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	accountExportForeignUserIdColumnsByTable,
	accountExportRedactedColumnsByTable,
	accountExportRedactedForeignUserId,
	accountUserDataTargets,
	buildUserScopedTargetMatch,
	getAccountExportExcludedD1Surfaces,
	isExcludedFromAccountExport,
	getAccountD1UserColumnCoverage,
} from '#worker/account/data-targets.ts'
import { getAccountExportExcludedDurableObjects } from '#worker/account/user-owned-surfaces.ts'
import {
	countAccountR2ObjectRefs,
	readAccountR2ExportPage,
} from '#worker/account/r2-export.ts'
import { exportJobManagerForUser } from '#worker/jobs/manager-client.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import {
	buildPublishedSourceManifestSnapshotKvKey,
	buildPublishedSourceSnapshotKvKey,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { buildCommunitySnapshotKvKey } from '#worker/community/snapshot.ts'
import { resolveOAuthHelpers } from '#worker/oauth-helpers.ts'
import { storageRunnerRpc } from '#worker/storage-runner.ts'
import {
	exportRunRecords,
	listRunRecordStorageIds,
	summarizeRunRecords,
} from '#worker/run-records/service.ts'
import {
	userMeterNamespace,
	userMeterRpc,
} from '#worker/entitlements/user-meter-client.ts'
import type { UserMeterExportResult } from '#worker/entitlements/user-meter-do.ts'
import {
	countInternalUserMailboxRows,
	exportInternalUserMailbox,
} from '#worker/email/mailbox-internal-read.ts'
import type { MailboxExportResult } from '#worker/email/mailbox-types.ts'
import {
	repoSessionIndexNamespace,
	repoSessionIndexRpc,
} from '#worker/repo/repo-session-index-client.ts'
import type { RepoSessionIndexExportResult } from '#worker/repo/repo-session-index-do.ts'
import { listAccountUserStorageIds } from '#worker/account/user-inventory.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

const accountExportSchemaVersion = 1
const defaultExportPageSize = 100
const maxExportPageSize = 500
// Full exports stream each D1 table in keyset-paged batches of this size so
// memory stays bounded per query even for very large tables (e.g. mailboxes).
const d1ExportPageSize = 500
// Internal alias for the SQLite rowid used as the keyset cursor. Stripped from
// exported rows so the export document schema is unchanged.
const exportRowidColumn = '__account_export_rowid'

export const accountExportSectionNames = [
	'd1_table',
	'storage_runner',
	'job_manager',
	'run_records',
	'user_meter',
	'mailbox',
	'repo_session_index',
	'file_store',
	'oauth_grants',
	'artifact_repos',
	'kv_keys',
	'r2_object',
	'durable_object_summaries',
] as const

export type AccountExportSectionName =
	(typeof accountExportSectionNames)[number]

type OAuthGrantPage = {
	items: Array<{ id: string; clientId: string }>
	cursor?: string
}

type OAuthHelpersShape = {
	listUserGrants(
		userId: OwnerId,
		options: { cursor: string | undefined },
	): Promise<OAuthGrantPage>
}

type AccountExportEnv = Env & {
	OAUTH_PROVIDER?: OAuthHelpersShape
}

const oauthSurfaceUnavailableWarning =
	'OAuth provider binding and OAUTH_KV were unavailable; OAuth grant metadata was not exported.'

/**
 * `OAUTH_PROVIDER` exists only inside the provider's `fetch` wrapper, so
 * `accountExportManifest` / `accountExportSection` served from the sessionful
 * `MCP` Durable Object on kody-platform get the library-built helpers from
 * `resolveOAuthHelpers` instead.
 */
const resolveOAuthGrantReader = Effect.fn(
	'account/export.resolveOAuthGrantReader',
)(function* (
	env: AccountExportEnv,
): Effect.fn.Return<OAuthHelpersShape | undefined, unknown> {
	return yield* legacy(
		'account/export.resolveOAuthGrantReader.resolveOAuthHelpers',
		() => resolveOAuthHelpers(env),
	)
})

type UserSourceSnapshot = {
	sourceId: string
	publishedCommit: string | null
	repoId: string
	entityKind: string
	entityId: string
	manifestPath: string
	sourceRoot: string
}

type UserSavedPackageSnapshot = {
	id: string
	kodyId: string
	sourceId: string
	hasApp: boolean
}

type UserExportInventory = {
	storageIds: Array<string>
	sourceSnapshots: Array<UserSourceSnapshot>
	savedPackages: Array<UserSavedPackageSnapshot>
	communityListingIds: Array<string>
	bundleKvKeys: Array<string>
	r2ObjectCount: number
	artifactRepos: Array<AccountExportArtifactRepo>
}

type ManifestInventoryCounts = {
	storageRunners: number
	runRecords: number
	userMeterCounters: number
	mailboxRows: number
	repoSessionIndexRows: number
	fileRows: number
	artifactRepos: number
	kvKeys: number
	r2Objects: number
}

export type AccountExportManifestSection = {
	count: number
	warnings: Array<string>
	redactedColumns?: Array<string>
	discovery?: AccountExportSectionDiscovery
}

/** The accountExportSection arguments that read a manifest section. */
type AccountExportSectionDiscovery = {
	section: AccountExportSectionName
	kind?: 'storage_runner' | 'job_manager'
	table?: string
}

const nonD1ManifestSectionDiscovery = {
	storage_runners: {
		section: 'durable_object_summaries',
		kind: 'storage_runner',
	},
	job_manager: { section: 'job_manager' },
	run_records: { section: 'run_records' },
	user_meter: { section: 'user_meter' },
	mailbox: { section: 'mailbox' },
	file_store: { section: 'file_store' },
	repo_session_index: { section: 'repo_session_index' },
	oauth_grants: { section: 'oauth_grants' },
	artifact_repos: { section: 'artifact_repos' },
	kv_keys: { section: 'kv_keys' },
	r2_object: { section: 'r2_object' },
} as const satisfies Record<string, AccountExportSectionDiscovery>

function d1TableDiscovery(table: string): AccountExportSectionDiscovery {
	return { section: 'd1_table', table }
}

export type AccountExportManifest = {
	schemaVersion: number
	generatedAt: string
	user: {
		dbUserId: number
		userId: OwnerId
	}
	security: {
		secretValuesExported: false
		note: string
	}
	sections: Record<string, AccountExportManifestSection>
	warnings: Array<string>
	chunking: {
		sections: Array<AccountExportSectionName>
		defaultPageSize: number
		maxPageSize: number
	}
	artifacts: {
		canonicalPackageSource: string
	}
	derivedData: {
		vectorize: string
		r2: string
	}
	excludedOperationalData: {
		email_outbound_provider_index: string
		email_outbound_failure_tracking: string
		email_deliverability_effects: string
		email_mailbox_delivery_cursors: string
		transactional_email_delivery_index: string
	}
	excludedDurableObjects: Array<{
		name: string
		reason: string
	}>
	excludedD1Surfaces: Array<{
		name: string
		reason: string
	}>
}

export type AccountExportD1Table = {
	table: string
	rows: Array<Record<string, unknown>>
	redactedColumns: Array<string>
	warnings: Array<string>
}

export type AccountExportArtifactRepo = {
	sourceId: string
	entityKind: string
	entityId: string
	repoId: string
	publishedCommit: string | null
	manifestPath: string
	sourceRoot: string
}

type RunRecordsExportPayload = Awaited<ReturnType<typeof exportRunRecords>>

function countUserMeterExportEntries(result: UserMeterExportResult): number {
	const deletionStateCount =
		result.deletionState == null
			? 0
			: (result.deletionState.deletingAt == null ? 0 : 1) +
				result.deletionState.activeWriteLeaseCount
	return (
		result.counters.length +
		(result.storageBytesState == null ? 0 : 1) +
		deletionStateCount +
		(result.inboundConnectionLastUsed?.length ?? 0)
	)
}

function countRunRecordsExportEntries(
	runRecords: RunRecordsExportPayload | null | undefined,
) {
	if (runRecords == null) return 0
	return (
		runRecords.runs.length +
		runRecords.packageInvocations.length +
		runRecords.workflowProjections.length +
		runRecords.jobRunObservability.length +
		runRecords.packageRunSuccesses.length +
		runRecords.activationMilestones.length +
		(runRecords.skillReads?.length ?? 0)
	)
}

function formatRunRecordsExportSectionItems(page: RunRecordsExportPayload) {
	return [
		...page.runs.map((run) => ({
			run,
			logs: page.logs.filter((log) => log.runId === run.id),
		})),
		...page.packageInvocations.map((packageInvocation) => ({
			packageInvocation,
		})),
		...page.workflowProjections.map((workflowProjection) => ({
			workflowProjection,
		})),
		...page.jobRunObservability.map((jobRunObservability) => ({
			jobRunObservability,
		})),
		...page.packageRunSuccesses.map((packageRunSuccess) => ({
			packageRunSuccess,
		})),
		...page.activationMilestones.map((activationMilestone) => ({
			activationMilestone,
		})),
		...(page.skillReads ?? []).map((skillRead) => ({ skillRead })),
	]
}

type AccountExportDurableObjects = {
	jobManager: unknown | null
	runRecords: RunRecordsExportPayload | null
	userMeter: UserMeterExportResult | null
	mailbox: MailboxExportResult | null
	repoSessionIndex: RepoSessionIndexExportResult | null
	fileStore: Awaited<
		ReturnType<ReturnType<typeof fileStoreRpc>['exportMetadata']>
	> | null
	storageRunners: Array<{
		storageId: string
		export: Awaited<
			ReturnType<ReturnType<typeof storageRunnerRpc>['exportStorage']>
		>
	}>
}

export type AccountExportFile = {
	manifest: AccountExportManifest
	d1: Record<string, AccountExportD1Table>
	durableObjects: AccountExportDurableObjects
	oauthGrants: Array<{ id: string; clientId: string }>
	artifactRepos: Array<AccountExportArtifactRepo>
	kvKeys: Array<string>
}

export type AccountExportSectionResult = {
	section: AccountExportSectionName
	items: Array<unknown>
	truncated: boolean
	nextStartAfter: string | null
	pageSize: number
	warnings: Array<string>
	/**
	 * Authoritative UserMeter storage-byte state. Present only on the first
	 * `user_meter` page (`startAfter` absent); later pages set it to `null`.
	 */
	storageBytesState?: UserMeterExportResult['storageBytesState']
	/**
	 * Sanitized UserMeter deletion-fence / write-lease inventory (no raw token
	 * or holder). Present only on the first `user_meter` page (`startAfter`
	 * absent); later pages set it to `null`.
	 */
	deletionState?: UserMeterExportResult['deletionState']
	/**
	 * Inbound MCP OAuth last-used stamps. Present only on the first
	 * `user_meter` page (`startAfter` absent); later pages set it to `null`.
	 */
	inboundConnectionLastUsed?: UserMeterExportResult['inboundConnectionLastUsed']
}

function normalizePageSize(pageSize: number | undefined) {
	const requested =
		typeof pageSize === 'number' && Number.isFinite(pageSize)
			? Math.trunc(pageSize)
			: defaultExportPageSize
	return Math.min(Math.max(requested, 1), maxExportPageSize)
}

function paginateItems<T>(input: {
	items: ReadonlyArray<T>
	pageSize: number | undefined
	startAfter: string | undefined
}) {
	const pageSize = normalizePageSize(input.pageSize)
	const startIndex = input.startAfter
		? Number.parseInt(input.startAfter, 10)
		: 0
	const safeStart =
		Number.isFinite(startIndex) && startIndex > 0 ? startIndex : 0
	const page = input.items.slice(safeStart, safeStart + pageSize)
	const nextIndex = safeStart + page.length
	const truncated = nextIndex < input.items.length
	return {
		items: page,
		truncated,
		nextStartAfter: truncated ? String(nextIndex) : null,
		pageSize,
	}
}

function uniqueStrings(values: Iterable<string | null | undefined>) {
	return Array.from(
		new Set(
			Array.from(values)
				.map((value) => value?.trim() ?? '')
				.filter((value) => value.length > 0),
		),
	)
}

function normalizeBoolean(value: unknown) {
	return value === 1 || value === '1' || value === true
}

type D1TableCondition = {
	condition: string
	params: Array<unknown>
}

/**
 * Resolve personal-org owner + person ids for account export.
 * `mcpUserId` alone keeps equal-id behavior for existing callers.
 */
function resolveAccountExportUserIds(input: {
	ownerUserId?: OwnerId
	personUserId?: PersonId
	mcpUserId?: OwnerId
}): { ownerUserId: OwnerId; personUserId: PersonId } {
	const ownerUserId = input.ownerUserId ?? input.mcpUserId
	if (!ownerUserId) {
		throw new Error('Account export requires ownerUserId or mcpUserId.')
	}
	const personUserId =
		input.personUserId ?? personIdFromStored(ownerUserId as string)
	return { ownerUserId, personUserId }
}

function buildD1TableConditions(input: {
	mcpUserId: OwnerId
	personUserId?: PersonId
	dbUserId: number
}) {
	const conditionsByTable = new Map<string, Array<D1TableCondition>>()
	function add(table: string, condition: D1TableCondition) {
		const existing = conditionsByTable.get(table)
		if (existing) {
			existing.push(condition)
			return
		}
		conditionsByTable.set(table, [condition])
	}
	add('users', { condition: `users.id = ?`, params: [input.dbUserId] })
	for (const target of accountUserDataTargets) {
		if (isExcludedFromAccountExport(target)) {
			continue
		}
		const match = buildUserScopedTargetMatch({
			target,
			mcpUserId: input.mcpUserId,
			personUserId: input.personUserId,
			dbUserId: input.dbUserId,
		})
		add(match.table, {
			condition: match.qualifiedWhereSql,
			params: [...match.params],
		})
	}
	return conditionsByTable
}

function sanitizeRow(
	table: string,
	row: Record<string, unknown>,
	ownerUserId: OwnerId,
	personUserId: PersonId,
) {
	const redactedColumns = accountExportRedactedColumnsByTable[table] ?? []
	const foreignUserIdColumns =
		accountExportForeignUserIdColumnsByTable[table] ?? []
	const ownedIds = new Set<string>([ownerUserId, personUserId])
	const sanitized: Record<string, unknown> = {}
	for (const [key, value] of Object.entries(row)) {
		if (redactedColumns.includes(key)) continue
		if (
			foreignUserIdColumns.includes(key) &&
			typeof value === 'string' &&
			value !== '' &&
			!ownedIds.has(value)
		) {
			sanitized[key] = accountExportRedactedForeignUserId
			continue
		}
		sanitized[key] = value
	}
	return {
		row: sanitized,
		redactedColumns: redactedColumns.filter((column) => column in row),
	}
}

function rowDedupeKey(row: Record<string, unknown>) {
	if ('id' in row && row.id !== null && row.id !== undefined)
		return String(row.id)
	if ('bucket_id' in row && 'name' in row) {
		return `${String(row.bucket_id)}:${String(row.name)}`
	}
	if ('user_id' in row && 'role_id' in row) {
		return `${String(row.user_id)}:${String(row.role_id)}`
	}
	return JSON.stringify(row)
}

function sortRowsByDedupeKey(rows: Array<Record<string, unknown>>) {
	return rows.sort((left, right) =>
		rowDedupeKey(left).localeCompare(rowDedupeKey(right)),
	)
}

const selectRows = Effect.fn('account/export.selectRows')(function* <
	T extends Record<string, unknown>,
>(env: Env, sql: string, params: ReadonlyArray<unknown>) {
	const result = yield* d1('account/export.selectRows.all', () =>
		env.APP_DB.prepare(sql)
			.bind(...params)
			.all<T>(),
	).pipe(Effect.mapError(outboundCause))
	return result.results ?? []
})

// Reads one keyset page of a table: rows are selected by ascending rowid
// strictly after the cursor, with a SQL LIMIT, so a single query never loads
// more than one page regardless of table size. Conditions for every export
// target of the table are OR-combined into one query, which also removes the
// need for cross-target row deduplication.
const selectD1TablePage = Effect.fn('account/export.selectD1TablePage')(
	function* (input: {
		env: AccountExportEnv
		table: string
		conditions: ReadonlyArray<D1TableCondition>
		mcpUserId: OwnerId
		personUserId: PersonId
		afterRowid: number
		limit: number
	}) {
		const where = input.conditions
			.map((condition) => `(${condition.condition})`)
			.join(' OR ')
		const sql = `SELECT ${input.table}.rowid AS ${exportRowidColumn}, ${input.table}.*
		FROM ${input.table}
		WHERE (${where}) AND ${input.table}.rowid > ?
		ORDER BY ${input.table}.rowid
		LIMIT ?`
		const params = [
			...input.conditions.flatMap((condition) => condition.params),
			input.afterRowid,
			input.limit + 1,
		]
		const rawRows = yield* selectRows(input.env, sql, params)
		const truncated = rawRows.length > input.limit
		const pageRows = truncated ? rawRows.slice(0, input.limit) : rawRows
		let lastRowid = input.afterRowid
		const rows: Array<ReturnType<typeof sanitizeRow>> = []
		for (const rawRow of pageRows) {
			const { [exportRowidColumn]: rowid, ...columns } = rawRow
			lastRowid = Number(rowid)
			rows.push(
				sanitizeRow(input.table, columns, input.mcpUserId, input.personUserId),
			)
		}
		return { rows, lastRowid, truncated }
	},
)

const collectD1TableRows = Effect.fn('account/export.collectD1TableRows')(
	function* (input: {
		env: AccountExportEnv
		table: string
		conditions: ReadonlyArray<D1TableCondition>
		mcpUserId: OwnerId
		personUserId: PersonId
		warnings: Array<string>
	}): Effect.fn.Return<AccountExportD1Table, unknown> {
		const section: AccountExportD1Table = {
			table: input.table,
			rows: [],
			redactedColumns: [],
			warnings: [],
		}
		const redacted = new Set<string>()
		let afterRowid = 0
		yield* Effect.gen(function* () {
			while (true) {
				const page = yield* selectD1TablePage({
					env: input.env,
					table: input.table,
					conditions: input.conditions,
					mcpUserId: input.mcpUserId,
					personUserId: input.personUserId,
					afterRowid,
					limit: d1ExportPageSize,
				})
				for (const entry of page.rows) {
					for (const column of entry.redactedColumns) redacted.add(column)
					section.rows.push(entry.row)
				}
				if (!page.truncated) break
				afterRowid = page.lastRowid
			}
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					const error = Cause.squash(cause)

					const warning = `D1 export failed for ${input.table}: ${getErrorMessage(error)}`
					section.warnings.push(warning)
					input.warnings.push(warning)
				}),
			),
		)
		section.rows = sortRowsByDedupeKey(section.rows)
		section.redactedColumns = Array.from(redacted).sort()
		return section
	},
)

const listUserStorageIds = Effect.fn('account/export.listUserStorageIds')(
	function* (env: Env, userId: OwnerId) {
		return yield* listAccountUserStorageIds({
			env,
			userId,
		})
	},
)

/**
 * Entity/registry storage ids used by discovery paging (no manifests):
 * APP_DB registry buckets plus job storage ids from the jobs worker (ADR
 * 0016). Job counts are entitlement-bounded, so job ids are merged in
 * memory around bounded keyset SQL pages over the registry buckets.
 */
const exportBucketStorageIdSql = `SELECT storage_id AS id FROM user_storage_buckets
	WHERE user_id = ? AND kind <> 'repo_session'`

const listExportJobStorageIds = Effect.fn(
	'account/export.listExportJobStorageIds',
)(function* (
	env: Env,
	userId: OwnerId,
): Effect.fn.Return<Array<string>, unknown> {
	const ids = yield* legacy(
		'account/export.listExportJobStorageIds.listJobStorageIdsForUser',
		() => jobsData(env).listJobStorageIdsForUser({ userId }),
	)
	return [...ids].sort()
})

const listExportBaseStorageIds = Effect.fn(
	'account/export.listExportBaseStorageIds',
)(function* (
	env: Env,
	userId: OwnerId,
): Effect.fn.Return<Array<string>, unknown> {
	const [bucketRows, jobStorageIds] = yield* Effect.all(
		[
			d1('account/export.listExportBaseStorageIds.all', () =>
				env.APP_DB.prepare(exportBucketStorageIdSql)
					.bind(userId)
					.all<{ id: string }>(),
			).pipe(Effect.mapError(outboundCause)),
			listExportJobStorageIds(env, userId),
		],
		{ concurrency: 'unbounded' },
	)
	const ids = new Set<string>(jobStorageIds)
	for (const row of bucketRows.results ?? []) ids.add(row.id)
	return [...ids].sort()
})

const listExportBaseStorageIdPage = Effect.fn(
	'account/export.listExportBaseStorageIdPage',
)(function* (
	env: Env,
	userId: OwnerId,
	afterId: string,
	pageSize: number,
): Effect.fn.Return<{ ids: Array<string>; truncated: boolean }, unknown> {
	const [bucketRows, jobStorageIds] = yield* Effect.all(
		[
			d1('account/export.listExportBaseStorageIdPage.all', () =>
				env.APP_DB.prepare(
					`${exportBucketStorageIdSql} AND storage_id > ? ORDER BY storage_id LIMIT ?`,
				)
					.bind(userId, afterId, pageSize + 1)
					.all<{ id: string }>(),
			).pipe(Effect.mapError(outboundCause)),
			listExportJobStorageIds(env, userId),
		],
		{ concurrency: 'unbounded' },
	)
	const merged = new Set<string>(
		(bucketRows.results ?? []).map((row) => row.id),
	)
	for (const id of jobStorageIds) if (id > afterId) merged.add(id)
	const sorted = [...merged].sort()
	return {
		ids: sorted.slice(0, pageSize),
		truncated: sorted.length > pageSize,
	}
})

const listExportD1DiscoverableStorageIds = Effect.fn(
	'account/export.listExportD1DiscoverableStorageIds',
)(function* (env: Env, userId: OwnerId) {
	return new Set(yield* listExportBaseStorageIds(env, userId))
})

const isExportDiscoverableStorageId = Effect.fn(
	'account/export.isExportDiscoverableStorageId',
)(function* (env: Env, userId: OwnerId, storageId: string) {
	const jobStorageIds = yield* listExportJobStorageIds(env, userId)
	if (jobStorageIds.includes(storageId)) return true
	const bucketRow = yield* d1(
		'account/export.isExportDiscoverableStorageId.first',
		() =>
			env.APP_DB.prepare(
				`SELECT 1 AS owned FROM (${exportBucketStorageIdSql}) WHERE id = ?`,
			)
				.bind(userId, storageId)
				.first<{ owned: number }>(),
	).pipe(Effect.mapError(outboundCause))
	if (bucketRow?.owned === 1) return true
	const runRecordStorageIds = yield* legacy(
		'account/export.isExportDiscoverableStorageId.listRunRecordStorageIds',
		() => listRunRecordStorageIds({ env, userId }),
	)
	return runRecordStorageIds.includes(storageId)
})
const listUserSourceSnapshots = Effect.fn(
	'account/export.listUserSourceSnapshots',
)(function* (env: Env, userId: OwnerId) {
	const rows = yield* selectRows<{
		id: string
		published_commit: string | null
		repo_id: string
		entity_kind: string
		entity_id: string
		manifest_path: string
		source_root: string
	}>(
		env,
		`SELECT id, published_commit, repo_id, entity_kind, entity_id, manifest_path, source_root
		FROM entity_sources
		WHERE user_id = ?`,
		[userId],
	)
	return rows.map((row) => ({
		sourceId: row.id,
		publishedCommit: row.published_commit,
		repoId: row.repo_id,
		entityKind: row.entity_kind,
		entityId: row.entity_id,
		manifestPath: row.manifest_path,
		sourceRoot: row.source_root,
	}))
})

const listUserSavedPackages = Effect.fn('account/export.listUserSavedPackages')(
	function* (env: Env, userId: OwnerId) {
		const rows = yield* selectRows<{
			id: string
			kody_id: string
			source_id: string
			has_app: number | string | boolean
		}>(
			env,
			`SELECT id, kody_id, source_id, has_app
		FROM saved_packages
		WHERE user_id = ?`,
			[userId],
		)
		return rows.map((row) => ({
			id: row.id,
			kodyId: row.kody_id,
			sourceId: row.source_id,
			hasApp: normalizeBoolean(row.has_app),
		}))
	},
)

const listUserBundleKvKeys = Effect.fn('account/export.listUserBundleKvKeys')(
	function* (input: {
		env: Env
		userId: OwnerId
		sourceSnapshots: ReadonlyArray<UserSourceSnapshot>
		communityListingIds: ReadonlyArray<string>
		warnings: Array<string>
	}) {
		const published = yield* selectRows<{ kv_key: string }>(
			input.env,
			`SELECT kv_key FROM published_bundle_artifacts WHERE user_id = ?`,
			[input.userId],
		)
		const keys = new Set(
			uniqueStrings([
				...published.map((row) => row.kv_key),
				...input.sourceSnapshots.flatMap((source) =>
					source.publishedCommit
						? [
								buildPublishedSourceSnapshotKvKey({
									sourceId: source.sourceId,
									publishedCommit: source.publishedCommit,
								}),
								buildPublishedSourceManifestSnapshotKvKey({
									sourceId: source.sourceId,
									publishedCommit: source.publishedCommit,
								}),
							]
						: [],
				),
				...input.communityListingIds.map(buildCommunitySnapshotKvKey),
			]),
		)
		if (!input.env.BUNDLE_ARTIFACTS_KV?.list) return Array.from(keys)
		const prefixes = input.sourceSnapshots.flatMap((source) => [
			`source-snapshot:v1:${source.sourceId}:`,
			`source-manifest-snapshot:v1:${source.sourceId}:`,
			linkedArtifactSourceKvPrefix(source.sourceId),
		])
		for (const prefix of prefixes) {
			let cursor: string | undefined
			do {
				yield* Effect.gen(function* () {
					const result = yield* kv(
						'account/export.listUserBundleKvKeys.list',
						() =>
							input.env.BUNDLE_ARTIFACTS_KV.list({
								prefix,
								cursor,
							}),
					).pipe(Effect.mapError(outboundCause))
					for (const key of result.keys) {
						keys.add(key.name)
					}
					cursor = result.list_complete ? undefined : result.cursor
				}).pipe(
					Effect.catchCause((cause) =>
						Effect.gen(function* () {
							const error = Cause.squash(cause)

							input.warnings.push(
								`KV prefix listing failed for ${prefix}: ${getErrorMessage(error)}`,
							)
							cursor = undefined
						}),
					),
				)
			} while (cursor)
		}
		return Array.from(keys).sort()
	},
)

const listUserCommunityListingIds = Effect.fn(
	'account/export.listUserCommunityListingIds',
)(function* (env: Env, userId: OwnerId) {
	const rows = yield* selectRows<{ id: string }>(
		env,
		`SELECT id FROM community_listings WHERE owner_user_id = ?`,
		[userId],
	)
	return uniqueStrings(rows.map((row) => row.id))
})

const collectInventory = Effect.fn('account/export.collectInventory')(
	function* (input: {
		env: AccountExportEnv
		userId: OwnerId
		dbUserId: number
		warnings: Array<string>
	}): Effect.fn.Return<UserExportInventory, unknown> {
		const [
			storageIds,
			sourceSnapshots,
			savedPackages,
			communityListingIds,
			r2ObjectCount,
		] = yield* Effect.all(
			[
				Effect.catch(
					listUserStorageIds(input.env, input.userId),
					Effect.fnUntraced(function* (error) {
						input.warnings.push(
							`Failed to enumerate storage ids: ${getErrorMessage(error)}`,
						)
						return [] as Array<string>
					}),
				),
				Effect.catch(
					listUserSourceSnapshots(input.env, input.userId),
					Effect.fnUntraced(function* (error) {
						input.warnings.push(
							`Failed to enumerate entity sources: ${getErrorMessage(error)}`,
						)
						return [] as Array<UserSourceSnapshot>
					}),
				),
				Effect.catch(
					listUserSavedPackages(input.env, input.userId),
					Effect.fnUntraced(function* (error) {
						input.warnings.push(
							`Failed to enumerate saved packages: ${getErrorMessage(error)}`,
						)
						return [] as Array<UserSavedPackageSnapshot>
					}),
				),
				Effect.catch(
					listUserCommunityListingIds(input.env, input.userId),
					Effect.fnUntraced(function* (error) {
						input.warnings.push(
							`Failed to enumerate community listings: ${getErrorMessage(error)}`,
						)
						return [] as Array<string>
					}),
				),
				Effect.catch(
					countAccountR2ObjectRefs({
						env: input.env,
						userId: input.userId,
						dbUserId: input.dbUserId,
					}),
					Effect.fnUntraced(function* (error) {
						input.warnings.push(
							`Failed to count R2 objects: ${getErrorMessage(error)}`,
						)
						return 0
					}),
				),
			],
			{ concurrency: 'unbounded' },
		)
		const bundleKvKeys = yield* Effect.catch(
			listUserBundleKvKeys({
				env: input.env,
				userId: input.userId,
				sourceSnapshots,
				communityListingIds,
				warnings: input.warnings,
			}),
			Effect.fnUntraced(function* (error) {
				input.warnings.push(
					`Failed to enumerate bundle KV keys: ${getErrorMessage(error)}`,
				)
				return [] as Array<string>
			}),
		)
		const artifactRepos = sourceSnapshots.map((source) => ({
			sourceId: source.sourceId,
			entityKind: source.entityKind,
			entityId: source.entityId,
			repoId: source.repoId,
			publishedCommit: source.publishedCommit,
			manifestPath: source.manifestPath,
			sourceRoot: source.sourceRoot,
		}))
		return {
			storageIds,
			sourceSnapshots,
			savedPackages,
			communityListingIds,
			bundleKvKeys,
			r2ObjectCount,
			artifactRepos,
		}
	},
)

const countScalar = Effect.fn('account/export.countScalar')(function* (
	env: Env,
	sql: string,
	params: ReadonlyArray<unknown>,
) {
	const row = yield* d1('account/export.countScalar.first', () =>
		env.APP_DB.prepare(sql)
			.bind(...params)
			.first<{ count: number }>(),
	).pipe(Effect.mapError(outboundCause))
	return Number(row?.count ?? 0)
})

const countUserStorageIds = Effect.fn('account/export.countUserStorageIds')(
	function* (env: Env, userId: OwnerId) {
		// Match durable_object_summaries discovery: D1 base plus RunLog storage ids
		// (one RunLog RPC).
		const [d1Ids, runRecordStorageIds] = yield* Effect.all(
			[
				listExportD1DiscoverableStorageIds(env, userId),
				legacy(
					'account/export.countUserStorageIds.listRunRecordStorageIds',
					() => listRunRecordStorageIds({ env, userId }),
				),
			],
			{ concurrency: 'unbounded' },
		)
		const ids = new Set(d1Ids)
		for (const storageId of runRecordStorageIds) {
			ids.add(storageId)
		}
		return ids.size
	},
)

const countUserBundleKvKeys = Effect.fn('account/export.countUserBundleKvKeys')(
	function* (input: {
		env: AccountExportEnv
		userId: OwnerId
		warnings: Array<string>
	}) {
		const deterministic = yield* countScalar(
			input.env,
			`SELECT COUNT(*) AS count FROM (
			SELECT kv_key AS key FROM published_bundle_artifacts WHERE user_id = ?
			UNION
			SELECT 'source-snapshot:v1:' || id || ':' || published_commit
				FROM entity_sources
				WHERE user_id = ? AND published_commit IS NOT NULL
			UNION
			SELECT 'source-manifest-snapshot:v1:' || id || ':' || published_commit
				FROM entity_sources
				WHERE user_id = ? AND published_commit IS NOT NULL
			UNION
			SELECT 'community-snapshot:v1:' || id
				FROM community_listings WHERE owner_user_id = ?
		)`,
			[input.userId, input.userId, input.userId, input.userId],
		)
		if (!input.env.BUNDLE_ARTIFACTS_KV?.list) return deterministic
		let additional = 0
		let afterId = ''
		for (;;) {
			const page = yield* d1('account/export.countUserBundleKvKeys.all', () =>
				input.env.APP_DB.prepare(
					`SELECT id, published_commit
			FROM entity_sources
			WHERE user_id = ? AND id > ?${andLiveDeletedAtSql()}
			ORDER BY id LIMIT 100`,
				)
					.bind(input.userId, afterId)
					.all<{ id: string; published_commit: string | null }>(),
			).pipe(Effect.mapError(outboundCause))
			const rows = page.results ?? []
			if (rows.length === 0) break
			for (const source of rows) {
				for (const prefix of [
					`source-snapshot:v1:${source.id}:`,
					`source-manifest-snapshot:v1:${source.id}:`,
					linkedArtifactSourceKvPrefix(source.id),
				]) {
					const canonical = source.published_commit
						? `${prefix}${source.published_commit}`
						: null
					let cursor: string | undefined
					do {
						yield* Effect.gen(function* () {
							const listed = yield* kv(
								'account/export.countUserBundleKvKeys.list',
								() =>
									input.env.BUNDLE_ARTIFACTS_KV.list({
										prefix,
										cursor,
									}),
							).pipe(Effect.mapError(outboundCause))
							additional += listed.keys.filter(
								(key) => key.name !== canonical,
							).length
							cursor = listed.list_complete ? undefined : listed.cursor
						}).pipe(
							Effect.catchCause((cause) =>
								Effect.gen(function* () {
									const error = Cause.squash(cause)

									input.warnings.push(
										`KV prefix listing failed for ${prefix}: ${getErrorMessage(error)}`,
									)
									cursor = undefined
								}),
							),
						)
					} while (cursor)
				}
			}
			afterId = rows.at(-1)!.id
			if (rows.length < 100) break
		}
		return deterministic + additional
	},
)

const collectManifestInventoryCounts = Effect.fn(
	'account/export.collectManifestInventoryCounts',
)(function* (input: {
	env: AccountExportEnv
	userId: OwnerId
	dbUserId: number
	warnings: Array<string>
}): Effect.fn.Return<ManifestInventoryCounts, unknown> {
	const safeCount = Effect.fn('account/export.safeCount')(function* (
		label: string,
		run: () => Effect.Effect<number, unknown>,
	) {
		return yield* Effect.suspend(run).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					const error = Cause.squash(cause)

					input.warnings.push(
						`Failed to count ${label}: ${getErrorMessage(error)}`,
					)
					return 0
				}),
			),
		)
	})
	const [
		storageRunners,
		runRecords,
		userMeterCounters,
		mailboxRows,
		repoSessionIndexRows,
		fileRows,
		artifactRepos,
		kvKeys,
		r2Objects,
	] = yield* Effect.all(
		[
			safeCount(
				'storage ids',
				Effect.fnUntraced(function* () {
					return yield* countUserStorageIds(input.env, input.userId)
				}),
			),
			safeCount(
				'run records',
				Effect.fnUntraced(function* () {
					const summary = yield* legacy(
						'account/export.operation.summarizeRunRecords',
						() =>
							summarizeRunRecords({
								env: input.env,
								userId: input.userId,
							}),
					)
					return summary.total
				}),
			),
			safeCount(
				'user meter counters',
				Effect.fnUntraced(function* () {
					if (!userMeterNamespace(input.env)) return 0
					const page = yield* durableObject(
						'account/export.operation.exportCounters',
						() =>
							userMeterRpc({
								env: input.env,
								userId: input.userId,
							}).exportCounters({
								pageSize: maxExportPageSize,
							}),
					).pipe(Effect.mapError(outboundCause))
					return countUserMeterExportEntries(page)
				}),
			),
			safeCount(
				'mailbox rows',
				Effect.fnUntraced(function* () {
					const counts = yield* legacy(
						'account/export.operation.countInternalUserMailboxRows',
						() =>
							countInternalUserMailboxRows({
								env: input.env,
								ownerId: input.userId,
							}),
					)
					return (
						counts.threads +
						counts.messages +
						counts.attachments +
						counts.deliveryEvents
					)
				}),
			),
			safeCount(
				'repo session index rows',
				Effect.fnUntraced(function* () {
					if (!repoSessionIndexNamespace(input.env)) return 0
					return yield* durableObject('account/export.operation.countAll', () =>
						repoSessionIndexRpc({
							env: input.env,
							userId: input.userId,
						}).countAll({
							ownerId: input.userId,
						}),
					).pipe(Effect.mapError(outboundCause))
				}),
			),
			safeCount(
				'file rows',
				Effect.fnUntraced(function* () {
					return input.env.FILE_STORE
						? (yield* durableObject(
								'account/export.operation.exportMetadata',
								() =>
									fileStoreRpc(input.env, input.userId).exportMetadata(
										input.userId,
									),
							).pipe(Effect.mapError(outboundCause))).files.length
						: 0
				}),
			),
			safeCount(
				'artifact repos',
				Effect.fnUntraced(function* () {
					return yield* countScalar(
						input.env,
						`SELECT COUNT(*) AS count FROM entity_sources WHERE user_id = ?`,
						[input.userId],
					)
				}),
			),
			safeCount(
				'bundle KV keys',
				Effect.fnUntraced(function* () {
					return yield* countUserBundleKvKeys(input)
				}),
			),
			safeCount(
				'R2 objects',
				Effect.fnUntraced(function* () {
					return yield* countAccountR2ObjectRefs({
						env: input.env,
						userId: input.userId,
						dbUserId: input.dbUserId,
					})
				}),
			),
		],
		{ concurrency: 'unbounded' },
	)
	return {
		storageRunners,
		runRecords,
		userMeterCounters,
		mailboxRows,
		repoSessionIndexRows,
		fileRows,
		artifactRepos,
		kvKeys,
		r2Objects,
	}
})

const countOAuthGrants = Effect.fn('account/export.countOAuthGrants')(
	function* (input: {
		env: AccountExportEnv
		userId: OwnerId
		warnings: Array<string>
	}) {
		const helpers = yield* resolveOAuthGrantReader(input.env)
		if (!helpers) {
			input.warnings.push(oauthSurfaceUnavailableWarning)
			return 0
		}
		let count = 0
		let cursor: string | undefined
		for (;;) {
			{
				const outcome2 = yield* Effect.gen(function* () {
					const page = yield* legacy(
						'account/export.countOAuthGrants.listUserGrants',
						() => helpers.listUserGrants(input.userId, { cursor }),
					)
					count += page.items.length
					if (!page.cursor) return { kind: 'return' as const, value: count }
					cursor = page.cursor
				}).pipe(
					Effect.catchCause((cause) =>
						Effect.gen(function* () {
							const error = Cause.squash(cause)

							input.warnings.push(
								`OAuth grant listing failed after ${count} grant(s): ${getErrorMessage(error)}`,
							)
							return { kind: 'return' as const, value: count }
						}),
					),
				)
				if (outcome2?.kind === 'return') return outcome2.value
			}
		}
	},
)

// Job rows live in the jobs worker's database (ADR 0016). They are exported
// through the JOBS service contract but keep the `d1.jobs` section name for
// export-shape continuity.
const jobsWorkerExportTables = ['jobs'] as const

const listJobsWorkerTableRows = Effect.fn(
	'account/export.listJobsWorkerTableRows',
)(function* (
	env: Env,
	userId: OwnerId,
): Effect.fn.Return<Array<Record<string, unknown>>, unknown> {
	const rows = yield* legacy(
		'account/export.listJobsWorkerTableRows.listJobsForUser',
		() => jobsData(env).listJobsForUser({ userId }),
	)
	return sortRowsByDedupeKey(
		rows.map((row) => {
			const {
				record,
				callerContext,
				callerContextJson,
				schedulerWakeAt,
				...columns
			} = row
			void record
			void callerContext
			void callerContextJson
			void schedulerWakeAt
			return { ...columns }
		}),
	)
})

const collectJobsWorkerTables = Effect.fn(
	'account/export.collectJobsWorkerTables',
)(function* (input: {
	env: AccountExportEnv
	mcpUserId: OwnerId
	warnings: Array<string>
}): Effect.fn.Return<Array<[string, AccountExportD1Table]>, unknown> {
	const tables: Array<[string, AccountExportD1Table]> = []
	for (const table of jobsWorkerExportTables) {
		const section: AccountExportD1Table = {
			table,
			rows: [],
			redactedColumns: [],
			warnings: [],
		}
		yield* Effect.gen(function* () {
			section.rows = yield* listJobsWorkerTableRows(input.env, input.mcpUserId)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					const error = Cause.squash(cause)

					const warning = `Jobs export failed for ${table}: ${getErrorMessage(error)}`
					section.warnings.push(warning)
					input.warnings.push(warning)
				}),
			),
		)
		tables.push([table, section])
	}
	return tables
})

const collectD1Tables = Effect.fn('account/export.collectD1Tables')(
	function* (input: {
		env: AccountExportEnv
		dbUserId: number
		mcpUserId: OwnerId
		personUserId: PersonId
		warnings: Array<string>
	}) {
		const conditionsByTable = buildD1TableConditions({
			mcpUserId: input.mcpUserId,
			personUserId: input.personUserId,
			dbUserId: input.dbUserId,
		})
		const tables: Array<[string, AccountExportD1Table]> = []
		for (const [table, conditions] of conditionsByTable) {
			tables.push([
				table,
				yield* collectD1TableRows({
					env: input.env,
					table,
					conditions,
					mcpUserId: input.mcpUserId,
					personUserId: input.personUserId,
					warnings: input.warnings,
				}),
			])
		}
		tables.push(...(yield* collectJobsWorkerTables(input)))
		return Object.fromEntries(
			tables.sort(([left], [right]) => left.localeCompare(right)),
		)
	},
)

const collectD1TableCounts = Effect.fn('account/export.collectD1TableCounts')(
	function* (input: {
		env: AccountExportEnv
		dbUserId: number
		mcpUserId: OwnerId
		personUserId: PersonId
		warnings: Array<string>
	}) {
		const conditionsByTable = buildD1TableConditions({
			mcpUserId: input.mcpUserId,
			personUserId: input.personUserId,
			dbUserId: input.dbUserId,
		})
		const sections: Array<[string, AccountExportManifestSection]> = []
		for (const [table, conditions] of conditionsByTable) {
			const where = conditions
				.map((condition) => `(${condition.condition})`)
				.join(' OR ')
			yield* Effect.gen(function* () {
				const row = yield* d1('account/export.collectD1TableCounts.first', () =>
					input.env.APP_DB.prepare(
						`SELECT COUNT(*) AS count FROM ${table} WHERE (${where})`,
					)
						.bind(...conditions.flatMap((condition) => condition.params))
						.first<{ count: number }>(),
				).pipe(Effect.mapError(outboundCause))
				const count = Number(row?.count ?? 0)
				const redactedColumns = [
					...(accountExportRedactedColumnsByTable[table] ?? []),
				].sort()
				sections.push([
					`d1.${table}`,
					{
						count,
						warnings: [],
						discovery: d1TableDiscovery(table),
						...(count > 0 && redactedColumns.length > 0
							? { redactedColumns }
							: {}),
					},
				])
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						const error = Cause.squash(cause)

						const warning = `D1 export failed for ${table}: ${getErrorMessage(error)}`
						input.warnings.push(warning)
						sections.push([
							`d1.${table}`,
							{
								count: 0,
								warnings: [warning],
								discovery: d1TableDiscovery(table),
							},
						])
					}),
				),
			)
		}
		for (const table of jobsWorkerExportTables) {
			yield* Effect.gen(function* () {
				const rows = yield* listJobsWorkerTableRows(input.env, input.mcpUserId)
				sections.push([
					`d1.${table}`,
					{
						count: rows.length,
						warnings: [],
						discovery: d1TableDiscovery(table),
					},
				])
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						const error = Cause.squash(cause)

						const warning = `Jobs export failed for ${table}: ${getErrorMessage(error)}`
						input.warnings.push(warning)
						sections.push([
							`d1.${table}`,
							{
								count: 0,
								warnings: [warning],
								discovery: d1TableDiscovery(table),
							},
						])
					}),
				),
			)
		}
		return Object.fromEntries(
			sections.sort(([left], [right]) => left.localeCompare(right)),
		)
	},
)

function parseRowidCursor(startAfter: string | undefined) {
	if (!startAfter) return 0
	const parsed = Number.parseInt(startAfter, 10)
	return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

const readD1TableSectionPage = Effect.fn(
	'account/export.readD1TableSectionPage',
)(function* (input: {
	env: AccountExportEnv
	dbUserId: number
	mcpUserId: OwnerId
	personUserId: PersonId
	table: string
	pageSize: number | undefined
	startAfter: string | undefined
	warnings: Array<string>
}) {
	const pageSize = normalizePageSize(input.pageSize)
	if (
		jobsWorkerExportTables.includes(
			input.table as (typeof jobsWorkerExportTables)[number],
		)
	) {
		{
			const outcome3 = yield* Effect.gen(function* () {
				const rows = yield* listJobsWorkerTableRows(input.env, input.mcpUserId)
				const afterIndex = parseRowidCursor(input.startAfter)
				const items = rows.slice(afterIndex, afterIndex + pageSize)
				const truncated = afterIndex + pageSize < rows.length
				return {
					kind: 'return' as const,
					value: {
						items,
						truncated,
						nextStartAfter: truncated ? String(afterIndex + pageSize) : null,
						pageSize,
					},
				}
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						const error = Cause.squash(cause)

						input.warnings.push(
							`Jobs export failed for ${input.table}: ${getErrorMessage(error)}`,
						)
						return {
							kind: 'return' as const,
							value: {
								items: [] as Array<Record<string, unknown>>,
								truncated: false,
								nextStartAfter: null,
								pageSize,
							},
						}
					}),
				),
			)
			if (outcome3?.kind === 'return') return outcome3.value
		}
	}
	const conditions = buildD1TableConditions({
		mcpUserId: input.mcpUserId,
		personUserId: input.personUserId,
		dbUserId: input.dbUserId,
	}).get(input.table)
	if (!conditions) return null
	return yield* Effect.gen(function* () {
		const page = yield* selectD1TablePage({
			env: input.env,
			table: input.table,
			conditions,
			mcpUserId: input.mcpUserId,
			personUserId: input.personUserId,
			afterRowid: parseRowidCursor(input.startAfter),
			limit: pageSize,
		})
		return {
			items: page.rows.map((entry) => entry.row),
			truncated: page.truncated,
			nextStartAfter: page.truncated ? String(page.lastRowid) : null,
			pageSize,
		}
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				input.warnings.push(
					`D1 export failed for ${input.table}: ${getErrorMessage(error)}`,
				)
				return {
					items: [] as Array<Record<string, unknown>>,
					truncated: false,
					nextStartAfter: null,
					pageSize,
				}
			}),
		),
	)
})

const listOAuthGrants = Effect.fn('account/export.listOAuthGrants')(
	function* (input: {
		env: AccountExportEnv
		userId: OwnerId
		warnings: Array<string>
	}) {
		const helpers = yield* resolveOAuthGrantReader(input.env)
		if (!helpers) {
			input.warnings.push(oauthSurfaceUnavailableWarning)
			return [] as Array<{ id: string; clientId: string }>
		}
		const grants: Array<{ id: string; clientId: string }> = []
		let cursor: string | undefined
		while (true) {
			let page: OAuthGrantPage | undefined
			{
				const outcome5 = yield* Effect.gen(function* () {
					page = yield* legacy(
						'account/export.listOAuthGrants.listUserGrants',
						() => helpers.listUserGrants(input.userId, { cursor }),
					)
				}).pipe(
					Effect.catchCause((cause) =>
						Effect.gen(function* () {
							const error = Cause.squash(cause)

							input.warnings.push(
								`OAuth grant listing failed after ${grants.length} grant(s): ${getErrorMessage(error)}`,
							)
							return { kind: 'return' as const, value: grants }
						}),
					),
				)
				if (outcome5?.kind === 'return') return outcome5.value
			}
			if (!page) return grants
			grants.push(...page.items.map((grant) => ({ ...grant })))
			if (!page.cursor) return grants
			cursor = page.cursor
		}
	},
)

const exportStorageRunners = Effect.fn('account/export.exportStorageRunners')(
	function* (input: {
		env: AccountExportEnv
		userId: OwnerId
		storageIds: ReadonlyArray<string>
		warnings: Array<string>
	}) {
		const storageRunners: AccountExportDurableObjects['storageRunners'] = []
		for (const storageId of input.storageIds) {
			yield* Effect.gen(function* () {
				const runnerExport = yield* durableObject(
					'account/export.exportStorageRunners.exportStorage',
					() =>
						storageRunnerRpc({
							env: input.env,
							userId: input.userId,
							storageId,
						}).exportStorage({ pageSize: maxExportPageSize }),
				).pipe(Effect.mapError(outboundCause))
				storageRunners.push({ storageId, export: runnerExport })
				if (runnerExport.truncated) {
					input.warnings.push(
						`Storage runner ${storageId} was truncated in the full export; use accountExportSection with section "storage_runner" and storage_id "${storageId}" to retrieve additional pages.`,
					)
				}
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						const error = Cause.squash(cause)

						input.warnings.push(
							`Storage runner export failed for ${storageId}: ${getErrorMessage(error)}`,
						)
					}),
				),
			)
		}
		return storageRunners
	},
)

const exportUserRunRecords = Effect.fn('account/export.exportUserRunRecords')(
	function* (input: {
		env: AccountExportEnv
		userId: OwnerId
		warnings: Array<string>
	}) {
		return yield* Effect.gen(function* () {
			const runRecords = yield* legacy(
				'account/export.exportUserRunRecords.exportRunRecords',
				() =>
					exportRunRecords({
						env: input.env,
						userId: input.userId,
						pageSize: maxExportPageSize,
					}),
			)
			if (runRecords.truncated) {
				input.warnings.push(
					`Run records were truncated in the full export; use accountExportSection with section "run_records" to retrieve additional pages.`,
				)
			}
			return runRecords
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					const error = Cause.squash(cause)

					input.warnings.push(
						`Run records export failed: ${getErrorMessage(error)}`,
					)
					return null
				}),
			),
		)
	},
)

const exportUserMeterCounters = Effect.fn(
	'account/export.exportUserMeterCounters',
)(function* (input: {
	env: AccountExportEnv
	userId: OwnerId
	warnings: Array<string>
}): Effect.fn.Return<UserMeterExportResult | null, unknown> {
	return yield* Effect.gen(function* () {
		if (!userMeterNamespace(input.env)) {
			input.warnings.push(
				'USER_METER binding was unavailable; user meter counters were not exported.',
			)
			return null
		}
		const page = yield* durableObject(
			'account/export.exportUserMeterCounters.exportCounters',
			() =>
				userMeterRpc({
					env: input.env,
					userId: input.userId,
				}).exportCounters({
					pageSize: maxExportPageSize,
				}),
		).pipe(Effect.mapError(outboundCause))
		if (page.truncated) {
			input.warnings.push(
				`User meter counters were truncated in the full export; use accountExportSection with section "user_meter" to retrieve additional pages.`,
			)
		}
		return page
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				input.warnings.push(
					`User meter export failed: ${getErrorMessage(error)}`,
				)
				return null
			}),
		),
	)
})

const exportMailboxRows = Effect.fn('account/export.exportMailboxRows')(
	function* (input: {
		env: AccountExportEnv
		userId: OwnerId
		warnings: Array<string>
	}): Effect.fn.Return<MailboxExportResult | null, unknown> {
		return yield* Effect.gen(function* () {
			const page = yield* legacy(
				'account/export.exportMailboxRows.exportInternalUserMailbox',
				() =>
					exportInternalUserMailbox({
						env: input.env,
						ownerId: input.userId,
						pageSize: maxExportPageSize,
					}),
			)
			if (page.truncated) {
				input.warnings.push(
					`Mailbox rows were truncated in the full export; use accountExportSection with section "mailbox" to retrieve additional pages.`,
				)
			}
			return page
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					const error = Cause.squash(cause)

					input.warnings.push(
						`Mailbox export failed: ${getErrorMessage(error)}`,
					)
					return null
				}),
			),
		)
	},
)

const exportRepoSessionIndexRows = Effect.fn(
	'account/export.exportRepoSessionIndexRows',
)(function* (input: {
	env: AccountExportEnv
	userId: OwnerId
	warnings: Array<string>
}): Effect.fn.Return<RepoSessionIndexExportResult | null, unknown> {
	return yield* Effect.gen(function* () {
		if (!repoSessionIndexNamespace(input.env)) {
			input.warnings.push(
				'REPO_SESSION_INDEX binding was unavailable; repo session catalog rows were omitted from the export.',
			)
			return null
		}
		const page = yield* durableObject(
			'account/export.exportRepoSessionIndexRows.exportSessions',
			() =>
				repoSessionIndexRpc({
					env: input.env,
					userId: input.userId,
				}).exportSessions({
					ownerId: input.userId,
					pageSize: maxExportPageSize,
				}),
		).pipe(Effect.mapError(outboundCause))
		if (page.truncated) {
			input.warnings.push(
				`Repo session index rows were truncated in the full export; use accountExportSection with section "repo_session_index" to retrieve additional pages.`,
			)
		}
		return page
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				input.warnings.push(
					`Repo session index export failed: ${getErrorMessage(error)}`,
				)
				return null
			}),
		),
	)
})

const exportDurableObjects = Effect.fn('account/export.exportDurableObjects')(
	function* (input: {
		env: AccountExportEnv
		userId: OwnerId
		inventory: UserExportInventory
		warnings: Array<string>
	}): Effect.fn.Return<AccountExportDurableObjects, unknown> {
		const [storageRunners, runRecords, userMeter, mailbox, repoSessionIndex] =
			yield* Effect.all(
				[
					exportStorageRunners({
						env: input.env,
						userId: input.userId,
						storageIds: input.inventory.storageIds,
						warnings: input.warnings,
					}),
					exportUserRunRecords({
						env: input.env,
						userId: input.userId,
						warnings: input.warnings,
					}),
					exportUserMeterCounters({
						env: input.env,
						userId: input.userId,
						warnings: input.warnings,
					}),
					exportMailboxRows({
						env: input.env,
						userId: input.userId,
						warnings: input.warnings,
					}),
					exportRepoSessionIndexRows({
						env: input.env,
						userId: input.userId,
						warnings: input.warnings,
					}),
				],
				{ concurrency: 'unbounded' },
			)
		let jobManager: unknown | null = null
		yield* Effect.gen(function* () {
			jobManager = yield* legacy(
				'account/export.exportDurableObjects.exportJobManagerForUser',
				() =>
					exportJobManagerForUser({
						env: input.env,
						userId: input.userId,
					}),
			)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					const error = Cause.squash(cause)

					input.warnings.push(
						`Job manager export failed: ${getErrorMessage(error)}`,
					)
				}),
			),
		)
		let fileStore: AccountExportDurableObjects['fileStore'] = null
		yield* Effect.gen(function* () {
			if (input.env.FILE_STORE)
				fileStore = yield* durableObject(
					'account/export.exportDurableObjects.exportMetadata',
					() =>
						fileStoreRpc(input.env, input.userId).exportMetadata(input.userId),
				).pipe(Effect.mapError(outboundCause))
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					const error = Cause.squash(cause)

					input.warnings.push(
						`File store export failed: ${getErrorMessage(error)}`,
					)
				}),
			),
		)
		return {
			fileStore,
			jobManager,
			runRecords,
			userMeter,
			mailbox,
			repoSessionIndex,
			storageRunners,
		}
	},
)

function buildManifest(input: {
	generatedAt: string
	dbUserId: number
	mcpUserId: OwnerId
	d1?: Record<string, AccountExportD1Table>
	d1Sections?: Record<string, AccountExportManifestSection>
	durableObjects?: AccountExportDurableObjects | null
	oauthGrants?: ReadonlyArray<{ id: string; clientId: string }>
	oauthGrantCount?: number
	inventory?: UserExportInventory
	inventoryCounts?: ManifestInventoryCounts
	warnings: Array<string>
}) {
	const sections: Record<string, AccountExportManifestSection> = {
		...input.d1Sections,
	}
	for (const [table, exportTable] of Object.entries(input.d1 ?? {})) {
		sections[`d1.${table}`] = {
			count: exportTable.rows.length,
			warnings: exportTable.warnings,
			discovery: d1TableDiscovery(table),
			...(exportTable.redactedColumns.length > 0
				? { redactedColumns: exportTable.redactedColumns }
				: {}),
		}
	}
	sections.storage_runners = {
		count:
			input.inventoryCounts?.storageRunners ??
			input.inventory?.storageIds.length ??
			0,
		warnings: input.warnings.filter((warning) =>
			warning.startsWith('Storage runner '),
		),
		discovery: nonD1ManifestSectionDiscovery.storage_runners,
	}
	sections.job_manager = {
		count: 1,
		warnings: input.warnings.filter((warning) =>
			warning.startsWith('Job manager '),
		),
		discovery: nonD1ManifestSectionDiscovery.job_manager,
	}
	sections.run_records = {
		// Full exports count every RunLog table returned by exportRuns (runs,
		// ledger, and dedicated unpruned state). Manifest-only inventory falls
		// back to summarize (run rows only).
		count:
			input.durableObjects?.runRecords == null
				? (input.inventoryCounts?.runRecords ?? 0)
				: countRunRecordsExportEntries(input.durableObjects.runRecords),
		warnings: input.warnings.filter((warning) =>
			warning.startsWith('Run records '),
		),
		discovery: nonD1ManifestSectionDiscovery.run_records,
	}
	sections.user_meter = {
		count:
			input.durableObjects?.userMeter == null
				? (input.inventoryCounts?.userMeterCounters ?? 0)
				: countUserMeterExportEntries(input.durableObjects.userMeter),
		warnings: input.warnings.filter(
			(warning) =>
				warning.startsWith('User meter ') || warning.startsWith('USER_METER '),
		),
		discovery: nonD1ManifestSectionDiscovery.user_meter,
	}
	sections.mailbox = {
		count:
			input.durableObjects?.mailbox == null
				? (input.inventoryCounts?.mailboxRows ?? 0)
				: input.durableObjects.mailbox.rows.length,
		warnings: input.warnings.filter(
			(warning) =>
				warning.startsWith('Mailbox ') || warning.startsWith('MAILBOX '),
		),
		discovery: nonD1ManifestSectionDiscovery.mailbox,
	}
	sections.file_store = {
		count:
			input.durableObjects?.fileStore?.files.length ??
			input.inventoryCounts?.fileRows ??
			0,
		warnings: input.warnings.filter((warning) =>
			warning.startsWith('File store'),
		),
		discovery: nonD1ManifestSectionDiscovery.file_store,
	}
	sections.repo_session_index = {
		count:
			input.durableObjects?.repoSessionIndex == null
				? (input.inventoryCounts?.repoSessionIndexRows ?? 0)
				: input.durableObjects.repoSessionIndex.rows.length,
		warnings: input.warnings.filter(
			(warning) =>
				warning.startsWith('Repo session index ') ||
				warning.startsWith('REPO_SESSION_INDEX '),
		),
		discovery: nonD1ManifestSectionDiscovery.repo_session_index,
	}
	sections.oauth_grants = {
		count: input.oauthGrantCount ?? input.oauthGrants?.length ?? 0,
		warnings: input.warnings.filter((warning) =>
			warning.startsWith('OAuth grant '),
		),
		discovery: nonD1ManifestSectionDiscovery.oauth_grants,
	}
	sections.artifact_repos = {
		count:
			input.inventoryCounts?.artifactRepos ??
			input.inventory?.artifactRepos.length ??
			0,
		warnings: [],
		discovery: nonD1ManifestSectionDiscovery.artifact_repos,
	}
	sections.kv_keys = {
		count:
			input.inventoryCounts?.kvKeys ??
			input.inventory?.bundleKvKeys.length ??
			0,
		warnings: input.warnings.filter((warning) => warning.startsWith('KV ')),
		discovery: nonD1ManifestSectionDiscovery.kv_keys,
	}
	sections.r2_object = {
		count:
			input.inventoryCounts?.r2Objects ?? input.inventory?.r2ObjectCount ?? 0,
		warnings: input.warnings.filter((warning) => warning.includes('R2 object')),
		discovery: nonD1ManifestSectionDiscovery.r2_object,
	}
	return {
		schemaVersion: accountExportSchemaVersion,
		generatedAt: input.generatedAt,
		user: {
			dbUserId: input.dbUserId,
			userId: input.mcpUserId,
		},
		security: {
			secretValuesExported: false as const,
			note: 'Secret values, encrypted secret payloads, password hashes, token hashes, and credential-equivalent hashes are never exported. Secret entries contain metadata only.',
		},
		sections,
		warnings: input.warnings,
		chunking: {
			sections: [...accountExportSectionNames],
			defaultPageSize: defaultExportPageSize,
			maxPageSize: maxExportPageSize,
		},
		artifacts: {
			canonicalPackageSource:
				'Package/job source code is stored in Cloudflare Artifacts repos referenced by entity_sources.repo_id. This export lists repo pointers and published commits; fetch or clone those repos separately with Artifacts access rather than relying on D1 projections.',
		},
		derivedData: {
			vectorize:
				'Vectorize entries for memories, jobs, and packages are derived from exported D1 rows and are intentionally excluded; rebuild them by reindexing after import.',
			r2: 'R2 raw MIME, attachment, avatar, and icon bytes are exported through the r2_object section in bounded 256 KiB base64 chunks. Missing objects are returned explicitly instead of being silently omitted.',
		},
		excludedOperationalData: {
			email_outbound_provider_index:
				'Operational global provider→owner reverse lookup for outbound delivery webhooks. It is omitted from the D1 export payload; Mailbox messages retain provider ids, but this export does not claim or perform a fleet-wide rebuild.',
			email_outbound_failure_tracking:
				'Operational per-provider-event consecutive-failure tracking ledger for outbound pause recovery. It is omitted from the D1 export payload; orgs.email_outbound_consecutive_failures remains on the exported org row.',
			email_deliverability_effects:
				'Operational per-provider-event ledger that applies recipient cooldowns and bounce holds once across queue retries. It is omitted from the D1 export payload; the cooldown and hold rows it guards are owned by recipients, not the account.',
			email_mailbox_delivery_cursors:
				'Operational per-message cursor that keeps an older outbound failure event from re-arming cooldowns and bounce holds after a newer delivered event. It is omitted from the D1 export payload; Mailbox messages keep their own latest delivery status.',
			transactional_email_delivery_index:
				'Operational Cloudflare message-id → user reverse lookup for signup/verify and additional-destination verification delivery webhooks. It is omitted from the D1 export payload; users.email_verification_delivery_* columns remain on the exported user row.',
		},
		excludedDurableObjects: getAccountExportExcludedDurableObjects(),
		excludedD1Surfaces: getAccountExportExcludedD1Surfaces(),
	} satisfies AccountExportManifest
}

export function getAccountExportD1UserColumnCoverage() {
	return getAccountD1UserColumnCoverage()
}

export const resolveAccountExportDbUserId = Effect.fn(
	'account/export.resolveAccountExportDbUserId',
)(function* (input: {
	env: AccountExportEnv
	personUserId: PersonId
	email?: string | null
}) {
	const email = input.email?.trim().toLowerCase()
	if (!email) {
		return yield* Effect.fail(
			new Error('Account export requires an authenticated user email.'),
		)
	}
	const row = yield* d1(
		'account/export.resolveAccountExportDbUserId.first',
		() =>
			input.env.APP_DB.prepare(
				`SELECT id, email, stable_user_id FROM users WHERE email = ?${andLiveDeletedAtSql()}`,
			)
				.bind(email)
				.first<{ id: number; email: string; stable_user_id: string }>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) {
		return yield* Effect.fail(new Error('Authenticated account was not found.'))
	}
	if (personIdFromStored(row.stable_user_id) !== input.personUserId) {
		return yield* Effect.fail(
			new Error('Authenticated user identity did not match the account email.'),
		)
	}
	return row.id
})

export const createAccountExportManifest = Effect.fn(
	'account/export.createAccountExportManifest',
)(function* (input: {
	env: AccountExportEnv
	dbUserId: number
	/**
	 * Personal org / storage owner. Prefer this over {@link mcpUserId}.
	 */
	ownerUserId?: OwnerId
	/**
	 * Person id for OAuth grants. Defaults to the same bytes as the owner id
	 * (legacy equal-id personal orgs).
	 * Remove when: no org still has the legacy equal-id shape (`orgs.id` equals the person's stable user id, #3053).
	 */
	personUserId?: PersonId
	/**
	 * Backward-compatible single id: used as owner when `ownerUserId` is
	 * omitted, and as person when `personUserId` is omitted.
	 * Remove when: no org still has the legacy equal-id shape (`orgs.id` equals the person's stable user id, #3053).
	 */
	mcpUserId?: OwnerId
	generatedAt?: string
}): Effect.fn.Return<AccountExportManifest, unknown> {
	const { ownerUserId, personUserId } = resolveAccountExportUserIds(input)
	const personKeyedOwnerId = personalOrgId(personUserId)
	const warnings: Array<string> = []
	const generatedAt =
		input.generatedAt ?? new Date(yield* Clock.currentTimeMillis).toISOString()
	const [d1Sections, inventoryCounts, oauthGrantCount] = yield* Effect.all(
		[
			collectD1TableCounts({
				env: input.env,
				dbUserId: input.dbUserId,
				mcpUserId: ownerUserId,
				personUserId,
				warnings,
			}),
			collectManifestInventoryCounts({
				env: input.env,
				userId: ownerUserId,
				dbUserId: input.dbUserId,
				warnings,
			}),
			countOAuthGrants({
				env: input.env,
				userId: personKeyedOwnerId,
				warnings,
			}),
		],
		{ concurrency: 'unbounded' },
	)
	return buildManifest({
		generatedAt,
		dbUserId: input.dbUserId,
		mcpUserId: ownerUserId,
		d1Sections,
		inventoryCounts,
		oauthGrantCount,
		warnings,
	})
})

export const createAccountExport = Effect.fn(
	'account/export.createAccountExport',
)(function* (input: {
	env: AccountExportEnv
	dbUserId: number
	ownerUserId?: OwnerId
	personUserId?: PersonId
	mcpUserId?: OwnerId
	generatedAt?: string
}): Effect.fn.Return<AccountExportFile, unknown> {
	const { ownerUserId, personUserId } = resolveAccountExportUserIds(input)
	const personKeyedOwnerId = personalOrgId(personUserId)
	const warnings: Array<string> = []
	const generatedAt =
		input.generatedAt ?? new Date(yield* Clock.currentTimeMillis).toISOString()
	const [d1, inventory, oauthGrants] = yield* Effect.all(
		[
			collectD1Tables({
				env: input.env,
				dbUserId: input.dbUserId,
				mcpUserId: ownerUserId,
				personUserId,
				warnings,
			}),
			collectInventory({
				env: input.env,
				userId: ownerUserId,
				dbUserId: input.dbUserId,
				warnings,
			}),
			listOAuthGrants({
				env: input.env,
				userId: personKeyedOwnerId,
				warnings,
			}),
		],
		{ concurrency: 'unbounded' },
	)
	const durableObjects = yield* exportDurableObjects({
		env: input.env,
		userId: ownerUserId,
		inventory,
		warnings,
	})
	return {
		manifest: buildManifest({
			generatedAt,
			dbUserId: input.dbUserId,
			mcpUserId: ownerUserId,
			d1,
			durableObjects,
			oauthGrants,
			inventory,
			warnings,
		}),
		d1,
		durableObjects,
		oauthGrants,
		artifactRepos: inventory.artifactRepos,
		kvKeys: inventory.bundleKvKeys,
	}
})

const readR2ObjectSection = Effect.fn('account/export.readR2ObjectSection')(
	function* (input: {
		env: AccountExportEnv
		dbUserId: number
		mcpUserId: OwnerId
		startAfter: string | undefined
		warnings: Array<string>
	}): Effect.fn.Return<AccountExportSectionResult, unknown> {
		const page = yield* readAccountR2ExportPage({
			env: input.env,
			userId: input.mcpUserId,
			dbUserId: input.dbUserId,
			startAfter: input.startAfter,
			warnings: input.warnings,
		})
		return {
			section: 'r2_object',
			...page,
			pageSize: 1,
			warnings: input.warnings,
		}
	},
)

const storageIdListingCall =
	'accountExportSection with section: "durable_object_summaries" and kind: "storage_runner"'

const exportableD1TablesHint =
	'Exportable tables are the "d1.<table>" keys in accountExportManifest sections; pass the name after "d1." (each entry\'s discovery holds the exact arguments).'

const durableObjectSummariesCursorMessage =
	'start_after is not a durable_object_summaries cursor. Pass next_start_after from the previous durable_object_summaries page unchanged, or omit start_after to start over.'

const parseDurableObjectSummariesCursor = Effect.fn(
	'account/export.parseDurableObjectSummariesCursor',
)(function* (startAfter: string | undefined) {
	if (!startAfter) return {}
	let cursor: unknown
	yield* Effect.gen(function* () {
		cursor = JSON.parse(startAfter)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				void cause

				return yield* Effect.fail(
					new McpCallerError(durableObjectSummariesCursorMessage),
				)
			}),
		),
	)
	if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor)) {
		return yield* Effect.fail(
			new McpCallerError(durableObjectSummariesCursorMessage),
		)
	}
	return cursor as Record<string, unknown>
})

function isExportableD1Table(input: {
	table: string
	dbUserId: number
	mcpUserId: OwnerId
	personUserId: PersonId
}) {
	return (
		jobsWorkerExportTables.includes(
			input.table as (typeof jobsWorkerExportTables)[number],
		) || buildD1TableConditions(input).has(input.table)
	)
}

function formatSectionCall(discovery: AccountExportSectionDiscovery) {
	return [
		`section: "${discovery.section}"`,
		...(discovery.kind ? [`kind: "${discovery.kind}"`] : []),
		...(discovery.table ? [`table: "${discovery.table}"`] : []),
	].join(', ')
}

function unknownD1TableError(input: {
	table: string
	dbUserId: number
	mcpUserId: OwnerId
	personUserId: PersonId
}) {
	const { table } = input
	const sectionDiscovery = Object.hasOwn(nonD1ManifestSectionDiscovery, table)
		? nonD1ManifestSectionDiscovery[
				table as keyof typeof nonD1ManifestSectionDiscovery
			]
		: null
	if (sectionDiscovery) {
		return new McpCallerError(
			`"${table}" is an account export section, not a D1 table. Call accountExportSection with ${formatSectionCall(sectionDiscovery)} instead of section: "d1_table".`,
		)
	}
	const unprefixed = table.startsWith('d1.') ? table.slice('d1.'.length) : null
	if (unprefixed && isExportableD1Table({ ...input, table: unprefixed })) {
		return new McpCallerError(
			`Table "${table}" is a manifest key, not a table name. Call accountExportSection with ${formatSectionCall(d1TableDiscovery(unprefixed))}.`,
		)
	}
	return new McpCallerError(
		`Table "${table}" is not part of account export. ${exportableD1TablesHint}`,
	)
}

export const readAccountExportSection = Effect.fn(
	'account/export.readAccountExportSection',
)(function* (input: {
	env: AccountExportEnv
	dbUserId: number
	ownerUserId?: OwnerId
	personUserId?: PersonId
	mcpUserId?: OwnerId
	section: AccountExportSectionName
	table?: string
	storageId?: string
	kind?: 'storage_runner' | 'job_manager'
	pageSize?: number
	startAfter?: string
}): Effect.fn.Return<AccountExportSectionResult, unknown> {
	const { ownerUserId, personUserId } = resolveAccountExportUserIds(input)
	const personKeyedOwnerId = personalOrgId(personUserId)
	const warnings: Array<string> = []
	if (input.section === 'r2_object') {
		return yield* readR2ObjectSection({
			env: input.env,
			dbUserId: input.dbUserId,
			mcpUserId: ownerUserId,
			startAfter: input.startAfter,
			warnings,
		})
	}
	if (input.section === 'storage_runner') {
		if (!input.storageId) {
			return yield* Effect.fail(
				new McpCallerError(
					`storage_id is required when section is storage_runner. List storage ids with ${storageIdListingCall}.`,
				),
			)
		}
		const storageOwned = yield* isExportDiscoverableStorageId(
			input.env,
			ownerUserId,
			input.storageId,
		)
		if (!storageOwned) {
			return yield* Effect.fail(
				new McpCallerError(
					`Storage runner "${input.storageId}" was not found for account export. List storage ids with ${storageIdListingCall}.`,
				),
			)
		}
		const pageSize = normalizePageSize(input.pageSize)
		const runnerExport = yield* durableObject(
			'account/export.readAccountExportSection.exportStorage',
			() =>
				storageRunnerRpc({
					env: input.env,
					userId: ownerUserId,
					storageId: input.storageId!,
				}).exportStorage({
					pageSize,
					startAfter: input.startAfter,
				}),
		).pipe(Effect.mapError(outboundCause))
		return {
			section: input.section,
			items: runnerExport.entries,
			truncated: runnerExport.truncated,
			nextStartAfter: runnerExport.nextStartAfter,
			pageSize: runnerExport.pageSize,
			warnings,
		}
	}
	if (input.section === 'job_manager') {
		return {
			section: input.section,
			items: [
				yield* legacy(
					'account/export.readAccountExportSection.exportJobManagerForUser',
					() =>
						exportJobManagerForUser({
							env: input.env,
							userId: ownerUserId,
						}),
				),
			],
			truncated: false,
			nextStartAfter: null,
			pageSize: 1,
			warnings,
		}
	}
	if (input.section === 'run_records') {
		const pageSize = normalizePageSize(input.pageSize)
		const page = yield* legacy(
			'account/export.readAccountExportSection.exportRunRecords',
			() =>
				exportRunRecords({
					env: input.env,
					userId: ownerUserId,
					pageSize,
					startAfter: input.startAfter,
				}),
		)
		return {
			section: input.section,
			// One cursor pages runs, then ledger rows, then dedicated unpruned
			// RunLog state (workflow projections, job-run observability, package
			// run successes, activation milestones). Raw run-id cursors remain
			// valid; later phases use prefixed cursors from exportRuns.
			items: formatRunRecordsExportSectionItems(page),
			truncated: page.truncated,
			nextStartAfter: page.nextStartAfter,
			pageSize,
			warnings,
		}
	}
	if (input.section === 'user_meter') {
		if (!userMeterNamespace(input.env)) {
			return yield* Effect.fail(
				new Error('USER_METER binding was unavailable.'),
			)
		}
		const pageSize = normalizePageSize(input.pageSize)
		const page = yield* durableObject(
			'account/export.readAccountExportSection.exportCounters',
			() =>
				userMeterRpc({
					env: input.env,
					userId: ownerUserId,
				}).exportCounters({
					pageSize,
					startAfter: input.startAfter ?? null,
				}),
		).pipe(Effect.mapError(outboundCause))
		return {
			section: input.section,
			items: page.counters,
			storageBytesState: page.storageBytesState,
			deletionState: page.deletionState,
			inboundConnectionLastUsed: page.inboundConnectionLastUsed,
			truncated: page.truncated,
			nextStartAfter: page.nextStartAfter,
			pageSize,
			warnings,
		}
	}
	if (input.section === 'mailbox') {
		const pageSize = normalizePageSize(input.pageSize)
		const page = yield* legacy(
			'account/export.readAccountExportSection.exportInternalUserMailbox',
			() =>
				exportInternalUserMailbox({
					env: input.env,
					ownerId: ownerUserId,
					pageSize,
					startAfter: input.startAfter ?? null,
				}),
		)
		return {
			section: input.section,
			items: page.rows,
			truncated: page.truncated,
			nextStartAfter: page.nextStartAfter,
			pageSize,
			warnings,
		}
	}
	if (input.section === 'file_store') {
		const pageSize = normalizePageSize(input.pageSize)
		const metadata = input.env.FILE_STORE
			? yield* durableObject(
					'account/export.readAccountExportSection.exportMetadata',
					() =>
						fileStoreRpc(input.env, ownerUserId).exportMetadata(ownerUserId),
				).pipe(Effect.mapError(outboundCause))
			: null
		const files = (metadata?.files ?? []).map((file) => {
			const collaboration =
				metadata && 'collaboration' in metadata
					? metadata.collaboration?.find((room) => room?.fileId === file.id)
					: undefined
			const publicLink =
				metadata && 'publicLinks' in metadata
					? metadata.publicLinks?.find(
							([key]) => key === `public:${file.id}`,
						)?.[1]
					: undefined
			return {
				...file,
				...(collaboration ? { collaborationState: collaboration } : {}),
				...(publicLink ? { publicLinkHash: publicLink } : {}),
			}
		})
		const after = input.startAfter
		const remaining = files
			.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
			.filter((file) => !after || file.id > after)
		const items = remaining.slice(0, pageSize)
		const truncated = remaining.length > items.length
		return {
			section: input.section,
			items,
			truncated,
			nextStartAfter: truncated ? items.at(-1)!.id : null,
			pageSize,
			warnings,
		}
	}
	if (input.section === 'repo_session_index') {
		if (!repoSessionIndexNamespace(input.env)) {
			return yield* Effect.fail(
				new Error('REPO_SESSION_INDEX binding was unavailable.'),
			)
		}
		const pageSize = normalizePageSize(input.pageSize)
		const page = yield* durableObject(
			'account/export.readAccountExportSection.exportSessions',
			() =>
				repoSessionIndexRpc({
					env: input.env,
					userId: ownerUserId,
				}).exportSessions({
					ownerId: ownerUserId,
					pageSize,
					startAfter: input.startAfter ?? null,
				}),
		).pipe(Effect.mapError(outboundCause))
		return {
			section: input.section,
			items: page.rows,
			truncated: page.truncated,
			nextStartAfter: page.nextStartAfter,
			pageSize,
			warnings,
		}
	}
	let items: Array<unknown>
	switch (input.section) {
		case 'd1_table': {
			if (!input.table) {
				return yield* Effect.fail(
					new McpCallerError(
						`table is required when section is d1_table. ${exportableD1TablesHint}`,
					),
				)
			}
			const page = yield* readD1TableSectionPage({
				env: input.env,
				dbUserId: input.dbUserId,
				mcpUserId: ownerUserId,
				personUserId,
				table: input.table,
				pageSize: input.pageSize,
				startAfter: input.startAfter,
				warnings,
			})
			if (!page) {
				return yield* Effect.fail(
					unknownD1TableError({
						table: input.table,
						dbUserId: input.dbUserId,
						mcpUserId: ownerUserId,
						personUserId,
					}),
				)
			}
			return {
				section: input.section,
				...page,
				warnings,
			}
		}
		case 'oauth_grants': {
			const oauthGrants = yield* listOAuthGrants({
				env: input.env,
				userId: personKeyedOwnerId,
				warnings,
			})
			items = [...oauthGrants]
			break
		}
		case 'artifact_repos': {
			const inventory = yield* collectInventory({
				env: input.env,
				userId: ownerUserId,
				dbUserId: input.dbUserId,
				warnings,
			})
			items = inventory.artifactRepos
			break
		}
		case 'kv_keys': {
			const inventory = yield* collectInventory({
				env: input.env,
				userId: ownerUserId,
				dbUserId: input.dbUserId,
				warnings,
			})
			items = inventory.bundleKvKeys
			break
		}
		case 'durable_object_summaries': {
			if (!input.kind) {
				return yield* Effect.fail(
					new McpCallerError(
						'kind is required when section is durable_object_summaries. Pass kind: "storage_runner" to list storage ids or kind: "job_manager".',
					),
				)
			}
			const pageSize = normalizePageSize(input.pageSize)
			const cursor = yield* parseDurableObjectSummariesCursor(input.startAfter)
			if (input.kind === 'job_manager') {
				return {
					section: input.section,
					items: cursor['done']
						? []
						: [{ kind: 'job_manager', userId: ownerUserId }],
					truncated: false,
					nextStartAfter: null,
					pageSize: 1,
					warnings,
				}
			}
			// Discovery pages use D1 keyset SQL for registered storage ids, then
			// include RunLog-only ids with one Durable Object RPC per request.
			const stage = String(cursor['stage'] ?? 'base')
			if (stage === 'base') {
				const afterId = String(cursor['afterId'] ?? '')
				const { ids: selected, truncated } = yield* listExportBaseStorageIdPage(
					input.env,
					ownerUserId,
					afterId,
					pageSize,
				)
				return {
					section: input.section,
					items: selected.map((id) => ({
						kind: input.kind,
						storageId: id,
					})),
					truncated: true,
					nextStartAfter: JSON.stringify(
						truncated
							? { stage: 'base', afterId: selected.at(-1)! }
							: { stage: 'runlog', afterId: '' },
					),
					pageSize,
					warnings,
				}
			}
			if (stage === 'runlog') {
				const afterId = String(cursor['afterId'] ?? '')
				const [d1Ids, runRecordStorageIds] = yield* Effect.all(
					[
						listExportD1DiscoverableStorageIds(input.env, ownerUserId),
						legacy(
							'account/export.readAccountExportSection.listRunRecordStorageIds',
							() =>
								listRunRecordStorageIds({
									env: input.env,
									userId: ownerUserId,
								}),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const exclusive = runRecordStorageIds
					.filter((storageId) => !d1Ids.has(storageId))
					.sort((left, right) => left.localeCompare(right))
				const pageRows = exclusive.filter((storageId) => storageId > afterId)
				const truncated = pageRows.length > pageSize
				const selected = truncated ? pageRows.slice(0, pageSize) : pageRows
				return {
					section: input.section,
					items: selected.map((storageId) => ({
						kind: input.kind,
						storageId,
					})),
					truncated,
					nextStartAfter: truncated
						? JSON.stringify({
								stage: 'runlog',
								afterId: selected.at(-1)!,
							})
						: null,
					pageSize,
					warnings,
				}
			}
			return yield* Effect.fail(
				new McpCallerError(durableObjectSummariesCursorMessage),
			)
		}
		default: {
			const exhaustive: never = input.section
			return yield* Effect.fail(
				new Error(`Unhandled account export section: ${exhaustive}`),
			)
		}
	}
	const page = paginateItems({
		items,
		pageSize: input.pageSize,
		startAfter: input.startAfter,
	})
	return {
		section: input.section,
		...page,
		warnings,
	}
})
