import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import {
	createAuthCookie,
	setAuthSessionSecret,
	type AuthSession,
} from '#app/auth-session.ts'
import { loadSessionInfo } from '#app/session-info.ts'
import { executePreparedD1Batch } from '#worker/test-support/d1-prepared-batch.ts'

const testCookieSecret = 'test-cookie-secret-0123456789abcdef0123456789'

test('loadSessionInfo signs out a deleting account and clears the session cookie', async () => {
	setAuthSessionSecret(testCookieSecret)
	const session: AuthSession = {
		stableUserId: ownerIdFromStored('a').repeat(64),
		email: 'deleting@example.com',
		rememberMe: false,
	}
	const cookie = await runEdge(createAuthCookie(session, false))
	const env = {
		COOKIE_SECRET: testCookieSecret,
		APP_DB: {
			prepare(query: string) {
				const normalizedQuery = query.replace(/\s+/g, ' ').trim().toLowerCase()
				const statement = {
					query,
					bind() {
						return statement
					},
					async all() {
						if (
							normalizedQuery.startsWith('select') &&
							normalizedQuery.includes('from "users"')
						) {
							return {
								results: [
									{
										id: 7,
										email: 'deleting@example.com',
										username: 'deleting-user',
										stable_user_id: 'a'.repeat(64),
										deleting_at: '2026-08-31 15:00:00',
									},
								],
								meta: { changes: 0 },
							}
						}
						if (normalizedQuery.includes('from user_roles ur')) {
							return { results: [], meta: { changes: 0 } }
						}
						return { results: [], meta: { changes: 0 } }
					},
					async first() {
						return null
					},
					async run() {
						return { meta: { changes: 0 } }
					},
				}
				return statement
			},
			async batch(statements: Array<{ query?: string }>) {
				return await executePreparedD1Batch(statements)
			},
			async exec() {
				return
			},
		} as unknown as D1Database,
	} as Env

	const loaded = await runEdge(
		loadSessionInfo(
			new Request('https://example.com/', { headers: { Cookie: cookie } }),
			env,
		),
	)
	expect(loaded.session).toBeNull()
	expect(loaded.setCookie ?? '').toContain('kody_session=')
	expect(loaded.setCookie ?? '').toContain('Max-Age=0')
})
