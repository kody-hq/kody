import { expect, test, vi } from 'vitest'
import { EventsClientExtension } from '@modelcontextprotocol/client/ext/events'
import { TasksClientExtension } from '@modelcontextprotocol/client/ext/tasks'
import {
	McpServer,
	createMcpHandler,
	inputRequired,
} from '@modelcontextprotocol/server'
import {
	InMemoryTaskStore,
	TasksExtension,
} from '@modelcontextprotocol/server/ext/tasks'
import { EventsExtension } from '@modelcontextprotocol/server/ext/events'
import { z } from 'zod'
import {
	McpHubFeatures,
	mcpPackageTopics,
	type McpFeatureConnection,
	type McpHubFeatureHost,
	type McpPackageWatch,
	type McpRemoteEvents,
} from './hub-features.ts'
import type { McpRemoteTasks } from './remote-call.ts'
import {
	connectRemoteMcpClient,
	startRemoteMcpServer,
} from './remote-server.test-support.ts'

const serverId = 'server-1'
const webhookUrl = 'https://kody.test/webhooks/mcp-events/owner-1/server-1'
const noteUri = 'notes://today'
const providerUrl = 'https://provider.example/consent?state=private-state'

function memoryStorage() {
	const data = new Map<string, unknown>()
	const storage = {
		async get(key: string) {
			return structuredClone(data.get(key))
		},
		async put(key: string, value: unknown) {
			data.set(key, structuredClone(value))
		},
		async delete(key: string | Array<string>) {
			for (const entry of Array.isArray(key) ? key : [key]) data.delete(entry)
			return true
		},
		async list(options: { prefix?: string } = {}) {
			return new Map(
				[...data.entries()]
					.filter(([key]) => key.startsWith(options.prefix ?? ''))
					.map(([key, value]) => [key, structuredClone(value)]),
			)
		},
	}
	return { data, storage: storage as unknown as DurableObjectStorage }
}

/** A remote server with a prompt, a resource and one event type. */
function createRemote() {
	const state = { note: 'first', extraTool: false }
	const sent: Array<Request> = []
	let receiver: ((request: Request) => Promise<Response>) | null = null
	const events = new EventsExtension({
		webhookTtlMs: 60 * 60 * 1000,
		getPrincipal: () => 'kody',
		webhookSender: async (send) => {
			const request = new Request(send.url, {
				method: 'POST',
				headers: send.headers,
				body: send.body,
			})
			sent.push(request.clone() as unknown as Request)
			if (!receiver) return { error: 'connection_refused' }
			const response = await receiver(request as unknown as Request)
			return { status: response.status, body: await response.text() }
		},
	})
	const tasks = new TasksExtension(new InMemoryTaskStore())
	const ticket = events.registerEvent('ticket.created', {
		emitOnly: true,
		description: 'A ticket was opened.',
		payloadSchema: z.object({ title: z.string() }),
	})
	const handler = createMcpHandler(
		() => {
			const server = new McpServer(
				{ name: 'helpdesk', version: '1.0.0' },
				{ extensions: [events, tasks] },
			)
			server.registerTool('echo', {}, async () => ({
				content: [{ type: 'text', text: 'echo' }],
			}))
			server.registerTool('build', {}, async (ctx) => await tasks.create(ctx))
			server.registerTool('connect', {}, async (ctx) => {
				if (ctx.mcpReq.inputResponses?.signin) {
					return { content: [{ type: 'text', text: 'connected' }] }
				}
				return inputRequired({
					inputRequests: {
						signin: inputRequired.elicitUrl({
							message: 'Sign in to the provider.',
							url: providerUrl,
						}),
					},
				})
			})
			server.registerTool('summarize', {}, async () =>
				inputRequired({
					inputRequests: {
						model: inputRequired.createMessage({
							messages: [
								{ role: 'user', content: { type: 'text', text: 'Summarize' } },
							],
							maxTokens: 10,
						}),
					},
				}),
			)
			if (state.extraTool) {
				server.registerTool('extra', {}, async () => ({ content: [] }))
			}
			server.registerPrompt(
				'greet',
				{
					description: 'Greets someone.',
					argsSchema: z.object({ who: z.string() }),
				},
				({ who }) => ({
					messages: [
						{ role: 'user', content: { type: 'text', text: `Hello ${who}` } },
					],
				}),
			)
			server.registerResource('today', noteUri, {}, async (uri) => ({
				contents: [{ uri: uri.href, text: state.note }],
			}))
			return server
		},
		{ legacy: 'reject' },
	)
	return {
		handler,
		state,
		ticket,
		sent,
		receiveWith(next: typeof receiver) {
			receiver = next
		},
	}
}

