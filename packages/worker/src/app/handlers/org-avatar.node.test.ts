import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { sessionRequestContext } from '#worker/test-support/request-context.ts'
import { createOrgAvatarHandler } from './org-avatar.ts'

const mocks = vi.hoisted(() => ({
	readAuthenticatedAppUser: vi.fn(),
	loadOrgBindingForSlug: vi.fn(),
	getOrgAvatarObject: vi.fn(),
}))

vi.mock('#app/authenticated-user.ts', () => ({
	readAuthenticatedAppUser: (...args: Array<unknown>) =>
		mocks.readAuthenticatedAppUser(...args),
}))

vi.mock('#worker/orgs/repo.ts', () => ({
	loadOrgBindingForSlug: (...args: Array<unknown>) =>
		mocks.loadOrgBindingForSlug(...args),
}))

vi.mock('#worker/orgs/org-avatar.ts', () => ({
	parseOrgAvatarCacheKey: (avatarKey: string) => {
		const match = /^org-avatars\/[^/]+\/([^/]+)$/.exec(avatarKey)
		return match?.[1] ?? null
	},
	getOrgAvatarObject: (...args: Array<unknown>) =>
		mocks.getOrgAvatarObject(...args),
}))

function createEnv(
	row: {
		id: string
		avatar_key: string | null
		profile_visibility: string | null
	} | null,
) {
	return {
		APP_DB: {
			prepare: () => ({
				bind: () => ({
					first: async () => row,
				}),
			}),
		} as unknown as D1Database,
		COMMUNITY_ASSETS: {} as R2Bucket,
	} as Env
}

const publicRow = {
	id: 'org-acme',
	avatar_key: 'org-avatars/org-acme/abcdef.png',
	profile_visibility: 'public',
}

test('org avatar cache visibility, anon 404, and cacheKey mismatch', async () => {
	mocks.readAuthenticatedAppUser.mockResolvedValue(null)
	mocks.getOrgAvatarObject.mockResolvedValue({
		body: new Blob([Uint8Array.from([1, 2, 3])]).stream(),
		httpMetadata: { contentType: 'image/png' },
		httpEtag: '"etag"',
		size: 3,
	})

	const publicHandler = createOrgAvatarHandler(createEnv(publicRow))
	const publicResponse = await publicHandler({
		request: new Request('https://example.com/orgs/acme/avatar/abcdef.png'),
		params: { orgSlug: 'acme', hash: 'abcdef', ext: 'png' },
	})
	expect(publicResponse.status).toBe(200)
	expect(publicResponse.headers.get('Cache-Control')).toBe('public, max-age=60')
	expect(publicResponse.headers.get('Content-Type')).toBe('image/png')

	mocks.readAuthenticatedAppUser.mockResolvedValue({
		userId: 1,
		email: 'alice@example.com',
		mcpUser: { userId: ownerIdFromStored('stable-alice') },
		request: sessionRequestContext('stable-alice'),
	})
	mocks.loadOrgBindingForSlug.mockResolvedValue({
		org: { id: ownerIdFromStored('org-acme') },
	})
	mocks.getOrgAvatarObject.mockResolvedValue({
		body: new Blob([Uint8Array.from([9])]).stream(),
		httpMetadata: { contentType: 'image/png' },
		size: 1,
	})
	const privateHandler = createOrgAvatarHandler(
		createEnv({ ...publicRow, profile_visibility: 'private' }),
	)
	const privateResponse = await privateHandler({
		request: new Request('https://example.com/orgs/acme/avatar/abcdef.png'),
		params: { orgSlug: 'acme', hash: 'abcdef', ext: 'png' },
	})
	expect(privateResponse.status).toBe(200)
	expect(privateResponse.headers.get('Cache-Control')).toBe('private, no-store')

	mocks.readAuthenticatedAppUser.mockResolvedValue(null)
	mocks.getOrgAvatarObject.mockClear()
	const anonPrivate = await privateHandler({
		request: new Request('https://example.com/orgs/acme/avatar/abcdef.png'),
		params: { orgSlug: 'acme', hash: 'abcdef', ext: 'png' },
	})
	expect(anonPrivate.status).toBe(404)
	expect(mocks.getOrgAvatarObject).not.toHaveBeenCalled()

	mocks.getOrgAvatarObject.mockClear()
	const mismatch = await publicHandler({
		request: new Request('https://example.com/orgs/acme/avatar/wrong.png'),
		params: { orgSlug: 'acme', hash: 'wrong', ext: 'png' },
	})
	expect(mismatch.status).toBe(404)
	expect(mocks.getOrgAvatarObject).not.toHaveBeenCalled()
})
