import {
	addServer,
	callbackUrl,
	createHub,
	reconnect,
	seal,
	seedServer,
} from './hub-connection.test-support.ts'
import {
	mcpTransferStagingStorageKey,
	type McpHubStagedServer,
} from './hub-transfer.ts'
import { mcpOAuthScopeLimitKey } from './oauth-scopes.ts'
import { mcpReadSnapshotStorageKey } from './read-snapshot.ts'
import { expect, test, vi } from 'vitest'
import { reconnectMcpServerOptions } from './reconnect.ts'
import { mcpToolLimitKey } from './tool-limit.ts'
import { ZodError } from 'zod'

test('only selected tools are discovered and callable across refresh and reconnection', async () => {
	const { hub, manager, values } = createHub()
	const serverId = 'server-1'
	const args = {
		serverId,
		name: 'tasks',
		url: 'https://lists.example/mcp',
		callbackUrl,
		allowedTools: ['list_tasks', 'create_task'],
	}
	const key = mcpToolLimitKey(serverId)
	for (const list of [
		[],
		['*'],
		['read', 'read'],
		['edit task'],
		['a'.repeat(129)],
		['list_tasks', 'create_task\n'],
	]) {
		await expect(
			hub.addToolLimitedServer({ ...args, allowedTools: list }),
		).rejects.toThrow(ZodError)
	}
	expect(values.has(key)).toBe(false)
	expect(manager.registerCount).toBe(0)
	await hub.addToolLimitedServer(args)
	expect(values.get(key)).toEqual(args.allowedTools)
	expect(await hub.readPendingAuthorization({ serverId })).toMatchObject({
		allowedTools: args.allowedTools,
	})
	await expect(addServer(hub)).rejects.toThrow(/new server/)
	await expect(
		hub.addToolLimitedServer({ ...args, allowedTools: ['delete'] }),
	).rejects.toThrow(/new server/)
	manager.connectBehavior = 'ready'
	await reconnect(hub)
	const connection = manager.mcpConnections[serverId]!
	const tool = (name: string) => ({
		name,
		inputSchema: { type: 'object' as const },
	})
	connection.tools = [tool('list_tasks'), tool('delete')]
	expect((await hub.getSnapshot()).servers[0]).toMatchObject({
		allowedTools: args.allowedTools,
		tools: [tool('list_tasks')],
	})
	connection.tools.push(tool('future_tool'), tool('create_task'))
	expect((await hub.readSnapshot()).servers[0]?.tools).toEqual([
		tool('list_tasks'),
		tool('create_task'),
	])
	const call = (toolName: string) =>
		hub.callTool({ serverId, toolName, args: {} })
	for (const name of [
		'delete',
		'LIST_TASKS',
		'list_tasks ',
		'future_tool',
		'constructor',
		'*',
	]) {
		await expect(call(name)).rejects.toThrow(/does not allow/)
	}
	expect(manager.callTool).not.toHaveBeenCalled()
	vi.mocked(manager.callTool).mockResolvedValue({ content: [] })
	await expect(call('list_tasks')).resolves.toEqual({ content: [] })
	expect(manager.callTool).toHaveBeenCalledTimes(1)
	await hub.removeServer({ serverId })
	expect(values.has(key)).toBe(false)
	await addServer(hub)
	await call('future_tool')
	expect(manager.callTool).toHaveBeenCalledTimes(2)
})

test('only a successful current lookup confirms that permission limits are absent', async () => {
	const { hub, manager } = createHub()
	const connection = seedServer(manager)
	connection.connectionState = 'ready'
	expect((await hub.getSnapshot()).servers[0]).toMatchObject({
		oauthScopes: null,
		allowedTools: null,
	})
	const provider = connection.options.transport.authProvider
	vi.spyOn(provider, 'tokens').mockRejectedValue(
		new Error('temporary read failure'),
	)
	expect((await hub.getSnapshot()).servers[0]?.oauthScopes).toBeUndefined()
})

