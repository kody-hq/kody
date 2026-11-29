import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import { fileIdSchema } from '#universal/files.ts'
const scope = z.object({
	orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
	fileId: fileIdSchema,
})

export const fileCollaborationHttp = Effect.fn(
	'file-collaboration-http.fileCollaborationHttp',
)(function* ({
	params,
}: {
	params: { orgSlug: string; fileId: string }
}): Effect.fn.Return<Response, unknown> {
	const [
		{ getRequest },
		{ withWebsiteRead },
		{ websiteCapabilityContext },
		{ connectFileCollaboration },
		{ readParsedAuthSession, getAuthSessionExpiresAtMs },
	] = yield* Effect.all(
		[
			loadServerModule(
				'@tanstack/react-start/server',
				() => import('@tanstack/react-start/server'),
			),
			loadServerModule(
				'./mutation-context.ts',
				() => import('./mutation-context.ts'),
			),
			loadServerModule(
				'../../src/app/website-capability.ts',
				() => import('../../src/app/website-capability.ts'),
			),
			loadServerModule(
				'../../src/files/service.ts',
				() => import('../../src/files/service.ts'),
			),
			loadServerModule(
				'../../src/app/auth-session.ts',
				() => import('../../src/app/auth-session.ts'),
			),
		],
		{ concurrency: 'unbounded' },
	)
	const request = getRequest(),
		url = new URL(request.url)
	if (
		request.headers.get('Upgrade')?.toLowerCase() !== 'websocket' ||
		request.headers.get('Origin') !== url.origin
	)
		return new Response('Invalid connection', { status: 403 })
	const parsed = scope
		.extend({ sessionId: fileIdSchema })
		.safeParse({ ...params, sessionId: url.searchParams.get('session') })
	if (!parsed.success) return new Response('Not found', { status: 404 })
	return yield* Effect.catchCause(
		Effect.gen(function* () {
			return yield* withWebsiteRead(
				{ scope: { orgSlug: params.orgSlug, requireMembership: false } },
				(context) =>
					Effect.gen(function* () {
						const parsedSession = yield* legacy('readParsedAuthSession', () =>
							readParsedAuthSession(request),
						)
						const issuedAt = parsedSession?.issuedAt
						if (!issuedAt)
							return yield* Effect.fail(new Error('Session expired.'))
						return yield* legacy('connectFileCollaboration', () =>
							connectFileCollaboration(
								websiteCapabilityContext(context),
								params.fileId,
								parsed.data.sessionId,
								{
									issuedAt,
									expiresAt: getAuthSessionExpiresAtMs({
										rememberMe: parsedSession.session.rememberMe,
										issuedAt,
									}),
								},
							),
						)
					}),
			)
		}),
		() =>
			Effect.sync(() => {
				return new Response('File unavailable', {
					status: 403,
					headers: { 'Cache-Control': 'private, no-store' },
				})
			}),
	)
})
