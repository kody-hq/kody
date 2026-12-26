import { DurableObjectOAuthClientProvider } from 'agents/mcp/do-oauth-client-provider'
import { expect, test } from 'vitest'
import { listMemoryDurableObjectStorage } from '#worker/test-support/memory-do-storage.ts'
import { createMcpClientOAuthProvider } from './client-id-metadata.ts'
import {
	classifyMcpOAuthStorageKey,
	listMcpOAuthServerRowsWithoutAttempts,
	mcpOAuthClientIdOverlapsAttemptRanges,
} from './oauth-attempt-storage.ts'
import { clientIdFromMcpOAuthTokenStorageKey } from './oauth-token-recovery.ts'

const prefix = '/Kody/server-1/'
const cimdClientId = 'https://kody.codes/oauth/client-metadata.json'
const callbackUrl = 'https://kody.codes/account/mcp-servers/oauth/callback'

function createMeteredStorage(initial: Record<string, unknown> = {}) {
	const values = new Map(Object.entries(initial))
	const meter = { rowsRead: 0, writes: 0 }
	const storage = {
		get: async (key: string) => values.get(key),
		put: async (key: string, value: unknown) => {
			meter.writes++
			values.set(key, value)
		},
		list: async (options?: DurableObjectListOptions) => {
			const page = listMemoryDurableObjectStorage(values, options)
			meter.rowsRead += page.size
			return page
		},
		delete: async (keys: string | Array<string>) => {
			meter.writes++
			const list = Array.isArray(keys) ? keys : [keys]
			return list.filter((key) => values.delete(key)).length
		},
	} as unknown as DurableObjectStorage
	return { storage, values, meter }
}

/** Deterministic pseudo-random numbers, so a failure can be replayed. */
function createRandom(seed: number) {
	let state = seed
	return (below: number) => {
		state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
		return state % below
	}
}

/** What the hub read before: the whole prefix, then drop the SDK's attempts. */
async function fullListWithoutAttempts(storage: DurableObjectStorage) {
	const full = await storage.list({ prefix })
	return [...full].filter(([key, value]) => {
		if (classifyMcpOAuthStorageKey(prefix, key) !== 'attempt') return true
		const row = value as { createdAt?: unknown } | null
		return typeof row?.createdAt !== 'number'
	})
}

test('the Agents SDK builds exactly the keys this layout names', () => {
	const provider = new DurableObjectOAuthClientProvider(
		createMeteredStorage().storage,
		'Kody',
		callbackUrl,
	)
	provider.serverId = 'server-1'
	const kinds = (clientId: string) => ({
		token: classifyMcpOAuthStorageKey(prefix, provider.tokenKey(clientId)),
		clientInfo: classifyMcpOAuthStorageKey(
			prefix,
			provider.clientInfoKey(clientId),
		),
		discovery: classifyMcpOAuthStorageKey(prefix, provider.discoveryStateKey()),
		legacyVerifier: classifyMcpOAuthStorageKey(
			prefix,
			provider.codeVerifierKey(clientId),
		),
		state: classifyMcpOAuthStorageKey(prefix, provider.stateKey('nonce')),
		stateVerifier: classifyMcpOAuthStorageKey(
			prefix,
			provider.stateCodeVerifierKey(clientId, 'nonce'),
		),
		challengeVerifier: classifyMcpOAuthStorageKey(
			prefix,
			provider.challengeCodeVerifierKey(clientId, 'challenge'),
		),
	})
	for (const clientId of ['dcr-client', cimdClientId, '0', 'zz']) {
		expect({ clientId, ...kinds(clientId) }).toEqual({
			clientId,
			token: 'token',
			clientInfo: 'client-info',
			discovery: 'discovery',
			legacyVerifier: 'legacy-code-verifier',
			state: 'attempt',
			stateVerifier: 'attempt',
			challengeVerifier: 'attempt',
		})
	}
	expect(provider.stateKey('nonce').startsWith(prefix)).toBe(true)
	expect(classifyMcpOAuthStorageKey(prefix, `${prefix}new_sdk_row`)).toBe(
		'unknown',
	)
	expect(classifyMcpOAuthStorageKey(prefix, '/Kody/server-10/a/token')).toBe(
		'unknown',
	)
})

