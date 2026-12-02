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
	).resolves.toEqual({ checked: 3, revoked: 1, wouldRevoke: 1 })
	expect(mocks.revokeToken).toHaveBeenCalledExactlyOnceWith('caller-write')
})

test('dry-run reports long-lived write tokens without revoking them', async () => {
	mocks.listTokens.mockResolvedValue([
		{
			id: 'caller-write',
			scope: 'write',
			expiresAt: '2026-06-01T01:01:01.000Z',
		},
	])
	mocks.revokeToken.mockClear()

	await expect(
		revokeLongLivedArtifactsWriteTokens({} as Env, 'repo-1', {
			now: new Date('2026-06-01T00:00:00.000Z'),
			dryRun: true,
		}),
	).resolves.toEqual({ checked: 1, revoked: 0, wouldRevoke: 1 })
	expect(mocks.revokeToken).not.toHaveBeenCalled()
})
