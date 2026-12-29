import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import {
	Client,
	type ClientCapabilities,
	StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client'
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server'
import { afterEach, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { createMcpCallerContext } from '#mcp/context.ts'
import { createOpenApiTestHarness } from '#worker/test-support/open-api-http.ts'
import { registerMcpEvents } from './register-mcp-events.ts'

const mocks = vi.hoisted(() => ({
	listMcpEventSources: vi.fn(),
	subscribeMcpEvent: vi.fn(),
	unsubscribeMcpEvent: vi.fn(),
}))

vi.mock('./subscribe.ts', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	subscribeMcpEvent: (...args: Array<unknown>) =>
		mocks.subscribeMcpEvent(...args),
}))

vi.mock('./unsubscribe.ts', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	unsubscribeMcpEvent: (...args: Array<unknown>) =>
		mocks.unsubscribeMcpEvent(...args),
}))

vi.mock('./list-events.ts', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	listMcpEventSources: (...args: Array<unknown>) =>
		mocks.listMcpEventSources(...args),
}))

const callerContext = createMcpCallerContext({
	source: { kind: 'mcp-oauth' },
	baseUrl: 'https://kody.example.com',
	user: {
		userId: personIdFromStored('stable-user-1'),
		email: 'one@example.com',
		displayName: 'One',
	},
})

const legacyEventsDeclaration: ClientCapabilities = {
	extensions: { 'io.modelcontextprotocol/events': {} },
}

const subscribeParams = {
	name: '@fake-user/discord.message.created',
	delivery: {
		mode: 'webhook',
		url: 'https://callback.example.com/mcp-events',
		secret: 'whsec_fake',
	},
}

const subscribeResultSchema = z.object({ id: z.string() }).loose()

const eventsListResultSchema = z.object({
	events: z.array(z.object({ name: z.string() }).loose()),
})

async function connectModernClient(input: {
	clientCapabilities?: ClientCapabilities
	oauthClientId?: string | null
	callerContext?: typeof callerContext
	db?: D1Database
}) {
	const registered: Array<boolean> = []
	const discoverCapabilities: Array<unknown> = []
	const makeHandler = (parsedBody: unknown) =>
		createMcpHandler(
			async () => {
				const server = new McpServer({ name: 'kody-mcp', version: '1.0.0' })
				registered.push(
					await registerMcpEvents({
						server,
						env: { APP_DB: input.db ?? {} } as Env,
						callerContext: input.callerContext ?? callerContext,
						parsedBody,
						oauthGrantId: 'grant-a',
						oauthClientId:
							input.oauthClientId === undefined
								? 'client-a'
								: input.oauthClientId,
					}),
				)
				return server
			},
			{ legacy: 'reject' },
		)
	const client = new Client(
		{ name: 'events-test-client', version: '1.0.0' },
		{
			versionNegotiation: { mode: { pin: '2026-07-28' } },
			...(input.clientCapabilities
				? { capabilities: input.clientCapabilities }
				: {}),
		},
	)
	const transport = new StreamableHTTPClientTransport(
		new URL('https://kody.example.com/mcp'),
		{
			fetch: async (url, init) => {
				const request = new Request(url, init)
				const parsedBody: unknown = await request.clone().json()
				const response = await makeHandler(parsedBody).fetch(request, {
					parsedBody,
				})
				// The client's typed ServerCapabilities strips unknown keys, so
				// read the advertised capabilities off the wire.
				if (request.headers.get('Mcp-Method') === 'server/discover') {
					const body = (await response.clone().json()) as {
						result?: { capabilities?: unknown }
					}
					discoverCapabilities.push(body.result?.capabilities)
				}
				return response
			},
		},
	)
	await client.connect(transport)
	return {
		client,
		registered,
		discoverCapabilities,
		async listEvents(org?: string) {
			return await client.request(
				{ method: 'events/list', params: org ? { org } : {} },
				eventsListResultSchema,
			)
		},
		async subscribe() {
			return await client.request(
				{ method: 'events/subscribe', params: subscribeParams },
				subscribeResultSchema,
			)
		},
		async unsubscribe() {
			return await client.request(
				{ method: 'events/unsubscribe', params: subscribeParams },
				z.object({}),
			)
		},
		async [Symbol.asyncDispose]() {
			await client.close().catch(() => undefined)
		},
	}
}

async function expectMethodNotFound(promise: Promise<unknown>) {
	await expect(promise).rejects.toMatchObject({
		data: { text: expect.stringContaining('"code":-32601') },
	})
}

afterEach(() => {
	mocks.listMcpEventSources.mockReset()
	mocks.subscribeMcpEvent.mockReset()
	mocks.unsubscribeMcpEvent.mockReset()
})

const discordMessageCreated = {
	name: '@fake-user/discord.message.created',
	description: 'A Discord message was created.',
	delivery: ['webhook'],
	inputSchema: {
		type: 'object',
		properties: {},
		additionalProperties: false,
	},
	payloadSchema: { type: 'object' },
}

function expectNothingAdvertised(connection: {
	registered: Array<boolean>
	discoverCapabilities: Array<unknown>
}) {
	expect(connection.registered).not.toHaveLength(0)
	expect(connection.registered.every((value) => value === false)).toBe(true)
	expect(connection.discoverCapabilities).not.toHaveLength(0)
	for (const capabilities of connection.discoverCapabilities) {
		expect(capabilities).not.toHaveProperty('events')
	}
}

