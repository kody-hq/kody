// effect-edge: background storage bookkeeping is handed to the Worker waitUntil callback
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import {
	d1,
	durableObject,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { isolateCollection } from '@kody-internal/shared/isolate-state.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { listRepoSessionDueOwnersPage } from '#worker/repo/repo-session-due-owners.ts'
import { repoSessionIndexRpc } from '#worker/repo/repo-session-index-client.ts'
import {
	readRepoSessionStorageBucketCursor,
	writeRepoSessionStorageBucketCursor,
} from './repo-session-storage-bucket-cursor.ts'

/**
 * Authoritative per-user durable storage bucket ownership.
 *
 * Cloudflare cannot enumerate Durable Objects by name, so every consumer that
 * needs "which StorageRunner buckets does this user own?" must read D1. That
 * inventory is state (`user_storage_buckets`), not run history.
 *
 * Helper contract (same spirit as `recordUsage`):
 * - `registerStorageBucket` is synchronous, never throws, and never rejects
 *   into the caller. Missing binding / userId / storageId is a silent no-op.
 * - Failures during the async upsert are logged with
 *   `console.warn('storage-bucket-register-failed', error)`.
 * - Prefer `waitUntil` when an ExecutionContext is available; otherwise the
 *   upsert is fire-and-forget (`void`).
 * - Register only on write-ish StorageRunner access. In-isolate dedupe keeps
 *   hot buckets from becoming per-event shared D1 writes.
 *
 * The inventory rows also carry the latest per-bucket byte estimate
 * (`estimated_bytes`, migration 0118) so storage-byte entitlement checks can
 * read most bucket sizes from D1 instead of fanning `getEstimatedBytes` RPCs
 * across every StorageRunner Durable Object. Estimate writes follow the same
 * never-throw fire-and-forget contract and are UPDATE-only: they can never
 * recreate an inventory row that account, package, or job deletion removed.
 */

import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
export type StorageBucketKind =
	| 'job'
	| 'package'
	| 'execute'
	| 'repo_session'
	| 'unknown'

const repoSessionStorageBucketPrefix = 'repo-session:'

const registerUpsertStatement = `
INSERT INTO user_storage_buckets (
	user_id, storage_id, kind, created_at, last_seen_at
) VALUES (?1, ?2, ?3, ?4, ?4)
ON CONFLICT (user_id, storage_id) DO UPDATE SET
	last_seen_at = excluded.last_seen_at
`.trim()

/**
 * Estimate persistence is UPDATE-only on purpose: it can never recreate an
 * ownership row after account deletion or package/job cleanup removed it, so
 * it is safe to run on any StorageRunner path, including clearStorage.
 */
const estimateUpdateStatement = `
UPDATE user_storage_buckets
SET estimated_bytes = ?3, estimated_bytes_updated_at = ?4
WHERE user_id = ?1 AND storage_id = ?2
`.trim()

/**
 * Minimum spacing between opportunistic post-write estimate refreshes for one
 * bucket in one isolate. Stored estimates are freshness hints for the
 * storage-byte entitlement (the bucket being written is probed live), so a
 * bounded lag is fine and keeps hot write loops from turning into per-call
 * D1 writes and DO estimate RPCs.
 */
export const storageBucketEstimateRefreshMinIntervalMs = 15_000

/** Bound in-isolate dedupe so a long-lived isolate cannot grow without limit. */
const maxRegisteredBucketKeys = 4_096
const registeredBucketKeys = isolateCollection(new Set<string>())
const estimateRefreshAttemptsAtMs = isolateCollection(new Map<string, number>())
const pendingRegistrations = isolateCollection(new Set<Promise<unknown>>(), {
	pending: (tasks) => tasks,
})

function registrationDedupeKey(userId: OwnerId, storageId: string) {
	return `${userId}\u0000${storageId}`
}

function rememberRegistrationKey(key: string) {
	if (registeredBucketKeys.has(key)) return false
	if (registeredBucketKeys.size >= maxRegisteredBucketKeys) {
		registeredBucketKeys.clear()
	}
	registeredBucketKeys.add(key)
	return true
}

function scheduleRegistration(
	work: Effect.Effect<unknown>,
	waitUntil?: (promise: Promise<unknown>) => void,
) {
	const tracked = runEdge(work).finally(() => {
		pendingRegistrations.delete(tracked)
	})
	pendingRegistrations.add(tracked)
	if (waitUntil) {
		waitUntil(tracked)
		return
	}
	void tracked
}

/** Synchronous, never throws, fire-and-forget. No-op without a binding/userId/storageId. */
export function registerStorageBucket(input: {
	env: Env
	userId?: string | null
	storageId?: string | null
	kind?: StorageBucketKind
	waitUntil?: (promise: Promise<unknown>) => void
}): void {
	Result.try({
		try: () => {
			const userId = (input.userId?.trim() || undefined) as OwnerId | undefined
			const storageId = input.storageId?.trim()
			if (!userId || !storageId) return
			const db = input.env.APP_DB
			if (!db) return
			const key = registrationDedupeKey(userId, storageId)
			if (!rememberRegistrationKey(key)) return
			const kind = input.kind ?? 'unknown'
			scheduleRegistration(
				Effect.gen(function* () {
					const seenAt = new Date(yield* Clock.currentTimeMillis).toISOString()
					yield* d1('storage-buckets.registerBucket', () =>
						db
							.prepare(registerUpsertStatement)
							.bind(userId, storageId, kind, seenAt)
							.run(),
					).pipe(Effect.mapError(outboundCause))
				}).pipe(
					Effect.catch((error) =>
						Effect.sync(() => {
							registeredBucketKeys.delete(key)
							console.warn('storage-bucket-register-failed', error)
						}),
					),
				),
				input.waitUntil,
			)
		},
		catch: (error) => console.warn('storage-bucket-register-failed', error),
	})
}

/**
 * Awaited registration for lifecycle-owned buckets. Repo sessions use this on
 * open so a subsequent discard/purge cannot race a still-pending inventory
 * insert and recreate the row after cleanup.
 */
export const registerStorageBucketAndWait = Effect.fn(
	'storage-buckets.registerStorageBucketAndWait',
)(function* (input: {
	env: Env
	userId: OwnerId
	storageId: string
	kind: StorageBucketKind
}) {
	const trimmedUserId = input.userId.trim()
	const userId =
		trimmedUserId === input.userId ? input.userId : (trimmedUserId as OwnerId)
	const storageId = input.storageId.trim()
	if (!userId || !storageId || !input.env.APP_DB) return
	const seenAt = new Date(yield* Clock.currentTimeMillis).toISOString()
	yield* d1('storage-buckets.registerBucketAndWait', () =>
		input.env.APP_DB.prepare(registerUpsertStatement)
			.bind(userId, storageId, input.kind, seenAt)
			.run(),
	)
		.pipe(Effect.mapError(outboundCause))
		.pipe(
			Effect.match({
				onSuccess: () =>
					rememberRegistrationKey(registrationDedupeKey(userId, storageId)),
				onFailure: (error) =>
					console.warn('storage-bucket-register-failed', error),
			}),
		)
})

export function repoSessionStorageBucketId(sessionId: string): string {
	return `${repoSessionStorageBucketPrefix}${sessionId}`
}

export function repoSessionIdFromStorageBucketId(storageId: string): string {
	if (!storageId.startsWith(repoSessionStorageBucketPrefix)) {
		throw new Error(`Invalid repo session storage bucket id: ${storageId}`)
	}
	const sessionId = storageId.slice(repoSessionStorageBucketPrefix.length)
	if (!sessionId) {
		throw new Error('Repo session storage bucket id is missing a session id.')
	}
	return sessionId
}

/**
 * Bounded reconciliation for repo-session inventory rows whose awaited
 * registration on session open failed (registration swallows transient D1
 * errors so metering never blocks the session). Estimate persistence is
 * UPDATE-only and the estimate backfill scans only existing rows, so a
 * missed registration would otherwise stay invisible for the session's
 * lifetime.
 *
 * Index-backed owners are paged from `repo_session_due_owners` with a
 * per-tick owner budget (`limit`) and a persisted
 * `repo_session_storage_bucket_cursor` so a steady-state tick cannot walk
 * the whole fleet of index Durable Objects.
 */
export const registerMissingRepoSessionStorageBuckets = Effect.fn(
	'storage-buckets.registerMissingRepoSessionStorageBuckets',
)(function* (input: {
	db: D1Database
	env?: {
		REPO_SESSION_INDEX?: DurableObjectNamespace
		APP_DB: D1Database
	}
	limit?: number
	now?: Date
}) {
	const limit = input.limit ?? 24
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const seenAt = now.toISOString()
	let inserted = 0
	const env = input.env
	if (!env?.REPO_SESSION_INDEX || inserted >= limit) return inserted
	const ownerBudget = limit
	const afterUserId = yield* readRepoSessionStorageBucketCursor(input.db)
	const owners = yield* listRepoSessionDueOwnersPage({
		db: input.db,
		afterUserId,
		limit: ownerBudget,
	})
	if (owners.length === 0) {
		if (afterUserId !== '') {
			yield* writeRepoSessionStorageBucketCursor({
				db: input.db,
				position: '',
				now,
			})
		}
		return inserted
	}
	let lastCompletedUserId = afterUserId
	for (const owner of owners) {
		const sessions = yield* durableObject(
			'storage-buckets.listRepoSessions',
			() =>
				repoSessionIndexRpc({
					env,
					userId: owner.userId,
				}).listByUser({ ownerId: owner.userId }),
		).pipe(Effect.mapError(outboundCause))
		for (const session of sessions) {
			if (session.status !== 'active') continue
			const result = yield* d1(
				'storage-buckets.registerMissingRepoSessionBucket',
				() =>
					input.db
						.prepare(
							`INSERT INTO user_storage_buckets (
						user_id, storage_id, kind, created_at, last_seen_at
					) VALUES (?, ?, 'repo_session', ?, ?)
					ON CONFLICT (user_id, storage_id) DO NOTHING`,
						)
						.bind(
							session.user_id,
							repoSessionStorageBucketId(session.id),
							seenAt,
							seenAt,
						)
						.run(),
			).pipe(Effect.mapError(outboundCause))
			inserted += result.meta?.changes ?? 0
			if (inserted >= limit) {
				yield* writeRepoSessionStorageBucketCursor({
					db: input.db,
					position: lastCompletedUserId,
					now,
				})
				return inserted
			}
		}
		lastCompletedUserId = owner.userId
	}
	yield* writeRepoSessionStorageBucketCursor({
		db: input.db,
		position: owners.length < ownerBudget ? '' : lastCompletedUserId,
		now,
	})
	return inserted
})

/**
 * Awaited, owner-scoped inventory removal for explicit bucket lifecycle
 * cleanup. Unlike estimate persistence, this intentionally deletes the row.
 */
export const deleteStorageBucketInventory = Effect.fn(
	'storage-buckets.deleteStorageBucketInventory',
)(function* (input: { db: D1Database; userId: OwnerId; storageId: string }) {
	const result = yield* d1('storage-buckets.deleteInventory', () =>
		input.db
			.prepare(
				`DELETE FROM user_storage_buckets
			WHERE user_id = ? AND storage_id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(input.userId, input.storageId)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	return (result.meta?.changes ?? 0) > 0
})

/** True when this owner still has an inventory row for the storage id. */
export const storageBucketInventoryExists = Effect.fn(
	'storage-buckets.storageBucketInventoryExists',
)(function* (input: { db: D1Database; userId: OwnerId; storageId: string }) {
	const row = yield* d1('storage-buckets.inventoryExists', () =>
		input.db
			.prepare(
				`SELECT 1 AS present
			FROM user_storage_buckets
			WHERE user_id = ? AND storage_id = ?${andLiveDeletedAtSql()}
			LIMIT 1`,
			)
			.bind(input.userId, input.storageId)
			.first<{ present: number }>(),
	).pipe(Effect.mapError(outboundCause))
	return row != null
})

function normalizeEstimatedBytes(estimatedBytes: number) {
	if (!Number.isFinite(estimatedBytes)) return null
	return Math.max(0, Math.round(estimatedBytes))
}

/**
 * Awaited UPDATE-only estimate persist. Returns whether an inventory row was
 * updated: false either when the row does not exist (registration owns row
 * creation) or when `estimatedBytes` is not a finite number (nothing is
 * written). Callers that need to distinguish the two must validate the
 * estimate before calling.
 */
export const updateStorageBucketEstimate = Effect.fn(
	'storage-buckets.updateStorageBucketEstimate',
)(function* (input: {
	db: D1Database
	userId: OwnerId
	storageId: string
	estimatedBytes: number
	updatedAt?: Date
}) {
	const estimatedBytes = normalizeEstimatedBytes(input.estimatedBytes)
	if (estimatedBytes === null) return false
	const now = input.updatedAt ?? new Date(yield* Clock.currentTimeMillis)
	const result = yield* d1('storage-buckets.updateEstimate', () =>
		input.db
			.prepare(estimateUpdateStatement)
			.bind(input.userId, input.storageId, estimatedBytes, now.toISOString())
			.run(),
	).pipe(Effect.mapError(outboundCause))
	return (result.meta?.changes ?? 0) > 0
})

/**
 * Oldest-estimate-first page of inventory rows that have never been measured.
 * Used by the cron backfill lane so freshly deployed inventories converge to
 * "every bucket has a stored estimate" without waiting for each bucket's
 * next write.
 */
export const listStorageBucketsMissingEstimates = Effect.fn(
	'storage-buckets.listStorageBucketsMissingEstimates',
)(function* (input: { db: D1Database; limit: number }) {
	const result = yield* d1('storage-buckets.listMissingEstimates', () =>
		input.db
			.prepare(
				`SELECT user_id AS userId, storage_id AS storageId, kind
			FROM user_storage_buckets
			WHERE estimated_bytes IS NULL${andLiveDeletedAtSql()}
			ORDER BY last_seen_at DESC, user_id ASC, storage_id ASC LIMIT ?`,
			)
			.bind(input.limit)
			.all<{
				userId: OwnerId
				storageId: string
				kind: string
			}>(),
	).pipe(Effect.mapError(outboundCause))
	return (result.results ?? []).map((row) => ({
		userId: row.userId,
		storageId: row.storageId,
		kind: normalizeInventoriedStorageBucketKind(row.kind),
	}))
})

/**
 * Persist one bucket's byte estimate onto its existing inventory row.
 * Synchronous, never throws, fire-and-forget, and UPDATE-only (a bucket
 * without an ownership row is simply not recorded; registration owns row
 * creation). Failures are logged with
 * `console.warn('storage-bucket-estimate-record-failed', error)`.
 */
export function recordStorageBucketEstimate(input: {
	env: Env
	userId?: string | null
	storageId?: string | null
	estimatedBytes: number
	waitUntil?: (promise: Promise<unknown>) => void
}): void {
	Result.try({
		try: () => {
			const userId = (input.userId?.trim() || undefined) as OwnerId | undefined
			const storageId = input.storageId?.trim()
			if (!userId || !storageId) return
			const db = input.env.APP_DB
			if (!db) return
			scheduleRegistration(
				updateStorageBucketEstimate({
					db,
					userId,
					storageId,
					estimatedBytes: input.estimatedBytes,
				}).pipe(
					Effect.catch((error) =>
						Effect.sync(() => {
							console.warn('storage-bucket-estimate-record-failed', error)
						}),
					),
				),
				input.waitUntil,
			)
		},
		catch: (error) =>
			console.warn('storage-bucket-estimate-record-failed', error),
	})
}

/**
 * Opportunistically refresh one bucket's stored estimate after a mutating
 * StorageRunner operation. Synchronous, never throws, fire-and-forget, and
 * throttled per (userId, storageId) per isolate so hot write loops do not
 * issue an estimate RPC and D1 write per call. `readEstimatedBytes` is
 * expected to be a bounded read (the storage-runner caller wraps it in the
 * estimate read timeout).
 */
export function maybeRefreshStorageBucketEstimate(input: {
	env: Env
	userId?: string | null
	storageId?: string | null
	readEstimatedBytes: () => Promise<number>
	waitUntil?: (promise: Promise<unknown>) => void
}): void {
	Result.try({
		try: () => {
			const userId = (input.userId?.trim() || undefined) as OwnerId | undefined
			const storageId = input.storageId?.trim()
			if (!userId || !storageId) return
			const db = input.env.APP_DB
			if (!db) return
			const key = registrationDedupeKey(userId, storageId)
			const work = Effect.gen(function* () {
				const now = yield* Clock.currentTimeMillis
				const lastAttemptAt = estimateRefreshAttemptsAtMs.get(key)
				if (
					lastAttemptAt !== undefined &&
					now - lastAttemptAt < storageBucketEstimateRefreshMinIntervalMs
				) {
					return
				}
				if (estimateRefreshAttemptsAtMs.size >= maxRegisteredBucketKeys) {
					estimateRefreshAttemptsAtMs.clear()
				}
				estimateRefreshAttemptsAtMs.set(key, now)
				yield* withDeadline(
					{
						label: 'storage-buckets.readEstimatedBytes',
						timeoutMs: Number.POSITIVE_INFINITY,
					},
					() => input.readEstimatedBytes(),
				).pipe(
					Effect.flatMap((estimatedBytes) =>
						updateStorageBucketEstimate({
							db,
							userId,
							storageId,
							estimatedBytes,
						}),
					),
					Effect.catch((error) =>
						Effect.sync(() => {
							// Allow an immediate retry after a failed refresh attempt.
							if (estimateRefreshAttemptsAtMs.get(key) === now) {
								estimateRefreshAttemptsAtMs.delete(key)
							}
							console.warn('storage-bucket-estimate-refresh-failed', error)
						}),
					),
				)
			})
			scheduleRegistration(work, input.waitUntil)
		},
		catch: (error) =>
			console.warn('storage-bucket-estimate-refresh-failed', error),
	})
}

export const listUserStorageBucketIds = Effect.fn(
	'storage-buckets.listUserStorageBucketIds',
)(function* (input: { env: Env; userId: OwnerId }) {
	const result = yield* d1('storage-buckets.listUserBucketIds', () =>
		input.env.APP_DB.prepare(
			`SELECT storage_id AS storageId
		FROM user_storage_buckets
		WHERE user_id = ? AND kind <> 'repo_session'${andLiveDeletedAtSql()}
		ORDER BY storage_id ASC`,
		)
			.bind(input.userId)
			.all<{ storageId: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return (result.results ?? []).map((row) => row.storageId)
})

/**
 * Bucket inventory with stored byte estimates for the storage-byte
 * entitlement baseline. `estimatedBytes: null` means the bucket has never
 * been measured (or a garbage value was stored) and must be probed live.
 */
export const listUserStorageBucketEstimates = Effect.fn(
	'storage-buckets.listUserStorageBucketEstimates',
)(function* (input: { env: Env; userId: OwnerId }) {
	// Read on every entitlement baseline: retry D1 blips (lock, export,
	// overload) instead of failing the write on the first one.
	const result = yield* d1('storage-buckets.listUserBucketEstimates', () =>
		input.env.APP_DB.prepare(
			`SELECT storage_id AS storageId, kind, estimated_bytes AS estimatedBytes
		FROM user_storage_buckets
		WHERE user_id = ?${andLiveDeletedAtSql()}
		ORDER BY storage_id ASC`,
		)
			.bind(input.userId)
			.all<{
				storageId: string
				kind: string
				estimatedBytes: number | null
			}>(),
	).pipe(Effect.mapError(outboundCause))
	return (result.results ?? []).map((row) => ({
		storageId: row.storageId,
		kind: normalizeInventoriedStorageBucketKind(row.kind),
		estimatedBytes:
			typeof row.estimatedBytes === 'number' && row.estimatedBytes >= 0
				? row.estimatedBytes
				: null,
	}))
})

/** Human labels for inventoried bucket kinds (no raw storage ids). */
export const storageBucketKindLabels: Record<StorageBucketKind, string> = {
	package: 'package storage',
	job: 'job storage',
	execute: 'execute scratch',
	repo_session: 'repo session scratch',
	unknown: 'other storage',
}

/**
 * Sum stored estimates by kind for diagnostics and denial hints. Omits
 * storage ids so user-facing copy never exposes raw bucket keys.
 */
export function summarizeStorageBucketEstimatesByKind(
	buckets: ReadonlyArray<{
		kind: StorageBucketKind
		estimatedBytes: number | null
	}>,
): Array<{
	kind: StorageBucketKind
	label: string
	bytes: number
	count: number
}> {
	const byKind = new Map<StorageBucketKind, { bytes: number; count: number }>()
	for (const bucket of buckets) {
		const entry = byKind.get(bucket.kind) ?? { bytes: 0, count: 0 }
		entry.count += 1
		entry.bytes += bucket.estimatedBytes ?? 0
		byKind.set(bucket.kind, entry)
	}
	const order: ReadonlyArray<StorageBucketKind> = [
		'package',
		'repo_session',
		'job',
		'execute',
		'unknown',
	]
	return order
		.filter((kind) => byKind.has(kind))
		.map((kind) => {
			const entry = byKind.get(kind)!
			return {
				kind,
				label: storageBucketKindLabels[kind],
				bytes: entry.bytes,
				count: entry.count,
			}
		})
}

/** Compact sentence for entitlement denials and usage copy. */
export function formatStorageBucketKindSummary(
	buckets: ReadonlyArray<{
		kind: StorageBucketKind
		estimatedBytes: number | null
	}>,
): string | null {
	const rows = summarizeStorageBucketEstimatesByKind(buckets).filter(
		(row) => row.count > 0,
	)
	if (rows.length === 0) return null
	const parts = rows.map((row) => {
		const size =
			row.bytes <= 0
				? 'size unknown'
				: row.bytes < 1024
					? `${row.bytes} B`
					: row.bytes < 1024 * 1024
						? `${(row.bytes / 1024).toFixed(1)} KiB`
						: `${(row.bytes / (1024 * 1024)).toFixed(1)} MiB`
		return `${row.count} ${row.label} (${size})`
	})
	return `Inventoried buckets: ${parts.join('; ')}.`
}

export const listPlatformStorageBuckets = Effect.fn(
	'storage-buckets.listPlatformStorageBuckets',
)(function* (input: { db: D1Database }) {
	const result = yield* d1('storage-buckets.listPlatformBuckets', () =>
		input.db
			.prepare(
				`SELECT user_id AS userId, storage_id AS storageId
			FROM user_storage_buckets
			WHERE kind <> 'repo_session'${andLiveDeletedAtSql()}
			ORDER BY user_id ASC, storage_id ASC`,
			)
			.all<{ userId: OwnerId; storageId: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return result.results ?? []
})

export function storageBucketKindFromStorageId(
	storageId: string,
): StorageBucketKind {
	if (storageId.startsWith('job:')) return 'job'
	if (storageId.startsWith('exec:')) return 'execute'
	if (storageId.startsWith('package:')) return 'package'
	return 'unknown'
}

/**
 * Map an inventoried `kind` onto the live StorageRunner / RepoSession
 * dispatch union. Unexpected values become StorageRunner (`unknown`) so
 * entitlement and export probes do not throw.
 */
function normalizeInventoriedStorageBucketKind(
	kind: string,
): StorageBucketKind {
	switch (kind) {
		case 'job':
		case 'package':
		case 'execute':
		case 'repo_session':
		case 'unknown':
			return kind
		default:
			return 'unknown'
	}
}
