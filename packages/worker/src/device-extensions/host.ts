import { z } from 'zod'
import { ecpGrantMaximums } from '@kody-internal/shared/execution-context-protocol/index.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { sessionStub } from '#worker/execution-contexts/store.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { defaultExecutorTimeoutMs } from '#mcp/executor-budgets.ts'
import type { DeviceExtensionHost } from '@kody-internal/device-extensions/contract'
import type { ExtensionOperation, OperationScope } from './operations.ts'

// Send the immutable runner as code and the reviewed provider's command as
// params. This uses normal execution routing, grant checks and command audit.
// Neither command input nor output belongs in the module source or logs.
const runner = `import { kody } from "kody:runtime"
export default async function main(command) {
	const {exitCode,stdout,signal,timedOut,stdoutTruncated}=await kody.command.run(command)
	const complete = exitCode === 0 && !timedOut && !stdoutTruncated
	return {exitCode,stdout:complete ? stdout : "",signal,timedOut,stdoutTruncated}
}`

const commandResult = z.object({
	exitCode: z.number().int().nullable(),
	stdout: z.string(),
	signal: z.string().nullable().optional(),
	timedOut: z.boolean().optional(),
	stdoutTruncated: z.boolean().optional(),
})
const runLocation = z.object({
	kind: z.literal('context'),
	id: z.string(),
	fellBackToCloud: z.literal(false),
})

export function createExtensionHost(
	ctx: CapabilityContext,
	scope: OperationScope,
	action: string,
	machineTimeoutMs: number,
): DeviceExtensionHost {
	// A machine can set a shorter deadline than the cloud caller. Reserve
	// at least 10% of that window to start the command and return the result.
	const commandBudget = Math.floor(
		Math.min(defaultExecutorTimeoutMs, machineTimeoutMs) * 0.9,
	)
	async function operation(input: ExtensionOperation) {
		const result = await withDeadline(
			{
				label: 'execution_context.extension_operation',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				sessionStub(ctx.env, scope.contextId).extensionOperation(scope, input),
		)
		if ('code' in result)
			throw new McpCallerError(
				'Device operations require the active machine operator.',
			)
		return result
	}
	async function receipt(kind: 'receipt' | 'claim', id: string) {
		const result = await operation({ kind, id })
		if (!('receipt' in result))
			throw new Error('Missing device operation receipt.')
		return result.receipt
	}
	return {
		contextId: scope.contextId,
		async command(command) {
			const { executeCapability } =
				await import('#mcp/capabilities/meta/execute.ts')
			const response = await executeCapability.handler(
				{
					context: scope.contextId,
					code: runner,
					params: {
						...command,
						timeoutMs: Math.min(command.timeoutMs, commandBudget),
					},
					responseLimit: ecpGrantMaximums.maxResultBytes,
				},
				{ ...ctx, privateMachineRun: { name: scope.extension + '/' + action } },
			)
			const location = runLocation.safeParse(response.ranOn)
			const data = commandResult.safeParse(response.result)
			if (
				!response.ok ||
				response.inProgress ||
				response.truncated ||
				!location.success ||
				location.data.id !== scope.contextId ||
				!data.success
			) {
				throw new McpCallerError(
					'The selected machine did not return a complete result. Check its connection and host commands. For a large read, reduce the page size.',
				)
			}
			return data.data
		},
		async sign(fingerprint) {
			const result = await operation({ kind: 'sign', fingerprint })
			if (!('signature' in result))
				throw new Error('Could not sign the device operation.')
			return result.signature
		},
		async verify(fingerprint, signature) {
			const result = await operation({ kind: 'verify', fingerprint, signature })
			return 'ok' in result && result.ok
		},
		receipt: (id) => receipt('receipt', id),
		claim: (id) => receipt('claim', id),
		async finish(id, state) {
			const result = await operation({ kind: 'finish', id, state })
			return 'ok' in result && result.ok
		},
	}
}
