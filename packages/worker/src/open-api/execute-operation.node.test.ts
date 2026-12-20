import { expect, test, vi } from 'vitest'
import { runExecuteToolCall } from '#mcp/tools/execute.ts'
import { executeOperationDefinition } from './execute-operation.ts'
import type { ApiInvocationContext } from './context.ts'

vi.mock('#mcp/tools/execute.ts', () => ({
	runExecuteToolCall: vi.fn(async () => ({
		isError: false,
		structuredContent: {},
	})),
}))

test.each([
	['ordinary execute', {}, true],
	[
		'package canary',
		{
			nonce: 'a'.repeat(32),
			verifierUrl:
				'https://status.example.com/__maintenance/package-canary-verify',
		},
		false,
	],
	[
		'ordinary callback',
		{ nonce: 'a'.repeat(32), verifierUrl: 'https://example.com/verify' },
		true,
	],
])(
	'sets fleet evidence tracking for %s',
	async (_case, params, trackFleetEvidence) => {
		const ctx = { principal: { kind: 'mcp-oauth' } } as ApiInvocationContext
		await executeOperationDefinition.handler(
			{ code: 'export default () => 1', params },
			ctx,
		)
		expect(runExecuteToolCall).toHaveBeenLastCalledWith(
			expect.objectContaining({ trackFleetEvidence }),
		)
	},
)