test('the result equals a full list without attempts, for any mix of clients, attempts and unknown rows', async () => {
	const clientIds = [
		'0-dcr',
		'Iv1.abc',
		cimdClientId,
		'rstate',
		'state-like',
		'stats',
		'zz-dcr',
		'~last',
	]
	for (let seed = 1; seed <= 200; seed++) {
		const random = createRandom(seed)
		const rows: Record<string, unknown> = {
			'/Kody/server-10/other/token': { access_token: 'another server' },
			'/Kody/server-1': 'not under the prefix',
			'mcp-oauth-refresh-token/server-1': 'sidecar',
		}
		if (random(4) > 0) rows[`${prefix}oauth_discovery`] = { issuer: 'as' }
		const attempts = () => [0, 0, 1, 15, 16, 17, 40, 300][random(8)]!
		for (let index = 0, count = attempts(); index < count; index++) {
			const nonce = `n${seed}-${index}`
			rows[`${prefix}state/${nonce}`] = {
				nonce,
				serverId: 'server-1',
				createdAt: index,
			}
		}
		for (const clientId of clientIds) {
			if (random(3) === 0) continue
			if (random(2))
				rows[`${prefix}${clientId}/token`] = { access_token: clientId }
			if (random(2))
				rows[`${prefix}${clientId}/client_info/`] = { client_id: clientId }
			if (random(5) === 0) rows[`${prefix}${clientId}/code_verifier`] = 'legacy'
			if (random(5) === 0)
				rows[`${prefix}${clientId}/sdk_future_row`] = { a: 1 }
			for (const range of ['code_verifier', 'code_verifier_challenge']) {
				for (let index = 0, count = attempts(); index < count; index++) {
					rows[`${prefix}${clientId}/${range}/v${index}`] = {
						verifier: 'v',
						createdAt: index,
					}
				}
			}
		}
		// Rows that only look like attempts by name are kept, wherever they sort.
		if (random(3) === 0) rows[`${prefix}state/~unrecognized`] = { other: 1 }
		if (random(3) === 0) rows[`${prefix}state/!unrecognized`] = 'text'
		if (random(3) === 0) {
			rows[`${prefix}${cimdClientId}/code_verifier/~unrecognized`] = null
		}

		const { storage } = createMeteredStorage(rows)
		const lasting = await listMcpOAuthServerRowsWithoutAttempts(storage, prefix)
		expect({ seed, rows: [...lasting] }).toEqual({
			seed,
			rows: await fullListWithoutAttempts(storage),
		})
		const tokenClients = (keys: Iterable<string>) =>
			[...keys]
				.map((key) =>
					clientIdFromMcpOAuthTokenStorageKey({
						clientName: 'Kody',
						serverId: 'server-1',
						key,
					}),
				)
				.filter(Boolean)
		expect({ seed, clients: tokenClients(lasting.keys()) }).toEqual({
			seed,
			clients: tokenClients((await storage.list({ prefix })).keys()),
		})
	}
})

test('reads do not grow with abandoned attempts', async () => {
	const reads: Array<number> = []
	for (const attempts of [100, 50_000]) {
		const rows: Record<string, unknown> = {
			[`${prefix}oauth_discovery`]: { issuer: 'as' },
		}
		for (const clientId of ['0-dcr', cimdClientId, 'zz-dcr']) {
			rows[`${prefix}${clientId}/token`] = { access_token: clientId }
			rows[`${prefix}${clientId}/client_info/`] = { client_id: clientId }
		}
		for (let index = 0; index < attempts; index++) {
			const nonce = `n${index}`
			rows[`${prefix}state/${nonce}`] = {
				nonce,
				serverId: 'server-1',
				createdAt: 0,
			}
			rows[`${prefix}${cimdClientId}/code_verifier_challenge/${nonce}`] = {
				verifier: 'v',
				createdAt: 0,
			}
		}
		const { storage, meter } = createMeteredStorage(rows)
		const lasting = await listMcpOAuthServerRowsWithoutAttempts(storage, prefix)
		expect(lasting.size).toBe(7)
		expect(meter.writes).toBe(0)
		reads.push(meter.rowsRead)
	}
	expect(reads[0]).toBeLessThanOrEqual(64)
	expect(reads[1]).toBe(reads[0])
})

test('a range the SDK no longer fills with attempts is read in full, not stepped over', async () => {
	const rows: Record<string, unknown> = {}
	for (let index = 0; index < 100; index++) {
		// Same names as today, another shape: for example a future SDK row.
		rows[`${prefix}state/${String(index).padStart(3, '0')}`] = { grant: index }
	}
	rows[`${prefix}zz/token`] = { access_token: 'zz' }
	const { storage } = createMeteredStorage(rows)
	const lasting = await listMcpOAuthServerRowsWithoutAttempts(storage, prefix)
	expect([...lasting]).toEqual([...(await storage.list({ prefix }))])
})

test('a client whose id overlaps an attempt range gets the full list', async () => {
	for (const clientId of [
		'state',
		'state/tenant',
		'tenant/code_verifier',
		'tenant/code_verifier/app',
		'tenant/code_verifier_challenge/app',
	]) {
		expect([clientId, mcpOAuthClientIdOverlapsAttemptRanges(clientId)]).toEqual(
			[clientId, true],
		)
		const rows: Record<string, unknown> = {
			[`${prefix}${clientId}/token`]: { access_token: 'overlapping' },
		}
		for (let index = 0; index < 40; index++) {
			const nonce = `n${index}`
			rows[`${prefix}state/${nonce}`] = {
				nonce,
				serverId: 'server-1',
				createdAt: 0,
			}
			rows[`${prefix}tenant/code_verifier/${nonce}`] = {
				verifier: 'v',
				createdAt: 0,
			}
			rows[`${prefix}tenant/code_verifier_challenge/${nonce}`] = {
				verifier: 'v',
				createdAt: 0,
			}
		}
		const { storage, values } = createMeteredStorage(rows)
		const lasting = await listMcpOAuthServerRowsWithoutAttempts(
			storage,
			prefix,
			[clientId],
		)
		expect([...lasting.keys()]).toContain(`${prefix}${clientId}/token`)

		// Through the provider: signing out still deletes that client's token.
		const provider = createMcpClientOAuthProvider(storage, callbackUrl)
		provider.serverId = 'server-1'
		provider.clientId = clientId
		await provider.invalidateCredentials('tokens')
		expect([...values.keys()]).not.toContain(`${prefix}${clientId}/token`)
	}
	for (const clientId of [
		'stateful',
		'rstate',
		cimdClientId,
		'code_verifier',
	]) {
		expect([clientId, mcpOAuthClientIdOverlapsAttemptRanges(clientId)]).toEqual(
			[clientId, false],
		)
	}
})