test.each([
	{ stored: undefined, expected: null },
	{ stored: ['read'], expected: { requested: ['read'], granted: null } },
	{ stored: [], expected: undefined },
])(
	'a connection without a token reader preserves the request $stored and cannot confirm a grant',
	async ({ stored, expected }) => {
		const { hub, manager, values } = createHub()
		const connection = seedServer(manager)
		connection.connectionState = 'ready'
		const provider = connection.options.transport.authProvider
		const serverId = 'server-1'
		if (stored) values.set(mcpOAuthScopeLimitKey(serverId), stored)
		await hub.readPendingAuthorization({ serverId: 'another-server' })
		expect((await hub.readSnapshot()).servers[0]?.oauthScopes).toEqual(expected)
		if (stored?.length) {
			provider.tokens = async () => ({ access_token: 'test', scope: 'read' })
			expect(
				(await hub.getSnapshot()).servers[0]?.oauthScopes?.granted,
			).toEqual(stored)
		}
		delete provider.tokens
		expect((await hub.peekServers()).servers[0]?.oauthScopes).toEqual(expected)
		delete manager.mcpConnections[serverId]
		// Peek without triggering the full snapshot's reconnect behavior.
		expect((await hub.peekServers()).servers[0]?.oauthScopes).toEqual(expected)
		expect((await hub.readSnapshot()).servers[0]?.oauthScopes).toEqual(expected)
		expect(manager.connectCount).toBe(0)
	},
)

test.each(['token', 'scope'])(
	'a failed %s read keeps the restored request but drops the previous grant',
	async (failure) => {
		const { hub, manager, values } = createHub()
		const connection = seedServer(manager)
		connection.connectionState = 'ready'
		const serverId = 'server-1'
		const key = mcpOAuthScopeLimitKey(serverId)
		const requested = ['read', 'write']
		values.set(key, requested)
		await hub.readPendingAuthorization({ serverId: 'another-server' })
		const transport = connection.options.transport
		const tokens = async () => ({ access_token: 'sample', scope: 'read' })
		transport.authProvider.tokens = tokens
		expect((await hub.peekServers()).servers[0]?.oauthScopes).toEqual({
			requested,
			granted: ['read'],
		})
		const failureError = new Error('temporary read failure')
		if (failure === 'token') {
			transport.authProvider.tokens = vi.fn().mockRejectedValue(failureError)
		} else {
			// A new SDK provider starts without the per-provider scope cache.
			transport.authProvider = { ...transport.authProvider }
			const get = values.get.bind(values)
			vi.spyOn(values, 'get').mockImplementation((name) => {
				if (name === key) throw failureError
				return get(name)
			})
		}
		const expected = { requested, granted: null }
		expect((await hub.peekServers()).servers[0]?.oauthScopes).toEqual(expected)
		await hub.saveReadSnapshot()
		expect((await hub.readSnapshot()).servers[0]?.oauthScopes).toEqual(expected)
		expect(manager.connectCount).toBe(0)
	},
)

test('a waiting call survives a reconnect of the same saved server', async () => {
	const { hub, manager } = createHub()
	const serverId = 'server-1'
	manager.connectBehavior = 'ready'
	const initial = seedServer(manager, {
		callbackUrl: 'https://old.example/callback',
	})
	initial.connectionState = 'ready'
	vi.spyOn(manager, 'waitForConnections').mockImplementationOnce(async () => {
		await reconnect(hub)
	})
	vi.mocked(manager.callTool).mockResolvedValue({ content: [] })
	await expect(
		hub.callTool({ serverId, toolName: 'list_tasks', args: {} }),
	).resolves.toEqual({ content: [] })
	expect(manager.mcpConnections[serverId]).not.toBe(initial)
	expect(manager.callTool).toHaveBeenCalledTimes(1)
})

