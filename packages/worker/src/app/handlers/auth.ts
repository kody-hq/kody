// effect-edge: framework callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import { authenticateWebsite } from '#worker/identity/auth-operations.ts'
export function createAuthHandler(env: Env) {
	return ({ request }: { request: Request }) =>
		runEdge(
			Effect.gen(function* () {
				const url = new URL(request.url)

				const parsed = yield* outbound(
					'auth.createAuthHandler.json',
					() => request.json<Record<string, unknown>>(),
					{ timeout: 5_000 },
				).pipe(
					Effect.match({
						onSuccess: (body) => ({ body }),
						onFailure: () => null,
					}),
				)
				if (!parsed) {
					return Response.json(
						{ error: 'Invalid JSON payload.' },
						{ status: 400 },
					)
				}
				const result = yield* legacy(
					'auth.createAuthHandler.authenticateWebsite',
					() => authenticateWebsite({ env, request, url, body: parsed.body }),
				)
				return Response.json(result.data, {
					status: result.status,
					headers: result.headers,
				})
			}),
		)
}
