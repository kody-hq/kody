import { expect, test } from 'vitest'
import {
	mintPackageGitRemoteCredential,
	verifyPackageGitRemoteCredential,
} from './package-git-remote-credential.ts'

const env = {
	COOKIE_SECRET: 'cookie-secret-for-package-git-remote-tests',
} as Env
const otherEnv = {
	COOKIE_SECRET: 'a-different-cookie-secret-for-these-tests',
} as Env
const now = new Date('2026-06-01T00:00:00.000Z')

test('package git remote credential mints and verifies a scoped package ticket', async () => {
	const minted = await mintPackageGitRemoteCredential({
		env,
		packageId: 'pkg-1',
		ownerId: 'org-1',
		personId: 'person-1',
		scope: 'write',
		ttlSeconds: 600,
		now,
	})

	expect(minted.token).toMatch(/^kody_gr1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
	expect(minted.expiresAt).toBe('2026-06-01T00:10:00.000Z')
	await expect(
		verifyPackageGitRemoteCredential({ env, token: minted.token, now }),
	).resolves.toEqual({
		v: 1,
		pkg: 'pkg-1',
		own: 'org-1',
		per: 'person-1',
		scp: 'write',
		exp: Math.floor(now.getTime() / 1000) + 600,
	})

	const [prefix, payload, signature] = minted.token.split('.')
	const tamperedPayload = `${prefix}.${payload}x.${signature}`
	await expect(
		verifyPackageGitRemoteCredential({
			env,
			token: tamperedPayload,
			now,
		}),
	).resolves.toBeNull()
	await expect(
		verifyPackageGitRemoteCredential({
			env: otherEnv,
			token: minted.token,
			now,
		}),
	).resolves.toBeNull()
	await expect(
		verifyPackageGitRemoteCredential({
			env,
			token: minted.token,
			now: new Date(now.getTime() + 600_000),
		}),
	).resolves.toBeNull()
	await expect(
		verifyPackageGitRemoteCredential({
			env: {} as Env,
			token: 'not-a-package-credential',
			now,
		}),
	).rejects.toThrow('Missing COOKIE_SECRET')
})
