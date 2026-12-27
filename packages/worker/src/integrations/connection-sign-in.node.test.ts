import { drainDeviceNotifications } from './device-notifications.ts'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, test, vi } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { drainOrgAuditOutbox } from '#worker/orgs/org-audit-outbox.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { sessionRequestContext } from '#worker/test-support/request-context.ts'
import {
	persistConnectOauthTokens,
	type PersistConnectOauthTokensInput,
} from './connect-oauth-persist.ts'
import {
	IntegrationConnectConflictError,
	resolveIntegrationAccessToken,
	resolveIntegrationRefreshToken,
} from './credentials.ts'
import {
	startIntegrationDeviceConnect,
	pollIntegrationDeviceConnect,
} from './device-connect.ts'
import {
	consumeDevicePendingSession,
	loadDevicePendingSession,
	storeDevicePendingSession,
} from './device-flow.ts'
import {
	upsertPlatformOauthApp,
	getPlatformOauthAppClientSecret,
} from './platform-apps.ts'
import * as repo from './repo.ts'
import * as service from './service.ts'
import {
	deviceCompletionKey,
	readDeviceCompletion,
} from './device-completion.ts'
import type * as Subscriptions from './package-subscriptions.ts'

const emit = vi.hoisted(() => vi.fn(async () => []))
vi.mock('./package-subscriptions.ts', async (importOriginal) => ({
	...(await importOriginal<typeof Subscriptions>()),
	dispatchIntegrationAuthSucceededSubscriptionEvents: emit,
}))
afterEach(() => {
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
	emit.mockClear()
})

function harness() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite, { maxBindings: 100 })
	const env = {
		APP_DB: db,
		OAUTH_KV: createMemoryKvNamespace().kv,
		AUDIT_DB: createAuditTestDb(),
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	} as unknown as Env
	const request = sessionRequestContext('test-person')
	const mcpUser = {
		userId: personIdFromStored('test-person'),
		email: 'test@example.org',
		displayName: 'Tester',
	}
	const name = 'test-mail'
	const connection = { env, userId: request.org.id, name }
	const input: PersistConnectOauthTokensInput = {
		env,
		request,
		mcpUser,
		provider: name,
		platformApp: null,
		tokenUrl: 'https://account.example.org/token',
		apiBaseUrl: 'https://api.example.org',
		authorizeUrl: 'https://account.example.org/authorize',
		deviceAuthorizationUrl: null,
		flow: 'confidential',
		usePkce: true,
		clientId: 'current-client',
		clientSecret: 'test-current-secret',
		tokenExchangeStyle: null,
		allowedHosts: ['api.example.org', 'account.example.org'],
		scopes: ['mail.read'],
		scopeSeparator: ' ',
		extraAuthorizeParams: {},
		tokenRecord: {
			access_token: 'current-access',
			refresh_token: 'current-refresh',
			scope: 'mail.read',
		},
	}
	const snapshot = () => ({
		apps: sqlite.prepare('SELECT * FROM user_oauth_apps ORDER BY slug').all(),
		connections: sqlite
			.prepare('SELECT * FROM user_integrations ORDER BY name')
			.all(),
	})
	return { sqlite, db, input, connection, snapshot }
}

test.each([
	['draft', 'lookup'],
	['published', 'lookup'],
	['draft', 'batch'],
	['published', 'batch'],
] as const)(
	'a same-millisecond %s edit at %s preserves the existing grant',
	async (visibility, stage) => {
		const { db, sqlite, input, connection, snapshot } = harness()
		const { env } = input
		sqlite
			.prepare(
				"INSERT INTO orgs(id,slug,created_at,updated_at) VALUES (?,'review',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
			)
			.run(connection.userId)
		vi.useFakeTimers({ toFake: ['Date'] })
		try {
			const app = {
				slug: 'mail',
				clientId: input.clientId,
				tokenUrl: input.tokenUrl,
				authorizeUrl: 'https://account.example.org/authorize',
				flow: 'confidential' as const,
				allowedScopes: ['mail.read', 'mail.write'],
				visibility,
				preview:
					visibility === 'draft'
						? {
								orgId: connection.userId,
								expiresAt: new Date(Date.now() + 600_000).toISOString(),
							}
						: null,
			}
			const platformApp = await upsertPlatformOauthApp({
				db,
				env,
				app: { ...app, clientSecret: 'fixture' },
			})
			await expect(
				persistConnectOauthTokens({ ...input, platformApp }),
			).resolves.toMatchObject({ ok: true })
			const current = snapshot()
			const edit = async () => {
				const saved = await upsertPlatformOauthApp({
					db,
					env,
					app: {
						...app,
						...(visibility === 'draft'
							? { tokenUrl: 'https://account.example.org/new-token' }
							: { provider: 'other' }),
					},
				})
				expect(saved.updatedAt).toBe(platformApp.updatedAt)
				expect(saved.registrationRevision).not.toBe(
					platformApp.registrationRevision,
				)
			}
			if (stage === 'lookup') await edit()
			else {
				const batch = db.batch.bind(db)
				vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
					await edit()
					return batch(statements)
				})
			}
			await expect(
				persistConnectOauthTokens({
					...input,
					platformApp,
					scopes: ['mail.write'],
					tokenRecord: { access_token: 'late-token', scope: 'mail.write' },
				}),
			).rejects.toThrow(IntegrationConnectConflictError)
			expect(snapshot()).toEqual(current)
			expect(emit).toHaveBeenCalledTimes(1)
		} finally {
			vi.useRealTimers()
		}
	},
)

test('browser exchange rejects a same-millisecond secret rotation and accepts a fresh selection', async () => {
	const { db, input, connection } = harness()
	const { env } = input
	const app = {
		slug: 'mail',
		clientId: input.clientId,
		clientSecret: 'fixture',
		tokenUrl: input.tokenUrl,
		authorizeUrl: 'https://account.example.org/authorize',
		flow: 'confidential' as const,
		visibility: 'published' as const,
	}
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		const selected = await upsertPlatformOauthApp({ db, env, app })
		const saved = await upsertPlatformOauthApp({
			db,
			env,
			app: { ...app, clientSecret: 'replacement' },
		})
		expect(saved.updatedAt).toBe(selected.updatedAt)
		const lookup = { db, env, slug: app.slug, expectedApp: selected }
		expect(
			await getPlatformOauthAppClientSecret({
				...lookup,
				connectOrgId: connection.userId,
			}),
		).toBeNull()
		expect(
			await getPlatformOauthAppClientSecret({
				...lookup,
				expectedApp: saved,
				connectOrgId: connection.userId,
			}),
		).toBe('replacement')
		expect(
			await getPlatformOauthAppClientSecret({ db, env, slug: app.slug }),
		).toBe('replacement')
	} finally {
		vi.useRealTimers()
	}
})

test('closing a preview at the write boundary leaves its existing connection and grant intact', async () => {
	const { db, sqlite, input, connection, snapshot } = harness()
	sqlite
		.prepare(
			"INSERT INTO orgs(id,slug,created_at,updated_at) VALUES (?,'trial',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
		)
		.run(connection.userId)
	const platformApp = await upsertPlatformOauthApp({
		db,
		env: input.env,
		app: {
			slug: 'preview-mail',
			clientId: input.clientId,
			clientSecret: 'test-secret',
			authorizeUrl: 'https://account.example.org/authorize',
			tokenUrl: input.tokenUrl,
			flow: 'confidential',
			allowedScopes: ['mail.read', 'mail.write'],
			visibility: 'draft',
			preview: {
				orgId: connection.userId,
				expiresAt: new Date(Date.now() + 600_000).toISOString(),
			},
		},
	})
	await expect(
		persistConnectOauthTokens({ ...input, platformApp }),
	).resolves.toMatchObject({ ok: true })
	const current = snapshot()
	const batch = db.batch.bind(db)
	vi.spyOn(db, 'batch').mockImplementationOnce((statements) => {
		sqlite.exec(
			'UPDATE platform_oauth_apps SET preview_org_id=NULL,preview_until=NULL',
		)
		return batch(statements)
	})
	await expect(
		persistConnectOauthTokens({
			...input,
			platformApp,
			scopes: ['mail.write'],
			tokenRecord: { access_token: 'late-token', scope: 'mail.write' },
		}),
	).rejects.toThrow(IntegrationConnectConflictError)
	expect(snapshot()).toEqual(current)
	expect(emit).toHaveBeenCalledTimes(1)
	expect((await resolveIntegrationAccessToken(connection))?.accessToken).toBe(
		'current-access',
	)
})

