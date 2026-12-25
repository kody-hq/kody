import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import {
	type McpServerConnectionEvent,
	mcpServerDisconnectedTopic,
} from './connection-episodes.ts'
import {
	callMcpServerTool,
	getCachedMcpClientHubServers,
	getCachedMcpClientHubReadSnapshot,
	createMcpClientHubClient,
	getCachedMcpClientHubSnapshot,
	invalidateMcpClientHubSnapshotCache,
} from './hub-client.ts'
import type * as packageSubscriptionsModule from './package-subscriptions.ts'
import type { McpHubServerSnapshot, McpHubSnapshot } from './types.ts'

const mocks = vi.hoisted(() => ({
	callTool: vi.fn(async (): Promise<unknown> => ({ content: [] })),
	readSnapshot: vi.fn(async () => ({ servers: [] })),
	saveReadSnapshot: vi.fn(async () => undefined),
	removeServer: vi.fn(async () => undefined),
	emitMcpServerConnectionEventsIfNeeded: vi.fn<
		typeof packageSubscriptionsModule.emitMcpServerConnectionEventsIfNeeded
	>(async () => true),
	peekServers: vi.fn<() => Promise<Pick<McpHubSnapshot, 'servers'>>>(
		async () => ({ servers: [] }),
	),
	peekConnectionEvents: vi.fn<() => Promise<Array<McpServerConnectionEvent>>>(
		async () => [],
	),
	ackConnectionEvents: vi.fn<(eventIds: Array<string>) => Promise<void>>(
		async () => undefined,
	),
	getSnapshot: vi.fn<() => Promise<McpHubSnapshot>>(async () => ({
		servers: [],
		connectionEvents: [],
	})),
}))

vi.mock('./package-subscriptions.ts', () => ({
	emitMcpServerConnectionEventsIfNeeded: (
		...args: Parameters<
			typeof packageSubscriptionsModule.emitMcpServerConnectionEventsIfNeeded
		>
	) => mocks.emitMcpServerConnectionEventsIfNeeded(...args),
}))

const event: McpServerConnectionEvent = {
	topic: mcpServerDisconnectedTopic,
	eventId: 'event-1',
	episodeId: 'episode-1',
	serverId: 'server-home',
	serverName: 'home',
	state: 'authenticating',
	previousState: 'ready',
	observedAt: '2026-09-15T01:46:00.000Z',
}

function createServerSnapshot(
	overrides: Partial<McpHubServerSnapshot> = {},
): McpHubServerSnapshot {
	return {
		serverId: 'server-home',
		name: 'home',
		url: 'https://home.example/mcp',
		state: 'ready',
		authUrl: null,
		error: null,
		instructions: null,
		tools: [],
		...overrides,
	}
}

function createEnv() {
	const stub = {
		callTool: mocks.callTool,
		readSnapshot: mocks.readSnapshot,
		saveReadSnapshot: mocks.saveReadSnapshot,
		removeServer: mocks.removeServer,
		peekServers: mocks.peekServers,
		peekConnectionEvents: mocks.peekConnectionEvents,
		ackConnectionEvents: mocks.ackConnectionEvents,
		getSnapshot: mocks.getSnapshot,
	}
	return {
		MCP_CLIENT_HUB: { idFromName: (name: string) => name, get: () => stub },
	} as unknown as Env
}

function resetHub(userId = 'user-1') {
	invalidateMcpClientHubSnapshotCache({ userId: ownerIdFromStored(userId) })
	mocks.emitMcpServerConnectionEventsIfNeeded.mockClear()
	mocks.ackConnectionEvents.mockClear()
}

function queueAuthenticatingPeek() {
	mocks.peekServers.mockResolvedValueOnce({
		servers: [
			createServerSnapshot({
				state: 'authenticating',
				authUrl: 'https://auth.example/authorize?client_id=kody',
			}),
		],
	})
	mocks.peekConnectionEvents.mockResolvedValueOnce([event])
}

