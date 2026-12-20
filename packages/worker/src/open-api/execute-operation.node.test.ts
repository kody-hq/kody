import { expect, test, vi } from 'vitest'
import { runExecuteToolCall } from '#mcp/tools/execute.ts'
import {
	defaultPackageCanaryExport,
	packageCanaryExecuteCode,
	signPackageCanaryEvidence,
} from '@kody-internal/shared/package-execution-canary.ts'
import { executeOperationDefinition } from './execute-operation.ts'
import type { ApiInvocationContext } from './context.ts'

vi.mock('#mcp/tools/execute.ts', () => ({
	runExecuteToolCall: vi.fn(async () => ({
		isError: false,
		structuredContent: {},
	})),
}))

const secret = 'fixture-shared-secret'
const ctx = {
	principal: { kind: 'mcp-oauth' },
	env: { STATUS_INCIDENT_EVENT_SECRET: secret },
} as ApiInvocationContext
const nonce = 'a'.repeat(32)
const verifierUrl =
	'https://status.example.com/__maintenance/package-canary-verify'
const customCode = packageCanaryExecuteCode('kody:@example/canary/check')

test('caller-supplied verifier parameters cannot mark ordinary execute as synthetic', async () => {
	await executeOperationDefinition.handler(
		{
			code: 'export default () => 1',
			params: {
				nonce,
				verifierUrl,
				statusCanaryEvidence: await signPackageCanaryEvidence(
					secret,
					customCode,
					nonce,
				),
			},
		},
		ctx,
	)
	expect(runExecuteToolCall).toHaveBeenLastCalledWith(
		expect.objectContaining({ fleetEvidenceSource: 'live' }),
	)
})

test('recognizes the reserved package canary code and authenticated custom canaries', async () => {
	await executeOperationDefinition.handler(
		{
			code: packageCanaryExecuteCode(defaultPackageCanaryExport),
			params: { nonce, verifierUrl },
		},
		ctx,
	)
	expect(runExecuteToolCall).toHaveBeenLastCalledWith(
		expect.objectContaining({ fleetEvidenceSource: 'synthetic' }),
	)
	await executeOperationDefinition.handler(
		{
			code: customCode,
			params: {
				nonce,
				verifierUrl,
				statusCanaryEvidence: await signPackageCanaryEvidence(
					secret,
					customCode,
					nonce,
				),
			},
		},
		ctx,
	)
	expect(runExecuteToolCall).toHaveBeenLastCalledWith(
		expect.objectContaining({
			fleetEvidenceSource: 'synthetic',
			args: expect.objectContaining({ params: { nonce, verifierUrl } }),
		}),
	)
})

test('an unsigned custom canary cannot contribute live success evidence', async () => {
	await executeOperationDefinition.handler(
		{ code: customCode, params: { nonce, verifierUrl } },
		{ ...ctx, env: {} as ApiInvocationContext['env'] },
	)
	expect(runExecuteToolCall).toHaveBeenLastCalledWith(
		expect.objectContaining({ fleetEvidenceSource: 'unverified-canary' }),
	)
})
