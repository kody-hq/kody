import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { persistConnectedGrant } from './connect-oauth-persist.ts'
import {
	resolveIntegrationAccessToken,
	resolveIntegrationRefreshToken,
} from './credentials.ts'
import {
	type ConnectionSignIn,
	IntegrationConnectConflictError,
} from './connection-sign-in.ts'
import {
	deviceCompletionKey,
	readDeviceCompletion,
} from './device-completion.ts'
import { readIntegrationConnectTarget } from './repo.ts'
import { upsertIntegration, getIntegration } from './service.ts'

test('D1 fences the client settings, connection and encrypted grant in a single batch', async () => {
	const { APP_DB: db, TEST_MIGRATIONS: migrations } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(db, migrations)
	const userId = ownerIdFromStored('review')
	const fixture = {
		APP_DB: db,
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	}
	const name = 'planner'
	const target = { userId, name, env: fixture, audit: null }
	const snapshot = () => readIntegrationConnectTarget({ db, name, userId })
	const first = await snapshot()
	const save = (
		connectTarget: Awaited<ReturnType<typeof snapshot>>,
		id: string,
		scope: string,
		key?: string,
	) => {
		const tokenUrl = 'https://account.example.com/token'
		const writeConnection = (signIn: ConnectionSignIn) =>
			upsertIntegration({
				...target,
				signIn: key ? { ...signIn, deviceCompletionKey: key } : signIn,
				config: {
					name,
					clientId: id,
					tokenUrl,
					flow: 'confidential',
					apiBaseUrl: 'https://api.example.com',
					requiredHosts: ['api.example.com', 'account.example.com'],
					authorization: {
						authorizeUrl: 'https://account.example.com/authorize',
						scopes: [scope],
					},
				},
				clientSecret: 'fixture-secret',
				connecting: true,
			})
		return persistConnectedGrant({
			...target,
			connectTarget,
			app: { provider: name, tokenUrl },
			writeConnection,
			accessToken: id,
			refreshToken: id === 'old-client' ? 'fixture-refresh' : null,
			tokenRecord: { scope },
			requestedScopes: [scope],
		})
	}
	const approved = await deviceCompletionKey(userId, 'approved')
	const blocked = await deviceCompletionKey(userId, 'blocked')
	await save(first, 'old-client', 'list', approved)
	expect(await readDeviceCompletion(db, approved)).toEqual({
		refreshTokenSaved: true,
	})
	const prior = await snapshot()
	expect(prior?.grantVersion).toBe(1)
	expect(await resolveIntegrationRefreshToken(target)).toBe('fixture-refresh')
	// Reusing a consumed key must roll back even a matching connection write.
	await expect(
		save(prior, 'duplicate-client', 'edit', approved),
	).rejects.toThrow(
		/UNIQUE constraint failed: oauth_authorization_code_claims\.code_hash/i,
	)
	expect(await snapshot()).toEqual(prior)
	expect((await resolveIntegrationAccessToken(target))?.accessToken).toBe(
		'old-client',
	)
	await save(prior, 'new-client', 'edit')
	for (const stale of [first, prior]) {
		await expect(save(stale, 'late-client', 'list', blocked)).rejects.toThrow(
			IntegrationConnectConflictError,
		)
	}
	expect(await readDeviceCompletion(db, blocked)).toBeNull()
	expect(await getIntegration(target)).toMatchObject({
		clientId: 'new-client',
		authorization: { scopes: ['edit'] },
		grantedScopes: { scopes: ['edit'] },
	})
	expect((await resolveIntegrationAccessToken(target))?.accessToken).toBe(
		'new-client',
	)
	expect(await resolveIntegrationRefreshToken(target)).toBeNull()
	expect((await snapshot())?.grantVersion).toBe(2)
})
