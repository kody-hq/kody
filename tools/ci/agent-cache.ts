import { randomUUID } from 'node:crypto'
import {
	grantLifetimeMs,
	maxGrants,
	type CacheGrantRequest,
} from '../../packages/nx-cache/grants.ts'
import { MAX_ARTIFACT_BYTES } from '../../packages/nx-cache/handle-request.ts'
import { startLocalNxCacheServer } from '../../packages/nx-cache/local-server.ts'
import { createMemoryCacheStore } from '../../packages/nx-cache/memory-store.ts'
import {
	defaultNxRemoteCacheServer,
	nxRemoteCacheServerEnv,
	nxRemoteCacheTokenEnv,
	readProbeHash,
	writeProbeHash,
} from '../nx-remote-cache-probe.ts'
import { cacheGrants, type GrantExchange } from './kody-cache-grants.ts'
import type { readTaskEvidence } from './task-evidence.ts'

type Entries = ReturnType<typeof readTaskEvidence>
const uploadTimeoutMs = 30_000

// Children only get a loopback token. Kody issues short-lived grants for
// individual reads and, after the evidence checks, specific staged bytes.
export async function startAgentCache(
	exchange?: GrantExchange,
	request: typeof fetch = fetch,
) {
	const staging = createMemoryCacheStore()
	const grants = exchange && cacheGrants(exchange)
	const server = await startLocalNxCacheServer({
		token: randomUUID(),
		store: {
			putIfAbsent: staging.putIfAbsent,
			async get(hash) {
				if (hash === readProbeHash || hash === writeProbeHash || !grants)
					return staging.get(hash)
				try {
					const token = await grants.read(hash)
					if (!token) return null
					const reply = await request(
						`${defaultNxRemoteCacheServer}/v1/cache/${hash}`,
						{
							headers: { Authorization: `Bearer ${token}` },
							redirect: 'error',
							signal: AbortSignal.timeout(15_000),
						},
					)
					if (reply.status === 404) {
						await reply.body?.cancel()
						return null
					}
					const size = Number(reply.headers.get('content-length'))
					if (
						reply.status === 200 &&
						reply.body &&
						Number.isSafeInteger(size) &&
						size > 0 &&
						size <= MAX_ARTIFACT_BYTES
					) {
						// Headers can arrive before the connection drops. Only hand
						// complete artifacts to the loopback server.
						const body = await reply.arrayBuffer()
						if (body.byteLength === size) return { body, size }
					} else await reply.body?.cancel()
				} catch {
					// Fail open to execution, never to a passing verdict.
				}
				console.warn('The remote cache read failed. Nx will run the check.')
				return null
			},
		},
	})
	return {
		env: {
			[nxRemoteCacheServerEnv]: server.url,
			[nxRemoteCacheTokenEnv]: server.token,
		},
		close: server.close,
		async publish(
			tasks: Entries,
			tests?: { failures: number; retries: number },
		) {
			if (tests?.failures || tasks.some((task) => task.status !== 0))
				throw new Error('Refusing to publish a failed run.')
			const outcomes: Record<string, { result: string; at: string }> = {}
			// A flaky pass can satisfy the local test runner. Let CI check it
			// independently instead of distributing the retry as a clean pass.
			if (tests?.retries) {
				for (const task of tasks)
					outcomes[task.hash] = {
						result: 'retried',
						at: new Date().toISOString(),
					}
				return outcomes
			}
			// A slow test can outlive its read grant. Request fresh write grants
			// only now, for misses we have bytes for, and transfer three at a time.
			const misses = tasks.filter((task) => task.cacheStatus === 'cache-miss')
			async function upload(hash: string, token?: string) {
				const blob = await staging.get(hash)
				let result = !blob ? 'missing' : grants ? 'unavailable' : 'local'
				if (blob && token) {
					try {
						const body = await new Response(blob.body).arrayBuffer()
						const response = await request(
							`${defaultNxRemoteCacheServer}/v1/cache/${hash}`,
							{
								method: 'PUT',
								body,
								headers: {
									Authorization: `Bearer ${token}`,
									'Content-Type': 'application/octet-stream',
								},
								redirect: 'error',
								signal: AbortSignal.timeout(uploadTimeoutMs),
							},
						)
						result =
							response.status === 200
								? 'uploaded'
								: response.status === 409
									? 'exists'
									: 'rejected'
						await response.body?.cancel()
					} catch {
						result = 'unavailable'
					}
				}
				outcomes[hash] = { result, at: new Date().toISOString() }
			}
			while (misses.length) {
				const pending = misses.splice(0, maxGrants)
				let tokens: Map<string, string> | undefined
				let refreshAt = 0
				while (pending.length) {
					// Share one exchange on fast connections. Renew the remaining
					// grants before a slow wave could consume their lifetime.
					if (grants && (!tokens || Date.now() >= refreshAt)) {
						const specs: Array<CacheGrantRequest> = []
						for (const { hash } of pending) {
							const sha256 = await staging.checksum(hash)
							if (sha256) specs.push({ method: 'PUT', hash, sha256 })
						}
						refreshAt = Date.now() + grantLifetimeMs - uploadTimeoutMs
						tokens = await grants.batch(specs)
					}
					const wave = pending.splice(0, 3)
					await Promise.all(
						wave.map(({ hash }) => upload(hash, tokens?.get(hash))),
					)
				}
			}
			return outcomes
		},
	}
}
