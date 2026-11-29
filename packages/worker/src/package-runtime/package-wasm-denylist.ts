// effect-edge: promise LRU cache create callbacks must return Promises
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	kv as kvCall,
	OutboundCallError,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { createPromiseLruCacheByBinding } from '#worker/package-registry/published-package-cache.ts'

/** One KV key per denied hash, so concurrent edits never overwrite each other. */
export const packageWasmDenylistKvPrefix =
	'platform-settings:v1:package-wasm-denylist:'
export const packageWasmDenylistKvReadFailedLogKey =
	'package-wasm-denylist-kv-read-failed'
const packageWasmDenylistCacheTtlMs = 30_000
const sha256Pattern = /^[0-9a-f]{64}$/

const causeOf = (error: unknown) =>
	error instanceof OutboundCallError ? outboundCause(error) : error

export type PackageWasmDenylistEntry = {
	sha256: string
	reason: string
	deniedAt: string
	deniedBy: string
}

type DenylistEnv = Pick<Env, 'BUNDLE_ARTIFACTS_KV'>

const denylistRecords = createPromiseLruCacheByBinding<
	Array<PackageWasmDenylistEntry>
>({ ttlMs: packageWasmDenylistCacheTtlMs, limit: 1 })
const deniedSha256s = createPromiseLruCacheByBinding<ReadonlySet<string>>({
	ttlMs: packageWasmDenylistCacheTtlMs,
	limit: 1,
})

function parseEntry(value: unknown): Array<PackageWasmDenylistEntry> {
	const { sha256, reason, deniedAt, deniedBy } = (value ?? {}) as Record<
		string,
		unknown
	>
	return typeof sha256 === 'string' &&
		sha256Pattern.test(sha256) &&
		typeof reason === 'string' &&
		typeof deniedAt === 'string' &&
		typeof deniedBy === 'string'
		? [{ sha256, reason, deniedAt, deniedBy }]
		: []
}

const listDeniedKeys = Effect.fnUntraced(function* (kv: KVNamespace) {
	const keys: Array<string> = []
	let cursor: string | undefined
	do {
		const pageCursor = cursor
		const page = yield* kvCall('bundle_artifacts.list_wasm_denylist', () =>
			kv.list({
				prefix: packageWasmDenylistKvPrefix,
				...(pageCursor ? { cursor: pageCursor } : {}),
			}),
		)
		keys.push(...page.keys.map((key) => key.name))
		cursor = page.list_complete ? undefined : page.cursor
	} while (cursor)
	return keys
})

const readEntries = Effect.fnUntraced(function* (kv: KVNamespace) {
	const keys = yield* listDeniedKeys(kv)
	const values = yield* Effect.forEach(
		keys,
		(key) =>
			kvCall('bundle_artifacts.get_wasm_denylist_entry', () =>
				kv.get(key, 'json'),
			),
		{ concurrency: 'unbounded' },
	)
	return values
		.flatMap(parseEntry)
		.sort((a, b) => b.deniedAt.localeCompare(a.deniedAt))
})

/** Denied Wasm binaries, newest first. Cached per isolate for 30 seconds. */
export const listPackageWasmDenylist = Effect.fn(
	'package-wasm-denylist.listPackageWasmDenylist',
)(function* (
	env: DenylistEnv,
): Effect.fn.Return<Array<PackageWasmDenylistEntry>, unknown> {
	return yield* legacy('packageWasmDenylist.records', () =>
		denylistRecords.for(env).getOrCreate({
			cacheKey: 'record',
			create: () => {
				const kv = env.BUNDLE_ARTIFACTS_KV
				if (!kv) return Promise.resolve([])
				return runEdge(
					readEntries(kv).pipe(
						Effect.tapError((error) =>
							Effect.sync(() =>
								console.error(
									packageWasmDenylistKvReadFailedLogKey,
									causeOf(error),
								),
							),
						),
					),
				)
			},
		}),
	)
})