test('waiting peek dispatches a queued mcp.server.disconnected before ack', async () => {
	resetHub()
	queueAuthenticatingPeek()
	const waitUntil = vi.fn()
	const env = createEnv()

	const peeked = await getCachedMcpClientHubServers({
		env,
		userId: ownerIdFromStored('user-1'),
		waitUntil,
	})
	expect(peeked.servers[0]).toMatchObject({
		serverId: 'server-home',
		state: 'authenticating',
		authorizationPending: true,
	})
	expect(JSON.stringify(peeked)).not.toContain('auth.example')
	expect(waitUntil).toHaveBeenCalledTimes(1)
	expect(mocks.emitMcpServerConnectionEventsIfNeeded).not.toHaveBeenCalled()
	expect(mocks.ackConnectionEvents).not.toHaveBeenCalled()

	await waitUntil.mock.calls[0]?.[0]
	expect(mocks.emitMcpServerConnectionEventsIfNeeded).toHaveBeenCalledWith({
		env,
		userId: ownerIdFromStored('user-1'),
		events: [event],
	})
	expect(mocks.ackConnectionEvents).toHaveBeenCalledTimes(1)
	expect(mocks.ackConnectionEvents).toHaveBeenCalledWith(['event-1'])

	mocks.peekServers.mockClear()
	mocks.peekConnectionEvents.mockClear()
	const cached = await getCachedMcpClientHubServers({
		env,
		userId: ownerIdFromStored('user-1'),
		waitUntil,
	})
	expect(cached.servers[0]?.serverId).toBe('server-home')
	expect(mocks.peekServers).not.toHaveBeenCalled()
	expect(mocks.peekConnectionEvents).not.toHaveBeenCalled()

	resetHub()
	mocks.getSnapshot.mockResolvedValueOnce({
		servers: [createServerSnapshot({ state: 'ready' })],
		connectionEvents: [],
	})
	const snapshot = await getCachedMcpClientHubSnapshot({
		env,
		userId: ownerIdFromStored('user-1'),
	})
	expect(snapshot.servers[0]?.state).toBe('ready')
	expect(mocks.emitMcpServerConnectionEventsIfNeeded).not.toHaveBeenCalled()
	expect(mocks.ackConnectionEvents).not.toHaveBeenCalled()

	resetHub('user-2')
	queueAuthenticatingPeek()
	await getCachedMcpClientHubServers({
		env,
		userId: ownerIdFromStored('user-2'),
	})
	expect(mocks.emitMcpServerConnectionEventsIfNeeded).toHaveBeenCalledWith({
		env,
		userId: ownerIdFromStored('user-2'),
		events: [event],
	})
	expect(mocks.ackConnectionEvents).toHaveBeenCalledTimes(1)
	expect(mocks.ackConnectionEvents).toHaveBeenCalledWith(['event-1'])
})

test('waiting peek does not ack when dispatch reports incomplete', async () => {
	resetHub('user-incomplete')
	mocks.emitMcpServerConnectionEventsIfNeeded.mockResolvedValueOnce(false)
	queueAuthenticatingPeek()
	await getCachedMcpClientHubServers({
		env: createEnv(),
		userId: ownerIdFromStored('user-incomplete'),
	})
	expect(mocks.emitMcpServerConnectionEventsIfNeeded).toHaveBeenCalledTimes(1)
	expect(mocks.ackConnectionEvents).not.toHaveBeenCalled()
})

test('website snapshots do not observe, deliver events, or persist and writes invalidate them', async () => {
	resetHub('read-only')
	const input = { env: createEnv(), userId: ownerIdFromStored('read-only') }
	vi.clearAllMocks()
	await getCachedMcpClientHubReadSnapshot(input)
	await getCachedMcpClientHubReadSnapshot(input)
	expect(mocks.readSnapshot).toHaveBeenCalledTimes(1)
	expect(mocks.getSnapshot).not.toHaveBeenCalled()
	expect(mocks.peekServers).not.toHaveBeenCalled()
	expect(mocks.peekConnectionEvents).not.toHaveBeenCalled()
	expect(mocks.ackConnectionEvents).not.toHaveBeenCalled()
	expect(mocks.emitMcpServerConnectionEventsIfNeeded).not.toHaveBeenCalled()
	expect(mocks.saveReadSnapshot).not.toHaveBeenCalled()
	await createMcpClientHubClient(input).removeServer({
		serverId: 'server-home',
	})
	expect(mocks.saveReadSnapshot).toHaveBeenCalledTimes(1)
	await getCachedMcpClientHubReadSnapshot(input)
	expect(mocks.readSnapshot).toHaveBeenCalledTimes(2)
})

test('failed operation still refreshes the projection and discards cached website status', async () => {
	const input = { env: createEnv(), userId: ownerIdFromStored('lost-response') }
	invalidateMcpClientHubSnapshotCache(input)
	vi.clearAllMocks()
	await getCachedMcpClientHubReadSnapshot(input)
	mocks.removeServer.mockRejectedValueOnce(new Error('Response lost'))
	await expect(
		createMcpClientHubClient(input).removeServer({ serverId: 'server-home' }),
	).rejects.toThrow('Response lost')
	expect(mocks.saveReadSnapshot).toHaveBeenCalledTimes(1)
	await getCachedMcpClientHubReadSnapshot(input)
	expect(mocks.readSnapshot).toHaveBeenCalledTimes(2)
})