test.each(['create', 'reconnect', 'change app'])(
	'a delayed %s cannot change the winning settings, requested scopes or tokens',
	async (operation) => {
		const { input, connection, snapshot, db } = harness()
		if (operation !== 'create')
			await persistConnectOauthTokens({
				...input,
				tokenRecord: { access_token: 'first' },
			})
		const outdated = {
			...input,
			clientId: 'stale-client',
			clientSecret: 'test-stale-secret',
			tokenUrl: 'https://github.com/login/oauth/access_token',
			authorizeUrl: 'https://github.com/login/oauth/authorize',
			apiBaseUrl: 'https://api.github.com',
			allowedHosts: ['github.com', 'api.github.com'],
			scopes: ['repo'],
			tokenRecord: { access_token: 'stale-access', scope: 'repo' },
		}
		const platformApp =
			operation === 'change app'
				? await upsertPlatformOauthApp({
						db,
						env: input.env,
						app: {
							slug: 'source-code',
							clientId: outdated.clientId,
							clientSecret: outdated.clientSecret,
							tokenUrl: outdated.tokenUrl,
							authorizeUrl: outdated.authorizeUrl,
							flow: 'confidential',
							allowedScopes: ['repo'],
							visibility: 'published',
						},
					})
				: null
		let winner: ReturnType<typeof snapshot> | undefined
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				const result = await persistConnectOauthTokens(input)
				if (!result.ok) throw new Error(result.error)
				winner = snapshot()
				return new Response(null, { headers: { 'X-OAuth-Scopes': 'repo' } })
			}),
		)
		emit.mockClear()
		await expect(
			persistConnectOauthTokens({ ...outdated, platformApp }),
		).rejects.toThrow(IntegrationConnectConflictError)
		expect(winner).toBeDefined()
		expect(snapshot()).toEqual(winner)
		expect((await resolveIntegrationAccessToken(connection))?.accessToken).toBe(
			'current-access',
		)
		expect(await resolveIntegrationRefreshToken(connection)).toBe(
			'current-refresh',
		)
		expect(emit).toHaveBeenCalledTimes(1)
	},
)

test.each(['new', 'sole owner', 'unused app', 'unchanged match'])(
	'a delayed sign-in rechecks its %s decision before writing',
	async (scenario) => {
		const { input, db, snapshot, sqlite } = harness()
		if (scenario !== 'new') {
			await persistConnectOauthTokens(input)
			if (scenario === 'unused app')
				sqlite.exec('DELETE FROM user_integrations')
		}
		const seeded = snapshot()
		let winner: ReturnType<typeof snapshot> | undefined
		const batch = db.batch.bind(db)
		vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
			if (scenario === 'unchanged match') {
				sqlite.exec("UPDATE user_oauth_apps SET client_id = 'other-client'")
			} else {
				// An independent connection attached to the selected slug after
				// resolution but before the delayed app/credential batch.
				await persistConnectOauthTokens({
					...input,
					provider: scenario === 'new' ? input.provider : 'second-account',
					clientSecret: scenario === 'new' ? 'other-secret' : null,
				})
				if (scenario === 'new') {
					// Only the new app remains, so the connection guard alone passes.
					sqlite.exec('DELETE FROM user_integrations')
				}
			}
			winner = snapshot()
			return batch(statements)
		})
		await expect(
			persistConnectOauthTokens({
				...input,
				...(scenario === 'unchanged match'
					? { clientSecret: null }
					: { clientId: 'replacement-client' }),
			}),
		).rejects.toThrow(IntegrationConnectConflictError)
		expect(winner).toBeDefined()
		expect(winner).not.toEqual(seeded)
		expect(snapshot()).toEqual(winner)
		expect(snapshot().apps).toHaveLength(1)
	},
)

test.each([
	['flow', 'device'],
	['use_pkce', 0],
	['scope_separator', ','],
	['extra_authorize_params_json', '{"prompt":"login"}'],
	['auth_failure_detection_json', '{"json":{"equals":{"error":"expired"}}}'],
	['label', 'Work'],
	['provider', 'other'],
] as const)(
	'rotating a secret cannot overwrite a concurrent %s edit with the same timestamp',
	async (field, value) => {
		const { input, db, sqlite, snapshot } = harness()
		await persistConnectOauthTokens(input)
		const batch = db.batch.bind(db)
		let edited: ReturnType<typeof snapshot> | undefined
		vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
			sqlite.prepare(`UPDATE user_oauth_apps SET ${field} = ?`).run(value)
			edited = snapshot()
			return batch(statements)
		})
		await expect(
			persistConnectOauthTokens({
				...input,
				clientSecret: 'rotated-test-secret',
			}),
		).rejects.toThrow(IntegrationConnectConflictError)
		expect(edited).toBeDefined()
		expect(snapshot()).toEqual(edited)
		expect(emit).toHaveBeenCalledTimes(1)
	},
)

test('a lost device write response clears prior trouble once and preserves a later failure', async () => {
	const { input, db, snapshot, sqlite } = harness()
	await persistConnectOauthTokens(input)
	const fail = (reason: string) =>
		sqlite
			.prepare(
				`UPDATE user_integrations SET auth_failed_at = '2026-01-02T00:00:00.000Z',
		auth_failed_reason = ?, auth_failed_provider_error = 'expired',
		auth_failed_provider_description = 'Reconnect', auth_failed_http_status = 401,
		auth_failed_reconnectable = 1`,
			)
			.run(reason)
	fail('invalid_grant')
	const { poll, approved, handle } = await prepareDevice(input)
	await storeDevicePendingSession({ ...handle, session: approved })
	const batch = db.batch.bind(db)
	vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
		await batch(statements)
		throw new Error('response lost after commit')
	})
	await expect(poll()).resolves.toMatchObject({ status: 'approved' })
	expect(snapshot().connections[0]).toMatchObject({
		auth_failed_at: null,
		auth_failed_reason: null,
		auth_failed_provider_error: null,
		auth_failed_provider_description: null,
		auth_failed_http_status: null,
		auth_failed_reconnectable: null,
		oauth_grant_version: 2,
	})
	fail('invalid_grant')
	const current = snapshot()
	await storeDevicePendingSession({ ...handle, session: approved })
	await expect(poll()).resolves.toMatchObject({ status: 'approved' })
	expect(snapshot()).toEqual(current)
})

test('a failed token write rolls back the whole sign-in, including the new app', async () => {
	const { sqlite, input, snapshot } = harness()
	sqlite.exec(
		"CREATE TRIGGER stop_tokens BEFORE UPDATE OF access_token_encrypted ON user_integrations BEGIN SELECT RAISE(ABORT,'token write interrupted'); END;",
	)
	await expect(persistConnectOauthTokens(input)).rejects.toThrow(
		'token write interrupted',
	)
	expect(snapshot()).toEqual({ apps: [], connections: [] })
	expect(emit).not.toHaveBeenCalled()
	sqlite.exec('DROP TRIGGER stop_tokens')
	await expect(persistConnectOauthTokens(input)).resolves.toMatchObject({
		ok: true,
		scopeGrant: { granted: ['mail.read'] },
	})
	expect(snapshot().apps).toHaveLength(1)
	expect(snapshot().connections).toHaveLength(1)
})

async function prepareDevice(
	input: PersistConnectOauthTokensInput,
	platformAppSlug?: string,
) {
	const { env, request, mcpUser } = input
	const started = await startIntegrationDeviceConnect({
		...input,
		platformAppSlug,
		deviceAuthorizationUrl: 'https://account.example.org/device',
		fetchImpl: async () =>
			Response.json({
				device_code: 'fake-device',
				user_code: 'TEST-1234',
				verification_uri: 'https://account.example.org/verify',
				expires_in: 600,
				interval: 2,
			}),
	})
	if (!started.ok) throw new Error(started.error)
	const handle = {
		env,
		userId: request.org.id,
		sessionId: started.sessionId,
	}
	const session = await loadDevicePendingSession(handle)
	if (!session) throw new Error('Missing test session')
	const approved = {
		...session,
		approvedTokenPayload: { access_token: 'late-token', scope: 'old' },
	}
	const fetchImpl = vi.fn(async () => new Response(null, { status: 500 }))
	const poll = (waitUntil?: (task: Promise<unknown>) => void) =>
		pollIntegrationDeviceConnect({
			waitUntil,
			env,
			request,
			mcpUser,
			sessionId: started.sessionId,
			fetchImpl,
		})
	return { poll, approved, handle, fetchImpl }
}

async function approvedPlatformDevice(reconnect = false) {
	const h = harness()
	const { db, input } = h
	const { env } = input
	const app = {
		slug: 'device-mail',
		provider: 'mail',
		extraAuthorizeParams: { prompt: 'login', access_type: 'offline' },
		authFailureDetection: { json: { equals: { ok: false, code: 401 } } },
		clientId: input.clientId,
		flow: 'device' as const,
		visibility: 'published' as const,
		tokenUrl: input.tokenUrl,
		authorizeUrl: 'https://account.example.org/authorize',
		apiBaseUrl: input.apiBaseUrl,
		deviceAuthorizationUrl: 'https://account.example.org/device',
		allowedScopes: ['mail.read', 'mail.write'],
		requiredHosts: ['api.example.org'],
	}
	const save = async (
		fields: Partial<Parameters<typeof upsertPlatformOauthApp>[0]['app']>,
	) => upsertPlatformOauthApp({ db, env, app: { ...app, ...fields } })
	const platformApp = await save({ clientSecret: 'device-fixture' })
	if (reconnect) {
		await persistConnectOauthTokens({ ...input, platformApp })
		emit.mockClear()
	}
	const device = await prepareDevice(input, app.slug)
	device.approved.approvedTokenPayload.scope = 'mail.read'
	await storeDevicePendingSession({
		...device.handle,
		session: device.approved,
	})
	const batch = db.batch.bind(db)
	const changeAtCommit = (
		fields: Parameters<typeof save>[0],
		afterEdit?: () => void,
	) => {
		vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
			await save(fields)
			afterEdit?.()
			return batch(statements)
		})
	}
	return { ...h, ...device, save, changeAtCommit }
}

