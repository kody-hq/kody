import * as Sentry from '@sentry/cloudflare'
import {
	withDeadline,
	outboundTimeoutMs,
} from '@kody-internal/shared/with-deadline.ts'
import {
	buildRuntimeWorkerHealth,
	runtimeWorkerHealthPath,
} from '@kody-internal/shared/runtime-worker.ts'
import { runWithDeferredWork } from '#worker/deferred-work.ts'
import { withPackageAppAdmissionWrites } from '#worker/package-runtime/package-app-admission-writes.ts'
import {
	packageAppPrewarmHeader,
	packageAppPrewarmPath,
} from '#worker/package-runtime/package-app-prewarm-protocol.ts'
import { getWorkerSentryOptions } from './sentry-options.ts'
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
import { registerPackageAppSelfFetchHandler } from '#worker/package-runtime/package-app-self-fetch.ts'

const runtimeWorkerHandler = {
	async fetch(request: Request, env: Env, ctx: ExecutionContext) {
		return fetchRuntimeWorkerRequest(request, env, ctx)
	},
} satisfies ExportedHandler<Env>

export function fetchRuntimeWorkerRequest(
	request: Request,
	bindings: Env,
	ctx: Pick<ExecutionContext, 'waitUntil'>,
) {
	const env = withPackageAppAdmissionWrites(bindings)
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
			runWithDeferredWork(
				(promise) => ctx.waitUntil(promise),
				() =>
					respondToRuntimeStorageUnavailable(request, () =>
						runWithDynamicWorkerEvaluationBudget(serve),
					),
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

// An app's own `<assetBasePath>/…` reads, handed over by the fetch gateway,
// take this same handler in process (see package-app-self-fetch.ts).
registerPackageAppSelfFetchHandler(fetchRuntimeWorkerRequest)

async function dispatchRuntimeWorkerRequest(
	request: Request,
	env: Env,
	ctx: Pick<ExecutionContext, 'waitUntil'>,
	receivedAt: number,
	resolveCustomHostname: ResolveVerifiedCustomHostname,
) {
	const url = new URL(request.url)
	const isFront =
		typeof __KODY_APP_FRONT__ !== 'undefined' && __KODY_APP_FRONT__
	const computeCanary =
		isFront &&
		(env as { PACKAGE_APP_COMPUTE_CANARY?: string })
			.PACKAGE_APP_COMPUTE_CANARY === 'true'
	if (
		computeCanary &&
		(request.method !== 'GET' || url.pathname !== runtimeWorkerHealthPath)
	)
		return new Response('Not Found', { status: 404 })

	if (
		url.pathname === packageAppPrewarmPath &&
		request.headers.has(packageAppPrewarmHeader)
	) {
		const { handlePackageAppPrewarm } =
			await import('#app/package-app-prewarm.ts')
		return handlePackageAppPrewarm(request, env)
	}

	if (
		url.pathname === runtimeWorkerHealthPath &&
		isAllowedRequestHost({
			request,
			env,
			allowedHealthPath: runtimeWorkerHealthPath,
		})
	) {
		if (computeCanary) {
			const { appCompute } = await import('./app-compute-binding.ts')
			const compute = appCompute()
			await compute.checkPolicyBindings()
			const png = await compute.renderIcon(
				'<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="black"/></svg>',
			)
			if (png[0] !== 137 || png[1] !== 80 || png[2] !== 78 || png[3] !== 71)
				throw new Error('Private compute did not return a PNG')
		}
		const probe = request.headers.get('x-kody-probe-runtime') === '1'
		let runtimeVersion: string | undefined
		if (isFront && probe) {
			const response = await withDeadline(
				{ label: 'front.runtime_health', timeoutMs: outboundTimeoutMs.http },
				(signal) =>
					env.RUNTIME_WORKER!.fetch(
						new Request('https://kody.run' + runtimeWorkerHealthPath, {
							signal,
							headers: { 'x-kody-probe-runtime': '1' },
						}),
					),
			)
			const health = (await response.json()) as {
				status?: string
				version?: string
			}
			if (response.ok && health.status === 'ok') runtimeVersion = health.version
		}
		return Response.json(
			{
				version: probe ? env.CF_VERSION_METADATA?.id : undefined,
				runtimeVersion,
				...buildRuntimeWorkerHealth({
					commitSha: (env as { APP_COMMIT_SHA?: string }).APP_COMMIT_SHA,
					cookieSecretConfigured: Boolean(env.COOKIE_SECRET?.trim()),
				}),
			},
			{
				headers: {
					'Cache-Control': 'no-store',
					'X-Kody-Serving-Worker': isFront ? 'front' : 'runtime',
				},
			},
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
		{ receivedAt, resolveCustomHostname, useEdgeAdmission: true },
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

export const packageAppHttp = Sentry.withSentry(
	(env: Env) => getWorkerSentryOptions(env),
	runtimeWorkerHandler,
)