test.each([true, false])(
	'a waiting call stops on an unrestricted replacement (initial connection present: %s)',
	async (present) => {
		const { hub, manager } = createHub()
		const serverId = 'server-1'
		manager.connectBehavior = 'ready'
		await addServer(hub)
		if (!present) delete manager.mcpConnections[serverId]
		vi.spyOn(manager, 'waitForConnections').mockImplementationOnce(async () => {
			await hub.removeServer({ serverId })
			await addServer(hub)
		})
		await expect(
			hub.callTool({ serverId, toolName: 'list_tasks', args: {} }),
		).rejects.toThrow(/connection changed/)
		expect(manager.callTool).not.toHaveBeenCalled()
	},
)

test('a waiting call cannot cross a change of tool permissions', async () => {
	const { hub, manager } = createHub()
	const serverId = 'server-1'
	manager.connectBehavior = 'ready'
	await addServer(hub)
	vi.spyOn(manager, 'waitForConnections').mockImplementationOnce(async () => {
		await hub.removeServer({ serverId })
		await hub.addToolLimitedServer({
			serverId,
			name: 'tasks',
			url: 'https://lists.example/mcp',
			callbackUrl,
			allowedTools: ['list_tasks'],
		})
	})
	const pending = { serverId, toolName: 'delete', args: {} }
	await expect(hub.callTool(pending)).rejects.toThrow(/connection changed/)
	await expect(hub.callTool(pending)).rejects.toThrow(/does not allow/)
	expect(manager.callTool).not.toHaveBeenCalled()
})

test.each([
	{ stored: undefined, expected: null },
	{ stored: ['read'], expected: { requested: ['read'], granted: null } },
	{ stored: [], expected: undefined },
])(
	'restoring the hub preserves the saved request $stored without reading tokens',
	async ({ stored, expected }) => {
		const { hub, manager, values } = createHub()
		const connection = seedServer(manager)
		const serverId = 'server-1'
		if (stored) values.set(mcpOAuthScopeLimitKey(serverId), stored)
		if (stored?.length) manager.rows[0]!.auth_url += '&scope=read'
		const tokens = vi.spyOn(connection.options.transport.authProvider, 'tokens')
		// An unrelated operational request restores the hub. The next website
		// read and projection must not lose an immutable permission choice.
		await hub.readPendingAuthorization({ serverId: 'a-different-server' })
		const status = async () => (await hub.readSnapshot()).servers[0]
		expect((await status())?.oauthScopes).toEqual(expected)
		await hub.saveReadSnapshot()
		const cold = createHub()
		cold.values.set(
			mcpReadSnapshotStorageKey,
			values.get(mcpReadSnapshotStorageKey),
		)
		expect((await cold.hub.readSnapshot()).servers[0]?.oauthScopes).toEqual(
			expected,
		)
		expect(tokens).not.toHaveBeenCalled()
		expect(manager.connectCount).toBe(0)
		await hub.removeServer({ serverId })
		await addServer(hub)
		expect((await status())?.oauthScopes).toBeNull()
	},
)

test('cold restore excludes newly advertised tools and fails closed on a corrupt local limit', async () => {
	for (const allowed of [['read'], ['*'], [], null, 'read']) {
		const { hub, manager, values } = createHub()
		const connection = seedServer(manager)
		connection.connectionState = 'ready'
		connection.tools = [
			{ name: 'read', inputSchema: { type: 'object' } },
			{ name: 'write', inputSchema: { type: 'object' } },
		]
		const serverId = 'server-1'
		values.set(mcpToolLimitKey(serverId), allowed)
		const valid = Array.isArray(allowed) && allowed[0] === 'read'
		const snapshot = (await hub.getSnapshot()).servers[0]!
		expect(snapshot.allowedTools).toEqual(valid ? ['read'] : [])
		expect(snapshot.tools.map((t) => t.name)).toEqual(valid ? ['read'] : [])
		await expect(
			hub.callTool({ serverId, toolName: 'write', args: {} }),
		).rejects.toThrow(/does not allow/)
		if (!valid)
			await expect(
				hub.callTool({ serverId, toolName: 'read', args: {} }),
			).rejects.toThrow(/does not allow/)
		expect(manager.callTool).not.toHaveBeenCalled()
	}
})

