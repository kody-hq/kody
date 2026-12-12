import * as Sentry from '@sentry/cloudflare'
import {
	buildRuntimeWorkerHealth,
	runtimeWorkerHealthPath,
} from '@kody-internal/shared/runtime-worker.ts'
import { runWithDeferredWork } from '#worker/deferred-work.ts'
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
import { runWithD1MetadataReplicaReads } from '#worker/d1-replica-reads.ts'

const runtimeWorkerHandler = {
	async fetch(request: Request, env: Env, ctx: ExecutionContext) {
		return fetchRuntimeWorkerRequest(request, env, ctx)
	},
} satisfies ExportedHandler<Env>

export function fetchRuntimeWorkerRequest(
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

	const packageAppOriginResponse = await runWithDeferredWork(
		(promise) => ctx.waitUntil(promise),
		() =>
			runWithD1MetadataReplicaReads(request, env, () =>
				handlePackageAppOriginRequest(request, env, ctx, {
					receivedAt,
					resolveCustomHostname,
				}),
			),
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
