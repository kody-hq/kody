import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import { d1, outbound } from '@kody-internal/shared/effect/outbound.ts'
import {
	chunkArray,
	maxD1BoundParameters,
} from '@kody-internal/shared/chunk.ts'
import { earliestSecretExpiresAt } from '@kody-internal/shared/secret-expires-at.ts'
import { credentialGrantCleanupStatements } from '#worker/credentials/credential-grant-cleanup.ts'
import { deleteLoginSessionsStatement } from '#worker/credentials/login-session-store.ts'
import {
	type CredentialFillPlacement,
	defaultNewCredentialFillPlacement,
	serializeCredentialFillPlacement,
} from '#worker/credentials/fill-placement.ts'
import {
	isCredentialPlacementOrigin,
	type CredentialPlacementOrigin,
} from '#worker/credentials/placement-origin.ts'
import {
	disconnectedSecretEncryptedValue,
	isDisconnectedSecretEncryptedValue,
} from '#mcp/secrets/disconnected.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { createPromiseLruCacheByBinding } from '#worker/package-registry/published-package-cache.ts'
import {
	type SecretBucketRow,
	type SecretEntryRow,
	type SecretScope,
	type StoredCredentialKind,
	storedCredentialKinds,
} from './types.ts'

/** Headers-only default written on classic Key insert (not on conflict update). */
const newCredentialPlacementJson = serializeCredentialFillPlacement(
	defaultNewCredentialFillPlacement,
)!

const listPackageScopeSecretFixedBindings = 2

const secretEntryColumns =
	'id, bucket_id, name, description, encrypted_value, allowed_hosts, allowed_packages, expires_at, created_at, updated_at, placement_json, placement_origin, inject_json'

type SecretMetadataRow = {
	id: string
	scope: SecretScope
	binding_key: string
	name: string
	description: string
	allowed_hosts: string
	allowed_packages: string
	created_at: string
	updated_at: string
	expires_at: string | null
	/** Null means anywhere. */
	placement_json: string | null
	placement_origin: CredentialPlacementOrigin | null
	/** True when Disconnect cleared the value; row and placement remain. */
	disconnected: boolean
}

type SecretEntryLookup = SecretEntryRow & {
	config_json: string | null
	kind: StoredCredentialKind
	inject_json: string
	/** Null means anywhere. */
	placement_json: string | null
	placement_origin: CredentialPlacementOrigin | null
}

/**
 * Concurrent identical bucket lookups (fetch-gateway resolving N secrets via
 * Effect.forEach) share one D1 round-trip (KODY-9K). Cleared when the
 * promise settles so a later write in the same isolate still re-reads.
 */
const inflightSecretBuckets =
	createPromiseLruCacheByBinding<SecretBucketRow | null>({
		retainSettled: false,
	})

type PendingSecretEntryRequest = {
	bucketId: string
	name: string
	deferred: ReturnType<typeof promiseWithResolvers<SecretEntryLookup | null>>
}

/**
 * Concurrent `getSecretEntry` calls against the same `APP_DB` in one isolate
 * turn share one batched `IN (…)` read per bucket (KODY-9K), matching the
 * entity_sources microtask batch used for KODY-7H. A lone lookup still uses
 * the single-name query.
 */
const pendingSecretEntryBatches = new WeakMap<
	D1Database,
	Array<PendingSecretEntryRequest>
>()

function promiseWithResolvers<A>() {
	return (
		Promise as PromiseConstructor & {
			withResolvers<T>(): {
				promise: Promise<T>
				resolve: (value: T) => void
				reject: (reason: unknown) => void
			}
		}
	).withResolvers<A>()
}

export const getSecretBucket = Effect.fn('secrets-repo.getSecretBucket')(
	function* (input: {
		db: D1Database
		userId: string
		scope: SecretScope
		bindingKey: string
		now?: string
	}) {
		// Capture each caller's effective `now` before sharing the D1 load so a
		// later caller that crosses an expiry boundary does not inherit a
		// pre-expiry row from the first coalesced request (KODY-9K follow-up).
		const now =
			input.now ?? new Date(yield* Clock.currentTimeMillis).toISOString()
		const cacheKey = `${input.userId}\0${input.scope}\0${input.bindingKey}`
		const bucket = yield* inflightSecretBuckets.for(input.db).getOrCreate({
			cacheKey,
			create: () => loadSecretBucket({ ...input, now }),
		})
		if (bucket && bucket.expires_at != null && bucket.expires_at <= now) {
			return null
		}
		return bucket
	},
)

