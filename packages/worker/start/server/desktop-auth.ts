// effect-edge: TanStack Start server functions
import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import { createServerFn } from '@tanstack/react-start'
import { redirect } from '@tanstack/react-router'
import {
	parseDesktopAuthRequest,
	desktopAuthHash,
	desktopAuthSecret,
} from '#app/desktop-auth-request.ts'
import { getRequest } from '@tanstack/react-start/server'
import { getStartRequestEnv } from './request-env.ts'
import { withWebsiteRead, withWebsiteMutation } from './mutation-context.ts'
import { publicAuthContext } from './auth-mutation-context.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	readParsedAuthSession,
	getAuthSessionExpiresAtMs,
	setAuthSessionSecret,
	createAuthCookie,
	isSecureRequest,
} from '#app/auth-session.ts'
import { isCredentialInvalidatedByStoredPasswordChange } from '#worker/password-change-lockout.ts'

export const loadDesktopLogin = createServerFn({ method: 'GET' })
	.validator(parseDesktopAuthRequest)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const env = getStartRequestEnv()
				const request = getRequest()
				setAuthSessionSecret(env.COOKIE_SECRET)
				if (
					!(yield* legacy('readAuthenticatedAppUser', () =>
						readAuthenticatedAppUser(request, env),
					))
				) {
					const returnTo = `/desktop/login?${new URLSearchParams(data)}`
					return yield* Effect.fail(
						redirect({
							href: `/${data.mode}?redirectTo=${encodeURIComponent(returnTo)}`,
							statusCode: 302,
						}),
					)
				}
				return yield* withWebsiteRead({}, ({ user }) =>
					Effect.sync(() => {
						return {
							email: user.email,
							personId: user.sessionUserId,
						}
					}),
				)
			}),
		),
	)
export const approveDesktopLogin = createServerFn({ method: 'POST' })
	.validator((input: unknown) => {
		const request = parseDesktopAuthRequest(input)
		const personId = (input as { personId?: unknown }).personId
		if (typeof personId !== 'string' || !/^[a-f0-9]{64}$/.test(personId))
			throw new Error('Please refresh this page and try again.')
		return { ...request, personId }
	})
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				yield* publicAuthContext()
				return yield* withWebsiteMutation({}, ({ request, env, user }) =>
					Effect.gen(function* () {
						if (data.personId !== user.sessionUserId)
							return yield* Effect.fail(
								new Error(
									'Your browser account changed. Please refresh this page and try again.',
								),
							)
						const parsed = yield* legacy('readParsedAuthSession', () =>
							readParsedAuthSession(request),
						)
						if (!parsed?.issuedAt)
							return yield* Effect.fail(new Error('Please sign in again.'))
						const code = desktopAuthSecret()
						const now = yield* Clock.currentTimeMillis
						yield* Effect.mapError(
							outbound(
								'desktop-auth.deleteExpiredGrants',
								() =>
									env.APP_DB.prepare(
										'DELETE FROM desktop_login_grants WHERE expires_at < ?',
									)
										.bind(now)
										.run(),
								{ timeout: 'Infinity' },
							),
							outboundCause,
						)
						yield* Effect.gen(function* () {
							const effectValue1 = yield* legacy('desktopAuthHash', () =>
								desktopAuthHash(code),
							)
							return yield* Effect.mapError(
								outbound(
									'desktop-auth.insertGrant',
									() =>
										env.APP_DB.prepare(
											'INSERT INTO desktop_login_grants (code_hash, challenge, person_id, session_issued_at, session_expires_at, remember_me, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
										)
											.bind(
												effectValue1,
												data.challenge,
												user.sessionUserId,
												parsed.issuedAt,
												getAuthSessionExpiresAtMs({
													rememberMe: parsed.session.rememberMe,
													issuedAt: parsed.issuedAt,
												}),
												parsed.session.rememberMe ? 1 : 0,
												now + 90_000,
											)
											.run(),
									{ timeout: 'Infinity' },
								),
								outboundCause,
							)
						})
						const callback = new URL(data.callback)
						callback.searchParams.set('code', code)
						callback.searchParams.set('state', data.state)
						return { callback: callback.href }
					}),
				)
			}),
		),
	)
export const desktopSessionHttp = Effect.fn('desktop-auth.desktopSessionHttp')(
	function* ({ request }: { request: Request }) {
		const env = getStartRequestEnv()
		const headers = { 'Cache-Control': 'private, no-store' }
		const reject = () =>
			Response.json(
				{ error: 'Desktop sign-in expired. Please try again.' },
				{ status: 400, headers },
			)
		if (
			request.headers.get('Content-Type')?.split(';')[0]?.trim() !==
				'application/json' ||
			(request.headers.has('Origin') &&
				request.headers.get('Origin') !== new URL(request.url).origin)
		)
			return reject()
		const data = yield* outbound(
			'desktop-auth.json',
			() => request.json<{ code?: unknown; verifier?: unknown }>(),
			{ timeout: 'Infinity' },
		).pipe(Effect.catch(() => Effect.succeed(null)))
		const code = data?.code
		const verifier = data?.verifier
		if (
			typeof code !== 'string' ||
			!/^[A-Za-z0-9_-]{43}$/.test(code) ||
			typeof verifier !== 'string' ||
			!/^[A-Za-z0-9_-]{43}$/.test(verifier)
		)
			return reject()
		const now = yield* Clock.currentTimeMillis
		const codeHash = yield* legacy('desktopAuthHash', () =>
			desktopAuthHash(code),
		)
		const challenge = yield* legacy('desktopAuthHash', () =>
			desktopAuthHash(verifier),
		)
		const grant = yield* Effect.mapError(
			outbound(
				'desktop-auth.consumeGrant',
				() =>
					env.APP_DB.prepare(
						'DELETE FROM desktop_login_grants WHERE code_hash = ? AND challenge = ? AND expires_at >= ? RETURNING *',
					)
						.bind(codeHash, challenge, now)
						.first<{
							person_id: string
							session_issued_at: number
							session_expires_at: number
							remember_me: number
						}>(),
				{ timeout: 'Infinity' },
			),
			outboundCause,
		)
		if (!grant || grant.session_expires_at < now) return reject()
		const user = yield* Effect.mapError(
			outbound(
				'desktop-auth.loadGrantUser',
				() =>
					env.APP_DB.prepare(
						'SELECT email, password_changed_at FROM users WHERE stable_user_id = ? AND deleted_at IS NULL AND deleting_at IS NULL AND suspended_at IS NULL',
					)
						.bind(grant.person_id)
						.first<{ email: string; password_changed_at: string | null }>(),
				{ timeout: 'Infinity' },
			),
			outboundCause,
		)
		if (
			!user ||
			isCredentialInvalidatedByStoredPasswordChange({
				issuedAtMs: grant.session_issued_at,
				storedPasswordChangedAt: user.password_changed_at,
			})
		)
			return reject()
		setAuthSessionSecret(env.COOKIE_SECRET)
		const cookie = yield* legacy('createAuthCookie', () =>
			createAuthCookie(
				{
					stableUserId: grant.person_id,
					email: user.email,
					rememberMe: grant.remember_me === 1,
				},
				isSecureRequest(request),
			),
		)
		yield* legacy('logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'auth',
				action: 'login',
				result: 'success',
				email: user.email,
				ip: getRequestIp(request) ?? undefined,
				path: '/desktop/session',
			}),
		)
		return new Response(null, {
			status: 204,
			headers: { ...headers, 'Set-Cookie': cookie },
		})
	},
)
