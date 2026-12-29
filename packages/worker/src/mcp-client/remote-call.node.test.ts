import { expect, test } from 'vitest'
import { TasksClientExtension } from '@modelcontextprotocol/client/ext/tasks'
import {
	McpServer,
	acceptedContent,
	createMcpHandler,
	inputRequired,
} from '@modelcontextprotocol/server'
import {
	InMemoryTaskStore,
	TasksExtension,
} from '@modelcontextprotocol/server/ext/tasks'
import { z } from 'zod'
import {
	mcpServerDeclaresExtension,
	mcpTasksExtensionId,
	pollMcpTask,
	runMcpRemoteCall,
	type McpRemoteClient,
	type McpRemoteTasks,
} from './remote-call.ts'
import {
	connectRemoteMcpClient,
	startRemoteMcpServer,
} from './remote-server.test-support.ts'

const confirmation = z.object({ confirm: z.boolean() })

function createServer(store = new InMemoryTaskStore()) {
	const tasks = new TasksExtension(store)
	const handler = createMcpHandler(
		() => {
			const server = new McpServer(
				{ name: 'deployer', version: '1.0.0' },
				{ extensions: [tasks] },
			)
			server.registerTool(
				'deploy',
				{ inputSchema: z.object({ env: z.string() }) },
				async ({ env }, ctx) => {
					const confirmed = acceptedContent(
						ctx.mcpReq.inputResponses,
						'confirm',
						confirmation,
					)
					if (confirmed?.confirm !== true) {
						return inputRequired({
							inputRequests: {
								confirm: inputRequired.elicit({
									message: `Deploy to ${env}?`,
									requestedSchema: confirmation,
								}),
							},
							requestState: `state-for-${env}`,
						})
					}
					return { content: [{ type: 'text', text: `deployed to ${env}` }] }
				},
			)
			server.registerTool('build', {}, async (ctx) => await tasks.create(ctx))
			return server
		},
		{ legacy: 'reject' },
	)
	return { handler, store }
}

test('an input_required answer comes back to the caller and resumes with its state', async () => {
	const { handler } = createServer()
	await using remote = await startRemoteMcpServer((r) => handler.fetch(r))
	await using connected = await connectRemoteMcpClient(remote.origin)
	const client = connected.client as unknown as McpRemoteClient
	const target = { method: 'tools/call', name: 'deploy' } as const

	const first = await runMcpRemoteCall({
		client,
		target,
		args: { env: 'prod' },
	})
	expect(first).toMatchObject({
		kind: 'input_required',
		requestState: 'state-for-prod',
		inputRequests: {
			confirm: {
				method: 'elicitation/create',
				params: { message: 'Deploy to prod?' },
			},
		},
	})

	const second = await runMcpRemoteCall({
		client,
		target,
		args: { env: 'prod' },
		inputResponses: {
			confirm: { action: 'accept', content: { confirm: true } },
		},
		requestState: 'state-for-prod',
	})
	expect(second).toEqual({
		kind: 'result',
		result: expect.objectContaining({
			content: [{ type: 'text', text: 'deployed to prod' }],
		}),
	})
})

test('a task-capable tool returns a handle that is polled to its result', async () => {
	const { handler, store } = createServer()
	await using remote = await startRemoteMcpServer((r) => handler.fetch(r))
	const extension = new TasksClientExtension()
	await using connected = await connectRemoteMcpClient(remote.origin, {
		extensions: [extension],
	})
	const client = connected.client as unknown as McpRemoteClient
	const tasks = extension as unknown as McpRemoteTasks
	expect(mcpServerDeclaresExtension(client, mcpTasksExtensionId)).toBe(true)

	const started = await runMcpRemoteCall({
		client,
		tasks,
		target: { method: 'tools/call', name: 'build' },
	})
	if (started.kind !== 'task') throw new Error('Expected a task handle.')
	const taskId = started.task.taskId

	const working = await pollMcpTask({ tasks, taskId, timeoutMs: 0 })
	expect(working.status).toBe('working')

	await store
		.handle(taskId)
		.complete({ content: [{ type: 'text', text: 'built' }] })
	const done = await pollMcpTask({ tasks, taskId, timeoutMs: 5000 })
	expect(done).toMatchObject({
		status: 'completed',
		result: { content: [{ type: 'text', text: 'built' }] },
	})

	// The same client still gets input_required through the tasks path.
	expect(
		await runMcpRemoteCall({
			client,
			tasks,
			target: { method: 'tools/call', name: 'deploy' },
			args: { env: 'dev' },
		}),
	).toMatchObject({ kind: 'input_required' })
})