test('OAuth caller without an experiment setup or client declaration gets events advertised, listed, and subscribable', async () => {
	mocks.listMcpEventSources.mockResolvedValue(
		new Map([
			[
				discordMessageCreated.name,
				{ definition: discordMessageCreated, packageIds: ['pkg-1'] },
			],
		]),
	)
	mocks.subscribeMcpEvent.mockResolvedValue({
		id: 'sub_fake',
		refreshBefore: null,
		cursor: null,
		truncated: true,
	})
	await using connection = await connectModernClient({})

	expect(connection.registered.at(-1)).toBe(true)
	expect(connection.discoverCapabilities.at(-1)).toMatchObject({
		events: {},
	})

	await expect(connection.listEvents()).resolves.toEqual({
		events: [discordMessageCreated],
	})
	expect(mocks.listMcpEventSources).toHaveBeenCalledWith({
		env: expect.anything(),
		callerContext,
	})

	await expect(connection.subscribe()).resolves.toMatchObject({
		id: 'sub_fake',
	})
	expect(mocks.subscribeMcpEvent).toHaveBeenCalledWith(
		expect.objectContaining({ callerContext, oauthClientId: 'client-a' }),
		expect.objectContaining({ name: discordMessageCreated.name }),
	)
})

test('events/list carries the optional Chat room filter and payload schema over MCP', async () => {
	const definition = {
		name: 'chat.mention',
		description: 'A participant mentioned you.',
		delivery: ['webhook'],
		inputSchema: {
			type: 'object',
			properties: { room_id: { type: 'string', format: 'uuid' } },
			additionalProperties: false,
		},
		payloadSchema: {
			type: 'object',
			properties: { event: { type: 'string', const: 'chat.mention' } },
		},
	}
	mocks.listMcpEventSources.mockResolvedValue(
		new Map([[definition.name, { definition, packageIds: [] }]]),
	)
	await using connection = await connectModernClient({})
	await expect(connection.listEvents()).resolves.toEqual({
		events: [definition],
	})
})

test('events/list resolves the requested workspace and ignores a stale off override', async () => {
	const { db, sqlite, userId } = await createOpenApiTestHarness()
	sqlite.exec(`
		INSERT INTO orgs (id, slug, created_at, updated_at)
		VALUES ('events-team', 'events-team', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
	`)
	sqlite
		.prepare(`
		INSERT INTO org_memberships (org_id, user_id, role, created_at)
		VALUES ('events-team', ?, 'member', CURRENT_TIMESTAMP)
	`)
		.run(userId)
	sqlite
		.prepare(`INSERT INTO feature_flag_user_overrides (flag_key, user_id, enabled)
			SELECT 'mcp-events-extension', id, 0 FROM users WHERE stable_user_id = ?`)
		.run(userId)
	mocks.listMcpEventSources.mockResolvedValue(new Map())
	await using connection = await connectModernClient({
		db,
		callerContext: createMcpCallerContext({
			...callerContext,
			source: { kind: 'mcp-oauth' },
			user: { ...callerContext.user!, userId: personIdFromStored(userId) },
			orgRouting: { mode: 'all' },
		}),
	})
	expect(connection.discoverCapabilities.at(-1)).toMatchObject({ events: {} })
	await expect(connection.listEvents('events-team')).resolves.toEqual({
		events: [],
	})
	expect(mocks.listMcpEventSources).toHaveBeenCalledWith({
		env: expect.anything(),
		callerContext: expect.objectContaining({
			request: expect.objectContaining({
				org: expect.objectContaining({ slug: 'events-team' }),
			}),
		}),
	})
	await expect(connection.listEvents('api-user')).resolves.toEqual({
		events: [],
	})
	expect(mocks.listMcpEventSources).toHaveBeenCalledTimes(2)
})

test('events/subscribe works as the first events call', async () => {
	mocks.subscribeMcpEvent.mockImplementation(async () => {
		return {
			id: 'sub_fake',
			refreshBefore: null,
			cursor: null,
			truncated: true,
		}
	})
	await using connection = await connectModernClient({})

	await expect(connection.subscribe()).resolves.toMatchObject({
		id: 'sub_fake',
	})
	expect(mocks.subscribeMcpEvent).toHaveBeenCalledTimes(1)
	expect(mocks.listMcpEventSources).not.toHaveBeenCalled()
})

test('events/unsubscribe works as the first events call', async () => {
	mocks.unsubscribeMcpEvent.mockImplementation(async () => {
		return {}
	})
	await using connection = await connectModernClient({})

	await expect(connection.unsubscribe()).resolves.toEqual({})
	expect(mocks.unsubscribeMcpEvent).toHaveBeenCalledTimes(1)
	expect(mocks.listMcpEventSources).not.toHaveBeenCalled()
	expect(mocks.subscribeMcpEvent).not.toHaveBeenCalled()
})

test('a client that still declares events support keeps working', async () => {
	mocks.listMcpEventSources.mockResolvedValue(new Map())
	await using connection = await connectModernClient({
		clientCapabilities: legacyEventsDeclaration,
	})

	expect(connection.discoverCapabilities.at(-1)).toMatchObject({
		events: {},
	})
	await expect(connection.listEvents()).resolves.toEqual({ events: [] })
})

test('non-OAuth caller: nothing advertised, listed, or subscribable', async () => {
	await using connection = await connectModernClient({ oauthClientId: null })

	expectNothingAdvertised(connection)
	await expectMethodNotFound(connection.listEvents())
	await expectMethodNotFound(connection.subscribe())
	await expectMethodNotFound(connection.unsubscribe())
	expect(mocks.subscribeMcpEvent).not.toHaveBeenCalled()
})