const toolResult = { content: [{ type: 'text', text: 'sent' }] }

function toolCallInput(userId: string) {
	resetHub(userId)
	mocks.callTool.mockImplementation(async () => toolResult)
	return {
		env: createEnv(),
		userId: ownerIdFromStored(userId),
		serverId: 'server-home',
		toolName: 'send_message',
		args: {},
	}
}

function spyHandledErrors() {
	const info = vi.spyOn(console, 'info').mockImplementation(() => {})
	return () =>
		info.mock.calls
			.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
			.filter((entry) => entry['event'] === 'handled_error')
}

/** Every hub call stays open until `releaseRound` settles what is open now. */
function holdHubCalls() {
	const started: Array<string> = []
	let open: Array<() => void> = []
	const hold = <T>(name: string, value: T) => {
		started.push(name)
		return new Promise<T>((resolve) => open.push(() => resolve(value)))
	}
	mocks.callTool.mockImplementation(() => hold('callTool', toolResult))
	mocks.saveReadSnapshot.mockImplementation(() =>
		hold('saveReadSnapshot', undefined),
	)
	mocks.peekConnectionEvents.mockImplementation(() =>
		hold<Array<McpServerConnectionEvent>>('peekConnectionEvents', []),
	)
	const flush = () => new Promise((resolve) => setImmediate(resolve))
	return {
		started,
		async releaseRound() {
			const settling = open
			open = []
			for (const settle of settling) settle()
			await flush()
		},
		/** Round trips the caller sits through, one after another. */
		async countWaits(call: Promise<unknown>) {
			let settled = false
			void call.then(() => {
				settled = true
			})
			await flush()
			let waits = 0
			while (!settled && open.length > 0) {
				waits += 1
				await this.releaseRound()
			}
			expect(settled).toBe(true)
			return waits
		},
	}
}

test('a succeeded tool call waits on the hub once with waitUntil and twice without', async () => {
	const input = toolCallInput('waits-deferred')
	const deferredHub = holdHubCalls()
	const waitUntil = vi.fn<(promise: Promise<unknown>) => void>()
	const deferred = callMcpServerTool({ ...input, waitUntil })
	expect(await deferredHub.countWaits(deferred)).toBe(1)
	expect(await deferred).toEqual(toolResult)
	// Both follow-ups are already on their way and are kept alive.
	expect(deferredHub.started).toEqual([
		'callTool',
		'saveReadSnapshot',
		'peekConnectionEvents',
	])
	expect(waitUntil).toHaveBeenCalledTimes(1)
	await deferredHub.releaseRound()
	await waitUntil.mock.calls[0]?.[0]

	const awaitedInput = toolCallInput('waits-awaited')
	const awaitedHub = holdHubCalls()
	const awaited = callMcpServerTool(awaitedInput)
	expect(await awaitedHub.countWaits(awaited)).toBe(2)
	expect(await awaited).toEqual(toolResult)
	expect(awaitedHub.started).toHaveLength(3)
})

test('website status read right after a succeeded tool call is not the cached one', async () => {
	const input = toolCallInput('read-after-call')
	await getCachedMcpClientHubReadSnapshot(input)
	const hub = holdHubCalls()
	const waitUntil = vi.fn<(promise: Promise<unknown>) => void>()
	const call = callMcpServerTool({ ...input, waitUntil })
	await hub.countWaits(call)
	mocks.readSnapshot.mockClear()
	// The save is still open here.
	await getCachedMcpClientHubReadSnapshot(input)
	expect(mocks.readSnapshot).toHaveBeenCalledTimes(1)
	await hub.releaseRound()
	await waitUntil.mock.calls[0]?.[0]
})

test.each(['peek', 'delivery', 'ack'] as const)(
	'a succeeded tool call returns its result when the event %s fails',
	async (step) => {
		const handledErrors = spyHandledErrors()
		for (const deferred of [false, true]) {
			const input = toolCallInput(`event-${step}-${deferred}`)
			const failure = new Error(`${step} failed`)
			if (step === 'peek') {
				mocks.peekConnectionEvents.mockRejectedValueOnce(failure)
			} else {
				mocks.peekConnectionEvents.mockResolvedValueOnce([event])
			}
			if (step === 'delivery') {
				mocks.emitMcpServerConnectionEventsIfNeeded.mockRejectedValueOnce(
					failure,
				)
			} else if (step === 'ack') {
				mocks.ackConnectionEvents.mockRejectedValueOnce(failure)
			}
			const waitUntil = vi.fn<(promise: Promise<unknown>) => void>()
			await expect(
				callMcpServerTool({ ...input, ...(deferred ? { waitUntil } : {}) }),
			).resolves.toEqual(toolResult)
			await Promise.all(waitUntil.mock.calls.map(([promise]) => promise))
			expect(mocks.callTool).toHaveBeenCalledTimes(deferred ? 2 : 1)
		}
		expect(handledErrors()).toEqual(
			Array.from({ length: 2 }, () =>
				expect.objectContaining({ error: `${step} failed` }),
			),
		)
	},
)