test.each([false, true])(
	'reordering authorization parameters during commit preserves device approval (reconnect %s)',
	async (reconnect) => {
		const { poll, changeAtCommit, snapshot, fetchImpl } =
			await approvedPlatformDevice(reconnect)
		changeAtCommit({
			extraAuthorizeParams: { access_type: 'offline', prompt: 'login' },
			authFailureDetection: { json: { equals: { code: 401, ok: false } } },
		})
		await expect(poll()).resolves.toMatchObject({ status: 'approved' })
		expect(snapshot().connections).toMatchObject([
			{ oauth_grant_version: reconnect ? 2 : 1 },
		])
		expect(emit).toHaveBeenCalledTimes(1)
		expect(fetchImpl).not.toHaveBeenCalled()
	},
)

test.each([
	['before poll', false],
	['before poll', true],
	['at commit', false],
	['at commit', true],
] as const)(
	'device approval survives a new response failure rule %s (reconnect %s)',
	async (timing, reconnect) => {
		const { poll, save, changeAtCommit, snapshot, fetchImpl, db, connection } =
			await approvedPlatformDevice(reconnect)
		const edit = {
			authFailureDetection: { json: { equals: { code: 403, ok: false } } },
		}
		if (timing === 'before poll') await save(edit)
		else changeAtCommit(edit)
		await expect(poll()).resolves.toMatchObject({ status: 'approved' })
		await expect(poll()).resolves.toMatchObject({ status: 'approved' })
		expect(snapshot().connections).toMatchObject([
			{ oauth_grant_version: reconnect ? 2 : 1 },
		])
		await expect(
			repo.getJoinedIntegrationByName({
				db,
				userId: connection.userId,
				name: connection.name,
			}),
		).resolves.toMatchObject({ lane: 'platform', app: edit })
		expect(emit).toHaveBeenCalledTimes(1)
		expect(fetchImpl).not.toHaveBeenCalled()
	},
)

test.each([false, true])(
	'a disabled or unpublished app blocks the poll even if session cleanup fails (disabled %s)',
	async (disable) => {
		const { poll, input, save, snapshot, handle, fetchImpl } =
			await approvedPlatformDevice()
		const before = snapshot()
		await save(disable ? { enabled: false } : { visibility: 'draft' })
		vi.spyOn(input.env.OAUTH_KV, 'delete').mockRejectedValueOnce(
			new Error('Session cleanup unavailable'),
		)
		await expect(poll()).resolves.toMatchObject({
			status: 'invalid_session',
			httpStatus: 409,
		})
		expect(snapshot()).toEqual(before)
		expect(emit).not.toHaveBeenCalled()
		expect(
			(await loadDevicePendingSession(handle))?.approvedTokenPayload,
		).toBeTruthy()
		await save({ enabled: true, visibility: 'published' })
		await expect(poll()).resolves.toMatchObject({ status: 'approved' })
		expect(emit).toHaveBeenCalledTimes(1)
		expect(fetchImpl).not.toHaveBeenCalled()
	},
)

test.each([false, true])(
	're-entering the same client secret at commit keeps a device approval (reconnect %s)',
	async (reconnect) => {
		const { poll, snapshot, fetchImpl, changeAtCommit } =
			await approvedPlatformDevice(reconnect)
		changeAtCommit({ clientSecret: '  device-fixture  ' })
		await expect(poll()).resolves.toMatchObject({ status: 'approved' })
		await expect(poll()).resolves.toMatchObject({ status: 'approved' })
		expect(snapshot().connections).toMatchObject([
			{ oauth_grant_version: reconnect ? 2 : 1 },
		])
		expect(emit).toHaveBeenCalledTimes(1)
		expect(fetchImpl).not.toHaveBeenCalled()
	},
)

test.each(['lookup', 'decryption'])(
	'a failed registration %s preserves the approved device session for another poll',
	async (failure) => {
		const { poll, db, sqlite, handle, save, snapshot, fetchImpl } =
			await approvedPlatformDevice(true)
		const before = snapshot()
		if (failure === 'decryption') {
			sqlite.exec(
				"UPDATE platform_oauth_apps SET client_secret_encrypted='unreadable'",
			)
		} else {
			const prepare = db.prepare.bind(db)
			const read = vi.spyOn(db, 'prepare').mockImplementation((sql) => {
				if (sql.includes('FROM platform_oauth_apps')) {
					read.mockRestore()
					throw new Error('Registration store unavailable')
				}
				return prepare(sql)
			})
		}
		await expect(poll()).resolves.toEqual({
			ok: false,
			status: 'persist_failed',
			httpStatus: 503,
			error: 'Unable to confirm the sign-in. Please retry.',
		})
		expect(snapshot()).toEqual(before)
		expect(
			(await loadDevicePendingSession(handle))?.approvedTokenPayload,
		).toBeTruthy()
		expect(emit).not.toHaveBeenCalled()
		if (failure === 'decryption') await save({ clientSecret: 'device-fixture' })
		await expect(poll()).resolves.toMatchObject({ status: 'approved' })
		expect(snapshot().connections).toMatchObject([{ oauth_grant_version: 2 }])
		expect(emit).toHaveBeenCalledTimes(1)
		expect(fetchImpl).not.toHaveBeenCalled()
	},
)

test.each([false, true])(
	'repeated display edits through device expiry allow the original batch to commit once (reconnect %s)',
	async (reconnect) => {
		const { poll, approved, handle, fetchImpl, snapshot, db, save, sqlite } =
			await approvedPlatformDevice(reconnect)
		const batch = db.batch.bind(db)
		let attempts = 0
		vi.useFakeTimers({ toFake: ['Date'] })
		try {
			vi.spyOn(db, 'batch').mockImplementation(async (statements) => {
				if (++attempts <= 2) {
					await save({ label: 'Team inbox', description: 'Updated help' })
					await save({ label: 'Team mail' })
					sqlite.exec(
						"UPDATE platform_oauth_apps SET logo_key='new-logo', logo_content_type='image/png'",
					)
					vi.setSystemTime(approved.expiresAtMs + 1000)
				}
				return batch(statements)
			})
			await expect(poll()).resolves.toMatchObject({
				ok: true,
				status: 'approved',
			})
			expect(attempts).toBe(1)
			const after = snapshot()
			expect(after.connections).toMatchObject([
				{ oauth_grant_version: reconnect ? 2 : 1 },
			])
			expect(
				(await loadDevicePendingSession(handle))?.approvedTokenPayload,
			).toBeNull()
			await expect(poll()).resolves.toMatchObject({ status: 'approved' })
			expect(snapshot()).toEqual(after)
			expect(emit).toHaveBeenCalledTimes(1)
			expect(fetchImpl).not.toHaveBeenCalled()
		} finally {
			vi.useRealTimers()
		}
	},
)

test.each([
	{ clientId: 'different-client' },
	{ tokenUrl: 'https://another.example.org/token' },
	{ clientSecret: 'rotated-fixture' },
	{ provider: 'different-provider' },
	{ requiredHosts: ['another.example.org'] },
	{ enabled: false },
	{ visibility: 'draft' as const },
])(
	'an approved device grant cannot move to a changed registration %j',
	async (fields) => {
		const { poll, save, snapshot, fetchImpl, handle } =
			await approvedPlatformDevice(true)
		const [original] = snapshot().connections
		await save(fields)
		// Host changes stamp the credential's policy independently of sign-in.
		const before = snapshot()
		expect(before.connections).toEqual([
			{
				...original,
				policy_changed_at:
					'requiredHosts' in fields
						? expect.any(String)
						: original?.policy_changed_at,
			},
		])
		await expect(poll()).resolves.toMatchObject({
			ok: false,
			status: 'invalid_session',
			httpStatus: 409,
			error: expect.stringMatching(/provider/i),
		})
		expect(snapshot()).toEqual(before)
		expect(await loadDevicePendingSession(handle)).toBeNull()
		expect(emit).not.toHaveBeenCalled()
		expect(fetchImpl).not.toHaveBeenCalled()
	},
)

test.each([{ enabled: false }, { visibility: 'draft' as const }])(
	'restoring an app cannot resume an approval rejected by a poll while unavailable %j',
	async (change) => {
		const { poll, save, snapshot, fetchImpl } = await approvedPlatformDevice()
		await save(change)
		await expect(poll()).resolves.toMatchObject({
			status: 'invalid_session',
			error: expect.stringMatching(/provider/i),
		})
		await save({ enabled: true, visibility: 'published' })
		await expect(poll()).resolves.toMatchObject({
			ok: false,
			status: 'invalid_session',
		})
		expect(snapshot().connections).toEqual([])
		expect(emit).not.toHaveBeenCalled()
		expect(fetchImpl).not.toHaveBeenCalled()
	},
)

test.each([false, true])(
	'a device session from the previous release checks its original endpoints (changed %s)',
	async (changed) => {
		const { poll, handle, approved, save, snapshot, fetchImpl } =
			await approvedPlatformDevice(true)
		const { platformGrantPolicy: _digest, ...previous } = approved
		await storeDevicePendingSession({ ...handle, session: previous })
		await save(
			changed
				? { tokenUrl: 'https://accounts.example.org/other-token' }
				: { label: 'New name' },
		)
		const before = snapshot()
		if (changed) {
			await expect(poll()).resolves.toMatchObject({
				status: 'invalid_session',
				httpStatus: 409,
			})
			expect(snapshot()).toEqual(before)
			expect(await loadDevicePendingSession(handle)).toBeNull()
		} else {
			await expect(poll()).resolves.toMatchObject({ status: 'approved' })
			expect(snapshot().connections).toMatchObject([{ oauth_grant_version: 2 }])
		}
		expect(fetchImpl).not.toHaveBeenCalled()
	},
)

