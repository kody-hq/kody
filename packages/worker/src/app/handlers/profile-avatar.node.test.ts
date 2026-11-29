import * as Effect from 'effect/Effect'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { sessionRequestContext } from '#worker/test-support/request-context.ts'
import { createProfileAvatarHandler } from './profile-avatar.ts'

const mocks = vi.hoisted(() => ({
	readAuthenticatedAppUser: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
	getUserSocialRowByUsername: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
	getUserAvatarObject: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
}))

vi.mock('#app/authenticated-user.ts', () => ({
	readAuthenticatedAppUser: (...args: Array<unknown>) =>
		mocks.readAuthenticatedAppUser(...args),
}))

vi.mock('#worker/community/profile-repo.ts', () => ({
	getUserSocialRowByUsername: (...args: Array<unknown>) =>
		mocks.getUserSocialRowByUsername(...args),
}))

vi.mock('#worker/community/avatar.ts', () => ({
	parseUserAvatarCacheKey: (avatarKey: string) => {
		const match = /^user-avatars\/[^/]+\/([^/]+)$/.exec(avatarKey)
		return match?.[1] ?? null
	},
	getUserAvatarObject: (...args: Array<unknown>) =>
		mocks.getUserAvatarObject(...args),
}))

const publicRow = {
	id: 1,
	username: 'alice',
	email: 'alice@example.com',
	stable_user_id: 'stable-alice',
	display_name: 'Alice',
	bio: null,
	avatar_key: 'user-avatars/stable-alice/abcdef.png',
	profile_visibility: 'public' as const,
	created_at: '2026-01-01T00:00:00.000Z',
}

function createEnv() {
	return {
		APP_DB: {} as D1Database,
		COMMUNITY_ASSETS: {} as R2Bucket,
	} as Env
}

async function runHandler(
	request: Request,
	params: { username: string; hash: string; ext: string },
) {
	const handler = createProfileAvatarHandler(createEnv())
	return handler({
		request,
		params,
		url: new URL(request.url),
	} as never)
}

test('profile avatar cache visibility, anon 404, and cacheKey mismatch', async () => {
	mocks.readAuthenticatedAppUser.mockReturnValue(Effect.succeed(null))
	mocks.getUserSocialRowByUsername.mockReturnValue(Effect.succeed(publicRow))
	mocks.getUserAvatarObject.mockReturnValue(
		Effect.succeed({
			body: new Blob([Uint8Array.from([1, 2, 3])]).stream(),
			httpMetadata: { contentType: 'image/png' },
			httpEtag: '"etag"',
			size: 3,
		}),
	)

	const publicResponse = await runHandler(
		new Request('https://example.com/profiles/alice/avatar/abcdef.png'),
		{ username: 'alice', hash: 'abcdef', ext: 'png' },
	)
	expect(publicResponse.status).toBe(200)
	expect(publicResponse.headers.get('Cache-Control')).toBe(
		'public, max-age=31536000, immutable',
	)
	expect(publicResponse.headers.get('Content-Type')).toBe('image/png')

	mocks.readAuthenticatedAppUser.mockReturnValue(
		Effect.succeed({
			userId: 1,
			email: 'alice@example.com',
			mcpUser: { userId: ownerIdFromStored('stable-alice') },
			request: sessionRequestContext('stable-alice'),
		}),
	)
	mocks.getUserSocialRowByUsername.mockReturnValue(
		Effect.succeed({
			...publicRow,
			profile_visibility: 'private',
		}),
	)
	mocks.getUserAvatarObject.mockReturnValue(
		Effect.succeed({
			body: new Blob([Uint8Array.from([9])]).stream(),
			httpMetadata: { contentType: 'image/png' },
			size: 1,
		}),
	)
	const privateResponse = await runHandler(
		new Request('https://example.com/profiles/alice/avatar/abcdef.png'),
		{ username: 'alice', hash: 'abcdef', ext: 'png' },
	)
	expect(privateResponse.status).toBe(200)
	expect(privateResponse.headers.get('Cache-Control')).toBe('private, no-store')

	mocks.readAuthenticatedAppUser.mockReturnValue(Effect.succeed(null))
	mocks.getUserSocialRowByUsername.mockReturnValue(
		Effect.succeed({
			...publicRow,
			profile_visibility: 'private',
		}),
	)
	mocks.getUserAvatarObject.mockClear()
	const anonPrivate = await runHandler(
		new Request('https://example.com/profiles/alice/avatar/abcdef.png'),
		{ username: 'alice', hash: 'abcdef', ext: 'png' },
	)
	expect(anonPrivate.status).toBe(404)
	expect(mocks.getUserAvatarObject).not.toHaveBeenCalled()

	mocks.getUserSocialRowByUsername.mockReturnValue(Effect.succeed(publicRow))
	mocks.getUserAvatarObject.mockClear()
	const mismatch = await runHandler(
		new Request('https://example.com/profiles/alice/avatar/wrong.png'),
		{ username: 'alice', hash: 'wrong', ext: 'png' },
	)
	expect(mismatch.status).toBe(404)
	expect(mocks.getUserAvatarObject).not.toHaveBeenCalled()
})