const loadSecretBucket = Effect.fn('secrets-repo.loadSecretBucket')(
	function* (input: {
		db: D1Database
		userId: string
		scope: SecretScope
		bindingKey: string
		now?: string
	}) {
		const now =
			input.now ?? new Date(yield* Clock.currentTimeMillis).toISOString()
		const row = yield* d1('secrets.loadSecretBucket', () =>
			input.db
				.prepare(
					`SELECT id, user_id, scope, binding_key, expires_at, created_at, updated_at
			FROM secret_buckets
			WHERE user_id = ? AND scope = ? AND binding_key = ?
				AND (expires_at IS NULL OR expires_at > ?)
			${andLiveDeletedAtSql()} LIMIT 1`,
				)
				.bind(input.userId, input.scope, input.bindingKey, now)
				.first<Record<string, unknown>>(),
		)
		return row ? mapSecretBucketRow(row) : null
	},
)

export const upsertSecretBucket = Effect.fn('secrets-repo.upsertSecretBucket')(
	function* (input: {
		db: D1Database
		row: Omit<SecretBucketRow, 'created_at' | 'updated_at'> & {
			created_at?: string
			updated_at?: string
		}
	}) {
		const now = new Date(yield* Clock.currentTimeMillis).toISOString()
		yield* d1('secrets.upsertSecretBucket', () =>
			input.db
				.prepare(
					`INSERT INTO secret_buckets (
				id, user_id, scope, binding_key, expires_at, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(user_id, scope, binding_key)
			DO UPDATE SET
				expires_at = excluded.expires_at,
				updated_at = excluded.updated_at`,
				)
				.bind(
					input.row.id,
					input.row.user_id,
					input.row.scope,
					input.row.binding_key,
					input.row.expires_at,
					input.row.created_at ?? now,
					input.row.updated_at ?? now,
				)
				.run(),
		)
	},
)

export const getSecretEntry = Effect.fn('secrets-repo.getSecretEntry')(
	function* (input: { db: D1Database; bucketId: string; name: string }) {
		const db = input.db
		const deferred = promiseWithResolvers<SecretEntryLookup | null>()
		const pending = pendingSecretEntryBatches.get(db)
		if (pending) {
			pending.push({
				bucketId: input.bucketId,
				name: input.name,
				deferred,
			})
		} else {
			pendingSecretEntryBatches.set(db, [
				{
					bucketId: input.bucketId,
					name: input.name,
					deferred,
				},
			])
			const flush = yield* Effect.forkDetach()(
				Effect.yieldNow.pipe(Effect.andThen(flushSecretEntryBatch(db))),
			)
			return yield* Effect.ensuring(
				outbound('secrets-repo.waitForEntryBatch', () => deferred.promise, {
					timeout: Infinity,
				}),
				Fiber.await(flush).pipe(Effect.asVoid),
			)
		}
		return yield* outbound(
			'secrets-repo.waitForEntryBatch',
			() => deferred.promise,
			{ timeout: Infinity },
		)
	},
)

const loadSecretEntry = Effect.fn('secrets-repo.loadSecretEntry')(
	function* (input: { db: D1Database; bucketId: string; name: string }) {
		const row = yield* d1('secrets.loadSecretEntry', () =>
			input.db
				.prepare(
					`SELECT ${secretEntryColumns}, kind, config_json FROM secret_entries
			WHERE bucket_id = ? AND name = ?
			${andLiveDeletedAtSql()} LIMIT 1`,
				)
				.bind(input.bucketId, input.name)
				.first<Record<string, unknown>>(),
		)
		return mapSecretEntryLookup(row)
	},
)

export const getSecretEntryById = Effect.fn('secrets-repo.getSecretEntryById')(
	function* (input: {
		db: D1Database
		bucketId: string
		credentialId: string
	}) {
		const row = yield* d1('secrets.getSecretEntryById', () =>
			input.db
				.prepare(
					`SELECT ${secretEntryColumns}, kind, config_json FROM secret_entries
			WHERE bucket_id = ? AND id = ?
			${andLiveDeletedAtSql()} LIMIT 1`,
				)
				.bind(input.bucketId, input.credentialId)
				.first<Record<string, unknown>>(),
		)
		return mapSecretEntryLookup(row)
	},
)

function mapSecretEntryLookup(
	row: Record<string, unknown> | null,
): SecretEntryLookup | null {
	if (!row) return null
	return {
		...mapSecretEntryRow(row),
		kind: readStoredCredentialKind(row['kind']),
		config_json:
			typeof row['config_json'] === 'string' ? row['config_json'] : null,
		inject_json: String(row['inject_json'] ?? ''),
		placement_json:
			row['placement_json'] == null ? null : String(row['placement_json']),
		placement_origin: readPlacementOrigin(row['placement_origin']),
	}
}

