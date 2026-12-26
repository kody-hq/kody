import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { personalUsageSlug } from './account-usage.ts'
import { personalOrgUsageRedirectUrl } from './org-usage.ts'

const mockModule = vi.hoisted(() => ({
	getOrgById: vi.fn<(db: unknown, id: string) => Promise<unknown>>(),
}))

vi.mock('#worker/orgs/repo.ts', () => ({
	getOrgById: (db: unknown, id: string) => mockModule.getOrgById(db, id),
}))

const env = { APP_DB: {} } as Env
const user = {
	userId: 7,
	username: 'ada',
	mcpUser: { userId: ownerIdFromStored('stable-7') },
} as unknown as AuthenticatedAppUser

async function getUsage(search = '') {
	const request = new Request(`https://kody.codes/account/usage${search}`)
	return personalOrgUsageRedirectUrl({
		requestUrl: request.url,
		slug: await personalUsageSlug(env, user),
	})
}

test('missing signup org slug falls back to the username', async () => {
	mockModule.getOrgById.mockResolvedValueOnce(null)
	const response = await getUsage('?credits=added')
	expect(response).toBe('https://kody.codes/@ada/-/usage?credits=added')
})
