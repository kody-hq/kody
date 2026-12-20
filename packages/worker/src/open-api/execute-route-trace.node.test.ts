import { channel } from 'node:diagnostics_channel'
import { expect, test, vi } from 'vitest'
import { createOpenApiTestHarness } from '#worker/test-support/open-api-http.ts'
import { workloadChannelName } from '#worker/usage/workload-trace.ts'

const { route, run } = vi.hoisted(() => ({ route: vi.fn(), run: vi.fn() }))
vi.mock(
	import('#worker/execution-contexts/execute-routing.ts'),
	async (original) => ({
		...(await original()),
		routeExecuteForCaller: route,
	}),
)
vi.mock(import('#mcp/capabilities/access-control.ts'), async (original) => {
	const access = await original()
	return {
		...access,
		async resolveCallerFeatureFlags(env, caller) {
			return {
				...(await access.resolveCallerFeatureFlags(env, caller)),
				'execution-contexts': true,
			}
		},
	}
})
vi.mock(import('#mcp/run-kody-registry.ts'), async (original) => ({
	...(await original()),
	runModuleWithRegistry: run,
}))

async function call() {
	const api = await createOpenApiTestHarness()
	const token = await api.mint(['org:execute'])
	const phases: Array<string> = []
	let last: unknown
	const record = (message: unknown) => {
		last = message
		const phase = (message as { executeProgress?: { executePhase: string } })
			.executeProgress?.executePhase
		if (phase === 'route' || phase === 'admission') phases.push(phase)
	}
	const markers = channel(workloadChannelName)
	markers.subscribe(record)
	try {
		const response = await api.call('POST', '/v1/execute', {
			token,
			body: { code: 'export default () => 42', responseLimit: 4 },
		})
		expect(response.status).toBe(200)
		return { body: response.body, phases, last }
	} finally {
		markers.unsubscribe(record)
	}
}

test('a run on a machine skips hosted admission and hosted output limiting', async () => {
	route.mockResolvedValueOnce({
		kind: 'ran',
		metadata: {
			id: 'ec_box',
			name: 'build-box',
			yours: true,
			fellBackToCloud: false,
			attempts: [],
		},
		result: { content: [], structuredContent: { result: 42 }, isError: false },
	})
	const { body, phases, last } = await call()
	expect(body).toMatchObject({
		isError: false,
		structuredContent: { result: 42 },
	})
	expect(run).not.toHaveBeenCalled()
	expect(phases).toEqual(['route'])
	expect(last).not.toHaveProperty('executeProgress.executeLimitBytes')
})

test('cloud fallback marks actual admission once and distinguishes UTF-16 length from original bytes', async () => {
	route.mockResolvedValueOnce({ kind: 'cloud' })
	run.mockResolvedValueOnce({ result: 'a🌵b', logs: [] })
	const { body, phases, last } = await call()
	expect(body).toMatchObject({
		isError: false,
		structuredContent: { result: 'a', truncated: true, returnedBytes: 6 },
	})
	expect(phases).toEqual(['route', 'admission'])
	expect(last).toMatchObject({
		executeProgress: {
			executePhase: 'limited',
			executeStringChars: 4,
			executeLimitBytes: 4,
			executeResultBytes: 6,
			executeTruncated: true,
		},
	})
})

test.each([false, true])(
	'protocol content has a separate budget, including when rejected (%s)',
	async (oversize) => {
		route.mockResolvedValueOnce({ kind: 'cloud' })
		const blocks = [
			{ type: 'text', text: '界'.repeat(oversize ? 180_000 : 3) },
			{ type: 'image', mimeType: 'image/png', data: 'AQID' },
		]
		run.mockResolvedValueOnce({ result: { __mcpContent: blocks }, logs: [] })
		const { body, last } = await call()
		const bytes = new TextEncoder().encode(JSON.stringify(blocks)).length
		expect(body).toMatchObject({
			isError: oversize,
			structuredContent: { returnedBytes: bytes },
		})
		expect(last).toMatchObject({
			executeProgress: {
				executePhase: 'limited',
				executeReply: oversize ? 'error' : 'result',
				executeLimitBytes: 4,
				executeContentLimitBytes: 524_288,
				executeResultBytes: bytes,
				executeTruncated: oversize,
			},
		})
	},
)