const flushSecretEntryBatch = Effect.fn('secrets-repo.flushSecretEntryBatch')(
	function* (db: D1Database) {
		const pending = pendingSecretEntryBatches.get(db)
		pendingSecretEntryBatches.delete(db)
		if (!pending || pending.length === 0) return

		const byBucket = new Map<string, Array<PendingSecretEntryRequest>>()
		for (const request of pending) {
			const group = byBucket.get(request.bucketId)
			if (group) group.push(request)
			else byBucket.set(request.bucketId, [request])
		}

		yield* Effect.forEach(
			[...byBucket.entries()],
			([bucketId, requests]) =>
				Effect.gen(function* () {
					const uniqueNames = [
						...new Set(requests.map((request) => request.name)),
					]
					const [singleName] = uniqueNames
					if (uniqueNames.length === 1 && singleName) {
						const entry = yield* loadSecretEntry({
							db,
							bucketId,
							name: singleName,
						})
						for (const request of requests) {
							request.deferred.resolve(entry)
						}
						return
					}
					const byName = yield* loadSecretEntriesByNames({
						db,
						bucketId,
						names: uniqueNames,
					})
					for (const request of requests) {
						request.deferred.resolve(byName.get(request.name) ?? null)
					}
				}).pipe(
					Effect.catch((error) =>
						Effect.forEach(
							requests,
							(request) => Effect.sync(() => request.deferred.reject(error)),
							{ discard: true },
						),
					),
				),
			{ concurrency: 'unbounded', discard: true },
		)
	},
)

/**
 * Fresh D1 read of live secret entries for `names` in one bucket. Chunks to
 * stay within D1's bound-parameter cap (one binding for bucket id).
 */
const loadSecretEntriesByNames = Effect.fn(
	'secrets-repo.loadSecretEntriesByNames',
)(function* (input: {
	db: D1Database
	bucketId: string
	names: ReadonlyArray<string>
}) {
	const byName = new Map<string, SecretEntryLookup>()
	if (input.names.length === 0) return byName
	const nameChunks = chunkArray([...input.names], maxD1BoundParameters - 1)
	for (const names of nameChunks) {
		const placeholders = names.map(() => '?').join(', ')
		const { results } = yield* d1('secrets.loadSecretEntriesByNames', () =>
			input.db
				.prepare(
					`SELECT ${secretEntryColumns}, kind, config_json FROM secret_entries
				WHERE bucket_id = ? AND name IN (${placeholders})
				${andLiveDeletedAtSql()}`,
				)
				.bind(input.bucketId, ...names)
				.all<Record<string, unknown>>(),
		)
		for (const row of results ?? []) {
			const entry = mapSecretEntryLookup(row)
			if (entry) byName.set(entry.name, entry)
		}
	}
	return byName
})

export function readStoredCredentialKind(value: unknown): StoredCredentialKind {
	const kind = storedCredentialKinds.find((candidate) => candidate === value)
	if (!kind) throw new Error(`Unknown stored credential kind: ${String(value)}`)
	return kind
}

export type StoredCredentialRow = {
	id: string
	package_id: string | null
	name: string
	kind: StoredCredentialKind
	encrypted_value: string
	allowed_hosts: string
	inject_json: string
	config_json: string | null
	/** Null means anywhere. */
	placement_json: string | null
}

/**
 * A live, unexpired credential entry of `ownerId` by credential id, with the
 * fields a later-kind resolver reads. Includes user-scope Keys and
 * package-bound Keys (which can fill that package's declared needs). Session
 * secrets are never credentials of a kind.
 */
export const getStoredCredentialEntry = Effect.fn(
	'secrets-repo.getStoredCredentialEntry',
)(function* (input: {
	db: D1Database
	ownerId: string
	credentialId: string
	now?: string
}) {
	const now =
		input.now ?? new Date(yield* Clock.currentTimeMillis).toISOString()
	const row = yield* d1('secrets.getStoredCredentialEntry', () =>
		input.db
			.prepare(
				`SELECT e.id AS id, e.name AS name, e.kind AS kind,
				CASE WHEN b.scope = 'package' THEN b.binding_key END AS package_id,
				e.encrypted_value AS encrypted_value, e.allowed_hosts AS allowed_hosts,
				e.inject_json AS inject_json, e.config_json AS config_json,
				e.placement_json AS placement_json
			FROM secret_entries e
			JOIN secret_buckets b ON b.id = e.bucket_id
			WHERE b.user_id = ? AND e.id = ?
				AND (
					(b.scope = 'user' AND b.binding_key = '')
					OR b.scope = 'package'
				)
				AND e.deleted_at IS NULL AND b.deleted_at IS NULL
				AND (e.expires_at IS NULL OR e.expires_at > ?)
				AND (b.expires_at IS NULL OR b.expires_at > ?)
			LIMIT 1`,
			)
			.bind(input.ownerId, input.credentialId, now, now)
			.first<Record<string, unknown>>(),
	)
	if (!row) return null
	return {
		id: String(row['id']),
		package_id: row['package_id'] == null ? null : String(row['package_id']),
		name: String(row['name']),
		kind: readStoredCredentialKind(row['kind']),
		encrypted_value: String(row['encrypted_value']),
		allowed_hosts: String(row['allowed_hosts']),
		inject_json: String(row['inject_json']),
		config_json: row['config_json'] == null ? null : String(row['config_json']),
		placement_json:
			row['placement_json'] == null ? null : String(row['placement_json']),
	} satisfies StoredCredentialRow
})

