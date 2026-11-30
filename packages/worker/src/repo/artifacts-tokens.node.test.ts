import { expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	revokeToken: vi.fn(),
	listTokens: vi.fn(),
}))
vi.mock('./artifacts.ts', () => ({
	resolveArtifactSourceRepo: async () => ({
		listTokens: mocks.listTokens,
		revokeToken: mocks.revokeToken,
	}),
}))

const { revokeLongLivedArtifactsWriteTokens } =
	await import('./artifacts-tokens.ts')

test('revokeLongLivedArtifactsWriteTokens revokes only long-lived write tokens', async () => {
	mocks.listTokens.mockResolvedValue([
		{
			id: 'caller-write',
			scope: 'write',
			expiresAt: '2026-06-01T01:01:01.000Z',
		},
		{
			id: 'internal-write',
			scope: 'write',
			expiresAt: '2026-06-01T01:01:00.000Z',
		},
		{
			id: 'long-lived-read',
			scope: 'read',
			expiresAt: '2026-06-01T02:00:00.000Z',
		},
	])
	mocks.revokeToken.mockResolvedValue(undefined)

	await expect(
		revokeLongLivedArtifactsWriteTokens({} as Env, 'repo-1', {
			now: new Date('2026-06-01T00:00:00.000Z'),
		}),
	).resolves.toEqual({ checked: 3, revoked: 1 })
	expect(mocks.revokeToken).toHaveBeenCalledExactlyOnceWith('caller-write')
})
