import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, expect, test, vi } from 'vitest'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { silenceExpectedConsoleWarns } from '#worker/test-support/console-spies.ts'
import { mcpClientHubDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import {
	classifyMcpOAuthStorageKey,
	listMcpOAuthServerRowsWithoutAttempts,
	type McpOAuthStorageKeyKind,
} from './oauth-attempt-storage.ts'
import { mcpOAuthDiscoveryAdvertisesRefresh } from './oauth-token-recovery.ts'
import {
	createSealedMcpOAuthStorage,
	openMcpOAuthStorageValue,
	sealMcpOAuthStorageValue,
} from './sealed-oauth-storage.ts'

const origin = 'https://mcp.example.com'
const callbackUrl = 'https://kody.codes/account/mcp-servers/oauth/callback'
const serverId = 'server-1'
const prefix = `/Kody/${serverId}/`
const actor = { ownerOrgId: 'org-1', personId: 'person-1' }

afterEach(() => {
	vi.unstubAllGlobals()
})

/**
 * An OAuth-protected MCP server. It accepts one access token at a time, so a
 * test can expire the token (forcing a refresh) or revoke the whole grant.
 */
function stubOAuthMcpServer(scopes?: Array<string>) {
	silenceExpectedConsoleWarns([
		/\[mcp-sdk\]/,
		/\[MCPClientManager\]/,
		/mcp oauth/,
		/mcp discover/,
		/mcp connect/,
	])
	const server = {
		accepted: null as string | null,
		refreshable: null as string | null,
		issued: 0,
		grant: scopes?.join(' '),
		requests: [] as Array<string>,
	}
	const issue = () => {
		server.issued++
		server.accepted = `access-${server.issued}`
		server.refreshable = `refresh-${server.issued}`
		return Response.json({
			access_token: server.accepted,
			refresh_token: server.refreshable,
			token_type: 'Bearer',
			scope: server.grant,
			expires_in: 3600,
		})
	}
	vi.stubGlobal(
		'fetch',
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input, init)
			const url = new URL(request.url)
			if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
				return Response.json({
					resource: `${origin}/mcp`,
					authorization_servers: [origin],
					scopes_supported: scopes ? [...scopes, 'publish'] : undefined,
				})
			}
			if (url.pathname.startsWith('/.well-known/')) {
				return Response.json({
					issuer: origin,
					authorization_endpoint: `${origin}/authorize`,
					token_endpoint: `${origin}/token`,
					response_types_supported: ['code'],
					grant_types_supported: ['authorization_code', 'refresh_token'],
					code_challenge_methods_supported: ['S256'],
					client_id_metadata_document_supported: true,
				})
			}
			if (url.pathname === '/token') {
				const form = new URLSearchParams(await request.text())
				const grant = form.get('grant_type')
				server.requests.push(`token ${grant}`)
				if (grant === 'authorization_code' && form.get('code') === 'good') {
					return issue()
				}
				if (
					grant === 'refresh_token' &&
					server.refreshable !== null &&
					form.get('refresh_token') === server.refreshable
				) {
					return issue()
				}
				return Response.json({ error: 'invalid_grant' }, { status: 400 })
			}
			const bearer = request.headers.get('Authorization')
			if (!server.accepted || bearer !== `Bearer ${server.accepted}`) {
				return new Response('', {
					status: 401,
					headers: {
						'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
					},
				})
			}
			if (request.method !== 'POST') return new Response('', { status: 405 })
			const message = (await request.json()) as {
				id?: number
				method: string
				params?: { protocolVersion?: string }
			}
			if (message.id === undefined) return new Response('', { status: 202 })
			const result =
				message.method === 'initialize'
					? {
							protocolVersion: message.params?.protocolVersion,
							capabilities: { tools: {} },
							serverInfo: { name: 'docs', version: '1' },
						}
					: message.method === 'tools/list'
						? { tools: [] }
						: null
			return Response.json(
				result
					? { jsonrpc: '2.0', id: message.id, result }
					: {
							jsonrpc: '2.0',
							id: message.id,
							error: { code: -32601, message: 'Method not found' },
						},
			)
		},
	)
	return server
}

function createHub() {
	const name = mcpClientHubDurableObjectName(
		ownerIdFromStored(`hub-layout-${crypto.randomUUID()}`),
	)
	return {
		name,
		hub: env.MCP_CLIENT_HUB.get(env.MCP_CLIENT_HUB.idFromName(name)),
	}
}
type TestHub = ReturnType<typeof createHub>['hub']

/** Every storage key the hub and the SDK touch, by operation. */
type StorageLog = {
	touched: Set<string>
	listed: Set<string>
	/** Attempt names in the order they were first written. */
	names: Array<string>
}

