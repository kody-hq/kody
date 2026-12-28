import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import {
	grantPath,
	matchesGrant,
	maxGrants,
	type CacheGrantRequest,
} from '../../packages/nx-cache/grants.ts'
import {
	defaultNxRemoteCacheServer,
	nxRemoteCacheTokenEnv,
} from '../nx-remote-cache-probe.ts'

export type GrantExchange = (
	requests: ReadonlyArray<CacheGrantRequest>,
) => Promise<unknown>

// Run the checked-in CLI with a fixed module. Kody's gateway resolves the
// credential and attaches it only on the approved host. No local secret read.
const moduleSource = `
import { credential } from 'kody:runtime'
export default async function main({requests}) {
	const client = await credential.named('${nxRemoteCacheTokenEnv}')
	const response = await client.fetch('${defaultNxRemoteCacheServer}${grantPath}', {
		method: 'POST', redirect: 'error',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(requests)
	})
	return response.ok ? await response.json() : response.status
}`
const cli = fileURLToPath(
	new URL('../../packages/cli/dist/bin.js', import.meta.url),
)

export function kodyGrantExchange(env: NodeJS.ProcessEnv): GrantExchange {
	return async (requests) => {
		// Parameters contain just the task hashes, verbs and upload digests.
		// Capture stdout privately. A CLI error may contain partial output.
		try {
			const { stdout } = await promisify(execFile)(
				process.execPath,
				[
					cli,
					'execute',
					'--org',
					'kody',
					'--json',
					'--code',
					moduleSource,
					'--params',
					JSON.stringify({ requests }),
				],
				{ env, encoding: 'utf8', timeout: 20_000, maxBuffer: 64 * 1024 },
			)
			const reply = JSON.parse(stdout)
			return reply?.isError === false ? reply.structuredContent?.result : null
		} catch {
			return null
		}
	}
}

export function cacheGrants(exchange: GrantExchange) {
	let disabled = false
	async function batch(specs: Array<CacheGrantRequest>) {
		const grants = new Map<string, string>()
		if (disabled || !specs.length) return grants
		const result = await exchange(specs).catch(() => null)
		if (
			!Array.isArray(result) ||
			result.length !== specs.length ||
			!specs.every((spec, i) => matchesGrant(result[i], spec))
		) {
			// Surface only known status codes. Never log the response or CLI error.
			if (!disabled) {
				const reason =
					result === 404
						? 'The deployed Nx cache Worker does not support grants.'
						: result === 429
							? 'The Nx cache grant request limit was reached.'
							: 'Kody could not grant access to the Nx cache. Check your Kody login and access to the cache credential.'
				console.warn(reason + ' Continuing locally.')
			}
			disabled = true
			return grants
		}
		for (const [i, spec] of specs.entries()) grants.set(spec.hash, result[i])
		return grants
	}

	// Nx issues concurrent GETs. Share the CLI startup, never the bearer.
	let pending:
		| { hashes: Set<string>; grants: Promise<Map<string, string>> }
		| undefined
	async function read(hash: string) {
		if (disabled || !/^[1-9]\d{0,19}$/.test(hash)) return
		if (!pending || pending.hashes.size >= maxGrants) {
			const hashes = new Set<string>()
			const grants = delay(20).then(() => {
				if (pending?.hashes === hashes) pending = undefined
				return batch(Array.from(hashes, (hash) => ({ method: 'GET', hash })))
			})
			pending = { hashes, grants }
		}
		pending.hashes.add(hash)
		return (await pending.grants).get(hash)
	}
	return { read, batch }
}
