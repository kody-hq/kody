import * as Effect from 'effect/Effect'
import { getOidcJwksDocument } from '#worker/oidc/keys.ts'

export const handleOidcJwksRequest = Effect.fn('jwks.handleOidcJwksRequest')(
	function* (request: Request, env: Env) {
		if (request.method !== 'GET' && request.method !== 'HEAD') {
			return new Response('Method not allowed', { status: 405 })
		}
		const body = JSON.stringify(yield* getOidcJwksDocument(env))
		const headers = {
			'Cache-Control': 'public, max-age=3600',
			'Content-Type': 'application/json; charset=utf-8',
		}
		if (request.method === 'HEAD') {
			return new Response(null, { status: 200, headers })
		}
		return new Response(body, { status: 200, headers })
	},
)