test.each([
	{ tools: [], scope: 'read', pending: false },
	{ tools: ['*'], scope: 'read', pending: false },
	{ tools: ['list'], scope: 'write', pending: false },
	{ tools: ['list'], scope: 'read&scope=read', pending: false },
	{ tools: ['list'], scope: 'read', pending: true },
	{ tools: ['list'], scope: null, pending: true },
])(
	'server cards and approval agree for $tools and $scope',
	async ({ tools, scope, pending }) => {
		const { hub, manager, values } = createHub()
		const serverId = 'server-1'
		const authUrl =
			'https://tasks.example/authorize' +
			(scope === null ? '' : '?scope=' + scope)
		seedServer(manager, { authUrl })
		values.set(mcpToolLimitKey(serverId), tools)
		if (scope !== null) values.set(mcpOAuthScopeLimitKey(serverId), ['read'])
		expect(Boolean(await hub.readPendingAuthorization({ serverId }))).toBe(
			pending,
		)
		expect((await hub.readSnapshot()).servers[0]?.authorizationPending).toBe(
			pending,
		)
		expect((await hub.peekServers()).servers[0]?.authUrl).toBe(
			pending ? authUrl : null,
		)
		expect((await hub.getSnapshot()).servers[0]?.authUrl).toBe(
			pending ? authUrl : null,
		)
		expect(manager.rows[0]?.auth_url).toBe(authUrl)
		expect(manager.connectCount).toBe(0)
	},
)

test.each(['new', 'restored', 'scope read'])(
	'keep a default request available when grant status is unknown (%s)',
	async (path) => {
		const { hub, manager, values } = createHub()
		const serverId = 'server-1'
		if (path === 'new') {
			await hub.addToolLimitedServer({
				serverId,
				name: 'tasks',
				url: 'https://tasks.example/mcp',
				callbackUrl,
				allowedTools: ['list'],
			})
		} else {
			seedServer(manager)
			await hub.readPendingAuthorization({ serverId: 'another-server' })
		}
		const failure = new Error('temporary status failure')
		const get = values.get.bind(values)
		const read = vi.spyOn(values, 'get').mockImplementation((key) => {
			if (path === 'scope read' && key === mcpOAuthScopeLimitKey(serverId))
				throw failure
			return get(key)
		})
		if (path !== 'scope read') {
			manager.mcpConnections[serverId]!.options.transport.authProvider.tokens =
				vi.fn().mockRejectedValue(failure)
		}
		const { servers } = await hub.peekServers()
		expect(servers[0]?.oauthScopes).toBeUndefined()
		expect(servers[0]?.authUrl).toBe(manager.rows[0]?.auth_url)
		expect((await hub.readSnapshot()).servers[0]?.authorizationPending).toBe(
			true,
		)
		read.mockRestore()
		expect(await hub.readPendingAuthorization({ serverId })).toMatchObject({
			serverId,
		})
	},
)

test('a failed status read cannot turn an invalid saved request into a default request', async () => {
	const { hub, manager, values } = createHub()
	const serverId = 'server-1'
	seedServer(manager)
	values.set(mcpOAuthScopeLimitKey(serverId), [])
	const { servers } = await hub.peekServers()
	expect(servers[0]?.oauthScopes).toBeUndefined()
	expect(servers[0]?.authUrl).toBeNull()
	expect((await hub.readSnapshot()).servers[0]?.authorizationPending).toBe(
		false,
	)
	await expect(hub.readPendingAuthorization({ serverId })).rejects.toThrow(
		/permission list is invalid/,
	)
})