test('a display edit cannot revive a device approval for a replaced grant', async () => {
	const { poll, handle, changeAtCommit, sqlite, snapshot, fetchImpl } =
		await approvedPlatformDevice(true)
	let winner: ReturnType<typeof snapshot> | undefined
	changeAtCommit({ label: 'Updated label' }, () => {
		sqlite.exec(
			'UPDATE user_integrations SET oauth_grant_version = oauth_grant_version + 1',
		)
		winner = snapshot()
	})
	await expect(poll()).resolves.toMatchObject({
		status: 'invalid_session',
		httpStatus: 409,
	})
	expect(snapshot()).toEqual(winner)
	expect(await loadDevicePendingSession(handle)).toBeNull()
	expect(emit).not.toHaveBeenCalled()
	expect(fetchImpl).not.toHaveBeenCalled()
})

test.each([
	{ clientId: 'new-client' },
	{ extraAuthorizeParams: { access_type: 'offline', prompt: 'consent' } },
	{ authFailureDetection: null, requiredHosts: ['new.example.org'] },
	{ clientSecret: 'different-secret' },
	{ provider: 'changed' },
	{ tokenUrl: 'https://other.example.org/token' },
	{ allowedScopes: ['mail.read'] },
	{ enabled: false },
	{ visibility: 'draft' as const },
])(
	'changing grant settings at commit rejects the device approval %j',
	async (fields) => {
		const { poll, snapshot, fetchImpl, handle, changeAtCommit } =
			await approvedPlatformDevice()
		const before = snapshot()
		changeAtCommit(fields)
		await expect(poll()).resolves.toMatchObject({
			status: 'invalid_session',
			httpStatus: 409,
			error: expect.stringMatching(/provider/i),
		})
		expect(snapshot()).toEqual(before)
		expect(await loadDevicePendingSession(handle)).toBeNull()
		expect(emit).not.toHaveBeenCalled()
		expect(fetchImpl).not.toHaveBeenCalled()
	},
)

test('a stale device approval is terminal even if the old KV entry is observed again', async () => {
	const { db, input, connection, snapshot } = harness()
	await persistConnectOauthTokens(input)
	const before = await repo.readIntegrationConnectTarget({
		db,
		userId: connection.userId,
		name: connection.name,
	})
	const { poll, approved, handle, fetchImpl } = await prepareDevice(input)
	expect(approved.connectTarget).toEqual(before)
	await persistConnectOauthTokens({
		...input,
		tokenRecord: { access_token: 'newer', scope: 'mail.read' },
	})
	const current = snapshot()
	for (let i = 0; i < 2; i++) {
		await storeDevicePendingSession({ ...handle, session: approved })
		await expect(poll()).resolves.toMatchObject({
			status: 'invalid_session',
			httpStatus: 409,
		})
		expect(await loadDevicePendingSession(handle)).toBeNull()
		await expect(poll()).resolves.toMatchObject({
			status: 'invalid_session',
			httpStatus: 404,
		})
		expect(snapshot()).toEqual(current)
	}
	expect(fetchImpl).not.toHaveBeenCalled()
})

test('an approval without its starting snapshot never observes the newer account as its target', async () => {
	const { input, snapshot } = harness()
	const { poll, approved, handle, fetchImpl } = await prepareDevice(input)
	await persistConnectOauthTokens(input)
	const before = snapshot()
	const { connectTarget: removed, ...legacy } = approved
	expect(removed).toBeNull()
	for (const cached of [null, legacy.approvedTokenPayload]) {
		await storeDevicePendingSession({
			...handle,
			session: { ...legacy, approvedTokenPayload: cached },
		})
		await expect(poll()).resolves.toMatchObject({
			status: 'invalid_session',
			httpStatus: 409,
		})
		expect(await loadDevicePendingSession(handle)).toBeNull()
	}
	expect(snapshot()).toEqual(before)
	expect(fetchImpl).not.toHaveBeenCalled()
})

test.each(['account_label', 'description'])(
	'editing %s while waiting for approval keeps the edit',
	async (column) => {
		const { sqlite, input, snapshot } = harness()
		await persistConnectOauthTokens(input)
		const { poll, approved, handle } = await prepareDevice(input)
		await storeDevicePendingSession({ ...handle, session: approved })
		sqlite.prepare(`UPDATE user_integrations SET ${column}='edited'`).run()
		const edited = snapshot()
		await expect(poll()).resolves.toMatchObject({
			status: 'invalid_session',
			httpStatus: 409,
		})
		expect(snapshot()).toEqual(edited)
		expect(emit).toHaveBeenCalledTimes(1)
	},
)

test('a device-only settings edit keeps the requested scopes unless explicitly cleared', async () => {
	const { input, connection, snapshot } = harness()
	const { poll, approved, handle } = await prepareDevice({
		...input,
		authorizeUrl: null,
	})
	await storeDevicePendingSession({ ...handle, session: approved })
	await expect(poll()).resolves.toMatchObject({ status: 'approved' })
	const config = await service.getIntegration(connection)
	if (!config) throw new Error('Missing connection')
	expect(config.authorization).toBeFalsy()
	const save = {
		env: input.env,
		userId: connection.userId,
		config,
		accountLabel: 'Office',
		audit: null,
	}
	await service.upsertIntegration(save)
	expect(snapshot().connections[0]).toMatchObject({
		scopes_json: JSON.stringify(input.scopes),
		account_label: 'Office',
	})
	await service.upsertIntegration({ ...save, deviceScopes: [] })
	expect(snapshot().connections[0]?.scopes_json).toBe('[]')
})

test('a lost device reconnect response preserves the app edit, replacement audit and one notification', async () => {
	const { input, db, sqlite, snapshot } = harness()
	await persistConnectOauthTokens(input)
	const previous = snapshot().connections[0]
	const { poll, approved, handle } = await prepareDevice(input)
	await storeDevicePendingSession({ ...handle, session: approved })
	emit.mockClear()
	const batch = db.batch.bind(db)
	vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
		await batch(statements)
		throw new Error('response lost after commit')
	})
	await expect(poll()).resolves.toMatchObject({ status: 'approved' })
	expect(emit).toHaveBeenCalledTimes(1)
	expect(emit).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: handle.userId,
			integration: expect.objectContaining({
				name: input.provider,
				lane: 'user',
				scopes: input.scopes,
			}),
		}),
	)
	const pendingAudits = () =>
		sqlite
			.prepare(
				"SELECT payload_json FROM org_audit_outbox ORDER BY json_extract(payload_json, '$.action')",
			)
			.all()
	const rows = pendingAudits()
	expect(rows).toHaveLength(2)
	// This reconnect also adds a device authorization URL to the browser app.
	for (const [index, action, field] of [
		[0, 'credential.details_updated', 'config'],
		[1, 'credential.value_replaced', 'value'],
	] as const) {
		const audit = JSON.parse(String(rows[index]?.payload_json)) as {
			detailsJson: string
		}
		expect(audit).toMatchObject({
			action,
			orgId: handle.userId,
			resourceId: previous?.id,
		})
		expect(JSON.parse(audit.detailsJson)).toEqual({
			fields: [field],
			credentialKind: 'integration',
			name: input.provider,
		})
	}
	expect(JSON.stringify(rows)).not.toContain('late-token')
	await storeDevicePendingSession({ ...handle, session: approved })
	await expect(poll()).resolves.toMatchObject({ status: 'approved' })
	expect(emit).toHaveBeenCalledTimes(1)
	expect(pendingAudits()).toEqual(rows)
	expect(snapshot().connections[0]?.oauth_grant_version).toBe(2)
	await expect(drainOrgAuditOutbox({ env: input.env })).resolves.toMatchObject({
		delivered: 2,
		remaining: 0,
	})
	await expect(drainOrgAuditOutbox({ env: input.env })).resolves.toMatchObject({
		delivered: 0,
		remaining: 0,
	})
	const delivered = await input.env.AUDIT_DB.prepare(
		"SELECT resource_id FROM org_audit_events WHERE org_id=? AND action='credential.value_replaced'",
	)
		.bind(handle.userId)
		.all()
	expect(delivered.results).toEqual([{ resource_id: previous?.id }])
})

test('a failed replacement audit rolls back the grant and receipt together', async () => {
	const { input, sqlite, snapshot, db } = harness()
	await persistConnectOauthTokens(input)
	const { poll, approved, handle } = await prepareDevice(input)
	await storeDevicePendingSession({ ...handle, session: approved })
	emit.mockClear()
	const before = snapshot()
	sqlite.exec(`CREATE TRIGGER stop_audit BEFORE INSERT ON org_audit_outbox
		WHEN json_extract(NEW.payload_json,'$.action')='credential.value_replaced'
		BEGIN SELECT RAISE(ABORT,'audit unavailable'); END;`)
	await expect(poll()).resolves.toMatchObject({ status: 'persist_failed' })
	expect(snapshot()).toEqual(before)
	expect(
		await readDeviceCompletion(
			db,
			await deviceCompletionKey(handle.userId, handle.sessionId),
		),
	).toBeNull()
	expect(emit).not.toHaveBeenCalled()
	sqlite.exec('DROP TRIGGER stop_audit')
	await expect(poll()).resolves.toMatchObject({ status: 'approved' })
	expect(emit).toHaveBeenCalledTimes(1)
})

