import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { userMeterRpc } from '#worker/entitlements/user-meter-client.ts'

const authMock = vi.hoisted(() => ({
	loadResolvedRequestAuth: vi.fn(),
}))

vi.mock('./request-auth-cache.ts', () => ({
	loadResolvedRequestAuth: authMock.loadResolvedRequestAuth,
}))

const { withProtocolAccountWriteLease } =
	await import('./account-write-lease-middleware.ts')

test('authenticated delayed mutation holds web lease through handler completion', async () => {
	authMock.loadResolvedRequestAuth.mockReturnValue(
		Effect.succeed({
			sessionUserId: '1',
			user: {
				accountDeleting: false,
				mcpUser: { userId: ownerIdFromStored('user-a') },
			},
		}),
	)
	const meter = createInMemoryUserMeterEnv()
	const meterA = userMeterRpc({
		env: meter.env,
		userId: ownerIdFromStored('user-a'),
	})
	const db = {
		prepare(query: string) {
			return {
				bind() {
					return {
						async first() {
							if (query.includes('deleting_at')) {
								return { deleting_at: null }
							}
							return null
						},
						async run() {
							return { meta: { changes: 1 } }
						},
						async all() {
							return { results: [], meta: { changes: 0 } }
						},
					}
				},
			}
		},
		async batch() {
			return []
		},
	} as unknown as D1Database
	let startHandler: () => void = () => undefined
	let finishHandler: () => void = () => undefined
	const started = new Promise<void>((resolve) => {
		startHandler = resolve
	})
	const finish = new Promise<void>((resolve) => {
		finishHandler = resolve
	})
	const responsePromise = runEdge(
		withProtocolAccountWriteLease(
			new Request('https://example.com/auth', { method: 'POST' }),
			{
				APP_DB: db,
				USER_METER: meter.env.USER_METER,
			} as Env,
			async () => {
				expect(await meterA.countActiveWriteLeases()).toEqual({ count: 1 })
				startHandler()
				await finish
				return Response.json({ ok: true })
			},
		),
	)
	await started
	expect(await meterA.countActiveWriteLeases()).toEqual({ count: 1 })
	finishHandler()
	await expect(responsePromise).resolves.toMatchObject({ status: 200 })
	expect(await meterA.countActiveWriteLeases()).toEqual({ count: 0 })
})

test.each([
	['POST', '/auth'],
	['GET', '/account/mcp-servers/oauth/callback'],
	['POST', '/logout'],
	['POST', '/account/delete'],
	['PUT', '/protocol-write'],
	['PATCH', '/protocol-write'],
	['DELETE', '/protocol-write'],
])(
	'deleting accounts cannot enter mutating protocol %s %s',
	async (method, path) => {
		authMock.loadResolvedRequestAuth.mockReturnValue(
			Effect.succeed({
				user: {
					accountDeleting: true,
					mcpUser: { userId: ownerIdFromStored('user-a') },
				},
			}),
		)
		const next = vi.fn(async () => ({ response: new Response('unsafe') }))
		const result = await runEdge(
			withProtocolAccountWriteLease(
				new Request(`https://example.com${path}`, { method }),
				{} as Env,
				next,
			),
		)
		expect(result).toBeInstanceOf(Response)
		if (!(result instanceof Response))
			throw new Error('Expected an account deletion denial')
		expect(result.status).toBe(409)
		expect(await result.json()).toMatchObject({
			error: { code: 'account_deleting' },
		})
		expect(next).not.toHaveBeenCalled()
	},
)

test.each([
	'/account/billing/success',
	'/@acme/-/billing/success',
	'/@acme/-/billing/portal',
])(
	'GET %s does not claim a protocol lease for a native mutation',
	async (path) => {
		authMock.loadResolvedRequestAuth.mockClear()
		const next = vi.fn(async () => ({ response: new Response('checkout') }))
		await runEdge(
			withProtocolAccountWriteLease(
				new Request(`https://example.com${path}`),
				{} as Env,
				next,
			),
		)
		expect(next).toHaveBeenCalledOnce()
		expect(authMock.loadResolvedRequestAuth).not.toHaveBeenCalled()
	},
)