function prepareUpsertSecretEntryStatement(input: {
	db: D1Database
	now: string
	row: Omit<SecretEntryRow, 'id' | 'created_at' | 'updated_at'> & {
		created_at?: string
		updated_at?: string
	}
	/**
	 * Set only on insert; conflict updates leave the existing placement.
	 * Null means anywhere (preserve on scope move). Non-null JSON is the
	 * headers-only default for brand-new Keys.
	 */
	newCredentialPlacementJson: string | null
	/** Set only on insert with placement; conflict leaves existing origin. */
	newCredentialPlacementOrigin?: CredentialPlacementOrigin | null
}): D1PreparedStatement {
	return input.db
		.prepare(
			`INSERT INTO secret_entries (
				bucket_id, name, description, encrypted_value, allowed_hosts, allowed_packages,
				expires_at, created_at, updated_at, placement_json, placement_origin
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(bucket_id, name)
			DO UPDATE SET
				description = excluded.description,
				encrypted_value = excluded.encrypted_value,
				allowed_hosts = excluded.allowed_hosts,
				allowed_packages = excluded.allowed_packages,
				expires_at = excluded.expires_at,
				updated_at = excluded.updated_at`,
		)
		.bind(
			input.row.bucket_id,
			input.row.name,
			input.row.description,
			input.row.encrypted_value,
			input.row.allowed_hosts,
			input.row.allowed_packages,
			input.row.expires_at,
			input.row.created_at ?? input.now,
			input.row.updated_at ?? input.now,
			input.newCredentialPlacementJson,
			input.newCredentialPlacementOrigin ?? null,
		)
}

export type SecretEntryCredentialColumns = {
	/** Used only when the upsert inserts; an existing row keeps its id. */
	id: string
	kind: StoredCredentialKind
	config_json: string | null
	provider: string | null
	inject_json: string
	/** Null means anywhere. Omitted on conflict keeps the existing column. */
	placement_json: string | null
}

/**
 * The upsert for a value saved together with its opt-in credential fields
 * (ADR 0068), so the value and where it may go change in one statement.
 */
export function prepareUpsertCredentialSecretEntryStatement(input: {
	db: D1Database
	row: Omit<SecretEntryRow, 'id' | 'created_at' | 'updated_at'> & {
		created_at: string
		updated_at: string
	}
	credential: SecretEntryCredentialColumns
	createOnly?: boolean
}): D1PreparedStatement {
	return input.db
		.prepare(
			`INSERT INTO secret_entries (
				id, bucket_id, name, description, encrypted_value, allowed_hosts, allowed_packages,
				expires_at, created_at, updated_at, kind, config_json, provider, inject_json,
				placement_json, placement_origin
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			${
				input.createOnly
					? ''
					: `ON CONFLICT(bucket_id, name)
			DO UPDATE SET
				description = excluded.description,
				encrypted_value = excluded.encrypted_value,
				allowed_hosts = excluded.allowed_hosts,
				allowed_packages = excluded.allowed_packages,
				expires_at = excluded.expires_at,
				updated_at = excluded.updated_at,
				kind = excluded.kind,
				config_json = excluded.config_json,
				provider = excluded.provider,
				inject_json = excluded.inject_json,
				placement_json = excluded.placement_json,
				placement_origin = excluded.placement_origin`
			}`,
		)
		.bind(
			input.credential.id,
			input.row.bucket_id,
			input.row.name,
			input.row.description,
			input.row.encrypted_value,
			input.row.allowed_hosts,
			input.row.allowed_packages,
			input.row.expires_at,
			input.row.created_at,
			input.row.updated_at,
			input.credential.kind,
			input.credential.config_json,
			input.credential.provider,
			input.credential.inject_json,
			input.credential.placement_json,
			'explicit',
		)
}

export const upsertSecretEntry = Effect.fn('secrets-repo.upsertSecretEntry')(
	function* (input: {
		db: D1Database
		row: Omit<SecretEntryRow, 'id' | 'created_at' | 'updated_at'> & {
			created_at?: string
			updated_at?: string
		}
		/**
		 * Placement written only on INSERT. Omitted → headers-only default for
		 * brand-new credentials. Explicit `null` keeps anywhere when copying an
		 * existing row into a new bucket (scope / package move).
		 */
		placementOnInsert?: CredentialFillPlacement | null
		placementOriginOnInsert?: CredentialPlacementOrigin | null
		/** Statements committed in the same D1 batch, after the upsert. */
		alsoRun?: Array<D1PreparedStatement>
	}) {
		const now = new Date(yield* Clock.currentTimeMillis).toISOString()
		const upsert = prepareUpsertSecretEntryStatement({
			db: input.db,
			now,
			row: input.row,
			newCredentialPlacementJson:
				'placementOnInsert' in input
					? serializeCredentialFillPlacement(input.placementOnInsert ?? null)
					: newCredentialPlacementJson,
			newCredentialPlacementOrigin:
				'placementOriginOnInsert' in input
					? (input.placementOriginOnInsert ?? null)
					: null,
		})
		if (input.alsoRun?.length) {
			yield* d1('secrets.upsertSecretEntryBatch', () =>
				input.db.batch([upsert, ...input.alsoRun!]),
			)
			return
		}
		yield* d1('secrets.upsertSecretEntry', () => upsert.run())
	},
)