/** Denied sha256s from key names alone, so runtime checks skip per-entry reads. */
export const loadPackageWasmDeniedSha256s = Effect.fn(
	'package-wasm-denylist.loadPackageWasmDeniedSha256s',
)(function* (env: DenylistEnv): Effect.fn.Return<ReadonlySet<string>, unknown> {
	return yield* legacy('packageWasmDenylist.sha256s', () =>
		deniedSha256s.for(env).getOrCreate({
			cacheKey: 'sha256s',
			create: () => {
				const kv = env.BUNDLE_ARTIFACTS_KV
				if (!kv) return Promise.resolve(new Set<string>())
				return runEdge(
					listDeniedKeys(kv).pipe(
						Effect.map(
							(keys): ReadonlySet<string> =>
								new Set(
									keys
										.map((key) => key.slice(packageWasmDenylistKvPrefix.length))
										.filter((sha256) => sha256Pattern.test(sha256)),
								),
						),
						Effect.tapError((error) =>
							Effect.sync(() =>
								console.error(
									packageWasmDenylistKvReadFailedLogKey,
									causeOf(error),
								),
							),
						),
					),
				)
			},
		}),
	)
})

function clearDenylistCaches(env: DenylistEnv) {
	denylistRecords.clear(env)
	deniedSha256s.clear(env)
}

function requireDenylistKv(env: DenylistEnv) {
	const kv = env.BUNDLE_ARTIFACTS_KV
	if (!kv) {
		throw new Error(
			'BUNDLE_ARTIFACTS_KV is required to persist the Wasm denylist.',
		)
	}
	return kv
}

export const denyPackageWasmSha256s = Effect.fn(
	'package-wasm-denylist.denyPackageWasmSha256s',
)(function* (input: {
	env: DenylistEnv
	sha256s: Array<string>
	reason: string
	deniedBy: string
}) {
	const invalid = input.sha256s.filter((sha) => !sha256Pattern.test(sha))
	if (invalid.length > 0) {
		return yield* Effect.fail(
			new Error(`Not lowercase hex SHA-256 values: ${invalid.join(', ')}.`),
		)
	}
	const kv = yield* Effect.try({
		try: () => requireDenylistKv(input.env),
		catch: (error) => error,
	})
	clearDenylistCaches(input.env)
	const existing = yield* loadPackageWasmDeniedSha256s(input.env)
	const deniedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
	const added = [...new Set(input.sha256s)].filter((sha) => !existing.has(sha))
	yield* Effect.forEach(
		added,
		(sha256) =>
			kvCall('bundle_artifacts.put_wasm_denylist_entry', () =>
				kv.put(
					`${packageWasmDenylistKvPrefix}${sha256}`,
					JSON.stringify({
						sha256,
						reason: input.reason,
						deniedAt,
						deniedBy: input.deniedBy,
					} satisfies PackageWasmDenylistEntry),
				),
			),
		{ concurrency: 'unbounded' },
	)
	clearDenylistCaches(input.env)
	return { added }
})

export const allowPackageWasmSha256s = Effect.fn(
	'package-wasm-denylist.allowPackageWasmSha256s',
)(function* (input: { env: DenylistEnv; sha256s: Array<string> }) {
	const kv = yield* Effect.try({
		try: () => requireDenylistKv(input.env),
		catch: (error) => error,
	})
	clearDenylistCaches(input.env)
	const remove = new Set(input.sha256s)
	const removed = (yield* listPackageWasmDenylist(input.env)).filter((entry) =>
		remove.has(entry.sha256),
	)
	yield* Effect.forEach(
		[...remove],
		(sha256) =>
			kvCall('bundle_artifacts.delete_wasm_denylist_entry', () =>
				kv.delete(`${packageWasmDenylistKvPrefix}${sha256}`),
			),
		{ concurrency: 'unbounded' },
	)
	clearDenylistCaches(input.env)
	return { removed }
})
