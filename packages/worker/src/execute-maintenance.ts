import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { exports as workerExports } from 'cloudflare:workers'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { createExecuteExecutor } from '#mcp/executor.ts'
import { handleSecretMaintenanceRequest } from './maintenance-handler.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'

const executeSmokeCode = 'async () => 42'
const executeSmokeProviders = [
	{
		name: 'kody',
		fns: {},
		kodyMcpServers: [],
	},
] as const

/**
 * Origin `/__maintenance/execute-smoke` proves this script's
 * `ctx.exports.KodyFetchGateway` only. MCP `execute` looks up the gateway on
 * `kody-platform` (the script that owns the `MCP` Durable Object). A passing
 * origin smoke is not MCP execute health.
 */
export const executeSmokeScope = 'origin-only' as const
export const executeSmokeProves = 'origin-kody-fetch-gateway' as const

export const runExecuteSmokeCheck = Effect.fn(
	'executeMaintenance.runExecuteSmokeCheck',
)(function* (env: Env) {
	if (!env.LOADER) {
		return yield* Effect.fail(
			new Error('Execute smoke check requires the LOADER binding.'),
		)
	}
	if (!workerExports?.KodyFetchGateway) {
		return yield* Effect.fail(
			new Error(
				'Execute smoke check requires the KodyFetchGateway worker export.',
			),
		)
	}

	const origin = getAppBaseUrl({ env })
	const executor = createExecuteExecutor({
		env,
		exports: workerExports,
		gatewayProps: {
			baseUrl: origin,
			userId: null,
			email: null,
			request: null,
			storageContext: null,
		},
		timeoutMs: 10_000,
	})
	const result = yield* legacy('executor.execute', () =>
		executor.execute(executeSmokeCode, [...executeSmokeProviders]),
	)
	if (result.error) {
		return yield* Effect.fail(
			new Error(`Execute smoke check failed: ${result.error}`),
		)
	}
	if (result.result !== 42) {
		return yield* Effect.fail(
			new Error(
				`Execute smoke check returned unexpected result: ${getErrorMessage(result.result)}`,
			),
		)
	}
	return {
		result: result.result,
		scope: executeSmokeScope,
		proves: executeSmokeProves,
		notMcpExecute: true,
	}
})

export function handleExecuteSmokeRequest(request: Request, env: Env) {
	return handleSecretMaintenanceRequest({
		request,
		secret: env.CAPABILITY_REINDEX_SECRET,
		notConfiguredMessage: 'Origin-only execute smoke check is not configured',
		run: () => runExecuteSmokeCheck(env),
	})
}
