// effect-edge: TanStack Start streaming callback
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { getGlobalStartContext } from '@tanstack/react-start'
import type {} from './request-context.ts'
import {
	createStartHandler,
	defaultStreamHandler,
	getResponseStatus,
} from '@tanstack/react-start/server'
import { isOnlyPermissionDenied } from '#universal/permission-denied.ts'
import { secureNativeResponse } from '../src/app/native-response-envelope.ts'
import {
	collectServerTiming,
	getRequestContext,
} from '../src/request-context.ts'
import { d1RoundTripServerTiming } from '../src/d1-round-trip-timing.ts'
import { logDocumentErrors } from '../src/app/document-error-log.ts'
import {
	applyServerTimingHeader,
	pushServerTiming,
} from '../src/server-timing.ts'

const startHandler = createStartHandler((context) =>
	runEdge(
		Effect.gen(function* () {
			const nonce = getGlobalStartContext()?.nonce
			if (!nonce || context.router.options.ssr?.nonce !== nonce) {
				return yield* Effect.fail(
					new Error('Document rendering requires its matching request nonce'),
				)
			}
			// Router answers 500 for any errored match; a permission denial is a 403.
			const denied = isOnlyPermissionDenied(
				context.router.state.matches
					.filter((match) => match.status === 'error')
					.map((match) => match.error),
			)
			const status = denied ? 403 : getResponseStatus()
			if (!denied) logDocumentErrors(context.router.state.matches)
			const result = yield* outbound(
				'server.defaultStreamHandler',
				() => defaultStreamHandler(context),
				{ timeout: Duration.infinity },
			).pipe(Effect.mapError(outboundCause))
			const response = result instanceof Response ? result : result.response
			if (status === 200 || (response.status !== 200 && !denied)) return result
			const withStatus = new Response(response.body, {
				status,
				headers: response.headers,
			})
			return result instanceof Response
				? withStatus
				: { ...result, response: withStatus }
		}),
	),
)

export const renderNativeDocument = Effect.fn('server.renderNativeDocument')(
	function* (
		request: Request,
		env: Env,
		documentFailure?: { status: 403 | 404 | 500 },
	) {
		const nonce = crypto.randomUUID().replaceAll('-', '')
		const response = yield* pushServerTiming(
			getRequestContext(request)?.serverTiming,
			'ssr',
			() =>
				outbound('server.renderStart', renderStart, {
					timeout: Duration.infinity,
				}).pipe(Effect.mapError(outboundCause)),
		)
		function renderStart() {
			return startHandler(request, {
				context: {
					nonce,
					env,
					documentFailure,
				},
			})
		}
		// An upgraded socket has immutable headers and no document timing.
		if (response.status === 101) return response
		const secured = secureNativeResponse(
			request,
			response,
			env,
			nonce,
			documentFailure,
		)
		applyServerTimingHeader(
			secured.headers,
			collectServerTiming(
				request,
				d1RoundTripServerTiming(getRequestContext(request)?.d1),
			),
		)
		return secured
	},
)

export default { fetch: startHandler }
