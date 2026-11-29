// effect-edge: reserved username memo accepts a Promise loader
import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import * as Cause from 'effect/Cause'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	d1,
	kv as kvEffect,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { dnsSafeUsernamePattern } from '@kody-internal/shared/public-urls.ts'
import {
	builtInReservedUsernameList,
	computeEffectiveReservedUsernames,
	isBuiltInReservedUsername,
	isPermanentlyReservedUsername,
	isReservedUsername,
	isUsernameEffectivelyReserved,
	normalizeReservedUsername,
	usernameCollidesWithReservedNames,
} from '#worker/identity/reserved-usernames.ts'

import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { createPromiseLruCacheByBinding } from '#worker/package-registry/published-package-cache.ts'
export const reservedUsernamesKvKey = 'platform-settings:v1:reserved-usernames'
const reservedUsernamesCacheTtlMs = 30_000
export const reservedUsernamesKvReadFailedLogKey =
	'reserved-usernames-kv-read-failed'

export type ReservedUsernamesRecord = {
	added: Array<string>
	removed: Array<string>
	updatedAt: string | null
	updatedBy: string | null
}

export type ReservedUsernameConflict = {
	username: string
	stableUserId: string
}

type ReservedUsernamesEnv = Pick<Env, 'BUNDLE_ARTIFACTS_KV'>

type ReservedUsernamesWriteEnv = Pick<Env, 'BUNDLE_ARTIFACTS_KV'>

const reservedUsernameRecordKey = 'record'
const reservedUsernameRecords =
	createPromiseLruCacheByBinding<ReservedUsernamesRecord>({
		ttlMs: reservedUsernamesCacheTtlMs,
		limit: 1,
	})

function uniqueSorted(names: Iterable<string>) {
	return [...new Set(names)].sort((left, right) => left.localeCompare(right))
}

function parseNameList(value: unknown) {
	if (!Array.isArray(value)) return []
	const names: Array<string> = []
	for (const entry of value) {
		if (typeof entry !== 'string') continue
		const normalized = normalizeReservedUsername(entry)
		if (!normalized) continue
		names.push(normalized)
	}
	return uniqueSorted(names)
}

function parseReservedUsernamesRecord(
	value: unknown,
): ReservedUsernamesRecord | null {
	if (!value || typeof value !== 'object') return null
	const record = value as Record<string, unknown>
	if (!Array.isArray(record.added) || !Array.isArray(record.removed)) {
		return null
	}
	if (typeof record.updatedAt !== 'string' || record.updatedAt.length === 0) {
		return null
	}
	if (typeof record.updatedBy !== 'string' || record.updatedBy.length === 0) {
		return null
	}
	return {
		added: parseNameList(record.added),
		removed: parseNameList(record.removed).filter(
			(name) => !isPermanentlyReservedUsername(name),
		),
		updatedAt: record.updatedAt,
		updatedBy: record.updatedBy,
	}
}

function emptyRecord(): ReservedUsernamesRecord {
	return {
		added: [],
		removed: [],
		updatedAt: null,
		updatedBy: null,
	}
}

const loadReservedUsernameRecordUncached = Effect.fn(
	'reserved-username-settings.loadReservedUsernameRecordUncached',
)(function* (
	env: ReservedUsernamesEnv,
): Effect.fn.Return<ReservedUsernamesRecord, unknown> {
	const kv = env.BUNDLE_ARTIFACTS_KV
	if (!kv) return emptyRecord()
	const result1 = yield* Effect.gen(function* () {
		const parsed = parseReservedUsernamesRecord(
			yield* kvEffect(
				'reserved-username-settings.loadReservedUsernameRecordUncached.get',
				() => kv.get(reservedUsernamesKvKey, 'json'),
			).pipe(Effect.mapError(outboundCause)),
		)
		return { value: parsed ?? emptyRecord() } as const
	}).pipe(
		Effect.catchCause((cause2) =>
			Cause.hasInterrupts(cause2)
				? Effect.failCause(cause2)
				: Effect.sync(() => {
						const error = Cause.squash(cause2)
						console.warn(reservedUsernamesKvReadFailedLogKey, error)
						return { value: emptyRecord() } as const
					}),
		),
	)
	return result1.value
})