async function createHarness(
	options: {
		toolLimit?: ReadonlySet<string>
		watches?: Array<McpPackageWatch>
		webhook?: boolean
		/** Stands in for a 2025-era server: the call goes through the manager. */
		legacyCallTool?: (features: McpHubFeatures) => Promise<unknown>
	} = {},
) {
	const remote = createRemote()
	const http = await startRemoteMcpServer((request) =>
		remote.handler.fetch(request),
	)
	const tasks = new TasksClientExtension()
	const events = new EventsClientExtension()
	const connected = await connectRemoteMcpClient(http.origin, {
		extensions: [tasks, events],
	})
	const client = connected.client
	const connection: McpFeatureConnection = {
		client: client as unknown as McpFeatureConnection['client'],
	}
	async function relist() {
		connection.tools = (await client.listTools()).tools
		connection.prompts = (await client.listPrompts()).prompts
		connection.resources = (await client.listResources()).resources
		connection.resourceTemplates = []
	}
	await relist()
	const { data, storage } = memoryStorage()
	let now = Date.parse('2026-12-01T00:00:00Z')
	const invokes: Array<{
		packageId: string
		topic: string
		payload: Record<string, unknown>
		idempotencyKey: string
	}> = []
	const delivered = new Set<string>()
	const host: McpHubFeatureHost = {
		storage,
		env: {},
		manager: {
			callTool: async () => {
				if (options.legacyCallTool) return options.legacyCallTool(features)
				throw new Error('unused')
			},
			getPrompt: async () => {
				throw new Error('unused')
			},
			readResource: async () => {
				throw new Error('unused')
			},
			discoverIfConnected: relist,
		},
		async run(_serverId, gate, fn) {
			const limit = options.toolLimit
			if (limit && !gate.internal) {
				if (!gate.toolName || !limit.has(gate.toolName)) {
					throw new Error('This connection is limited to its saved tools.')
				}
			}
			return fn(connection)
		},
		toolLimit: () => options.toolLimit,
		servers: () => [{ id: serverId, name: 'helpdesk' }],
		isReady: () => true,
		rearmAlarm: () => undefined,
		delivery: {
			load: async () => ({ complete: true, watches: options.watches ?? [] }),
			invoke: async (input) => {
				if (delivered.has(input.idempotencyKey)) return true
				delivered.add(input.idempotencyKey)
				invokes.push(input)
				return true
			},
		},
		...(options.webhook
			? {
					webhook: {
						url: () => webhookUrl,
						seal: async (_id: string, secret: string) => `sealed:${secret}`,
						open: async (_id: string, sealed: string) =>
							sealed.slice('sealed:'.length),
					},
				}
			: {}),
		sleep: async (ms) => {
			now += ms
		},
		now: () => now,
	}
	if (options.legacyCallTool) delete connection.client
	const features: McpHubFeatures = new McpHubFeatures(host)
	features.rememberExtensions(serverId, {
		tasks: tasks as unknown as McpRemoteTasks,
		events: events as unknown as McpRemoteEvents,
	})
	remote.receiveWith((request) =>
		features.receiveEventWebhook({ serverId, request }),
	)
	return {
		remote,
		features,
		data,
		invokes,
		methods: http.methods,
		advance(ms: number) {
			now += ms
		},
		operate: (
			operation: Parameters<McpHubFeatures['operate']>[0]['operation'],
			packageId: string | null = null,
		) => features.operate({ serverId, caller: { packageId }, operation }),
		async [Symbol.asyncDispose]() {
			await features.closeAllListens()
			await connected[Symbol.asyncDispose]()
			await http[Symbol.asyncDispose]()
		},
	}
}