/**
 * Persist multiple secret entry upserts in one D1 batch so a worker eviction
 * cannot leave a partial write. Statement order is preserved (callers that
 * rotate OAuth refresh tokens must put the refresh-token write first).
 */
export const upsertSecretEntriesAtomically = Effect.fn(
	'secrets-repo.upsertSecretEntriesAtomically',
)(function* (input: {
	db: D1Database
	rows: Array<
		Omit<SecretEntryRow, 'id' | 'created_at' | 'updated_at'> & {
			created_at?: string
			updated_at?: string
			/**
			 * Placement written only on INSERT for this row. Omitted →
			 * headers-only default. Explicit `null` preserves anywhere.
			 */
			placementOnInsert?: CredentialFillPlacement | null
			placementOriginOnInsert?: CredentialPlacementOrigin | null
		}
	>
	/** Statements committed in the same D1 batch, after every upsert. */
	alsoRun?: Array<D1PreparedStatement>
}) {
	if (input.rows.length === 0) return
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	yield* d1('secrets.upsertSecretEntriesAtomically', () =>
		input.db.batch([
			...input.rows.map((row) => {
				const { placementOnInsert, placementOriginOnInsert, ...entry } = row
				return prepareUpsertSecretEntryStatement({
					db: input.db,
					now,
					row: entry,
					newCredentialPlacementJson:
						placementOnInsert !== undefined
							? serializeCredentialFillPlacement(placementOnInsert ?? null)
							: newCredentialPlacementJson,
					newCredentialPlacementOrigin: placementOriginOnInsert ?? null,
				})
			}),
			...(input.alsoRun ?? []),
		]),
	)
})

function prepareUpdateApprovedUserSecretEntryForPackageStatement(input: {
	db: D1Database
	userId: string
	packageId: string
	name: string
	description: string
	encryptedValue: string
	updatedAt: string
}): D1PreparedStatement {
	return input.db
		.prepare(
			`UPDATE secret_entries
			SET description = ?, encrypted_value = ?, updated_at = ?
			WHERE name = ?
				AND bucket_id = (
					SELECT id
					FROM secret_buckets
					WHERE user_id = ? AND scope = 'user' AND binding_key = ''
						AND deleted_at IS NULL
					LIMIT 1
				)
				AND json_valid(allowed_packages)
				AND EXISTS (
					SELECT 1
					FROM json_each(allowed_packages)
					WHERE value = ?
				)${andLiveDeletedAtSql()}`,
		)
		.bind(
			input.description,
			input.encryptedValue,
			input.updatedAt,
			input.name,
			input.userId,
			input.packageId,
		)
}

export const updateApprovedUserSecretEntryForPackage = Effect.fn(
	'secrets-repo.updateApprovedUserSecretEntryForPackage',
)(function* (input: {
	db: D1Database
	userId: string
	packageId: string
	name: string
	description: string
	encryptedValue: string
	updatedAt: string
}) {
	const result = yield* d1('secrets.updateApprovedUserSecretEntry', () =>
		prepareUpdateApprovedUserSecretEntryForPackageStatement(input).run(),
	)
	return (result.meta.changes ?? 0) > 0
})

/**
 * Atomically update multiple package-approved user secrets. Uses one UPDATE so
 * either every named secret is rewritten or none are (fail-closed when any
 * secret is missing or lacks the package in `allowed_packages`). Statement
 * order of `updates` is preserved in the CASE bindings for determinism.
 */