test('a tool limit and a narrower OAuth request both apply to the same server', async () => {
	const { hub, manager, values } = createHub()
	const serverId = 'server-1'
	const args = {
		serverId,
		name: 'tasks',
		url: 'https://lists.example/mcp',
		callbackUrl,
		allowedTools: ['list_tasks'],
		oauthScopes: ['tasks:read'],
	}
	await expect(
		hub.addToolLimitedServer({
			...args,
			headers: { Authorization: 'Bearer test' },
		}),
	).rejects.toThrow(/static credential/)
	await hub.addToolLimitedServer(args)
	expect(await hub.readPendingAuthorization({ serverId })).toBeNull()
	expect((await hub.readSnapshot()).servers[0]?.authorizationPending).toBe(
		false,
	)
	manager.rows[0]!.auth_url += '&scope=tasks:read'
	expect((await hub.readSnapshot()).servers[0]?.authorizationPending).toBe(true)
	expect(await hub.readPendingAuthorization({ serverId })).toMatchObject({
		oauthScopes: args.oauthScopes,
		allowedTools: args.allowedTools,
	})
	await hub.removeServer({ serverId })
	expect(values.has(mcpOAuthScopeLimitKey(serverId))).toBe(false)
	expect(values.has(mcpToolLimitKey(serverId))).toBe(false)
})

const limited = {
	serverId: 'server-1',
	name: 'tasks',
	url: 'https://tasks.example/mcp',
	callbackUrl,
	allowedTools: ['list'],
	oauthScopes: ['read', 'edit'],
}

test.each(['registration', 'transfer'])(
	'%s keeps a saved OAuth request when the very first token read fails',
	async (path) => {
		const { hub, manager, values } = createHub()
		const { serverId, oauthScopes } = limited
		const register = manager.registerServer.bind(manager)
		const tokens = vi
			.fn()
			.mockRejectedValue(new Error('temporary read failure'))
		vi.spyOn(manager, 'registerServer').mockImplementationOnce(
			async (...args) => {
				await register(...args)
				manager.mcpConnections[
					serverId
				]!.options.transport.authProvider.tokens = tokens
			},
		)
		if (path === 'transfer') {
			const key = mcpOAuthScopeLimitKey(serverId)
			values.set(key, oauthScopes)
			await seal(values, mcpTransferStagingStorageKey(serverId), {
				row: {
					id: serverId,
					name: limited.name,
					server_url: limited.url,
					callback_url: callbackUrl,
					client_id: null,
					auth_url: 'https://tasks.example/authorize?scope=read+edit',
					server_options: null,
				},
				keys: [key],
				permissions: { oauthScopes, allowedTools: null },
			} satisfies McpHubStagedServer)
			await hub.connectTransferredServer({ serverId })
		} else {
			await hub.addScopedServer(limited)
		}
		const expected = { requested: oauthScopes, granted: null }
		const snapshot = await hub.peekServers()
		expect(tokens).toHaveBeenCalled()
		expect(snapshot.servers[0]?.oauthScopes).toEqual(expected)
		await hub.saveReadSnapshot()
		expect((await hub.readSnapshot()).servers[0]?.oauthScopes).toEqual(expected)
	},
)

test('a failed registration can retry each permission mode before any server row is written', async () => {
	for (const mode of ['oauth', 'tools', 'both']) {
		const { hub, manager, values } = createHub()
		const register = () =>
			mode === 'oauth'
				? hub.addScopedServer(limited)
				: hub.addToolLimitedServer({
						...limited,
						oauthScopes: mode === 'both' ? limited.oauthScopes : undefined,
					})
		manager.registerFailuresRemaining = 1
		await expect(register()).rejects.toThrow('Replacement registration failed')
		expect(values.has(mcpToolLimitKey(limited.serverId))).toBe(false)
		expect(values.has(mcpOAuthScopeLimitKey(limited.serverId))).toBe(false)
		expect(manager.rows).toHaveLength(0)
		await register()
		expect(manager.rows).toHaveLength(1)
		expect(values.get(mcpToolLimitKey(limited.serverId))).toEqual(
			mode === 'oauth' ? undefined : limited.allowedTools,
		)
		expect(values.get(mcpOAuthScopeLimitKey(limited.serverId))).toEqual(
			mode === 'tools' ? undefined : limited.oauthScopes,
		)
	}
})

