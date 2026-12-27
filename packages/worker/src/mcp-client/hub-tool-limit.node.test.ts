import {
	addServer,
	callbackUrl,
	createHub,
	reconnect,
	seedServer,
} from './hub-connection.test-support.ts'
import { mcpOAuthScopeLimitKey } from './oauth-scopes.ts'
import { expect, test, vi } from 'vitest'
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
	manager.rows[0]!.auth_url += '&scope=tasks:read'
	expect(await hub.readPendingAuthorization({ serverId })).toMatchObject({
		oauthScopes: args.oauthScopes,
		allowedTools: args.allowedTools,
	})
	await hub.removeServer({ serverId })
	expect(values.has(mcpOAuthScopeLimitKey(serverId))).toBe(false)
	expect(values.has(mcpToolLimitKey(serverId))).toBe(false)
})
