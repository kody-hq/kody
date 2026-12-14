import * as Sentry from '@sentry/cloudflare'
import { WorkerEntrypoint } from 'cloudflare:workers'
import { withPackageAppAdmissionWrites } from '#worker/package-runtime/package-app-admission-writes.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { getWorkerEntrypointSentryOptions } from '#worker/sentry-options.ts'
import {
	apiRequestIdHeader,
	type ApiRequestProgress,
} from '@kody-internal/shared/api-request-progress.ts'
import type * as HttpHandler from './http-handler.ts'
import {
	readApiRequestProgress,
	runWithApiRequestProgress,
} from './request-progress.ts'
import { isolateMemo } from '#worker/isolate-memo.ts'

// The handler pulls in the capability registry; load it on the first API
// request instead of during origin startup (see startup-budget.md).
const loadHttpHandler: () => Promise<typeof HttpHandler> = isolateMemo(
	() => import('./http-handler.ts'),
)

/**
 * `KodyApi` — the origin's entrypoint for the `kody-api` edge worker that
 * serves `api.kody.codes`. The edge worker owns rate limits, CORS, header
 * stripping, and size caps; this entrypoint authenticates the API token and
 * runs the operation next to D1 and the capability registry. Links in
 * results use the configured app origin, never the API host.
 */
class KodyApiEntrypoint extends WorkerEntrypoint<Env> {
	constructor(ctx: ExecutionContext, env: Env) {
		super(
			ctx,
			withPackageAppAdmissionWrites(env, (work) => ctx.waitUntil(work)),
		)
	}

	async fetch(request: Request): Promise<Response> {
		const { handleOpenApiRequest } = await loadHttpHandler()
		return runWithApiRequestProgress(
			{ env: this.env, requestId: request.headers.get(apiRequestIdHeader) },
			() =>
				handleOpenApiRequest({
					request,
					env: this.env,
					appOrigin: getAppBaseUrl({ env: this.env }),
					waitUntil: (promise) => this.ctx.waitUntil(promise),
					loopbackExports: this.ctx.exports,
				}),
		)
	}

	/**
	 * For the edge, after this entrypoint died on a CPU or memory limit: the
	 * last step that request recorded, so the 503 can name it.
	 */
	async readRequestProgress(
		requestId: string,
	): Promise<ApiRequestProgress | null> {
		return readApiRequestProgress({ env: this.env, requestId })
	}
}

export const KodyApi = Sentry.withSentry(
	getWorkerEntrypointSentryOptions,
	KodyApiEntrypoint,
)
export type KodyApi = KodyApiEntrypoint
