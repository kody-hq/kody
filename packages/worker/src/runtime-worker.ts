import * as Sentry from '@sentry/cloudflare'
import { WorkerEntrypoint } from 'cloudflare:workers'
import {
	buildRuntimeWorkerHealth,
	runtimeWorkerHealthPath,
	type RuntimePackageAppServeInput,
	type RuntimeWorkerServiceContract,
} from '@kody-internal/shared/runtime-worker.ts'
import { StorageRunner } from './storage-runner.ts'
import { RunLog } from './run-records/run-log-do.ts'
import { PackageRealtimeSession } from '#worker/package-runtime/realtime-session.ts'
import { DynamicCallableWorkflow } from '#worker/package-runtime/package-workflows.ts'
import { PackageAppRuntimeBridgeRpc as PackageAppRuntimeBridge } from '#worker/package-runtime/package-app.ts'
import { servePackageAppRequest } from '#worker/package-runtime/package-app-serve.ts'
import { runWithDeferredWork } from '#worker/deferred-work.ts'
import { KodyFetchGateway } from '#mcp/fetch-gateway.ts'
import { DynamicWorkerUsageTail } from '#worker/usage/dynamic-worker-cpu.ts'
import {
	getWorkerEntrypointSentryOptions,
	getWorkerSentryOptions,
} from './sentry-options.ts'
import {
	handlePackageAppRequest,
	isPackageAppRequestPath,
} from '#app/handlers/package-app.ts'
import {
	createVerifiedCustomHostnameResolver,
	handlePackageAppOriginRequest,
	type ResolveVerifiedCustomHostname,
} from '#app/package-app-origin.ts'
import { withPackageHostHttps } from '#app/package-host-https.ts'
import {
	isAllowedRequestHost,
	refuseNonCanonicalProductionHost,
} from '#app/canonical-host.ts'
import { runWithDynamicWorkerEvaluationBudget } from '#worker/dynamic-worker-evaluation-budget.ts'
import { respondToRuntimeStorageUnavailable } from '#worker/runtime-worker-storage-unavailable.ts'
import { fetchPackagePreviewOnRuntime } from '#worker/package-previews/fetch.ts'
import { dispatchPackagePreviewOnRuntime } from '#worker/package-previews/dispatch.ts'
import { toApiError } from '#worker/open-api/errors.ts'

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

const runtimeWorkerHandler = {
	async fetch(request: Request, env: Env, ctx: ExecutionContext) {
		return fetchRuntimeWorkerRequest(request, env, ctx)
	},
} satisfies ExportedHandler<Env>

function fetchRuntimeWorkerRequest(
	request: Request,
	env: Env,
	ctx: Pick<ExecutionContext, 'waitUntil'>,
) {
	const receivedAt = Date.now()
	const resolveCustomHostname = createVerifiedCustomHostnameResolver(
		request,
		env,
	)
	return withPackageHostHttps({
		request,
		env,
		isVerifiedCustomHostname: async () =>
			Boolean(await resolveCustomHostname()),
		run: (serve) =>
			respondToRuntimeStorageUnavailable(() =>
				runWithDynamicWorkerEvaluationBudget(serve),
			),
		serve: () =>
			dispatchRuntimeWorkerRequest(
				request,
				env,
				ctx,
				receivedAt,
				resolveCustomHostname,
			),
	})
}

async function dispatchRuntimeWorkerRequest(
	request: Request,
	env: Env,
	ctx: Pick<ExecutionContext, 'waitUntil'>,
	receivedAt: number,
	resolveCustomHostname: ResolveVerifiedCustomHostname,
) {
	const url = new URL(request.url)

	if (
		url.pathname === runtimeWorkerHealthPath &&
		isAllowedRequestHost({
			request,
			env,
			allowedHealthPath: runtimeWorkerHealthPath,
		})
	) {
		return Response.json(
			buildRuntimeWorkerHealth({
				commitSha: (env as { APP_COMMIT_SHA?: string }).APP_COMMIT_SHA,
				cookieSecretConfigured: Boolean(env.COOKIE_SECRET?.trim()),
			}),
		)
	}

	const nonCanonicalHost = refuseNonCanonicalProductionHost({
		request,
		env,
		allowedHealthPath: runtimeWorkerHealthPath,
	})
	if (nonCanonicalHost) {
		// Customer custom hostnames are not in the sync allowlist. Let a
		// verified app binding through; everything else keeps the 404.
		const customHostname = await resolveCustomHostname()
		if (!customHostname) return nonCanonicalHost
	}

	const packageAppOriginResponse = await handlePackageAppOriginRequest(
		request,
		env,
		ctx,
		{ receivedAt, resolveCustomHostname },
	)
	if (packageAppOriginResponse) return packageAppOriginResponse

	if (isPackageAppRequestPath(url.pathname)) {
		return runWithDeferredWork(
			(promise) => ctx.waitUntil(promise),
			() => handlePackageAppRequest(request, env),
		)
	}

	return new Response('Not Found', { status: 404 })
}

export default Sentry.withSentry(
	(env: Env) => getWorkerSentryOptions(env),
	runtimeWorkerHandler,
)