/** Call again after each eviction: a new hub instance has a new storage. */
async function recordStorage(hub: TestHub, log: StorageLog) {
	await runInDurableObject(hub, (_instance, state) => {
		const storage = state.storage
		const touch = (keys: unknown) => {
			if (typeof keys === 'string') log.touched.add(keys)
			else if (Array.isArray(keys)) for (const key of keys) touch(key)
			else if (keys && typeof keys === 'object') touch(Object.keys(keys))
		}
		const name = (keys: unknown) => {
			if (typeof keys !== 'string') {
				if (keys && typeof keys === 'object') Object.keys(keys).forEach(name)
				return
			}
			if (classifyMcpOAuthStorageKey(prefix, keys) !== 'attempt') return
			const last = keys.slice(keys.lastIndexOf('/') + 1)
			if (!log.names.includes(last)) log.names.push(last)
		}
		const get = storage.get.bind(storage) as (...args: Array<unknown>) => never
		const put = storage.put.bind(storage) as (...args: Array<unknown>) => never
		const remove = storage.delete.bind(storage) as (
			...args: Array<unknown>
		) => never
		const list = storage.list.bind(storage)
		storage.get = ((...args: Array<unknown>) => {
			touch(args[0])
			return get(...args)
		}) as typeof storage.get
		storage.put = ((...args: Array<unknown>) => {
			touch(args[0])
			name(args[0])
			return put(...args)
		}) as typeof storage.put
		storage.delete = ((...args: Array<unknown>) => {
			touch(args[0])
			return remove(...args)
		}) as typeof storage.delete
		storage.list = (async (options?: DurableObjectListOptions) => {
			log.listed.add(options?.prefix ?? options?.start ?? '')
			const page = await list(options)
			touch([...page.keys()])
			return page
		}) as typeof storage.list
	})
}

/** Stored rows of the server, opened, with their SDK keys. */
async function readServerRows(hub: TestHub, name: string) {
	return runInDurableObject(hub, async (_instance, state) => {
		const rows: Record<string, unknown> = {}
		for (const [key, value] of await state.storage.list({ prefix })) {
			rows[key] = await openMcpOAuthStorageValue({
				env,
				ownerId: name,
				key,
				value,
			})
		}
		return rows
	})
}

/** Replace what differs between two runs: random names and clock readings. */
function normalize(value: unknown, log: StorageLog) {
	let text = JSON.stringify(value)
	log.names.forEach((name, index) => {
		text = text.replaceAll(name, `<attempt-${index}>`)
	})
	return JSON.parse(
		text
			.replace(
				/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
				'<uuid>',
			)
			.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<date>')
			.replace(/\b1[6-9]\d{11}\b/g, '0')
			.replace(/"verifier":"[^"]+"/g, '"verifier":"<verifier>"')
			.replace(/code_challenge=[\w-]+/g, 'code_challenge=<challenge>'),
	) as unknown
}

const cimdClientId = 'https://kody.codes/oauth/client-metadata.json'

/** Attempts nobody finished, as the SDK leaves them, in every attempt range. */
async function seedAbandonedAttempts(
	hub: TestHub,
	name: string,
	count: number,
) {
	await runInDurableObject(hub, async (_instance, state) => {
		const rows: Record<string, unknown> = {}
		for (let index = 0; index < count; index++) {
			const nonce = `abandoned-${index}`
			const verifier = { verifier: `abandoned-verifier-${index}`, createdAt: 0 }
			for (const [key, value] of [
				[`${prefix}state/${nonce}`, { nonce, serverId, createdAt: 0 }],
				[`${prefix}${cimdClientId}/code_verifier/${nonce}`, verifier],
				[`${prefix}${cimdClientId}/code_verifier_challenge/${nonce}`, verifier],
			] as const) {
				rows[key] = await sealMcpOAuthStorageValue({
					env,
					ownerId: name,
					key,
					value,
				})
			}
		}
		const keys = Object.keys(rows)
		for (let at = 0; at < keys.length; at += 100) {
			await state.storage.put(
				Object.fromEntries(
					keys.slice(at, at + 100).map((key) => [key, rows[key]]),
				),
			)
		}
	})
}

/**
 * What a full list of the server returns next to what the hub reads now, on
 * the rows the real SDK has stored at this moment.
 */
async function compareReads(hub: TestHub, name: string) {
	return runInDurableObject(hub, async (_instance, state) => {
		const storage = createSealedMcpOAuthStorage({
			storage: state.storage,
			env,
			resolveOwnerId: () => name,
		})
		const full = await storage.list({ prefix })
		const lasting = await listMcpOAuthServerRowsWithoutAttempts(storage, prefix)
		const view = (rows: Map<string, unknown>) => ({
			tokenKeys: [...rows.keys()].filter((key) => key.endsWith('/token')),
			advertisesRefresh: [...rows.values()].some(
				mcpOAuthDiscoveryAdvertisesRefresh,
			),
		})
		return {
			before: {
				rows: [...full].filter(
					([key]) => classifyMcpOAuthStorageKey(prefix, key) !== 'attempt',
				),
				...view(full),
			},
			now: { rows: [...lasting], ...view(lasting) },
		}
	})
}