async function signInFixture(kind: 'browser' | 'platform' | 'device') {
	const fixture = harness()
	const { input, db } = fixture
	if (kind === 'platform') {
		input.platformApp = await upsertPlatformOauthApp({
			db,
			env: input.env,
			app: {
				slug: 'mail',
				clientId: input.clientId,
				clientSecret: 'fixture',
				tokenUrl: input.tokenUrl,
				authorizeUrl: 'https://account.example.org/authorize',
				flow: 'confidential',
				allowedScopes: ['mail.read', 'mail.write'],
				visibility: 'published',
			},
		})
	}
	const audits = async () => {
		const result = await input.env.AUDIT_DB.prepare(
			`SELECT action, resource_id, details_json FROM org_audit_events
			WHERE org_id=? AND resource_type='credential' ORDER BY action`,
		)
			.bind(input.request.org.id)
			.all<{
				action: string
				resource_id: string
				details_json: string
			}>()
		return result.results.map(({ action, resource_id, details_json }) => ({
			action,
			id: resource_id,
			details: JSON.parse(details_json) as unknown,
		}))
	}
	return { ...fixture, audits }
}

test.each([
	['browser', 'created'],
	['platform', 'created'],
	['browser', 'details_updated'],
	['platform', 'details_updated'],
] as const)(
	'%s sign-in rolls back a failed credential.%s enqueue with the grant and receipt',
	async (kind, action) => {
		const { input, sqlite, snapshot, audits, connection } =
			await signInFixture(kind)
		if (action === 'details_updated') {
			await persistConnectOauthTokens(input)
			input.scopes = ['mail.write']
			input.tokenRecord = { access_token: 'changed', scope: 'mail.write' }
		}
		const before = snapshot()
		const priorAudits = await audits()
		if (kind === 'platform') {
			sqlite
				.prepare(
					"INSERT INTO orgs(id,slug,created_at,updated_at) VALUES (?,'review',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
				)
				.run(connection.userId)
			input.browserAttemptId = 'save-attempt'
			input.platformAccess = {
				orgId: connection.userId,
				actorId: input.mcpUser.userId,
				name: input.provider,
				credentialId: before.connections[0]
					? String(before.connections[0].id)
					: null,
				role: null,
				epoch: 0,
				validUntil: null,
			}
		}
		emit.mockClear()
		sqlite.exec(`CREATE TRIGGER stop_audit BEFORE INSERT ON org_audit_outbox
			WHEN json_extract(NEW.payload_json,'$.action')='credential.${action}'
			BEGIN SELECT RAISE(ABORT,'audit unavailable'); END;`)
		await expect(persistConnectOauthTokens(input)).rejects.toThrow(
			'audit unavailable',
		)
		expect(snapshot()).toEqual(before)
		expect(await audits()).toEqual(priorAudits)
		expect(sqlite.prepare('SELECT id FROM org_audit_outbox').all()).toEqual([])
		expect(
			sqlite
				.prepare(
					"SELECT code_hash FROM oauth_authorization_code_claims WHERE claim_id='browser-saved'",
				)
				.all(),
		).toEqual([])
		expect(emit).not.toHaveBeenCalled()
		sqlite.exec('DROP TRIGGER stop_audit')
		await expect(persistConnectOauthTokens(input)).resolves.toMatchObject({
			ok: true,
		})
		expect(emit).toHaveBeenCalledTimes(1)
		expect((await audits()).map(({ action }) => action)).toEqual(
			action === 'created'
				? ['credential.created']
				: [
						'credential.created',
						'credential.details_updated',
						'credential.value_replaced',
					],
		)
	},
)

test.each(['browser', 'platform'] as const)(
	'%s sign-in confirms an app switch when removing the old app fails',
	async (kind) => {
		const { input, sqlite, connection, snapshot, audits } =
			await signInFixture(kind)
		await persistConnectOauthTokens({
			...input,
			platformApp: null,
			clientId: 'original-client',
			tokenRecord: { access_token: 'original' },
		})
		const id = snapshot().connections[0]?.id
		if (kind === 'browser') {
			// An existing matching client makes this a switch, not an in-place edit.
			await persistConnectOauthTokens({ ...input, provider: 'second-account' })
			input.appSlug = 'second-account'
		}
		emit.mockClear()
		const info = vi.spyOn(console, 'info').mockImplementation(() => {})
		if (kind === 'platform') {
			vi.spyOn(repo, 'countConnectionsForApp').mockRejectedValueOnce(
				new Error('cleanup lookup unavailable'),
			)
		} else {
			sqlite.exec(`CREATE TRIGGER stop_cleanup BEFORE DELETE ON user_oauth_apps
				BEGIN SELECT RAISE(ABORT,'cleanup unavailable'); END;`)
		}
		await expect(persistConnectOauthTokens(input)).resolves.toMatchObject({
			ok: true,
			integrationName: input.provider,
		})
		expect(info).toHaveBeenCalledWith(
			expect.stringContaining('connect-oauth-cleanup-previous-app'),
		)
		expect(emit).toHaveBeenCalledTimes(1)
		expect((await resolveIntegrationAccessToken(connection))?.accessToken).toBe(
			'current-access',
		)
		expect(snapshot().connections).toContainEqual(
			expect.objectContaining({
				id,
				app_slug: kind === 'browser' ? 'second-account' : null,
				platform_app_slug: kind === 'platform' ? 'mail' : null,
				oauth_grant_version: 2,
			}),
		)
		expect(
			(await audits()).filter((row) => row.id === id).map((row) => row.action),
		).toEqual([
			'credential.created',
			'credential.details_updated',
			'credential.value_replaced',
		])
	},
)

test('a settings edit still reports an unsuccessful app cleanup', async () => {
	const { input, connection } = await signInFixture('platform')
	await persistConnectOauthTokens({ ...input, platformApp: null })
	vi.spyOn(repo, 'countConnectionsForApp').mockRejectedValueOnce(
		new Error('cleanup lookup unavailable'),
	)
	await expect(
		service.upsertPlatformIntegration({
			...connection,
			platformAppSlug: 'mail',
			scopes: input.scopes,
			audit: null,
		}),
	).rejects.toThrow('cleanup lookup unavailable')
})

test.each([
	['device', 'throws'],
	['browser', 'throws'],
	['browser', 'returns null'],
	['platform', 'throws'],
	['platform', 'returns null'],
] as const)(
	'%s approval and audit survive when the optional connection lookup %s',
	async (kind, failure) => {
		const { input, db, snapshot, audits } = await signInFixture(kind)
		const device = kind === 'device' ? await prepareDevice(input) : null
		if (device)
			await storeDevicePendingSession({
				...device.handle,
				session: device.approved,
			})
		const batch = db.batch.bind(db)
		const failRead = vi.fn(async () => {
			if (failure === 'throws')
				throw new Error('post-commit lookup unavailable')
			return null
		})
		vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
			const results = await batch(statements)
			vi.spyOn(repo, 'getJoinedIntegrationByName').mockImplementationOnce(
				failRead,
			)
			return results
		})
		if (device) {
			await expect(device.poll()).resolves.toMatchObject({ status: 'approved' })
			await expect(device.poll()).resolves.toMatchObject({ status: 'approved' })
		} else {
			await expect(persistConnectOauthTokens(input)).resolves.toMatchObject({
				ok: true,
				integrationName: input.provider,
				refreshTokenSaved: true,
				scopeGrant: { requested: input.scopes, granted: input.scopes },
			})
		}
		// Device delivery uses its receipt directly. Only browsers look up event metadata.
		expect(failRead).toHaveBeenCalledTimes(device ? 0 : 1)
		expect(snapshot().connections).toMatchObject([{ oauth_grant_version: 1 }])
		expect(emit).toHaveBeenCalledTimes(1)
		expect(await audits()).toEqual([
			{
				action: 'credential.created',
				id: snapshot().connections[0]?.id,
				details: {
					fields: [],
					credentialKind: 'integration',
					name: input.provider,
				},
			},
		])
	},
)

async function memberSignInFixture() {
	const fixture = await signInFixture('browser')
	const { input, sqlite, connection } = fixture
	sqlite
		.prepare(
			"INSERT INTO orgs(id,slug,created_at,updated_at) VALUES (?,'review',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
		)
		.run(connection.userId)
	sqlite
		.prepare(
			"INSERT INTO org_memberships(org_id,user_id,role,created_at) VALUES (?,?,'member',CURRENT_TIMESTAMP)",
		)
		.run(connection.userId, input.mcpUser.userId)
	return fixture
}

test('losing the database response preserves creator access and both audits', async () => {
	const { input, db, sqlite, snapshot, audits } = await memberSignInFixture()
	const batch = db.batch.bind(db)
	vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
		await batch(statements)
		throw new Error('batch response unavailable')
	})
	await expect(persistConnectOauthTokens(input)).rejects.toThrow(
		'batch response unavailable',
	)
	expect(emit).not.toHaveBeenCalled()
	const id = snapshot().connections[0]?.id
	const grants = () =>
		sqlite
			.prepare(
				`SELECT resource_id, subject_id, preset FROM grants
				 WHERE resource_type='credential' AND origin='created' AND deleted_at IS NULL`,
			)
			.all()
	expect(grants()).toEqual([
		{ resource_id: id, subject_id: input.mcpUser.userId, preset: 'manage' },
	])
	expect(await audits()).toEqual([])
	await expect(drainOrgAuditOutbox({ env: input.env })).resolves.toMatchObject({
		delivered: 2,
		remaining: 0,
	})
	expect(await audits()).toEqual([
		expect.objectContaining({ action: 'credential.created', id }),
		expect.objectContaining({ action: 'grant.created', id }),
	])
	sqlite.exec(
		"UPDATE grants SET deleted_at=CURRENT_TIMESTAMP WHERE resource_type='credential'",
	)
	await persistConnectOauthTokens(input)
	expect(grants()).toEqual([])
	expect(emit).toHaveBeenCalledTimes(1)
})

