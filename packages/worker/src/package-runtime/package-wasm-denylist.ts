import { createPromiseLruCacheByBinding } from '#worker/package-registry/published-package-cache.ts'

export const packageWasmDenylistKvKey = 'platform-settings:v1:package-wasm-denylist'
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

function parseEntries(value: unknown): Array<PackageWasmDenylistEntry> {
	const entries = (value as { entries?: unknown } | null)?.entries
	if (!Array.isArray(entries)) return []
	return entries.flatMap((entry) => {
		const { sha256, reason, deniedAt, deniedBy } = (entry ?? {}) as Record<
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
	})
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
				return parseEntries(await kv.get(packageWasmDenylistKvKey, 'json'))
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

async function writeEntries(
	env: DenylistEnv,
	entries: Array<PackageWasmDenylistEntry>,
) {
	const kv = env.BUNDLE_ARTIFACTS_KV
	if (!kv) {
		throw new Error('BUNDLE_ARTIFACTS_KV is required to persist the Wasm denylist.')
	}
	await kv.put(
		packageWasmDenylistKvKey,
		JSON.stringify({ entries }),
	)
	denylistRecords.clear(env)
}

export async function denyPackageWasmSha256s(input: {
	env: DenylistEnv
	sha256s: Array<string>
	reason: string
	deniedBy: string
}) {
	const invalid = input.sha256s.filter((sha) => !sha256Pattern.test(sha))
	if (invalid.length > 0) {
		throw new Error(
			`Not lowercase hex SHA-256 values: ${invalid.join(', ')}.`,
		)
	}
	denylistRecords.clear(input.env)
	const current = await listPackageWasmDenylist(input.env)
	const existing = new Set(current.map((entry) => entry.sha256))
	const deniedAt = new Date().toISOString()
	const added = [...new Set(input.sha256s)]
		.filter((sha256) => !existing.has(sha256))
		.map((sha256) => ({
			sha256,
			reason: input.reason,
			deniedAt,
			deniedBy: input.deniedBy,
		}))
	await writeEntries(input.env, [...added, ...current])
	return { added: added.map((entry) => entry.sha256) }
}

export async function allowPackageWasmSha256s(input: {
	env: DenylistEnv
	sha256s: Array<string>
}) {
	denylistRecords.clear(input.env)
	const current = await listPackageWasmDenylist(input.env)
	const remove = new Set(input.sha256s)
	const kept = current.filter((entry) => !remove.has(entry.sha256))
	await writeEntries(input.env, kept)
	return {
		removed: current
			.filter((entry) => remove.has(entry.sha256))
			.map((entry) => entry.sha256),
	}
}