test('a failure after writing a server row keeps both saved limits and the active tool filter', async () => {
	const { hub, manager, values } = createHub()
	const register = manager.registerServer.bind(manager)
	vi.spyOn(manager, 'registerServer').mockImplementationOnce(
		async (...args) => {
			await register(...args)
			throw new Error('after registration')
		},
	)
	await expect(hub.addToolLimitedServer(limited)).rejects.toThrow(
		'after registration',
	)
	expect(values.get(mcpToolLimitKey(limited.serverId))).toEqual(
		limited.allowedTools,
	)
	expect(values.get(mcpOAuthScopeLimitKey(limited.serverId))).toEqual(
		limited.oauthScopes,
	)
	await expect(addServer(hub)).rejects.toThrow(/new server/)
	await expect(
		hub.callTool({ serverId: limited.serverId, toolName: 'edit', args: {} }),
	).rejects.toThrow(/does not allow/)
})

test('reconnect rebinds the registration filter to the new redirect URI and keeps custom fetches', async () => {
	const { hub, manager } = createHub()
	await hub.addScopedServer({
		...limited,
		callbackUrl: 'https://old.example/callback',
	})
	const transport = () =>
		manager.mcpConnections[limited.serverId]!.options.transport
	const original = transport().fetch
	expect(original).toBeTypeOf('function')
	await reconnect(hub)
	expect(transport().authProvider.redirectUrl).toBe(callbackUrl)
	expect(transport().fetch).toBe(transport().authProvider.coalesceFetch)
	expect(transport().fetch).not.toBe(original)
	const custom = vi.fn<typeof fetch>()
	const current = { ...transport(), fetch: custom }
	expect(
		reconnectMcpServerOptions({ transport: current }, 'legacy').transport.fetch,
	).toBe(custom)
	expect(
		reconnectMcpServerOptions({ transport: transport() }, 'legacy').transport
			.fetch,
	).toBeUndefined()
})

test.each([true, false])(
	'a tool-triggered renewal updates the visible grant even when the tool fails (success: %s)',
	async (success) => {
		const { hub, manager, values } = createHub()
		const connection = seedServer(manager)
		connection.connectionState = 'ready'
		values.set(mcpOAuthScopeLimitKey(limited.serverId), limited.oauthScopes)
		let scope = 'read edit'
		connection.options.transport.authProvider.tokens = async () => ({
			access_token: 'sample',
			scope,
		})
		vi.mocked(manager.callTool).mockImplementationOnce(async () => {
			scope = 'read'
			if (!success) throw new Error('tool error')
			return { content: [] }
		})
		const call = hub.callTool({
			serverId: limited.serverId,
			toolName: 'list',
			args: {},
		})
		if (success) await expect(call).resolves.toEqual({ content: [] })
		else await expect(call).rejects.toThrow('tool error')
		expect(manager.callTool).toHaveBeenCalledTimes(1)
		expect((await hub.readSnapshot()).servers[0]?.oauthScopes?.granted).toEqual(
			['read'],
		)
	},
)

test('the SDK receives an unambiguous namespaced tool name when a limited tool contains the server ID', async () => {
	const { hub, manager } = createHub()
	manager.connectBehavior = 'ready'
	const name = 'reports.server-1.list'
	await hub.addToolLimitedServer({ ...limited, allowedTools: [name] })
	vi.mocked(manager.callTool).mockImplementationOnce(async (call) => {
		// The manager removes the first server namespace before calling MCP.
		expect(call.name.replace(call.serverId + '.', '')).toBe(name)
		return { content: [] }
	})
	await hub.callTool({ serverId: limited.serverId, toolName: name, args: {} })
	expect(manager.callTool).toHaveBeenCalledTimes(1)
})
