import { createPromiseLruCacheByBinding } from '#worker/package-registry/published-package-cache.ts'

/** One KV key per denied hash, so concurrent edits never overwrite each other. */
export const packageWasmDenylistKvPrefix =
	'platform-settings:v1:package-wasm-denylist:'
export const packageWasmDenylistKvReadFailedLogKey =
	'package-wasm-denylist-kv-read-failed'
const packageWasmDenylistCacheTtlMs = 30_000
const sha256Pattern = /^[0-9a-f]{64}$/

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

async function readEntries(kv: KVNamespace) {
	const keys: Array<string> = []
	let cursor: string | undefined
	do {
		const page = await kv.list({
			prefix: packageWasmDenylistKvPrefix,
			...(cursor ? { cursor } : {}),
		})
		keys.push(...page.keys.map((key) => key.name))
		cursor = page.list_complete ? undefined : page.cursor
	} while (cursor)
	const values = await Promise.all(keys.map((key) => kv.get(key, 'json')))
	return values
		.flatMap(parseEntry)
		.sort((a, b) => b.deniedAt.localeCompare(a.deniedAt))
}

/** Denied Wasm binaries, newest first. Cached per isolate for 30 seconds. */
export async function listPackageWasmDenylist(
	env: DenylistEnv,
): Promise<Array<PackageWasmDenylistEntry>> {
	return await denylistRecords.for(env).getOrCreate({
		cacheKey: 'record',
		create: async () => {
			const kv = env.BUNDLE_ARTIFACTS_KV
			if (!kv) return []
			try {
				return await readEntries(kv)
			} catch (error) {
				console.error(packageWasmDenylistKvReadFailedLogKey, error)
				throw error
			}
		},
	})
}

export async function loadPackageWasmDeniedSha256s(
	env: DenylistEnv,
): Promise<ReadonlySet<string>> {
	return new Set((await listPackageWasmDenylist(env)).map((e) => e.sha256))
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

export async function denyPackageWasmSha256s(input: {
	env: DenylistEnv
	sha256s: Array<string>
	reason: string
	deniedBy: string
}) {
	const invalid = input.sha256s.filter((sha) => !sha256Pattern.test(sha))
	if (invalid.length > 0) {
		throw new Error(`Not lowercase hex SHA-256 values: ${invalid.join(', ')}.`)
	}
	const kv = requireDenylistKv(input.env)
	denylistRecords.clear(input.env)
	const existing = await loadPackageWasmDeniedSha256s(input.env)
	const deniedAt = new Date().toISOString()
	const added = [...new Set(input.sha256s)].filter((sha) => !existing.has(sha))
	await Promise.all(
		added.map((sha256) =>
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
	)
	denylistRecords.clear(input.env)
	return { added }
}

export async function allowPackageWasmSha256s(input: {
	env: DenylistEnv
	sha256s: Array<string>
}) {
	const kv = requireDenylistKv(input.env)
	denylistRecords.clear(input.env)
	const remove = new Set(input.sha256s)
	const removed = (await listPackageWasmDenylist(input.env)).filter((entry) =>
		remove.has(entry.sha256),
	)
	await Promise.all(
		[...remove].map((sha256) =>
			kv.delete(`${packageWasmDenylistKvPrefix}${sha256}`),
		),
	)
	denylistRecords.clear(input.env)
	return { removed }
}
