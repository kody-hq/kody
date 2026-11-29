// effect-edge: framework callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { jsonResponse } from '#worker/json-response.ts'
import {
	destroyAuthCookie,
	isSecureRequest,
	readAuthSessionResult,
} from '#app/auth-session.ts'
import { loadSessionInfo } from '#app/session-info.ts'

export function createSessionHandler(env: Env) {
	return ({ request }: { request: Request }) =>
		runEdge(
			Effect.gen(function* () {
				const { session, setCookie } = yield* legacy(
					'session.createSessionHandler.readAuthSessionResult',
					() => readAuthSessionResult(request),
				)
				if (!session) {
					return jsonResponse({ ok: false as const })
				}

				const loaded = yield* legacy(
					'session.createSessionHandler.loadSessionInfo',
					() => loadSessionInfo(request, env, sessionOrgPathname(request)),
				)
				if (!loaded.session) {
					return jsonResponse(
						{ ok: false as const },
						{
							headers: {
								'Set-Cookie':
									loaded.setCookie ??
									(yield* legacy(
										'session.createSessionHandler.destroyAuthCookie',
										() => destroyAuthCookie(isSecureRequest(request)),
									)),
							},
						},
					)
				}

				return jsonResponse(
					{
						ok: true as const,
						session: loaded.session,
					},
					setCookie || loaded.setCookie
						? {
								headers: {
									'Set-Cookie': (setCookie ?? loaded.setCookie) as string,
								},
							}
						: undefined,
				)
			}),
		)
}

/**
 * `?org=<slug>` evaluates feature flags with that org as the page org, the
 * same as a page under `/@<slug>`. The desktop shell uses it to check a
 * package owner's flags before installing that owner's app.
 */
function sessionOrgPathname(request: Request) {
	const org = new URL(request.url).searchParams.get('org')
	return org && /^[a-zA-Z0-9_-]+$/.test(org) ? `/@${org}` : undefined
}
