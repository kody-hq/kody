import { beforeEach, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	refs: vi.fn(),
	snapshot: vi.fn(),
	operate: vi.fn(),
}))

vi.mock('#worker/mcp-client/settings-service.ts', () => ({
	listEnabledMcpServerRefsCached: mocks.refs,
}))
vi.mock('#worker/mcp-client/hub-client.ts', () => ({
	getCachedMcpClientHubReadSnapshot: mocks.snapshot,
}))
vi.mock('#mcp/capabilities/mcp-server/index.ts', () => ({
	runMcpServerOperation: mocks.operate,
}))

const { registerExposedMcpServers } =
	await import('./register-exposed-mcp-servers.ts')

type Config = Record<string, unknown>
// oxlint-disable-next-line typescript/no-explicit-any -- registered callbacks differ per kind
type Handler = (...args: Array<any>) => Promise<any>

function createAgent() {
	const prompts = new Map<string, { config: Config; handler: Handler }>()
	const resources = new Map<
		string,
		{ uri: unknown; config: Config; handler: Handler }
	>()
	const registerTool = vi.fn()
	const agent = {
		server: {
			registerTool,
			registerPrompt: (name: string, config: Config, handler: Handler) =>
				prompts.set(name, { config, handler }),
			registerResource: (
				name: string,
				uri: unknown,
				config: Config,
				handler: Handler,
			) => resources.set(name, { uri, config, handler }),
		},
		getEnv: () => ({}),
		getCallerContext: () => ({ request: { org: { id: 'org-1' } } }),
		createResourceTemplate: (uriTemplate: string) => ({ uriTemplate }),
		waitUntil: () => {},
	}
	return { agent: agent as never, prompts, resources, registerTool }
}

function ref(overrides: Record<string, unknown> = {}) {
	return {
		serverId: 'srv-1',
		name: 'helpdesk',
		usageMode: 'any',
		allowedPackageIds: [],
		exposure: {
			prompts: 'all',
			resources: ['tickets://1'],
			resourceTemplates: 'all',
		},
		...overrides,
	}
}

function server(overrides: Record<string, unknown> = {}) {
	return {
		serverId: 'srv-1',
		name: 'helpdesk',
		state: 'ready',
		prompts: [
			{
				name: 'triage',
				description: 'Triage a ticket',
				arguments: [{ name: 'ticket', required: true }, { name: 'tone' }],
			},
		],
		resources: [
			{ name: 'first', uri: 'tickets://1', mimeType: 'text/plain' },
			{ name: 'second', uri: 'tickets://2' },
		],
		resourceTemplates: [{ name: 'ticket', uriTemplate: 'tickets://{id}' }],
		...overrides,
	}
}

beforeEach(() => {
	mocks.refs.mockReset().mockResolvedValue([ref()])
	mocks.snapshot.mockReset().mockResolvedValue({ servers: [server()] })
	mocks.operate.mockReset()
})

test('publishes only what the server settings turn on, named by server', async () => {
	const { agent, prompts, resources, registerTool } = createAgent()
	await registerExposedMcpServers(agent)

	expect([...prompts.keys()]).toEqual(['helpdesk/triage'])
	const args = prompts.get('helpdesk/triage')!.config.argsSchema as Record<
		string,
		{ safeParse: (value: unknown) => { success: boolean } }
	>
	expect(args.ticket?.safeParse(undefined).success).toBe(false)
	expect(args.tone?.safeParse(undefined).success).toBe(true)
	expect(
		[...resources].map(([name, resource]) => [name, resource.uri]),
	).toEqual([
		['helpdesk/first', 'kody+helpdesk+tickets://1'],
		['helpdesk/ticket', { uriTemplate: 'kody+helpdesk+tickets://{id}' }],
	])
	expect(registerTool).not.toHaveBeenCalled()
})

test('prompts/get and resources/read pass through with the original names', async () => {
	const { agent, prompts, resources } = createAgent()
	await registerExposedMcpServers(agent)

	mocks.operate.mockResolvedValueOnce({ messages: [] })
	await expect(
		prompts.get('helpdesk/triage')!.handler({ ticket: '42' }),
	).resolves.toEqual({ messages: [] })
	expect(mocks.operate.mock.calls[0]!.slice(1)).toEqual([
		{ serverId: 'srv-1', name: 'helpdesk' },
		{ type: 'prompts.get', name: 'triage', args: { ticket: '42' } },
	])

	mocks.operate.mockResolvedValueOnce({
		contents: [{ uri: 'tickets://42', text: 'hi' }],
	})
	await expect(
		resources
			.get('helpdesk/ticket')!
			.handler(new URL('kody+helpdesk+tickets://42')),
	).resolves.toEqual({
		contents: [{ uri: 'kody+helpdesk+tickets://42', text: 'hi' }],
	})
	expect(mocks.operate.mock.calls[1]![2]).toEqual({
		type: 'resources.read',
		uri: 'tickets://42',
	})
})

test('an input request points the caller to execute', async () => {
	const { agent, prompts } = createAgent()
	await registerExposedMcpServers(agent)
	mocks.operate.mockResolvedValueOnce({
		__mcpCall: { status: 'input_required', resume: 'r', requests: {} },
	})
	await expect(
		prompts.get('helpdesk/triage')!.handler({ ticket: '42' }),
	).rejects.toThrow(/kody\.mcp\["helpdesk"\]\.\$prompts\.get/)
})

test.each([
	['exposure is off', { refs: [ref({ exposure: null })] }],
	[
		'the server is locked to packages',
		{
			refs: [ref({ usageMode: 'packages', allowedPackageIds: ['p'] })],
		},
	],
	[
		'the connection is tools-only',
		{
			servers: [server({ allowedTools: ['search'] })],
		},
	],
	['the server is not connected', { servers: [] }],
] as const)('publishes nothing when %s', async (_label, setup) => {
	if ('refs' in setup) mocks.refs.mockResolvedValue(setup.refs)
	if ('servers' in setup) {
		mocks.snapshot.mockResolvedValue({ servers: setup.servers })
	}
	const { agent, prompts, resources } = createAgent()
	await registerExposedMcpServers(agent)
	expect(prompts.size).toBe(0)
	expect(resources.size).toBe(0)
})

test('a hub failure does not break registration', async () => {
	mocks.snapshot.mockRejectedValue(new Error('hub down'))
	const { agent, prompts } = createAgent()
	await expect(registerExposedMcpServers(agent)).resolves.toBeUndefined()
	expect(prompts.size).toBe(0)
})

test('a prompt with no arguments sends none, whatever the lane passes first', async () => {
	mocks.snapshot.mockResolvedValue({
		servers: [server({ prompts: [{ name: 'summary' }] })],
	})
	const { agent, prompts } = createAgent()
	await registerExposedMcpServers(agent)
	mocks.operate.mockResolvedValueOnce({ messages: [] })
	await prompts.get('helpdesk/summary')!.handler({ signal: {}, requestId: 1 })
	expect(mocks.operate.mock.calls[0]![2]).toEqual({
		type: 'prompts.get',
		name: 'summary',
		args: {},
	})
})