/**
 * A whole sign-in life: start, the callback, a token refresh, a revoked grant
 * seen by background calls, a reconnect by the person, a callback with an
 * unknown state, one with a refused code, the second sign-in, and removal.
 */
async function runSignInLife(input: { abandonedAttempts: number }) {
	const server = stubOAuthMcpServer()
	const { hub, name } = createHub()
	const log: StorageLog = { touched: new Set(), listed: new Set(), names: [] }
	const steps: Array<[string, unknown]> = []
	const step = async (label: string, run: () => Promise<unknown>) => {
		const outcome = await run().then(
			(value) => value,
			(error: unknown) => ({ threw: String(error) }),
		)
		const reads = await compareReads(hub, name)
		expect({ label, ...reads.now }).toEqual({ label, ...reads.before })
		const rows = Object.fromEntries(
			Object.entries(await readServerRows(hub, name)).filter(
				([key]) => !key.includes('abandoned-'),
			),
		)
		steps.push([label, { outcome, rows }])
		return outcome
	}
	const restart = async () => {
		await evictDurableObject(hub)
		await recordStorage(hub, log)
	}
	const stateOf = (result: unknown) =>
		new URL((result as { authUrl: string }).authUrl).searchParams.get('state')
	const callback = (state: string | null, code: string) =>
		hub.handleOAuthCallback({
			url: `${callbackUrl}?code=${code}&state=${state}`,
			callbackUrl,
			actor,
		})
	const reconnect = () => hub.reconnectServer({ serverId, callbackUrl, actor })

	await seedAbandonedAttempts(hub, name, input.abandonedAttempts)
	await recordStorage(hub, log)
	const added = await step('add', () =>
		hub.addServer({
			serverId,
			name: 'docs',
			url: `${origin}/mcp`,
			callbackUrl,
			actor,
		}),
	)
	await step('peek while pending', () => hub.peekServers())
	await step('callback', () => callback(stateOf(added), 'good'))
	await step('snapshot', () => hub.getSnapshot())

	server.accepted = null
	await restart()
	await step('snapshot after the access token expired', () => hub.getSnapshot())

	server.accepted = null
	server.refreshable = null
	await restart()
	await step('snapshot after the grant was revoked', () => hub.getSnapshot())
	await step('peek', () => hub.peekServers())
	await step('tool call', () =>
		hub.callTool({ serverId, toolName: 'search', args: {} }),
	)
	await restart()
	await step('snapshot on a cold hub', () => hub.getSnapshot())

	await step('reconnect by the person', reconnect)
	await step('callback with an unknown state', () =>
		callback(`unknown.${serverId}`, 'good'),
	)
	const second = await step('reconnect again', reconnect)
	await step('callback with a refused code', () =>
		callback(stateOf(second), 'bad'),
	)
	const third = await step('reconnect a third time', reconnect)
	await step('second sign-in', () => callback(stateOf(third), 'good'))
	await step('snapshot when signed in again', () => hub.getSnapshot())
	await step('remove', () => hub.removeServer({ serverId }))

	return {
		log,
		transcript: normalize({ steps, requests: server.requests }, log),
	}
}