export const updateApprovedUserSecretEntriesForPackageAtomically = Effect.fn(
	'secrets-repo.updateApprovedUserSecretEntriesForPackageAtomically',
)(function* (input: {
	db: D1Database
	userId: string
	packageId: string
	updates: Array<{
		name: string
		description: string
		encryptedValue: string
		updatedAt: string
	}>
}) {
	if (input.updates.length === 0) return
	if (input.updates.length === 1) {
		const only = input.updates[0]
		if (!only) return
		const updated = yield* updateApprovedUserSecretEntryForPackage({
			db: input.db,
			userId: input.userId,
			packageId: input.packageId,
			name: only.name,
			description: only.description,
			encryptedValue: only.encryptedValue,
			updatedAt: only.updatedAt,
		})
		if (!updated) {
			return yield* Effect.fail(
				new Error('package cannot mutate one or more secrets'),
			)
		}
		return
	}

	const names = input.updates.map((update) => update.name)
	const namePlaceholders = names.map(() => '?').join(', ')
	const descriptionCase = names.map(() => 'WHEN ? THEN ?').join(' ')
	const encryptedCase = names.map(() => 'WHEN ? THEN ?').join(' ')
	const updatedAt = input.updates[0]?.updatedAt
	if (!updatedAt) {
		return yield* Effect.fail(
			new Error('At least one secret update is required.'),
		)
	}

	const result = yield* d1(
		'secrets.updateApprovedUserSecretEntriesAtomically',
		() =>
			input.db
				.prepare(
					`UPDATE secret_entries
			SET
				description = CASE name ${descriptionCase} ELSE description END,
				encrypted_value = CASE name ${encryptedCase} ELSE encrypted_value END,
				updated_at = ?
			WHERE name IN (${namePlaceholders})
				AND bucket_id = (
					SELECT id
					FROM secret_buckets
					WHERE user_id = ? AND scope = 'user' AND binding_key = ''
						AND deleted_at IS NULL
					LIMIT 1
				)
				AND json_valid(allowed_packages)
				AND EXISTS (
					SELECT 1
					FROM json_each(allowed_packages)
					WHERE value = ?
				)
				AND (
					SELECT COUNT(*)
					FROM secret_entries e
					JOIN secret_buckets b ON b.id = e.bucket_id
					WHERE b.user_id = ?
						AND b.scope = 'user'
						AND b.binding_key = ''
						AND e.name IN (${namePlaceholders})
						AND json_valid(e.allowed_packages)
						AND EXISTS (
							SELECT 1
							FROM json_each(e.allowed_packages)
							WHERE value = ?
						)
						AND e.deleted_at IS NULL
						AND b.deleted_at IS NULL
				) = ?${andLiveDeletedAtSql()}`,
				)
				.bind(
					...input.updates.flatMap((update) => [
						update.name,
						update.description,
					]),
					...input.updates.flatMap((update) => [
						update.name,
						update.encryptedValue,
					]),
					updatedAt,
					...names,
					input.userId,
					input.packageId,
					input.userId,
					...names,
					input.packageId,
					names.length,
				)
				.run(),
	)

	if ((result.meta.changes ?? 0) !== names.length) {
		return yield* Effect.fail(
			new Error('package cannot mutate one or more secrets'),
		)
	}
})

/**
 * Rename a live secret entry in place (same row, same credential id). Names
 * compare exactly: lookup and uniqueness are case-sensitive, so a case-only
 * change such as Henry → henry must update the stored name.
 */
export const renameSecretEntry = Effect.fn('secrets-repo.renameSecretEntry')(
	function* (input: {
		db: D1Database
		bucketId: string
		fromName: string
		toName: string
		updatedAt?: string
	}) {
		const fromName = input.fromName.trim()
		const toName = input.toName.trim()
		if (!fromName || !toName) {
			return yield* Effect.fail(new Error('Secret name is required.'))
		}
		if (fromName === toName) return false
		const updatedAt =
			input.updatedAt ?? new Date(yield* Clock.currentTimeMillis).toISOString()
		const result = yield* d1('secrets.renameSecretEntry', () =>
			input.db
				.prepare(
					`UPDATE secret_entries
			SET name = ?, updated_at = ?
			WHERE bucket_id = ? AND name = ?${andLiveDeletedAtSql()}`,
				)
				.bind(toName, updatedAt, input.bucketId, fromName)
				.run(),
		)
		return (result.meta.changes ?? 0) > 0
	},
)

export const deleteSecretEntry = Effect.fn('secrets-repo.deleteSecretEntry')(
	function* (input: {
		db: D1Database
		userId: string
		bucketId: string
		name: string
	}) {
		const liveRowSql = `FROM secret_entries WHERE bucket_id = ? AND name = ?${andLiveDeletedAtSql()}`
		const results = yield* d1('secrets.deleteSecretEntry', () =>
			input.db.batch([
				...credentialGrantCleanupStatements(input.db, {
					ownerId: input.userId,
					credentialIdSql: `SELECT id ${liveRowSql}`,
					credentialIdBindings: [input.bucketId, input.name],
				}),
				deleteLoginSessionsStatement(input.db, {
					credentialIdSql: `SELECT id ${liveRowSql}`,
					credentialIdBindings: [input.bucketId, input.name],
				}),
				input.db
					.prepare(`DELETE ${liveRowSql}`)
					.bind(input.bucketId, input.name),
			]),
		)
		return (results.at(-1)?.meta.changes ?? 0) > 0
	},
)