test('a succeeded tool call returns its result when the event step never settles', async () => {
	vi.useFakeTimers()
	try {
		const handledErrors = spyHandledErrors()
		const input = toolCallInput('event-hang')
		mocks.peekConnectionEvents.mockImplementation(() => new Promise(() => {}))
		const waitUntil = vi.fn<(promise: Promise<unknown>) => void>()
		await expect(callMcpServerTool({ ...input, waitUntil })).resolves.toEqual(
			toolResult,
		)
		const [awaited] = await Promise.all([
			callMcpServerTool(input),
			vi.advanceTimersByTimeAsync(150_000),
		])
		expect(awaited).toEqual(toolResult)
		await waitUntil.mock.calls[0]?.[0]
		expect(handledErrors()).toHaveLength(2)
	} finally {
		vi.useRealTimers()
	}
})

test('events queued by a succeeded tool call are acknowledged only after delivery', async () => {
	const input = toolCallInput('event-order')
	const steps: Array<string> = []
	let queued: Array<McpServerConnectionEvent> = []
	mocks.callTool.mockImplementation(async () => {
		queued = [event]
		return toolResult
	})
	mocks.peekConnectionEvents.mockImplementation(async () => queued)
	let delivered = (_complete: boolean) => {}
	mocks.emitMcpServerConnectionEventsIfNeeded.mockImplementation(
		async ({ events }) => {
			steps.push(`deliver ${events.map(({ eventId }) => eventId).join()}`)
			return await new Promise<boolean>((resolve) => {
				delivered = resolve
			})
		},
	)
	mocks.ackConnectionEvents.mockImplementation(async (eventIds) => {
		steps.push(`ack ${eventIds.join()}`)
		queued = queued.filter(({ eventId }) => !eventIds.includes(eventId))
	})
	for (const complete of [false, true]) {
		const waitUntil = vi.fn<(promise: Promise<unknown>) => void>()
		steps.length = 0
		await callMcpServerTool({ ...input, waitUntil })
		await vi.waitFor(() => expect(steps).toEqual(['deliver event-1']))
		delivered(complete)
		await waitUntil.mock.calls[0]?.[0]
		expect(steps).toEqual(
			complete ? ['deliver event-1', 'ack event-1'] : ['deliver event-1'],
		)
		expect(queued).toEqual(complete ? [] : [event])
	}
})

test('a failed tool call saves, then delivers, then rethrows the original error', async () => {
	const handledErrors = spyHandledErrors()
	consoleWarn.mockImplementation(() => {})
	const input = toolCallInput('call-failed')
	const steps: Array<string> = []
	mocks.getSnapshot.mockImplementation(async () => {
		steps.push('getSnapshot')
		return { servers: [], connectionEvents: [] }
	})
	await getCachedMcpClientHubSnapshot(input)
	const toolError = new Error('needs authorization')
	mocks.callTool.mockImplementation(async () => {
		steps.push('callTool')
		throw toolError
	})
	mocks.saveReadSnapshot.mockImplementation(async () => {
		await Promise.resolve()
		steps.push('saveReadSnapshot')
		throw new Error('save failed')
	})
	mocks.peekConnectionEvents.mockImplementation(async () => {
		steps.push('peekConnectionEvents')
		throw new Error('peek failed')
	})
	const waitUntil = vi.fn<(promise: Promise<unknown>) => void>()
	await expect(callMcpServerTool({ ...input, waitUntil })).rejects.toBe(
		toolError,
	)
	expect(waitUntil).not.toHaveBeenCalled()
	expect(consoleWarn).toHaveBeenCalledTimes(1)
	expect(handledErrors()).toEqual([
		expect.objectContaining({ error: 'peek failed' }),
	])
	// The cached status went with the failure, so the next read asks the hub.
	await getCachedMcpClientHubSnapshot(input)
	expect(steps).toEqual([
		'getSnapshot',
		'callTool',
		'saveReadSnapshot',
		'peekConnectionEvents',
		'getSnapshot',
	])
})
