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
	deliverDeviceNotification,
	pendingDeviceNotifications,
	readDeviceCompletion,
} from './device-completion.ts'
import { readIntegrationConnectTarget } from './repo.ts'
import { upsertPlatformOauthApp } from './platform-apps.ts'
import {
	upsertIntegration,
	getIntegration,
	upsertPlatformIntegration,
} from './service.ts'

test('D1 commits the selected host with its grant and refuses a late callback', async () => {
	const { APP_DB: db, TEST_MIGRATIONS: migrations } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(db, migrations)
	const fixture = {
		APP_DB: db,
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	}
	const target = {
		env: fixture,
		userId: ownerIdFromStored('review'),
		name: 'work',
		audit: null,
	}
	const app = await upsertPlatformOauthApp({
		db,
		env: fixture,
		app: {
			slug: 'regional-planner',
			clientId: 'planner-id',
			clientSecret: 'test-secret',
			tokenUrl: 'https://login.example.com/token',
			authorizeUrl: 'https://login.example.com/authorize',
			flow: 'confidential',
			usePkce: true,
			visibility: 'published',
			tokenOptions: {
				apiRoute: {
					field: 'region',
					hosts: ['east.example.com', 'west.example.com'],
					path: '/api',
				},
			},
		},
	})
	const connectTarget = await readIntegrationConnectTarget({
		db,
		userId: target.userId,
		name: target.name,
	})
	const save = (accountHost: string, accessToken: string) =>
		persistConnectedGrant({
			...target,
			app,
			connectTarget,
			accessToken,
			refreshToken: null,
			tokenRecord: { region: accountHost },
			tokenResponseOnly: true,
			requestedScopes: [],
			writeConnection: (signIn) =>
				upsertPlatformIntegration({
					...target,
					signIn,
					browserApp: app,
					platformAppSlug: app.slug,
					scopes: [],
					accountHost,
				}),
		})
	await save('east.example.com', 'initial')
	await expect(save('east.example.com', 'late')).rejects.toThrow(
		IntegrationConnectConflictError,
	)
	await expect(save('west.example.com', 'different')).rejects.toThrow(
		/already exists/,
	)
	expect(await getIntegration(target)).toMatchObject({
		apiBaseUrl: 'https://east.example.com/api',
		requiredHosts: ['east.example.com'],
	})
	expect(
		(
			await resolveIntegrationAccessToken({
				...target,
				requestOrigin: 'https://east.example.com',
			})
		)?.accessToken,
	).toBe('initial')
})

test('D1 fences the client settings, connection and encrypted grant in a single batch', async () => {
	const {
		APP_DB: db,
		AUDIT_DB: auditDb,
		TEST_MIGRATIONS: migrations,
		TEST_AUDIT_MIGRATIONS: auditMigrations,
	} = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
		TEST_AUDIT_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(db, migrations)
	await applyD1Migrations(auditDb, auditMigrations)
	const userId = ownerIdFromStored('review')
	const fixture = {
		APP_DB: db,
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	}
	await db
		.prepare(
			"INSERT INTO orgs(id,slug,created_at,updated_at) VALUES (?,'review',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
		)
		.bind(userId)
		.run()
	await db
		.prepare(
			"INSERT INTO org_memberships(org_id,user_id,role,created_at) VALUES (?,'test-user','member',CURRENT_TIMESTAMP)",
		)
		.bind(userId)
		.run()
	const name = 'planner'
	const target = {
		userId,
		name,
		env: fixture,
		audit: {
			env,
			appDb: db,
			db: auditDb,
			actorUserId: 'test-user',
			actorUsername: null,
			credentialId: null,
			credentialKind: null,
		},
	}
	const snapshot = () => readIntegrationConnectTarget({ db, name, userId })
	const first = await snapshot()
	const committedIds: Array<string> = []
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
				signIn: {
					...signIn,
					deviceCompletionKey: key,
					onCommitted: (credentialId) => committedIds.push(credentialId),
				},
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
	const receipt = await readDeviceCompletion(db, approved)
	if (!receipt?.notification) throw new Error('Missing pending event')
	expect(receipt.refreshTokenSaved).toBe(true)
	const prior = await snapshot()
	expect(prior?.credentialId).toEqual(expect.any(String))
	expect(committedIds).toEqual([prior?.credentialId])
	expect(receipt.notification.credentialId).toBe(prior?.credentialId)
	expect(await pendingDeviceNotifications(db)).toEqual([approved])
	const delivered: Array<string> = []
	const send = async (event: { eventId: string }) => {
		delivered.push(event.eventId)
	}
	expect(await deliverDeviceNotification(db, approved, receipt, send)).toBe(
		true,
	)
	expect(await deliverDeviceNotification(db, approved, receipt, send)).toBe(
		true,
	)
	expect(delivered).toEqual([receipt.notification.eventId])
	expect(await readDeviceCompletion(db, approved)).toEqual({
		refreshTokenSaved: true,
	})
	expect(await pendingDeviceNotifications(db)).toEqual([])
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
	expect(committedIds).toEqual([prior?.credentialId, prior?.credentialId])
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
	const audits = await auditDb
		.prepare(
			`SELECT action, resource_id, json_extract(details_json, '$.fields') AS fields
			FROM org_audit_events WHERE org_id=? AND resource_type='credential' ORDER BY action`,
		)
		.bind(userId)
		.all()
	expect(audits.results).toEqual([
		{
			action: 'credential.created',
			resource_id: prior?.credentialId,
			fields: '[]',
		},
		{
			action: 'credential.details_updated',
			resource_id: prior?.credentialId,
			fields: '["scopes","config"]',
		},
		{
			action: 'credential.value_replaced',
			resource_id: prior?.credentialId,
			fields: '["value"]',
		},
		{
			action: 'grant.created',
			resource_id: prior?.credentialId,
			fields: null,
		},
	])
	expect(
		(
			await db
				.prepare(
					`SELECT resource_id, subject_id, preset FROM grants WHERE org_id=?
		 AND resource_type='credential' AND deleted_at IS NULL`,
				)
				.bind(userId)
				.all()
		).results,
	).toEqual([
		{
			resource_id: prior?.credentialId,
			subject_id: 'test-user',
			preset: 'manage',
		},
	])
	expect(
		await db
			.prepare('SELECT access_epoch FROM orgs WHERE id=?')
			.bind(userId)
			.first('access_epoch'),
	).toBe(1)
	expect(
		(
			await db
				.prepare('SELECT id FROM org_audit_outbox WHERE org_id=?')
				.bind(userId)
				.all()
		).results,
	).toEqual([])
})
