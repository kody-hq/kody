import { expect, test, vi } from 'vitest'

const mockModule = vi.hoisted(() => ({
	runSearchTool: vi.fn(),
}))

vi.mock('#mcp/tools/search-tool-runner.ts', () => ({
	runSearchTool: (...args: Array<unknown>) => mockModule.runSearchTool(...args),
}))

const { searchToolOperationDefinition } = await import(
	'./search-tool-operation.ts'
)

test('POST /v1/search/tool hands post-response work to ctx.waitUntil instead of awaiting it', async () => {
	let finishWrite = () => {}
	const postResponseWrite = new Promise<void>((resolve) => {
		finishWrite = resolve
	})
	let writeSettled = false
	void postResponseWrite.then(() => {
		writeSettled = true
	})
	mockModule.runSearchTool.mockImplementationOnce(
		async (input: { waitUntil?: (promise: Promise<unknown>) => void }) => {
			input.waitUntil?.(postResponseWrite)
			return { content: [{ type: 'text', text: 'ok' }], structuredContent: {} }
		},
	)
	const waitUntil = vi.fn()
	const ctx = {
		env: {},
		callerContext: { baseUrl: 'https://example.com', user: {} },
		waitUntil,
	}

	const result = await searchToolOperationDefinition.handler(
		{ query: 'send email' },
		ctx as never,
	)

	expect(result).toMatchObject({ isError: false })
	expect(mockModule.runSearchTool).toHaveBeenCalledWith(
		expect.objectContaining({ waitUntil }),
	)
	expect(waitUntil).toHaveBeenCalledWith(postResponseWrite)
	expect(writeSettled).toBe(false)
	finishWrite()
})