export const listSecretBucketsByScope = Effect.fn(
	'secrets-repo.listSecretBucketsByScope',
)(function* (input: {
	db: D1Database
	userId: string
	scope: SecretScope
	now?: string
}) {
	const now =
		input.now ?? new Date(yield* Clock.currentTimeMillis).toISOString()
	const { results } = yield* d1('secrets.listSecretBucketsByScope', () =>
		input.db
			.prepare(
				`SELECT id, user_id, scope, binding_key, expires_at, created_at, updated_at
			FROM secret_buckets
			WHERE user_id = ? AND scope = ?
				AND (expires_at IS NULL OR expires_at > ?)${andLiveDeletedAtSql()}
			ORDER BY binding_key ASC`,
			)
			.bind(input.userId, input.scope, now)
			.all<Record<string, unknown>>(),
	)
	return (results ?? []).map(mapSecretBucketRow)
})

export const listSecretMetadataForBucket = Effect.fn(
	'secrets-repo.listSecretMetadataForBucket',
)(function* (input: { db: D1Database; bucket: SecretBucketRow }) {
	const { results } = yield* d1('secrets.listSecretMetadataForBucket', () =>
		input.db
			.prepare(
				`SELECT id, ? AS scope, ? AS binding_key, name, description, allowed_hosts, allowed_packages, created_at, updated_at, expires_at AS entry_expires_at, ? AS bucket_expires_at, placement_json, placement_origin, encrypted_value
			FROM secret_entries
			WHERE bucket_id = ?${andLiveDeletedAtSql()}
			ORDER BY name ASC`,
			)
			.bind(
				input.bucket.scope,
				input.bucket.binding_key,
				input.bucket.expires_at,
				input.bucket.id,
			)
			.all<Record<string, unknown>>(),
	)
	return (results ?? []).map(mapSecretMetadataRow)
})

export const listUserScopeSecretMetadata = Effect.fn(
	'secrets-repo.listUserScopeSecretMetadata',
)(function* (input: { db: D1Database; userId: string; now?: string }) {
	const now =
		input.now ?? new Date(yield* Clock.currentTimeMillis).toISOString()
	const { results } = yield* d1('secrets.listUserScopeSecretMetadata', () =>
		input.db
			.prepare(
				`SELECT e.id, b.scope, b.binding_key, e.name, e.description, e.allowed_hosts, e.allowed_packages, e.created_at, e.updated_at, e.expires_at AS entry_expires_at, b.expires_at AS bucket_expires_at, e.placement_json AS placement_json, e.placement_origin AS placement_origin, e.encrypted_value AS encrypted_value
			FROM secret_buckets b
			JOIN secret_entries e ON e.bucket_id = b.id
			WHERE b.user_id = ? AND b.scope = 'user'
				AND (b.expires_at IS NULL OR b.expires_at > ?)${andLiveDeletedAtSql('b')}${andLiveDeletedAtSql('e')}
			ORDER BY e.name ASC`,
			)
			.bind(input.userId, now)
			.all<Record<string, unknown>>(),
	)
	return (results ?? []).map(mapSecretMetadataRow)
})

export type SecretLocationRow = {
	scope: SecretScope
	binding_key: string
	name: string
	expires_at: string | null
}

/**
 * Same-user locations for a secret name across every scope/binding. Does not
 * return ciphertext. Used to distinguish a true miss from a scope the current
 * runtime cannot see.
 */
export const listSecretLocationsByNameForUser = Effect.fn(
	'secrets-repo.listSecretLocationsByNameForUser',
)(function* (input: {
	db: D1Database
	userId: string
	name: string
	now?: string
}) {
	const now =
		input.now ?? new Date(yield* Clock.currentTimeMillis).toISOString()
	const { results } = yield* d1(
		'secrets.listSecretLocationsByNameForUser',
		() =>
			input.db
				.prepare(
					`SELECT e.id, b.scope, b.binding_key, e.name, e.expires_at AS entry_expires_at, b.expires_at AS bucket_expires_at
			FROM secret_buckets b
			JOIN secret_entries e ON e.bucket_id = b.id
			WHERE b.user_id = ? AND e.name = ?
				AND (b.expires_at IS NULL OR b.expires_at > ?)
				AND (e.expires_at IS NULL OR e.expires_at > ?)${andLiveDeletedAtSql('b')}${andLiveDeletedAtSql('e')}
			ORDER BY b.scope ASC, b.binding_key ASC`,
				)
				.bind(input.userId, input.name, now, now)
				.all<Record<string, unknown>>(),
	)
	return (results ?? []).map((row): SecretLocationRow => {
		const mapped = mapSecretMetadataRow(row)
		return {
			scope: mapped.scope,
			binding_key: mapped.binding_key,
			name: mapped.name,
			expires_at: mapped.expires_at,
		}
	})
})