async function runAlarm(harness: Awaited<ReturnType<typeof createHarness>>) {
	harness.advance(10 * 60 * 1000)
	await harness.features.onAlarm()
}

test('prompts and resources are listed, fetched and read through the hub', async () => {
	await using harness = await createHarness()

	expect(await harness.operate({ type: 'prompts.list' })).toMatchObject({
		prompts: [{ name: 'greet', description: 'Greets someone.' }],
	})
	expect(
		await harness.operate({
			type: 'prompts.get',
			name: 'greet',
			args: { who: 'Ada' },
		}),
	).toMatchObject({
		messages: [{ role: 'user', content: { type: 'text', text: 'Hello Ada' } }],
	})
	expect(await harness.operate({ type: 'resources.list' })).toMatchObject({
		resources: [{ uri: noteUri, name: 'today' }],
	})
	expect(
		await harness.operate({ type: 'resources.read', uri: noteUri }),
	).toMatchObject({ contents: [{ uri: noteUri, text: 'first' }] })
})

test('a tool-limited connection refuses prompts, resources, watches and events', async () => {
	await using harness = await createHarness({ toolLimit: new Set(['echo']) })

	for (const operation of [
		{ type: 'prompts.list' },
		{ type: 'resources.read', uri: noteUri },
		{ type: 'resources.watch', uri: noteUri },
		{ type: 'events.list' },
	] as const) {
		await expect(harness.operate(operation)).rejects.toThrow(
			'limited to its saved tools',
		)
	}
	expect(
		await harness.features.callTool({ serverId, toolName: 'echo', args: {} }),
	).toMatchObject({ content: [{ type: 'text', text: 'echo' }] })
})

test('a watched resource that changes shows up once in the change log, only for its watcher', async () => {
	await using harness = await createHarness()

	const watch = (await harness.operate(
		{ type: 'resources.watch', uri: noteUri },
		'pkg-a',
	)) as { cursor: string }
	expect(
		await harness.operate(
			{ type: 'changes.poll', cursor: watch.cursor },
			'pkg-a',
		),
	).toMatchObject({ changes: [], gap: false })

	harness.remote.state.note = 'second'
	const changed = (await harness.operate(
		{ type: 'changes.poll', cursor: watch.cursor },
		'pkg-a',
	)) as { changes: Array<Record<string, unknown>>; cursor: string }
	expect(changed.changes).toMatchObject([{ kind: 'resource', uri: noteUri }])
	// The notice names the resource and never carries what it holds.
	expect(JSON.stringify(changed)).not.toContain('second')

	expect(
		await harness.operate(
			{ type: 'changes.poll', cursor: changed.cursor },
			'pkg-a',
		),
	).toMatchObject({ changes: [] })
	expect(
		await harness.operate(
			{ type: 'changes.poll', cursor: watch.cursor },
			'pkg-b',
		),
	).toMatchObject({ changes: [] })
})

test('a modern connection listens for all four kinds of change notice', async () => {
	await using harness = await createHarness()

	await harness.operate({ type: 'resources.watch', uri: noteUri })

	expect(harness.methods).toContain('subscriptions/listen')
})

test('no alarm is kept without a watcher, and one is kept while a watch is open', async () => {
	await using harness = await createHarness()

	await harness.features.reconcilePackageWatches()
	expect(await harness.features.nextAlarm()).toBeNull()

	await harness.operate({ type: 'resources.watch', uri: noteUri })
	expect(await harness.features.nextAlarm()).not.toBeNull()

	await harness.operate({ type: 'resources.unwatch', uri: noteUri })
	expect(await harness.features.nextAlarm()).toBeNull()
})

