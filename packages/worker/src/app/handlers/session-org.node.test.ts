import * as Effect from 'effect/Effect'
import { expect, test, vi } from 'vitest'
import type * as AuthSession from '#app/auth-session.ts'
import { createSessionHandler } from '#app/handlers/session.ts'

const loadSessionInfo = vi.hoisted(() =>
	vi.fn(() =>
		Effect.tryPromise({
			try: async () => ({ session: { username: 'kent' }, setCookie: null }),
			catch: (error) => error as never,
		}),
	),
)

vi.mock('#app/session-info.ts', () => ({ loadSessionInfo }))
vi.mock('#app/auth-session.ts', async (importOriginal) => ({
	...(await importOriginal<typeof AuthSession>()),
	readAuthSessionResult: () =>
		Effect.tryPromise({
			try: async () => ({
				session: { stableUserId: 'user-1' },
				setCookie: null,
			}),
			catch: (error) => error as never,
		}),
}))

const handler = createSessionHandler({} as Env)

test('?org evaluates flags with that org as the page org', async () => {
	for (const [query, pathname] of [
		['?org=kody', '/@kody'],
		['?org=bad/slug', undefined],
		['', undefined],
	] as const) {
		loadSessionInfo.mockClear()
		const response = await handler({
			request: new Request(`https://kody.codes/session${query}`),
		})
		expect(await response.json()).toMatchObject({ ok: true })
		expect(loadSessionInfo).toHaveBeenCalledWith(
			expect.any(Request),
			expect.anything(),
			pathname,
		)
	}
})
