import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import { personalUsageSlug } from './account-usage.ts'
import { personalOrgUsageRedirectUrl } from './org-usage.ts'

const mockModule = vi.hoisted(() => ({
	requireAuthenticatedPageUser: vi.fn<() => Promise<unknown>>(),
	getOrgById: vi.fn<(db: unknown, id: string) => Promise<unknown>>(),
}))

vi.mock('#app/page-auth.ts', () => ({
	requireAuthenticatedPageUser: () =>
		Effect.tryPromise({
			try: () => mockModule.requireAuthenticatedPageUser(),
			catch: (error) => error as never,
		}),
}))

vi.mock('#worker/orgs/repo.ts', () => ({
	getOrgById: (db: unknown, id: string) =>
		Effect.tryPromise({
			try: () => mockModule.getOrgById(db, id),
			catch: (error) => error as never,
		}),
}))

const env = { APP_DB: {} } as Env

beforeEach(() => {
	vi.clearAllMocks()
	mockModule.requireAuthenticatedPageUser.mockResolvedValue({
		userId: 7,
		username: 'ada',
		mcpUser: { userId: ownerIdFromStored('stable-7') },
	})
	mockModule.getOrgById.mockResolvedValue({ slug: 'ada' })
})

async function getUsage(search = '') {
	const request = new Request(`https://kody.codes/account/usage${search}`)
	const user =
		(await mockModule.requireAuthenticatedPageUser()) as AuthenticatedAppUser
	return personalOrgUsageRedirectUrl({
		requestUrl: request.url,
		slug: await runEdge(personalUsageSlug(env, user)),
	})
}

test('missing signup org slug falls back to the username', async () => {
	mockModule.getOrgById.mockResolvedValueOnce(null)
	const response = await getUsage('?credits=added')
	expect(response).toBe('https://kody.codes/@ada/-/usage?credits=added')
})