test('package topics get a catalog change and a resource update found on an alarm wake', async () => {
	await using harness = await createHarness({
		watches: [
			{
				packageId: 'pkg-a',
				topic: mcpPackageTopics.catalog,
				server: 'helpdesk',
			},
			{
				packageId: 'pkg-a',
				topic: mcpPackageTopics.resource,
				server: serverId,
				uri: noteUri,
			},
		],
	})
	await harness.features.reconcilePackageWatches()
	// The first wake only records what the server looks like now.
	await runAlarm(harness)
	expect(harness.invokes).toEqual([])

	// Both change while nobody is connected to hear a notice.
	harness.remote.state.extraTool = true
	harness.remote.state.note = 'second'
	await runAlarm(harness)

	expect(harness.invokes.map((invoke) => invoke.payload)).toMatchObject([
		{
			event: 'mcp.server.catalog.changed',
			kind: 'tools',
			server: { id: serverId, name: 'helpdesk' },
			gap: false,
		},
		{ event: 'mcp.server.resource.updated', uri: noteUri, gap: false },
	])
	expect(JSON.stringify(harness.invokes)).not.toContain('second')

	await runAlarm(harness)
	expect(harness.invokes).toHaveLength(2)
})

test('events are polled for an execute caller and delivered to a subscribed package', async () => {
	await using harness = await createHarness({
		watches: [
			{
				packageId: 'pkg-a',
				topic: mcpPackageTopics.event,
				server: 'helpdesk',
				event: 'ticket.created',
			},
		],
	})

	expect(await harness.operate({ type: 'events.list' })).toMatchObject({
		events: [{ name: 'ticket.created' }],
	})
	const first = (await harness.operate({
		type: 'events.poll',
		name: 'ticket.created',
	})) as { cursor: string | null }
	await harness.remote.ticket.emit({
		eventId: 'evt-1',
		data: { title: 'Help' },
	})
	expect(
		await harness.operate({
			type: 'events.poll',
			name: 'ticket.created',
			cursor: first.cursor ?? undefined,
		}),
	).toMatchObject({
		events: [{ id: 'evt-1', name: 'ticket.created', data: { title: 'Help' } }],
	})

	await harness.features.reconcilePackageWatches()
	await runAlarm(harness)
	await harness.remote.ticket.emit({
		eventId: 'evt-2',
		data: { title: 'Again' },
	})
	await runAlarm(harness)

	expect(harness.invokes).toMatchObject([
		{
			packageId: 'pkg-a',
			topic: 'mcp.server.event',
			idempotencyKey: `mcp-server:mcp.server.event:${serverId}:evt-2:pkg-a`,
			payload: {
				event: 'mcp.server.event',
				event_id: 'evt-2',
				server: { id: serverId, name: 'helpdesk' },
				name: 'ticket.created',
				data: { title: 'Again' },
			},
		},
	])
})

test('a server that offers webhooks posts signed events, and an unsigned post is refused', async () => {
	vi.spyOn(console, 'warn').mockImplementation(() => {})
	await using harness = await createHarness({
		webhook: true,
		watches: [
			{
				packageId: 'pkg-a',
				topic: mcpPackageTopics.event,
				server: 'helpdesk',
				event: 'ticket.created',
			},
		],
	})
	await harness.features.reconcilePackageWatches()
	await runAlarm(harness)
	expect(harness.methods).toContain('events/subscribe')
	// The signing secret rests sealed, never in the clear.
	const stored = JSON.stringify([...harness.data.entries()])
	expect(stored).toContain('sealed:whsec_')
	expect(stored.replaceAll('sealed:whsec_', '')).not.toContain('whsec_')

	await harness.remote.ticket.emit({
		eventId: 'evt-9',
		data: { title: 'Push' },
	})
	await vi.waitFor(() => expect(harness.invokes).toHaveLength(1))
	expect(harness.invokes[0]).toMatchObject({
		packageId: 'pkg-a',
		idempotencyKey: `mcp-server:mcp.server.event:${serverId}:evt-9:pkg-a`,
		payload: { event_id: 'evt-9', data: { title: 'Push' } },
	})

	const signed = harness.remote.sent.at(-1)!
	const forged = await harness.features.receiveEventWebhook({
		serverId,
		request: new Request(webhookUrl, {
			method: 'POST',
			headers: {
				...Object.fromEntries(signed.headers),
				'webhook-signature': 'v1,AAAA',
			},
			body: (await signed.clone().text()).replace('Push', 'Forged'),
		}),
	})
	expect(forged.status).toBeGreaterThanOrEqual(400)
	expect(harness.invokes).toHaveLength(1)
})