export const loadReservedUsernameRecord = Effect.fn(
	'reserved-username-settings.loadReservedUsernameRecord',
)(function* (
	env: ReservedUsernamesEnv,
): Effect.fn.Return<ReservedUsernamesRecord, unknown> {
	return yield* legacy(
		'reserved-username-settings.loadReservedUsernameRecord.getOrCreate',
		() =>
			reservedUsernameRecords.for(env).getOrCreate({
				cacheKey: reservedUsernameRecordKey,
				create: () =>
					runEdge(
						Effect.gen(function* () {
							return yield* loadReservedUsernameRecordUncached(env)
						}),
					),
			}),
	)
})

export const isEffectivelyReservedUsername = Effect.fn(
	'reserved-username-settings.isEffectivelyReservedUsername',
)(function* (username: string, env?: ReservedUsernamesEnv) {
	if (!env) return isReservedUsername(username)
	const record = yield* loadReservedUsernameRecord(env)
	return isUsernameEffectivelyReserved(username, record)
})

export const getEffectiveReservedUsernameError = Effect.fn(
	'reserved-username-settings.getEffectiveReservedUsernameError',
)(function* (username: string, env?: ReservedUsernamesEnv) {
	if (yield* isEffectivelyReservedUsername(username, env)) {
		return 'This username is reserved.'
	}
	return null
})

export function parseReservedUsernameInputs(values: Iterable<string>) {
	const names: Array<string> = []
	const invalid: Array<string> = []
	for (const value of values) {
		for (const piece of value.split(/[\s,]+/)) {
			const normalized = normalizeReservedUsername(piece)
			if (!normalized) continue
			if (!dnsSafeUsernamePattern.test(normalized)) {
				invalid.push(normalized)
				continue
			}
			names.push(normalized)
		}
	}
	return {
		usernames: uniqueSorted(names),
		invalid: uniqueSorted(invalid),
	}
}

export class PermanentlyReservedUsernameError extends Error {
	readonly usernames: Array<string>

	constructor(usernames: Array<string>) {
		super(`These usernames cannot be unreserved: ${usernames.join(', ')}.`)
		this.name = 'PermanentlyReservedUsernameError'
		this.usernames = usernames
	}
}

export class InvalidReservedUsernameError extends Error {
	readonly usernames: Array<string>

	constructor(usernames: Array<string>) {
		super(`These usernames are not valid DNS labels: ${usernames.join(', ')}.`)
		this.name = 'InvalidReservedUsernameError'
		this.usernames = usernames
	}
}

const writeReservedUsernameRecord = Effect.fn(
	'reserved-username-settings.writeReservedUsernameRecord',
)(function* (input: {
	env: ReservedUsernamesWriteEnv
	added: Array<string>
	removed: Array<string>
	updatedBy: string
}) {
	const kv = input.env.BUNDLE_ARTIFACTS_KV
	if (!kv) {
		return yield* Effect.fail(
			new Error(
				'BUNDLE_ARTIFACTS_KV is required to persist reserved usernames.',
			),
		)
	}
	const updatedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
	const record = {
		added: uniqueSorted(input.added),
		removed: uniqueSorted(input.removed),
		updatedAt,
		updatedBy: input.updatedBy,
	}
	yield* kvEffect(
		'reserved-username-settings.writeReservedUsernameRecord.put',
		() => kv.put(reservedUsernamesKvKey, JSON.stringify(record)),
	).pipe(Effect.mapError(outboundCause))
	reservedUsernameRecords.clear(input.env)
	return record satisfies {
		added: Array<string>
		removed: Array<string>
		updatedAt: string
		updatedBy: string
	}
})