test('scoped cold renewals keep the reduced grant after partial and complete SDK token loss', async () => {
	const oauthScopes = ['read', 'edit']
	const server = stubOAuthMcpServer(oauthScopes)
	const { hub, name } = createHub()
	const added = await hub.addScopedServer({
		serverId,
		name: 'docs',
		url: origin + '/mcp',
		callbackUrl,
		actor,
		oauthScopes,
	})
	const query = new URL(added.authUrl!).searchParams
	expect(query.getAll('scope')).toEqual(['read edit'])
	const outcome = await hub.handleOAuthCallback({
		url: callbackUrl + '?code=good&state=' + query.get('state'),
		callbackUrl,
		actor,
	})
	expect(outcome.authSuccess).toBe(true)
	const summary = async () => (await hub.getSnapshot()).servers[0]
	expect(await summary()).toMatchObject({
		state: 'ready',
		oauthScopes: { requested: oauthScopes, granted: oauthScopes },
	})
	server.accepted = null
	server.grant = 'read'
	await evictDurableObject(hub)
	expect(await summary()).toMatchObject({
		state: 'ready',
		oauthScopes: { granted: ['read'] },
	})
	const key = prefix + cimdClientId + '/token'
	expect((await readServerRows(hub, name))[key]).toMatchObject({
		scope: 'read',
	})
	await runInDurableObject(hub, async (_instance, state) => {
		await state.storage.delete(key)
	})
	server.accepted = null
	server.grant = undefined
	await evictDurableObject(hub)
	expect(await summary()).toMatchObject({
		state: 'ready',
		oauthScopes: { granted: ['read'] },
		hasRefreshToken: true,
	})
	expect(server.requests).toEqual([
		'token authorization_code',
		'token refresh_token',
		'token refresh_token',
	])
	expect((await readServerRows(hub, name))[key]).toMatchObject({
		scope: 'read',
		refresh_token: 'refresh-3',
	})
	// The SDK may retain only the access token and scope after a refresh.
	const partial = (await readServerRows(hub, name))[key] as Record<
		string,
		unknown
	>
	delete partial.refresh_token
	await runInDurableObject(hub, async (_instance, state) => {
		const storage = createSealedMcpOAuthStorage({
			storage: state.storage,
			env,
			resolveOwnerId: () => name,
		})
		await storage.put(key, partial)
	})
	server.accepted = null
	await evictDurableObject(hub)
	expect(await summary()).toMatchObject({
		state: 'ready',
		oauthScopes: { granted: ['read'] },
		hasRefreshToken: true,
	})
	expect((await readServerRows(hub, name))[key]).toMatchObject({
		scope: 'read',
		refresh_token: 'refresh-4',
	})
	await hub.removeServer({ serverId })
})

test('a whole sign-in life touches only OAuth keys the hub knows', async () => {
	const { log } = await runSignInLife({ abandonedAttempts: 0 })
	const kinds = new Map<McpOAuthStorageKeyKind, Array<string>>()
	for (const key of log.touched) {
		if (!key.startsWith(prefix)) continue
		const kind = classifyMcpOAuthStorageKey(prefix, key)
		kinds.set(kind, [...(kinds.get(kind) ?? []), key])
	}
	// An SDK upgrade that stores a new kind of row fails here. Decide whether
	// it is an attempt before `listMcpOAuthServerRowsWithoutAttempts` may step
	// over it. Until then it is returned like any lasting row.
	expect(kinds.get('unknown') ?? []).toEqual([])
	expect([...kinds.keys()].sort()).toEqual([
		'attempt',
		'client-info',
		'discovery',
		'token',
	])
	const attemptRanges = new Set(
		(kinds.get('attempt') ?? []).map((key) =>
			key
				.slice(prefix.length, key.lastIndexOf('/') + 1)
				.replace(cimdClientId, '<client>'),
		),
	)
	expect([...attemptRanges].sort()).toEqual([
		'<client>/code_verifier/',
		'<client>/code_verifier_challenge/',
		'state/',
	])
	// The SDK itself lists only inside its two verifier ranges. The hub lists
	// the server prefix, whole or in pages that jump an attempt range.
	const listed = [...log.listed]
		.filter((start) => start.startsWith(prefix))
		.map((start) => start.replace(cimdClientId, '<client>'))
	expect(listed).toContain(`${prefix}<client>/code_verifier_challenge/`)
	expect(
		listed.filter(
			(start) =>
				![
					prefix,
					`${prefix}state0`,
					`${prefix}<client>/code_verifier/`,
					`${prefix}<client>/code_verifier0`,
					`${prefix}<client>/code_verifier_challenge/`,
					`${prefix}<client>/code_verifier_challenge0`,
				].includes(start),
		),
	).toEqual([])
})

test('a backlog of abandoned attempts changes nothing a person or a caller can see', async () => {
	const clean = await runSignInLife({ abandonedAttempts: 0 })
	const backlog = await runSignInLife({ abandonedAttempts: 300 })
	expect(backlog.transcript).toEqual(clean.transcript)
	const outcomes = (clean.transcript as { steps: Array<[string, unknown]> })
		.steps
	const stateOf = (label: string) => {
		const found = outcomes.find(([name]) => name === label)?.[1] as
			| {
					outcome: {
						servers?: Array<{ state: string }>
						authSuccess?: boolean
						state?: string
					}
			  }
			| undefined
		const outcome = found?.outcome
		return (
			outcome?.servers?.[0]?.state ?? outcome?.authSuccess ?? outcome?.state
		)
	}
	expect(stateOf('callback')).toBe(true)
	expect(stateOf('snapshot')).toBe('ready')
	expect(stateOf('snapshot after the access token expired')).toBe('ready')
	expect(stateOf('snapshot after the grant was revoked')).not.toBe('ready')
	expect(stateOf('reconnect by the person')).toBe('authenticating')
	expect(stateOf('callback with a refused code')).toBe(false)
	expect(stateOf('second sign-in')).toBe(true)
	expect(stateOf('snapshot when signed in again')).toBe('ready')
})