test('a URL request gives the caller a Kody page and keeps the provider URL in the hub', async () => {
	await using harness = await createHarness()

	const result = (await harness.features.callTool({
		serverId,
		toolName: 'connect',
		args: {},
	})) as {
		__mcpCall: {
			status: string
			requests: Record<string, { mode: string; url: string; message: string }>
		}
	}

	expect(result.__mcpCall.status).toBe('input_required')
	const request = result.__mcpCall.requests.signin!
	expect(request).toMatchObject({
		mode: 'url',
		message: 'Sign in to the provider.',
	})
	expect(JSON.stringify(result)).not.toContain('provider.example')
	const id = request.url.split('/').at(-1)!
	expect(await harness.features.readInputUrl({ serverId, id })).toMatchObject({
		url: providerUrl,
		serverName: 'helpdesk',
	})
	harness.advance(24 * 60 * 60 * 1000)
	expect(await harness.features.readInputUrl({ serverId, id })).toBeNull()
})

test('a server that asks Kody to sample a model is refused', async () => {
	await using harness = await createHarness()

	await expect(
		harness.features.callTool({ serverId, toolName: 'summarize', args: {} }),
	).rejects.toThrow(/sampling/i)
})

test('a task handle answers only the caller that started it and dies with the registration', async () => {
	await using harness = await createHarness()

	const started = (await harness.features.callTool({
		serverId,
		toolName: 'build',
		args: {},
		caller: { packageId: 'pkg-a' },
	})) as { __mcpCall: { status: string; task: { id: string } } }
	expect(started.__mcpCall.status).toBe('working')
	const taskId = started.__mcpCall.task.id

	expect(
		await harness.operate({ type: 'tasks.get', taskId }, 'pkg-a'),
	).toMatchObject({ __mcpCall: { status: 'working', task: { id: taskId } } })
	await expect(
		harness.operate({ type: 'tasks.get', taskId }, 'pkg-b'),
	).rejects.toThrow()

	await harness.features.resetRegistration(serverId)
	await expect(
		harness.operate({ type: 'tasks.get', taskId }, 'pkg-a'),
	).rejects.toThrow()
})

test('a 2025-era server that asks for input mid-call gets the same form envelope and the answer', async () => {
	const requestedSchema = {
		type: 'object',
		properties: { color: { type: 'string' } },
	}
	await using harness = await createHarness({
		legacyCallTool: async (features) => {
			// A real server asks after the request went out.
			await new Promise((resolve) => setTimeout(resolve, 0))
			const answer = await features.handleLegacyElicitation(
				{ message: 'Which color?', requestedSchema },
				serverId,
			)
			return { content: [{ type: 'text', text: JSON.stringify(answer) }] }
		},
	})

	const asked = (await harness.features.callTool({
		serverId,
		toolName: 'echo',
		args: {},
	})) as {
		__mcpCall: {
			status: string
			resume: string
			requests: Record<string, unknown>
		}
	}

	expect(asked.__mcpCall.status).toBe('input_required')
	expect(asked.__mcpCall.requests).toEqual({
		input: { mode: 'form', message: 'Which color?', requestedSchema },
	})

	const answered = await harness.features.callTool({
		serverId,
		toolName: 'echo',
		args: {},
		resume: asked.__mcpCall.resume,
		responses: { input: { action: 'accept', content: { color: 'red' } } },
	})

	expect(answered).toEqual({
		content: [
			{
				type: 'text',
				text: JSON.stringify({ action: 'accept', content: { color: 'red' } }),
			},
		],
	})
})