test.each(['member', 'owner'])(
	'a change from %s before the creator grant rolls back the whole sign-in',
	async (role) => {
		const { input, db, sqlite, snapshot, audits } = await memberSignInFixture()
		const update = sqlite.prepare('UPDATE org_memberships SET role = ?')
		update.run(role)
		const batch = db.batch.bind(db)
		vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
			update.run(role === 'owner' ? 'member' : 'owner')
			return batch(statements)
		})
		await expect(persistConnectOauthTokens(input)).rejects.toThrow(
			IntegrationConnectConflictError,
		)
		expect(snapshot()).toEqual({ apps: [], connections: [] })
		expect(sqlite.prepare('SELECT id FROM grants').all()).toEqual([])
		expect(sqlite.prepare('SELECT id FROM org_audit_outbox').all()).toEqual([])
		expect(await audits()).toEqual([])
		expect(emit).not.toHaveBeenCalled()
	},
)

test.each(['member', 'owner'])(
	'an active creator profile gets its own grant when acting as %s',
	async (role) => {
		const { input, sqlite, connection, snapshot } = await memberSignInFixture()
		sqlite.prepare('UPDATE org_memberships SET role = ?').run(role)
		const profileId = 'prf-review'
		const actorId = input.mcpUser.userId
		sqlite
			.prepare(
				`INSERT INTO profiles (id, org_id, acting_user_id, name, depth,
				created_by_user_id, created_at, updated_at)
			 VALUES (?, ?, ?, 'Review', 1, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
			)
			.run(profileId, connection.userId, actorId, actorId)
		const request = {
			...input.request,
			credential: {
				...input.request.credential,
				profileId,
				profileChain: [profileId],
			},
		}
		await persistConnectOauthTokens({ ...input, request })
		const id = snapshot().connections[0]?.id
		const rows = sqlite
			.prepare(
				`SELECT subject_id FROM grants
			 WHERE resource_type='credential' AND resource_id=? AND preset='manage'
			   AND origin='created' AND deleted_at IS NULL ORDER BY subject_type`,
			)
			.all(String(id))
		expect(rows).toEqual([
			{ subject_id: profileId },
			...(role === 'member' ? [{ subject_id: actorId }] : []),
		])
	},
)

test('a stale create cannot issue access to a credential it did not create', async () => {
	const { input, sqlite, snapshot, audits } = await memberSignInFixture()
	await persistConnectOauthTokens(input)
	const before = snapshot()
	const priorAudits = await audits()
	emit.mockClear()
	await expect(
		persistConnectOauthTokens({ ...input, connectTarget: null }),
	).rejects.toThrow(IntegrationConnectConflictError)
	expect(snapshot()).toEqual(before)
	expect(
		sqlite
			.prepare("SELECT id FROM grants WHERE resource_type='credential'")
			.all(),
	).toHaveLength(1)
	expect(await audits()).toEqual(priorAudits)
	expect(sqlite.prepare('SELECT id FROM org_audit_outbox').all()).toEqual([])
	expect(emit).not.toHaveBeenCalled()
})

test('a failed creator audit rolls back the entire member sign-in', async () => {
	const { input, sqlite, snapshot, audits } = await memberSignInFixture()
	sqlite.exec(`CREATE TRIGGER stop_creator_audit BEFORE INSERT ON org_audit_outbox
		WHEN json_extract(NEW.payload_json,'$.action')='grant.created'
		BEGIN SELECT RAISE(ABORT,'grant audit unavailable'); END;`)
	await expect(persistConnectOauthTokens(input)).rejects.toThrow(
		'grant audit unavailable',
	)
	expect(snapshot()).toEqual({ apps: [], connections: [] })
	expect(sqlite.prepare('SELECT id FROM grants').all()).toEqual([])
	expect(sqlite.prepare('SELECT id FROM org_audit_outbox').all()).toEqual([])
	expect(await audits()).toEqual([])
	expect(emit).not.toHaveBeenCalled()
})

test('creation grants access to the committed credential once, even without browser metadata', async () => {
	const { input, sqlite, snapshot, audits } = await memberSignInFixture()
	vi.spyOn(service, 'getJoinedIntegration').mockRejectedValueOnce(
		new Error('event details unavailable'),
	)
	await persistConnectOauthTokens(input)
	const id = snapshot().connections[0]?.id
	expect(
		sqlite.prepare("SELECT id FROM credentials WHERE kind='integration'").all(),
	).toEqual([{ id }])
	const grants = () =>
		sqlite
			.prepare(
				"SELECT resource_id, subject_id, preset FROM grants WHERE resource_type='credential' AND deleted_at IS NULL",
			)
			.all()
	expect(grants()).toEqual([
		{ resource_id: id, subject_id: input.mcpUser.userId, preset: 'manage' },
	])
	sqlite.exec(
		"UPDATE grants SET deleted_at=CURRENT_TIMESTAMP WHERE resource_type='credential'",
	)
	await persistConnectOauthTokens(input)
	expect(grants()).toEqual([])
	expect((await audits()).map(({ action }) => action)).toEqual([
		'credential.created',
		'credential.value_replaced',
		'grant.created',
	])
})

test('a browser write with no commit acknowledgement cannot claim success', async () => {
	const { input, db, snapshot, audits } = await signInFixture('browser')
	const batch = db.batch.bind(db)
	vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
		await batch(statements)
		throw new Error('batch response unavailable')
	})
	await expect(persistConnectOauthTokens(input)).rejects.toThrow(
		'batch response unavailable',
	)
	expect(snapshot().connections).toHaveLength(1)
	expect(emit).not.toHaveBeenCalled()
	expect(await audits()).toEqual([])
	await expect(drainOrgAuditOutbox({ env: input.env })).resolves.toMatchObject({
		delivered: 1,
		remaining: 0,
	})
	expect(await audits()).toEqual([
		expect.objectContaining({
			action: 'credential.created',
			id: snapshot().connections[0]?.id,
		}),
	])
})

test('a retry of a pending success reuses the event ID and timestamp without another grant', async () => {
	const { input, db, snapshot } = harness()
	const { poll, approved, handle, fetchImpl } = await prepareDevice(input)
	await storeDevicePendingSession({ ...handle, session: approved })
	emit.mockRejectedValueOnce(new Error('could not reach subscriptions'))
	await expect(poll()).resolves.toMatchObject({ status: 'approved' })
	const key = await deviceCompletionKey(handle.userId, handle.sessionId)
	const pending = await readDeviceCompletion(db, key)
	expect(pending?.notification).toMatchObject({
		eventId: expect.any(String),
		credentialId: snapshot().connections[0]?.id,
		leaseUntil: expect.any(Number),
	})
	const saved = snapshot()
	await expect(poll()).resolves.toMatchObject({ status: 'approved' })
	await expect(poll()).resolves.toMatchObject({ status: 'approved' })
	expect(snapshot()).toEqual(saved)
	expect(fetchImpl).not.toHaveBeenCalled()
	expect(emit).toHaveBeenCalledTimes(2)
	expect(emit.mock.calls[1]).toEqual(emit.mock.calls[0])
	expect(await readDeviceCompletion(db, key)).toEqual({
		refreshTokenSaved: false,
	})
})

test.each([
	'new grant',
	'new failure',
	'deleted',
	'replaced at same time',
	'renamed',
	'scope change',
])('a late notification skips a superseded connection (%s)', async (change) => {
	const { input, sqlite, snapshot } = harness()
	const { poll, approved, handle } = await prepareDevice(input)
	await storeDevicePendingSession({ ...handle, session: approved })
	emit.mockRejectedValueOnce(new Error('temporarily offline'))
	await expect(poll()).resolves.toMatchObject({ status: 'approved' })
	if (change === 'new grant') await persistConnectOauthTokens(input)
	if (change === 'new failure')
		sqlite.exec(
			"UPDATE user_integrations SET auth_failed_at='2026-12-26T00:00:00.000Z'",
		)
	if (change === 'renamed')
		sqlite.exec("UPDATE user_integrations SET name='renamed'")
	if (change === 'scope change')
		sqlite.exec(`UPDATE user_integrations SET scopes_json='["different"]'`)
	if (change === 'deleted') sqlite.exec('DELETE FROM user_integrations')
	if (change === 'replaced at same time')
		sqlite.exec("UPDATE user_integrations SET id='another-connection'")
	emit.mockClear()
	const prior = snapshot()
	await drainDeviceNotifications(input.env)
	await expect(poll()).resolves.toMatchObject({ status: 'approved' })
	expect(emit).not.toHaveBeenCalled()
	expect(snapshot()).toEqual(prior)
})

test('a damaged receipt does not let a poll reapply an approval', async () => {
	const { input, sqlite, snapshot } = harness()
	const { poll, approved, handle } = await prepareDevice(input)
	await storeDevicePendingSession({ ...handle, session: approved })
	emit.mockRejectedValueOnce(new Error('delivery unavailable'))
	await expect(poll()).resolves.toMatchObject({ status: 'approved' })
	const saved = snapshot()
	sqlite.exec(
		"UPDATE oauth_authorization_code_claims SET claim_id='device-access:broken'",
	)
	// A sealed completion remains sufficient despite a damaged ledger.
	await expect(poll()).resolves.toMatchObject({ status: 'approved' })
	// A stale cached approval, by contrast, cannot establish success.
	await storeDevicePendingSession({ ...handle, session: approved })
	await expect(poll()).resolves.toMatchObject({
		status: 'persist_failed',
		httpStatus: 503,
	})
	expect(snapshot()).toEqual(saved)
	expect(
		(await loadDevicePendingSession(handle))?.approvedTokenPayload,
	).toBeTruthy()
	expect(emit).toHaveBeenCalledTimes(1)
})

test('an interrupted notification lease can recover after expiry but cannot acknowledge another poll', async () => {
	const { input, sqlite, db } = harness()
	const { poll, approved, handle } = await prepareDevice(input)
	await storeDevicePendingSession({ ...handle, session: approved })
	const started = Promise.withResolvers<void>()
	const release = Promise.withResolvers<void>()
	emit.mockImplementationOnce(async () => {
		started.resolve()
		await release.promise
		return []
	})
	const first = poll()
	await started.promise
	try {
		await expect(poll()).resolves.toMatchObject({ status: 'approved' })
		await drainDeviceNotifications(input.env)
		expect(emit).toHaveBeenCalledTimes(1)
		const key = await deviceCompletionKey(handle.userId, handle.sessionId)
		const pending = await readDeviceCompletion(db, key)
		expect(pending?.notification?.leaseUntil).toBeGreaterThan(Date.now())
		sqlite
			.prepare(
				`UPDATE oauth_authorization_code_claims SET claim_id=json_set(claim_id,'$.leaseUntil',1) WHERE code_hash=?`,
			)
			.run(key)
		await expect(poll()).resolves.toMatchObject({ status: 'approved' })
		expect(emit).toHaveBeenCalledTimes(2)
		expect(emit.mock.calls[1]).toEqual(emit.mock.calls[0])
	} finally {
		release.resolve()
	}
	await first
	await expect(poll()).resolves.toMatchObject({ status: 'approved' })
	expect(emit).toHaveBeenCalledTimes(2)
})

test('an unavailable metadata lookup after commit cannot fail a completed sign-in', async () => {
	const { input, connection } = harness()
	vi.spyOn(service, 'getJoinedIntegration').mockRejectedValueOnce(
		new Error('event details unavailable'),
	)
	await expect(persistConnectOauthTokens(input)).resolves.toMatchObject({
		ok: true,
		integrationName: connection.name,
	})
	expect((await resolveIntegrationAccessToken(connection))?.accessToken).toBe(
		'current-access',
	)
	expect(emit).toHaveBeenCalledTimes(1)
})

test.each([true, false])(
	'reconstruct a lost device receipt from its own commit (refresh %s)',
	async (refresh) => {
		const { input, connection, snapshot, db, sqlite } = harness()
		const { poll, approved, handle, fetchImpl } = await prepareDevice(input)
		const session = {
			...approved,
			approvedTokenPayload: {
				...approved.approvedTokenPayload,
				...(refresh ? { refresh_token: 'fictional-renewal' } : {}),
			},
		}
		await storeDevicePendingSession({ ...handle, session })
		vi.spyOn(input.env.OAUTH_KV!, 'put').mockRejectedValueOnce(
			new Error('storage unavailable'),
		)
		const first = await poll()
		expect(first).toMatchObject({
			status: 'approved',
			refreshTokenSaved: refresh,
		})
		expect(
			(await loadDevicePendingSession(handle))?.approvedTokenPayload,
		).toBeTruthy()
		const key = await deviceCompletionKey(handle.userId, handle.sessionId)
		expect(await readDeviceCompletion(db, key)).toEqual({
			refreshTokenSaved: refresh,
		})
		const receipts = JSON.stringify(
			sqlite.prepare('SELECT * FROM oauth_authorization_code_claims').all(),
		)
		for (const privateValue of [
			handle.sessionId,
			handle.userId,
			connection.name,
			'fictional-renewal',
			'late-token',
		])
			expect(receipts).not.toContain(privateValue)
		expect(
			await readDeviceCompletion(
				db,
				await deviceCompletionKey('another-owner', handle.sessionId),
			),
		).toBeNull()
		const saved = snapshot()
		await expect(poll()).resolves.toEqual(first)
		expect(snapshot()).toEqual(saved)
		expect(
			(await loadDevicePendingSession(handle))?.approvedTokenPayload,
		).toBeNull()
		expect(emit).toHaveBeenCalledTimes(1)
		expect(fetchImpl).not.toHaveBeenCalled()
	},
)

test('an unavailable completion lookup preserves the approval until it can be confirmed', async () => {
	const { input, sqlite, snapshot } = harness()
	const { poll, approved, handle, fetchImpl } = await prepareDevice(input)
	await storeDevicePendingSession({ ...handle, session: approved })
	sqlite.exec(
		'ALTER TABLE oauth_authorization_code_claims RENAME TO offline_claims',
	)
	await expect(poll()).resolves.toEqual({
		ok: false,
		status: 'persist_failed',
		error: 'Unable to confirm the sign-in. Please retry.',
		httpStatus: 503,
	})
	expect(
		(await loadDevicePendingSession(handle))?.approvedTokenPayload,
	).toEqual(approved.approvedTokenPayload)
	expect(snapshot()).toEqual({ apps: [], connections: [] })
	expect(emit).not.toHaveBeenCalled()
	sqlite.exec(
		'ALTER TABLE offline_claims RENAME TO oauth_authorization_code_claims',
	)
	await expect(poll()).resolves.toMatchObject({ status: 'approved' })
	expect(emit).toHaveBeenCalledTimes(1)
	expect(fetchImpl).not.toHaveBeenCalled()
})

test('a completion marker cannot authenticate a missing session or outlive its validity', async () => {
	const { input, db, sqlite } = harness()
	const { poll, approved, handle, fetchImpl } = await prepareDevice(input)
	await storeDevicePendingSession({ ...handle, session: approved })
	await expect(poll()).resolves.toMatchObject({ status: 'approved' })
	const key = await deviceCompletionKey(handle.userId, handle.sessionId)
	expect(await readDeviceCompletion(db, key)).toEqual({
		refreshTokenSaved: false,
	})
	await consumeDevicePendingSession(handle)
	await expect(poll()).resolves.toMatchObject({
		status: 'invalid_session',
		httpStatus: 404,
	})
	sqlite
		.prepare(
			'UPDATE oauth_authorization_code_claims SET expires_at=? WHERE code_hash=?',
		)
		.run(new Date(0).toISOString(), key)
	expect(await readDeviceCompletion(db, key)).toBeNull()
	expect(emit).toHaveBeenCalledTimes(1)
	expect(fetchImpl).not.toHaveBeenCalled()
})

test('concurrent polls share one device approval and one completion', async () => {
	const { input, snapshot, sqlite } = harness()
	const { poll, approved, handle } = await prepareDevice(input)
	await storeDevicePendingSession({ ...handle, session: approved })
	const [first, second] = await Promise.all([poll(), poll()])
	expect(first).toMatchObject({ status: 'approved' })
	expect(second).toEqual(first)
	expect(snapshot().connections[0]?.oauth_grant_version).toBe(1)
	expect(
		sqlite
			.prepare(
				"SELECT * FROM oauth_authorization_code_claims WHERE state='consumed'",
			)
			.all(),
	).toHaveLength(1)
	expect(emit).toHaveBeenCalledTimes(1)
})

test('a failed completion claim rolls back the token and connection before retry', async () => {
	const { input, sqlite, snapshot } = harness()
	const { poll, approved, handle } = await prepareDevice(input)
	await storeDevicePendingSession({ ...handle, session: approved })
	sqlite.exec(
		"CREATE TRIGGER block_claim BEFORE INSERT ON oauth_authorization_code_claims BEGIN SELECT RAISE(ABORT,'claim unavailable'); END;",
	)
	await expect(poll()).resolves.toMatchObject({ status: 'persist_failed' })
	expect(snapshot()).toEqual({ apps: [], connections: [] })
	sqlite.exec('DROP TRIGGER block_claim')
	await expect(poll()).resolves.toMatchObject({ status: 'approved' })
	expect(emit).toHaveBeenCalledTimes(1)
})

test('an interrupted device save retries the approval once and replays only its receipt', async () => {
	const { sqlite, input, connection, snapshot } = harness()
	const { poll, approved, handle, fetchImpl } = await prepareDevice({
		...input,
		authorizeUrl: null,
	})
	expect(approved.connectTarget).toBeNull()
	await storeDevicePendingSession({ ...handle, session: approved })
	sqlite.exec(
		"CREATE TRIGGER stop_tokens BEFORE UPDATE OF access_token_encrypted ON user_integrations BEGIN SELECT RAISE(ABORT,'token write interrupted'); END;",
	)
	await expect(poll()).resolves.toMatchObject({
		status: 'persist_failed',
		httpStatus: 500,
	})
	expect(snapshot()).toEqual({ apps: [], connections: [] })
	expect(
		(await loadDevicePendingSession(handle))?.approvedTokenPayload,
	).toEqual(approved.approvedTokenPayload)
	sqlite.exec('DROP TRIGGER stop_tokens')
	const saved = await poll()
	expect(saved).toMatchObject({
		status: 'approved',
		accessTokenSaved: true,
		integrationName: connection.name,
	})
	expect(JSON.stringify(saved)).not.toContain('late-token')
	expect(await loadDevicePendingSession(handle)).toMatchObject({
		deviceCode: '',
		clientSecret: null,
		approvedTokenPayload: null,
		completion: { integrationName: connection.name },
	})
	const after = snapshot()
	expect(after.connections[0]).toMatchObject({
		scopes_json: JSON.stringify(input.scopes),
		granted_scopes_json: JSON.stringify(['old']),
	})
	await expect(poll()).resolves.toEqual(saved)
	expect(snapshot()).toEqual(after)
	expect((await resolveIntegrationAccessToken(connection))?.accessToken).toBe(
		'late-token',
	)
	expect(emit).toHaveBeenCalledTimes(1)
	expect(fetchImpl).not.toHaveBeenCalled()
})

test.each([false, true])(
	'browser success keeps the committed credential after a failed read (replacement %s)',
	async (replacement) => {
		const { input, sqlite, db, snapshot } = harness()
		if (replacement) await persistConnectOauthTokens(input)
		emit.mockClear()
		const batch = db.batch.bind(db)
		let original: unknown
		vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
			const result = await batch(statements)
			original = snapshot().connections[0]?.id
			sqlite.exec(
				"UPDATE user_integrations SET id='successor', account_label='New account'",
			)
			return result
		})
		vi.spyOn(service, 'getJoinedIntegration').mockRejectedValueOnce(
			new Error('metadata unavailable'),
		)
		await persistConnectOauthTokens(input)
		expect(original).toEqual(expect.any(String))
		expect(emit).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				credentialId: original,
				integration: expect.objectContaining({ account_label: null }),
			}),
		)
	},
)

test('browser success never blends in a replacement account read by name', async () => {
	const { input, sqlite, db } = harness()
	const batch = db.batch.bind(db)
	vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
		const result = await batch(statements)
		sqlite.exec(
			"UPDATE user_integrations SET id='different-account', account_label='Successor'",
		)
		return result
	})
	await persistConnectOauthTokens(input)
	expect(emit).not.toHaveBeenCalled()
})

test('a committed approval near provider expiry is final even when delivery is in progress', async () => {
	const { input, snapshot } = harness()
	const { poll, approved, handle } = await prepareDevice(input)
	await storeDevicePendingSession({
		...handle,
		session: { ...approved, expiresAtMs: Date.now() + 900 },
	})
	const started = Promise.withResolvers<void>()
	const release = Promise.withResolvers<void>()
	emit.mockImplementationOnce(async () => {
		started.resolve()
		await release.promise
		return []
	})
	const first = poll()
	await started.promise
	try {
		const replay = await poll()
		expect(replay).toMatchObject({
			ok: true,
			status: 'approved',
			accessTokenSaved: true,
		})
		const saved = await loadDevicePendingSession(handle)
		expect(saved?.approvedTokenPayload).toBeNull()
		expect(saved?.expiresAtMs).toBeGreaterThan(Date.now() + 240_000)
		expect(snapshot().connections[0]?.oauth_grant_version).toBe(1)
	} finally {
		release.resolve()
		await first
	}
})

test('a rollback cannot expose an approved device session to the old poller', async () => {
	const { input } = harness()
	const { poll, approved, handle } = await prepareDevice(input)
	await storeDevicePendingSession({ ...handle, session: approved })
	vi.spyOn(input.env.OAUTH_KV!, 'put').mockRejectedValueOnce(
		new Error('receipt write interrupted'),
	)
	await expect(poll()).resolves.toMatchObject({ status: 'approved' })
	expect(
		(await loadDevicePendingSession(handle))?.approvedTokenPayload,
	).toBeTruthy()
	expect(
		await input.env.OAUTH_KV!.get(
			'integration-device-session:' + handle.userId + ':' + handle.sessionId,
		),
	).toBeNull()
})

test('an interrupted device success is retried without a session or another provider call', async () => {
	const { input, db, snapshot } = harness()
	const { poll, approved, handle, fetchImpl } = await prepareDevice(input)
	await storeDevicePendingSession({ ...handle, session: approved })
	const key = await deviceCompletionKey(handle.userId, handle.sessionId)
	emit.mockRejectedValueOnce(new Error('subscription discovery failed'))
	const tasks: Array<Promise<unknown>> = []
	await expect(poll((task) => tasks.push(task))).resolves.toMatchObject({
		status: 'approved',
	})
	expect(tasks).toHaveLength(1)
	await Promise.all(tasks)
	const pending = await readDeviceCompletion(db, key)
	expect(pending?.notification?.eventId).toBeTruthy()
	expect(
		(await loadDevicePendingSession(handle))?.approvedTokenPayload,
	).toBeNull()
	await consumeDevicePendingSession(handle)
	const saved = snapshot()
	await Promise.all([
		drainDeviceNotifications(input.env),
		drainDeviceNotifications(input.env),
	])
	await drainDeviceNotifications(input.env)
	expect(snapshot()).toEqual(saved)
	expect(fetchImpl).not.toHaveBeenCalled()
	expect(emit).toHaveBeenCalledTimes(2)
	expect(emit.mock.calls[1]).toEqual(emit.mock.calls[0])
	expect(emit).toHaveBeenCalledWith(
		expect.objectContaining({
			retryIncomplete: true,
			credentialId: pending?.notification?.credentialId,
			eventId: pending?.notification?.eventId,
			occurredAt: pending?.notification?.occurredAt,
		}),
	)
	expect(await readDeviceCompletion(db, key)).toEqual({
		refreshTokenSaved: false,
	})
	await expect(poll()).resolves.toMatchObject({ status: 'invalid_session' })
})

test('successful device commit is authoritative if database reads fail until the next maintenance tick', async () => {
	const { input, db, snapshot } = harness()
	const { poll, approved, handle } = await prepareDevice(input)
	await storeDevicePendingSession({ ...handle, session: approved })
	const batch = db.batch.bind(db)
	const prepare = db.prepare.bind(db)
	let offline = false
	vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
		const result = await batch(statements)
		offline = true
		return result
	})
	vi.spyOn(db, 'prepare').mockImplementation((query) => {
		if (offline) throw new Error('no post-commit reads')
		return prepare(query)
	})
	await expect(poll()).resolves.toMatchObject({
		status: 'approved',
		refreshTokenSaved: false,
	})
	await expect(poll()).resolves.toMatchObject({
		status: 'approved',
		refreshTokenSaved: false,
	})
	expect(emit).not.toHaveBeenCalled()
	offline = false
	const saved = snapshot()
	expect(saved.connections[0]?.oauth_grant_version).toBe(1)
	await drainDeviceNotifications(input.env)
	expect(emit).toHaveBeenCalledTimes(1)
	expect(snapshot()).toEqual(saved)
})

test('approval is returned before a blocked subscriber completes in the background', async () => {
	const { input, db } = harness()
	const { poll, approved, handle } = await prepareDevice(input)
	await storeDevicePendingSession({ ...handle, session: approved })
	const gate = Promise.withResolvers<void>()
	const entered = Promise.withResolvers<void>()
	const tasks: Array<Promise<unknown>> = []
	emit.mockImplementationOnce(async () => {
		entered.resolve()
		await gate.promise
		return []
	})
	const key = await deviceCompletionKey(handle.userId, handle.sessionId)
	try {
		await expect(poll((task) => tasks.push(task))).resolves.toMatchObject({
			ok: true,
			status: 'approved',
		})
		await entered.promise
		expect((await readDeviceCompletion(db, key))?.notification).toBeDefined()
		expect((await loadDevicePendingSession(handle))?.completion).toBeDefined()
	} finally {
		gate.resolve()
		await Promise.all(tasks)
	}
	expect(await readDeviceCompletion(db, key)).toEqual({
		refreshTokenSaved: false,
	})
})

test('a closed background context cannot undo an approved device sign-in', async () => {
	const { input, snapshot } = harness()
	const { poll, approved, handle } = await prepareDevice(input)
	await storeDevicePendingSession({ ...handle, session: approved })
	const tasks: Array<Promise<unknown>> = []
	await expect(
		poll((task) => {
			tasks.push(task)
			throw new Error('request context closed')
		}),
	).resolves.toMatchObject({ status: 'approved' })
	await Promise.all(tasks)
	expect(snapshot().connections[0]?.oauth_grant_version).toBe(1)
	expect((await loadDevicePendingSession(handle))?.completion).toBeDefined()
})

test('maintenance ignores expired receipts and unrelated authorization claims', async () => {
	const { input, sqlite } = harness()
	const { poll, approved, handle } = await prepareDevice(input)
	await storeDevicePendingSession({ ...handle, session: approved })
	emit.mockRejectedValueOnce(new Error('unavailable'))
	await expect(poll()).resolves.toMatchObject({ status: 'approved' })
	sqlite.exec(`INSERT INTO oauth_authorization_code_claims SELECT 'ordinary-code',claim_id,state,expires_at,created_at FROM oauth_authorization_code_claims;
	UPDATE oauth_authorization_code_claims SET expires_at='2000-01-01' WHERE code_hash LIKE 'device:%';`)
	await drainDeviceNotifications(input.env)
	expect(emit).toHaveBeenCalledTimes(1)
})
