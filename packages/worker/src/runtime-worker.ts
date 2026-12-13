import * as Sentry from '@sentry/cloudflare'
import { WorkerEntrypoint } from 'cloudflare:workers'
import type {
	RuntimePackageAppServeInput,
	RuntimeWorkerServiceContract,
} from '@kody-internal/shared/runtime-worker.ts'
import { StorageRunner } from './storage-runner.ts'
import { RunLog } from './run-records/run-log-do.ts'
import { PackageRealtimeSession } from '#worker/package-runtime/realtime-session.ts'
import { DynamicCallableWorkflow } from '#worker/package-runtime/package-workflows.ts'
import { PackageAppRuntimeBridgeRpc as PackageAppRuntimeBridge } from '#worker/package-runtime/package-app.ts'
import { runWithDeferredWork } from '#worker/deferred-work.ts'
import { KodyFetchGateway } from '#mcp/fetch-gateway.ts'
import { DynamicWorkerUsageTail } from '#worker/usage/dynamic-worker-cpu.ts'
import {
	getWorkerEntrypointSentryOptions,
	getWorkerSentryOptions,
} from './sentry-options.ts'
import { runWithDynamicWorkerEvaluationBudget } from '#worker/dynamic-worker-evaluation-budget.ts'
import { toApiError } from '#worker/open-api/errors.ts'

async function fetchRuntimeWorkerRequest(
	request: Request,
	env: Env,
	ctx: Pick<ExecutionContext, 'waitUntil'>,
) {
	const http = await import('./package-app-http.ts')
	return http.fetchRuntimeWorkerRequest(request, env, ctx)
}

const runtimeWorkerHandler = {
	fetch: fetchRuntimeWorkerRequest,
} satisfies ExportedHandler<Env>

export default Sentry.withSentry(getWorkerSentryOptions, runtimeWorkerHandler)

/**
 * Package runtime Worker entrypoint (script `kody-runtime`, deployed from
 * `packages/runtime-worker/wrangler.jsonc`).
 *
 * Owns the untrusted-code execution lane extracted from the main `kody`
 * Worker per ADR 0016: the package-app origin (`PACKAGE_APP_BASE_URL`),
 * inline package-app serving, dynamic callable workflows, and the runtime
 * Durable Objects exported below. The main Worker
 * forwards runtime-owned requests here over the `RUNTIME_WORKER` service
 * binding (see `runtime-worker-routing.ts` and
 * `@kody-internal/shared/runtime-worker.ts`).
 *
 * `KodyFetchGateway` and `PackageAppRuntimeBridge` are loopback
 * `ctx.exports` entrypoints for dynamically loaded package isolates, so this
 * script exports its own instances rather than calling back into the main
 * Worker.
 *
 * `RuntimeWorkerService` is the named `RUNTIME_WORKER` entrypoint: `.fetch`
 * keeps wholesale HTTP forward, and `servePackageApp` serves package apps for
 * slim-origin callers that lack `PackageAppRuntimeBridge` (ADR 0034).
 */
export {
	StorageRunner,
	RunLog,
	PackageRealtimeSession,
	DynamicCallableWorkflow,
	PackageAppRuntimeBridge,
	KodyFetchGateway,
	DynamicWorkerUsageTail,
}

/**
 * Named entrypoint for the origin `RUNTIME_WORKER` service binding.
 */
class RuntimeWorkerServiceEntrypoint
	extends WorkerEntrypoint<Env>
	implements RuntimeWorkerServiceContract
{
	async fetch(request: Request): Promise<Response> {
		return fetchRuntimeWorkerRequest(request, this.env, this.ctx)
	}

	async fetchPackagePreview(
		input: Parameters<RuntimeWorkerServiceContract['fetchPackagePreview']>[0],
	): ReturnType<RuntimeWorkerServiceContract['fetchPackagePreview']> {
		try {
			const { fetchPackagePreviewOnRuntime } =
				await import('#worker/package-previews/fetch.ts')
			const response = await runWithDynamicWorkerEvaluationBudget(() =>
				runWithDeferredWork(
					(promise) => this.ctx.waitUntil(promise),
					() => fetchPackagePreviewOnRuntime(this.env, input),
				),
			)
			return { response }
		} catch (error) {
			const apiError = toApiError(error, { operation: 'packagePreviewFetch' })
			if (apiError.status === 500) throw error
			return {
				error: {
					status: apiError.status,
					headers: apiError.headers,
					...apiError.toBody().error,
				},
			}
		}
	}

	async dispatchPackagePreview(
		input: Parameters<
			RuntimeWorkerServiceContract['dispatchPackagePreview']
		>[0],
	): ReturnType<RuntimeWorkerServiceContract['dispatchPackagePreview']> {
		try {
			const { dispatchPackagePreviewOnRuntime } =
				await import('#worker/package-previews/dispatch.ts')
			const result = await runWithDynamicWorkerEvaluationBudget(() =>
				runWithDeferredWork(
					(promise) => this.ctx.waitUntil(promise),
					() => dispatchPackagePreviewOnRuntime(this.env, input),
				),
			)
			return { result }
		} catch (error) {
			const apiError = toApiError(error, {
				operation: 'packagePreviewDispatch',
			})
			if (apiError.status === 500) throw error
			return {
				error: {
					status: apiError.status,
					headers: apiError.headers,
					...apiError.toBody().error,
				},
			}
		}
	}

	async servePackageApp(input: RuntimePackageAppServeInput): Promise<Response> {
		const { servePackageAppRequest } =
			await import('#worker/package-runtime/package-app-serve.ts')
		return runWithDynamicWorkerEvaluationBudget(
			async () =>
				await runWithDeferredWork(
					(promise) => this.ctx.waitUntil(promise),
					() =>
						servePackageAppRequest({
							request: input.request,
							env: this.env,
							owner: input.owner,
							visitor: input.visitor,
							identity: input.identity ?? null,
							consentPrincipal: input.consentPrincipal ?? null,
							approvedPublishedCommit: input.approvedPublishedCommit,
							visitSession: input.visitSession ?? null,
							packagePath: input.packagePath,
							dispatch: input.dispatch,
						}),
				),
		)
	}
}

export const RuntimeWorkerService = Sentry.withSentry(
	getWorkerEntrypointSentryOptions,
	RuntimeWorkerServiceEntrypoint,
)
export type RuntimeWorkerService = RuntimeWorkerServiceEntrypoint