export const listPackageScopeSecretMetadata = Effect.fn(
	'secrets-repo.listPackageScopeSecretMetadata',
)(function* (input: {
	db: D1Database
	userId: string
	packageIds: Array<string>
	now?: string
}) {
	if (input.packageIds.length === 0) return [] as Array<SecretMetadataRow>
	const now =
		input.now ?? new Date(yield* Clock.currentTimeMillis).toISOString()
	const uniquePackageIds = [...new Set(input.packageIds)]
	const rows: Array<SecretMetadataRow> = []
	// `/account/secrets` lists every saved package, then binds those ids in one
	// IN (...). userId + now are two extra params; 99+ packages exceeds D1's
	// 100-binding cap (`too many SQL variables`) and 500s the page.
	for (const idChunk of chunkArray(
		uniquePackageIds,
		maxD1BoundParameters - listPackageScopeSecretFixedBindings,
	)) {
		const placeholders = idChunk.map(() => '?').join(', ')
		const { results } = yield* d1(
			'secrets.listPackageScopeSecretMetadata',
			() =>
				input.db
					.prepare(
						`SELECT e.id, b.scope, b.binding_key, e.name, e.description, e.allowed_hosts, e.allowed_packages, e.created_at, e.updated_at, e.expires_at AS entry_expires_at, b.expires_at AS bucket_expires_at, e.placement_json AS placement_json, e.placement_origin AS placement_origin, e.encrypted_value AS encrypted_value
				FROM secret_buckets b
				JOIN secret_entries e ON e.bucket_id = b.id
				WHERE b.user_id = ? AND b.scope = 'package'
					AND b.binding_key IN (${placeholders})
					AND (b.expires_at IS NULL OR b.expires_at > ?)${andLiveDeletedAtSql('b')}${andLiveDeletedAtSql('e')}
				ORDER BY e.name ASC`,
					)
					.bind(input.userId, ...idChunk, now)
					.all<Record<string, unknown>>(),
		)
		for (const row of results ?? []) {
			rows.push(mapSecretMetadataRow(row))
		}
	}
	return rows.sort((left, right) => left.name.localeCompare(right.name))
})

function mapSecretBucketRow(row: Record<string, unknown>): SecretBucketRow {
	return {
		id: String(row['id']),
		user_id: String(row['user_id']),
		scope: String(row['scope']) as SecretScope,
		binding_key: String(row['binding_key']),
		expires_at: row['expires_at'] == null ? null : String(row['expires_at']),
		created_at: String(row['created_at']),
		updated_at: String(row['updated_at']),
	}
}

function readPlacementOrigin(value: unknown): CredentialPlacementOrigin | null {
	return isCredentialPlacementOrigin(value) ? value : null
}

function mapSecretEntryRow(row: Record<string, unknown>): SecretEntryRow {
	return {
		id: String(row['id']),
		bucket_id: String(row['bucket_id']),
		name: String(row['name']),
		description: String(row['description']),
		encrypted_value: String(row['encrypted_value']),
		allowed_hosts: String(row['allowed_hosts']),
		allowed_packages: String(row['allowed_packages']),
		expires_at: row['expires_at'] == null ? null : String(row['expires_at']),
		created_at: String(row['created_at']),
		updated_at: String(row['updated_at']),
	}
}

function mapSecretMetadataRow(row: Record<string, unknown>): SecretMetadataRow {
	const entryExpiresAt =
		row['entry_expires_at'] == null ? null : String(row['entry_expires_at'])
	const bucketExpiresAt =
		row['bucket_expires_at'] == null
			? row['expires_at'] == null
				? null
				: String(row['expires_at'])
			: String(row['bucket_expires_at'])
	const encryptedValue =
		row['encrypted_value'] == null ? null : String(row['encrypted_value'])
	return {
		id: String(row['id']),
		scope: String(row['scope']) as SecretScope,
		binding_key: String(row['binding_key']),
		name: String(row['name']),
		description: String(row['description']),
		allowed_hosts: String(row['allowed_hosts']),
		allowed_packages: String(row['allowed_packages']),
		created_at: String(row['created_at']),
		updated_at: String(row['updated_at']),
		expires_at: earliestSecretExpiresAt(entryExpiresAt, bucketExpiresAt),
		placement_json:
			row['placement_json'] == null ? null : String(row['placement_json']),
		placement_origin: readPlacementOrigin(row['placement_origin']),
		disconnected: isDisconnectedSecretEncryptedValue(encryptedValue),
	}
}

/**
 * Clear the secret value while keeping the row, placement, hosts, and grants.
 * Empty ciphertext is the disconnected sentinel. Does not touch grants.
 */
export const clearSecretValueEntry = Effect.fn(
	'secrets-repo.clearSecretValueEntry',
)(function* (input: {
	db: D1Database
	bucketId: string
	name: string
	updatedAt: string
}) {
	const result = yield* d1('secrets.clearSecretValueEntry', () =>
		input.db
			.prepare(
				`UPDATE secret_entries
			SET encrypted_value = ?, updated_at = ?
			WHERE bucket_id = ? AND name = ?${andLiveDeletedAtSql()}`,
			)
			.bind(
				disconnectedSecretEncryptedValue,
				input.updatedAt,
				input.bucketId,
				input.name,
			)
			.run(),
	)
	return (result.meta.changes ?? 0) > 0
})
