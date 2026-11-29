// effect-edge: Native Worker entry and Start router callbacks require Promises
import { isServerFunctionRequest } from './action-page-method.ts'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Sentry from '@sentry/cloudflare'
import { setAuthSessionSecret } from '../src/app/auth-session.ts'
import { env as moduleEnv } from 'cloudflare:workers'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import { getEnv } from '../src/app/env.ts'
import { runWithRequestContext } from '../src/request-context.ts'
import {
	allowReplicaReads,
	beginD1ReplicaReads,
	d1FreshReadSetCookie,
	installD1ReplicaReads,
	renderWithReplicaReads,
} from '../src/d1-replica-reads.ts'
import { runWithDeferredWork } from '../src/deferred-work.ts'
import { wasSentryReported } from '../src/app/sentry-reported-error.ts'
import {
	renderInternalServerErrorPage,
	retryHrefFromRequest,
} from '../src/app/internal-error-page.ts'
import {
	deploySkewBuildHeader,
	normalizeDeploySkewBuildId,
} from '../universal/deploy-skew.ts'

/**
 * Dev server only and opt-in. Production builds replace the condition with
 * `false`, so the binding probe never ships.
 */
const perfProbe =
	import.meta.env.DEV && import.meta.env.VITE_KODY_PERF_PROBE === '1'
		? import('./perf-probe.ts')
		: undefined

type RenderDocument = (
	request: Request,
	env: Env,
	failure?: { status: 403 | 404 | 500 },
) => Effect.Effect<Response, unknown>

/** The same HTTP boundary is used by the origin worker and its contract tests. */
export function createHttpRequestHandler(renderDocument: RenderDocument) {
	return async function handleRequest(
		request: Request,
		env: Env,
		ctx?: Pick<ExecutionContext, 'waitUntil'>,
	) {
		const inRequest = <T>(run: () => Promise<T>) =>
			runWithDeferredWork(
				ctx ? (promise) => ctx.waitUntil(promise) : undefined,
				() => runWithRequestContext(request, run),
			)
		try {
			const bindings = getEnv(env)
			// Document code reads `env` from `cloudflare:workers`, a separate object.
			installD1ReplicaReads(bindings)
			installD1ReplicaReads(moduleEnv)
			const probe = perfProbe ? await perfProbe : undefined
			if (probe && new URL(request.url).pathname === probe.perfProbeDumpPath) {
				return probe.dumpPerfProbe()
			}
			const probeHeadersReady = probe?.startPerfProbe(request, bindings)
			setAuthSessionSecret(bindings.COOKIE_SECRET)
			const response = inRequest(async () => {
				beginD1ReplicaReads(request, bindings)
				const render = () =>
					renderWithReplicaReads(request, () =>
						renderDocument(request, bindings),
					)
				if (isServerFunctionRequest(request)) {
					// Documents opt in per route. A GET that writes runs again on the
					// primary, see `renderWithReplicaReads`.
					allowReplicaReads(request)
					const response = await runEdge(render())
					// Start serializes thrown redirects after request middleware finishes.
					// Enforce RPC privacy on the final response, even when shared document
					// loaders set public caching for their canonical document redirects.
					const headers = new Headers(response.headers)
					headers.set('Cache-Control', 'private, no-store')
					// Advertise the live Worker commit so stale tabs can hard-navigate
					// instead of rendering a newer loader shape (KODY-DP).
					const buildId = normalizeDeploySkewBuildId(bindings.APP_COMMIT_SHA)
					if (buildId) headers.set(deploySkewBuildHeader, buildId)
					const freshRead = await runEdge(
						d1FreshReadSetCookie(request, bindings),
					)
					if (freshRead) headers.append('Set-Cookie', freshRead)
					return new Response(response.body, {
						status: response.status,
						statusText: response.statusText,
						headers,
					})
				}
				const document = await runEdge(render())
				const freshRead = await runEdge(
					d1FreshReadSetCookie(request, bindings),
				)
				// An upgraded socket has immutable headers.
				if (!freshRead || document.status === 101) return document
				const headers = new Headers(document.headers)
				headers.append('Set-Cookie', freshRead)
				return new Response(document.body, {
					status: document.status,
					statusText: document.statusText,
					headers,
				})
			})
			// Start initializes shared route modules on the first request. Keep that
			// work alive if a health probe disconnects during cold initialization,
			// otherwise workerd can leave later requests waiting on cancelled I/O.
			ctx?.waitUntil(
				response.then(
					() => undefined,
					() => undefined,
				),
			)
			const settled = await response
			probeHeadersReady?.()
			return settled
		} catch (error) {
			console.error('Native app request failed:', error)
			if (!wasSentryReported(error)) {
				try {
					Sentry.captureException(error, {
						tags: {
							surface: 'app-router',
							pathname: new URL(request.url).pathname,
						},
					})
				} catch {
					/* Reporting must not prevent an error response. */
				}
			}
			// Never redispatch a failed request. It may already have committed a write,
			// and Start also owns webhook, callback, and server-function dispatch.
			const response = renderInternalServerErrorPage(
				retryHrefFromRequest(request),
			)
			return request.method === 'HEAD'
				? new Response(null, {
						status: response.status,
						headers: response.headers,
					})
				: response
		}
	}
}

export const handleRequest = createHttpRequestHandler((...args) =>
	outbound<typeof import('./server.ts')>(
		'httpEntry.loadNativeRenderer',
		() => import('./server.ts'),
		{ timeout: Duration.infinity },
	).pipe(
		Effect.flatMap(({ renderNativeDocument }) =>
			renderNativeDocument(...args),
		),
	),
)