export const addReservedUsernames = Effect.fn(
	'reserved-username-settings.addReservedUsernames',
)(function* (input: {
	env: ReservedUsernamesWriteEnv
	usernames: Iterable<string>
	updatedBy: string
}) {
	const parsed = parseReservedUsernameInputs(input.usernames)
	if (parsed.invalid.length > 0) {
		return yield* Effect.fail(new InvalidReservedUsernameError(parsed.invalid))
	}
	if (parsed.usernames.length === 0) {
		return yield* Effect.fail(new Error('Provide at least one username.'))
	}
	const current = yield* loadReservedUsernameRecordUncached(input.env)
	const added = new Set(current.added)
	const removed = new Set(current.removed)
	for (const name of parsed.usernames) {
		removed.delete(name)
		if (!isBuiltInReservedUsername(name)) {
			added.add(name)
		}
	}
	return yield* writeReservedUsernameRecord({
		env: input.env,
		added: [...added],
		removed: [...removed],
		updatedBy: input.updatedBy,
	})
})

export const removeReservedUsernames = Effect.fn(
	'reserved-username-settings.removeReservedUsernames',
)(function* (input: {
	env: ReservedUsernamesWriteEnv
	usernames: Iterable<string>
	updatedBy: string
}) {
	const parsed = parseReservedUsernameInputs(input.usernames)
	if (parsed.invalid.length > 0) {
		return yield* Effect.fail(new InvalidReservedUsernameError(parsed.invalid))
	}
	if (parsed.usernames.length === 0) {
		return yield* Effect.fail(new Error('Provide at least one username.'))
	}
	const permanentlyReserved = parsed.usernames.filter((name) =>
		isPermanentlyReservedUsername(name),
	)
	if (permanentlyReserved.length > 0) {
		return yield* Effect.fail(
			new PermanentlyReservedUsernameError(permanentlyReserved),
		)
	}
	const current = yield* loadReservedUsernameRecordUncached(input.env)
	const added = new Set(current.added)
	const removed = new Set(current.removed)
	for (const name of parsed.usernames) {
		if (added.has(name)) {
			added.delete(name)
			continue
		}
		if (isBuiltInReservedUsername(name)) {
			removed.add(name)
		}
	}
	return yield* writeReservedUsernameRecord({
		env: input.env,
		added: [...added],
		removed: [...removed],
		updatedBy: input.updatedBy,
	})
})

const conflictQueryPageSize = 200

export const findReservedUsernameConflicts = Effect.fn(
	'reserved-username-settings.findReservedUsernameConflicts',
)(function* (
	db: D1Database,
	effectiveUsernames: ReadonlySet<string>,
	added?: Iterable<string>,
) {
	const conflicts: Array<ReservedUsernameConflict> = []
	let offset = 0
	for (;;) {
		const result = yield* d1(
			'reserved-username-settings.findReservedUsernameConflicts.all',
			() =>
				db
					.prepare(
						`SELECT username, stable_user_id
				 FROM users
				 WHERE 1 = 1${andLiveDeletedAtSql()}
				 ORDER BY username ASC
				 LIMIT ? OFFSET ?`,
					)
					.bind(conflictQueryPageSize, offset)
					.all<{ username: string; stable_user_id: string }>(),
		).pipe(Effect.mapError(outboundCause))
		const rows = result.results ?? []
		for (const row of rows) {
			if (
				!usernameCollidesWithReservedNames(row.username, effectiveUsernames, {
					added,
				})
			) {
				continue
			}
			conflicts.push({
				username: row.username,
				stableUserId: row.stable_user_id,
			})
		}
		if (rows.length < conflictQueryPageSize) break
		offset += conflictQueryPageSize
	}
	return conflicts
})

export const loadReservedUsernameAdminSnapshot = Effect.fn(
	'reserved-username-settings.loadReservedUsernameAdminSnapshot',
)(function* (env: Env) {
	// Admin reads confirm writes across request env identities. The public
	// username-validation memo can be stale for its TTL after another request.
	const record = yield* loadReservedUsernameRecordUncached(env)
	const effective = computeEffectiveReservedUsernames(record)
	const conflicts = yield* findReservedUsernameConflicts(
		env.APP_DB,
		effective,
		record.added,
	)
	return {
		builtIn: [...builtInReservedUsernameList],
		added: record.added,
		removed: record.removed,
		conflicts,
		updatedAt: record.updatedAt,
		updatedBy: record.updatedBy,
	}
})
