import { expect, test } from 'vitest'
import { listMemoryDurableObjectStorage } from '#worker/test-support/memory-do-storage.ts'
import {
	createMcpClientOAuthProvider,
	McpOAuthReauthorizationRequiredError,
} from './client-id-metadata.ts'
import {
	isExpiredMcpOAuthStateRow,
	McpOAuthStateSweeper,
	mcpOAuthStateRetentionMs,
	mcpOAuthStateSweepIntervalMs,
	mcpOAuthStateSweepPageSize,
	mcpOAuthStateSweepSliceSize,
} from './oauth-state-sweep.ts'

const now = 1_800_000_000_000
const cutoff = now - mcpOAuthStateRetentionMs
const callbackUrl = 'https://kody.codes/account/mcp-servers/oauth/callback'
const cimdClientId = 'https://kody.codes/oauth/client-metadata.json'

function createMeteredStorage(initial: Record<string, unknown> = {}) {
	const values = new Map(Object.entries(initial))
	const meter = { rowsRead: 0, largestDelete: 0, deleted: [] as Array<string> }
	const storage = {
		get: async (key: string) => values.get(key),
		put: async (key: string, value: unknown) => void values.set(key, value),
		list: async (options?: DurableObjectListOptions) => {
			const page = listMemoryDurableObjectStorage(values, options)
			meter.rowsRead += page.size
			return page
		},
		delete: async (keys: string | Array<string>) => {
			const list = Array.isArray(keys) ? keys : [keys]
			meter.largestDelete = Math.max(meter.largestDelete, list.length)
			meter.deleted.push(...list)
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

async function sweepUntilDone(
	storage: DurableObjectStorage,
	serverIds: Array<string>,
	rowCount: number,
) {
	const sweeper = new McpOAuthStateSweeper(storage, () => now)
	const slices = Math.ceil(rowCount / mcpOAuthStateSweepSliceSize) + 2
	for (let slice = 0; slice < slices; slice++) {
		await sweeper.runSlice(() => serverIds)
	}
}

test('the sweep deletes expired state rows of registered servers and nothing else, for any mix of rows', async () => {
	const registered = ['server-1', 'server-2', 'state']
	for (let seed = 1; seed <= 100; seed++) {
		const random = createRandom(seed)
		const expected = new Set<string>()
		const rows: Record<string, unknown> = {
			'mcp-connection-events-pending': [],
			'mcp-read-snapshot': { servers: [] },
		}
		const ages = [
			0,
			cutoff - 1,
			cutoff,
			cutoff + 1,
			now - 11 * 60_000,
			now - 1_000,
			now,
			now + 60_000,
		]
		// `server-10` and `unregistered` are not swept; `state` is a server id.
		for (const serverId of [...registered, 'server-10', 'unregistered']) {
			const prefix = `/Kody/${serverId}/`
			rows[`${prefix}oauth_discovery`] = { issuer: 'as', createdAt: 0 }
			rows[`mcp-oauth-refresh-token/${serverId}`] = 'refresh'
			rows[`mcp-oauth-attempt/${serverId}`] = { clientId: 'c', createdAt: 0 }
			for (const clientId of ['dcr', cimdClientId, 'state', 'state/x', 'zz']) {
				// Lasting rows, with attempt-like fields a careless match would take.
				rows[`${prefix}${clientId}/token`] = {
					access_token: 'secret',
					nonce: 'token',
					serverId,
					createdAt: 0,
				}
				rows[`${prefix}${clientId}/client_info/`] = {
					client_id: clientId,
					createdAt: 0,
				}
				rows[`${prefix}${clientId}/code_verifier`] = 'legacy'
				for (let index = 0; index < random(4); index++) {
					const createdAt = ages[random(ages.length)]!
					rows[`${prefix}${clientId}/code_verifier/n${index}`] = {
						verifier: 'v',
						nonce: `n${index}`,
						serverId,
						createdAt,
					}
					rows[`${prefix}${clientId}/code_verifier_challenge/c${index}`] = {
						verifier: 'v',
						createdAt,
					}
				}
			}
			const count = [0, 3, 130, 300][random(4)]!
			for (let index = 0; index < count; index++) {
				const nonce = `n${seed}-${index}`
				const createdAt = ages[random(ages.length)]!
				const key = `${prefix}state/${nonce}`
				rows[key] = { nonce, serverId, createdAt }
				if (registered.includes(serverId) && createdAt < cutoff) {
					expected.add(key)
				}
			}
			// Under `state/` by name only: never the SDK's record for that key.
			rows[`${prefix}state/other-nonce`] = {
				nonce: 'not-the-key',
				serverId,
				createdAt: 0,
			}
			rows[`${prefix}state/other-server`] = {
				nonce: 'other-server',
				serverId: 'someone-else',
				createdAt: 0,
			}
			rows[`${prefix}state/no-age`] = { nonce: 'no-age', serverId }
			rows[`${prefix}state/text-age`] = {
				nonce: 'text-age',
				serverId,
				createdAt: '0',
			}
			rows[`${prefix}state/nan-age`] = {
				nonce: 'nan-age',
				serverId,
				createdAt: Number.NaN,
			}
			rows[`${prefix}state/sealed`] = 'v2.iv.ciphertext'
			rows[`${prefix}state/list`] = [{ nonce: 'list', serverId, createdAt: 0 }]
			rows[`${prefix}state/empty`] = null
			rows[`${prefix}state/deeper/token`] = {
				nonce: 'token',
				serverId,
				createdAt: 0,
			}
		}
		const { storage, values, meter } = createMeteredStorage(rows)
		await sweepUntilDone(storage, registered, Object.keys(rows).length)
		expect({ seed, deleted: [...meter.deleted].sort() }).toEqual({
			seed,
			deleted: [...expected].sort(),
		})
		expect(values.size).toBe(Object.keys(rows).length - expected.size)
		expect(meter.largestDelete).toBeLessThanOrEqual(mcpOAuthStateSweepPageSize)
	}
})

test('a row is expired only strictly after the retention, and only as the record of its own key', () => {
	const row = (createdAt: unknown) => ({
		nonce: 'n',
		serverId: 'server-1',
		createdAt,
	})
	const expired = (key: string, value: unknown, serverId = 'server-1') =>
		isExpiredMcpOAuthStateRow({ serverId, key, value, now })
	const key = '/Kody/server-1/state/n'
	expect(expired(key, row(cutoff - 1))).toBe(true)
	expect(expired(key, row(cutoff))).toBe(false)
	// The SDK itself gives up on an attempt after 10 minutes.
	expect(expired(key, row(now - 11 * 60_000))).toBe(false)
	expect(expired(key, row(now))).toBe(false)
	expect(expired(key, row(undefined))).toBe(false)
	expect(expired(key, row('0'))).toBe(false)
	expect(expired(key, row(Number.NEGATIVE_INFINITY))).toBe(false)
	expect(expired(key, { ...row(0), nonce: 'm' })).toBe(false)
	expect(expired(key, { ...row(0), access_token: 'secret' })).toBe(false)
	expect(expired(key, { nonce: 'n', createdAt: 0 })).toBe(false)
	expect(expired(key, { ...row(0), serverId: 'server-2' })).toBe(false)
	expect(expired(key, row(0), 'server-2')).toBe(false)
	expect(expired('/Kody/server-1/state/n/token', row(0))).toBe(false)
	expect(expired('/Kody/server-1/state/', row(0))).toBe(false)
	expect(expired('/Kody/server-1/n', row(0))).toBe(false)
	expect(expired('/Kody/server-1/client/code_verifier/n', row(0))).toBe(false)
	expect(expired('/Kody/server-10/state/n', row(0))).toBe(false)
	expect(mcpOAuthStateRetentionMs).toBe(24 * 60 * 60 * 1_000)
})

test('the sweep works in bounded slices, shares overlapping calls, then rests', async () => {
	const backlog = mcpOAuthStateSweepSliceSize + 500
	const rows: Record<string, unknown> = {
		'/Kody/server-1/client/token': { access_token: 'kept' },
		'/Kody/server-1/state/young': {
			nonce: 'young',
			serverId: 'server-1',
			createdAt: now - 60_000,
		},
	}
	for (let index = 0; index < backlog; index++) {
		const nonce = `old${index}`
		rows[`/Kody/server-1/state/${nonce}`] = {
			nonce,
			serverId: 'server-1',
			createdAt: 0,
		}
	}
	const { storage, values, meter } = createMeteredStorage(rows)
	let time = now
	const sweeper = new McpOAuthStateSweeper(storage, () => time)
	const slice = () => sweeper.runSlice(() => ['server-1'])

	await Promise.all([slice(), slice()])
	expect(meter.rowsRead).toBe(mcpOAuthStateSweepSliceSize)
	expect(values.size).toBe(2 + 500)
	await slice()
	expect([...values.keys()].sort()).toEqual([
		'/Kody/server-1/client/token',
		'/Kody/server-1/state/young',
	])
	expect(meter.largestDelete).toBe(mcpOAuthStateSweepPageSize)

	// A finished pass rests, then one small list per server starts the next.
	meter.rowsRead = 0
	await slice()
	expect(meter.rowsRead).toBe(0)
	time += mcpOAuthStateSweepIntervalMs
	await slice()
	expect(meter.rowsRead).toBe(1)
	expect(values.size).toBe(2)

	// The young row is deleted once it is past the retention itself.
	time = now + mcpOAuthStateRetentionMs + mcpOAuthStateSweepIntervalMs
	await slice()
	expect([...values.keys()]).toEqual(['/Kody/server-1/client/token'])
})

test('a storage failure neither fails the call nor stops the other servers', async () => {
	const { storage, values } = createMeteredStorage({
		'/Kody/server-1/state/a': {
			nonce: 'a',
			serverId: 'server-1',
			createdAt: 0,
		},
		'/Kody/server-2/state/b': {
			nonce: 'b',
			serverId: 'server-2',
			createdAt: 0,
		},
	})
	const list = storage.list.bind(storage)
	storage.list = (async (options?: DurableObjectListOptions) => {
		if (options?.prefix?.startsWith('/Kody/broken/')) {
			throw new Error('unreadable')
		}
		return list(options)
	}) as typeof storage.list
	const remove = storage.delete.bind(storage) as (
		keys: Array<string>,
	) => Promise<number>
	storage.delete = (async (keys: Array<string>) => {
		if (keys.some((key) => key.startsWith('/Kody/server-1/'))) {
			throw new Error('delete refused')
		}
		return remove(keys)
	}) as typeof storage.delete
	await expect(
		new McpOAuthStateSweeper(storage, () => now).runSlice(() => [
			'broken',
			'server-1',
			'server-2',
		]),
	).resolves.toBeUndefined()
	expect([...values.keys()]).toEqual(['/Kody/server-1/state/a'])
	await expect(
		new McpOAuthStateSweeper(storage, () => now).runSlice(() => {
			throw new Error('no server table')
		}),
	).resolves.toBeUndefined()
})

function attemptProvider(input: { personId: string | null }) {
	const metered = createMeteredStorage()
	const provider = createMcpClientOAuthProvider(metered.storage, callbackUrl, {
		resolveLiveServerIdentity: async () => ({
			serverId: 'server-1',
			serverUrl: 'https://mcp.test/mcp',
			clientId: 'client-1',
			ownerOrgId: input.personId ? 'org-1' : null,
			personId: input.personId,
			name: 'docs',
		}),
	})
	provider.serverId = 'server-1'
	provider.clientId = 'client-1'
	return { ...metered, provider }
}

test('an authorization nobody can finish leaves no attempt rows', async () => {
	const refused = attemptProvider({ personId: null })
	await expect(refused.provider.state()).rejects.toBeInstanceOf(
		McpOAuthReauthorizationRequiredError,
	)
	expect(refused.values.size).toBe(0)

	const failing = attemptProvider({ personId: 'person-1' })
	const state = await failing.provider.state()
	await failing.provider.saveCodeVerifier('verifier')
	const challengeKey = [...failing.values.keys()].find((key) =>
		key.includes('/code_verifier_challenge/'),
	)!
	const authUrl = new URL('https://as.test/authorize')
	authUrl.searchParams.set('client_id', 'client-1')
	authUrl.searchParams.set('state', state)
	authUrl.searchParams.set(
		'code_challenge',
		challengeKey.slice(challengeKey.lastIndexOf('/') + 1),
	)
	// A second, live attempt of the same client must survive the cleanup.
	const otherState = await failing.provider.state()
	const put = failing.storage.put
	failing.storage.put = (async (key: string, value: unknown) => {
		if (key.startsWith('mcp-oauth-attempt/')) throw new Error('disk full')
		return put(key, value)
	}) as typeof failing.storage.put
	await expect(
		failing.provider.redirectToAuthorization(authUrl),
	).rejects.toThrow('disk full')
	expect(failing.provider.authUrl).toBeUndefined()
	expect([...failing.values.keys()]).toEqual([
		`/Kody/server-1/state/${otherState.split('.')[0]}`,
	])
})
