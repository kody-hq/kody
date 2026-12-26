import { DatabaseSync } from 'node:sqlite'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { afterEach, expect, test, vi } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	createAuditTestDb,
	createTestOrgAuditWriter,
} from '#worker/test-support/create-audit-db.ts'
import {
	disconnectIntegrationConnection,
	persistIntegrationTokens,
} from './credentials.ts'
import {
	upsertPlatformOauthApp,
	type PlatformOauthAppSaveInput,
} from './platform-apps.ts'
import {
	deleteIntegration,
	getJoinedIntegration,
	upsertPlatformIntegration,
} from './service.ts'

afterEach(() => {
	vi.useRealTimers()
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
})

const userId = ownerIdFromStored('creator-org')
const bodyAuth = {
	slug: 'newsletter-platform',
	provider: 'newsletter',
	tokenUrl: 'https://api.example.com/v4/oauth/token',
	authorizeUrl: 'https://api.example.com/v4/oauth/authorize',
	clientId: 'fixture-id',
	clientSecret: 'fixture-secret+&',
	flow: 'confidential' as const,
	tokenOptions: {
		revocation: {
			path: '/v4/oauth/revoke',
			clientAuth: 'body',
			token: 'prefer-refresh',
		},
	} as const,
}

const basicAuth = {
	clientId: 'tenant:client',
	clientSecret: 's+1',
	slug: 'contacts-platform',
	provider: 'contacts',
	tokenUrl: 'https://oauth.example.com/oauth/token',
	authorizeUrl: 'https://accounts.example.com/oauth/authorize',
	tokenOptions: {
		revocation: {
			path: '/oauth/revoke',
			clientAuth: 'basic',
			token: 'refresh-only',
		},
	} as const,
}

async function setup(
	options: {
		app?: Partial<PlatformOauthAppSaveInput>
		refreshToken?: string | null
		status?: number | Error
	} = {},
) {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const auditDb = createAuditTestDb()
	const env = {
		APP_DB: db,
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	}
	const audit = createTestOrgAuditWriter({ db: auditDb, appDb: db })
	const app = { ...bodyAuth, visibility: 'published' as const, ...options.app }
	await upsertPlatformOauthApp({ db, env, app })
	const connect = async (name: string) => {
		await upsertPlatformIntegration({
			env,
			userId,
			platformAppSlug: app.slug,
			name,
			scopes: [],
			audit: null,
		})
		await persistIntegrationTokens({
			env,
			userId,
			name,
			accessToken: 'fixture-access-' + name,
			refreshToken:
				options.refreshToken === undefined
					? 'fixture-refresh-' + name
					: options.refreshToken,
			refreshPolicy: 'required',
			audit: null,
		})
	}
	await connect('newsletter')
	const connections = () =>
		sqlite.prepare('SELECT name FROM user_integrations ORDER BY name').all()
	const calls: Array<{
		url: string
		init: RequestInit
		remaining: ReturnType<typeof connections>
	}> = []
	vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
		calls.push({ url, init, remaining: connections() })
		if (options.status instanceof Error) throw options.status
		return new Response(null, { status: options.status ?? 200 })
	})
	const details = async () => {
		const row = await auditDb
			.prepare('SELECT details_json FROM org_audit_events WHERE action = ?')
			.bind('credential.deleted')
			.first<{ details_json: string }>()
		return JSON.parse(row!.details_json) as Record<string, unknown>
	}
	return {
		sqlite,
		connect,
		calls,
		connections,
		details,
		args: { env, userId, name: 'newsletter', audit },
	}
}

test('a configured disconnect revokes just the removed grant after local deletion and keeps the shared app', async () => {
	const { sqlite, connect, calls, details, args } = await setup()
	await connect('second')
	expect(await deleteIntegration(args)).toBe(true)
	expect(await deleteIntegration(args)).toBe(false)
	expect(calls).toHaveLength(1)
	const { url, init, remaining } = calls[0]!
	expect(remaining).toEqual([{ name: 'second' }])
	expect(sqlite.prepare('SELECT slug FROM platform_oauth_apps').all()).toEqual([
		{ slug: bodyAuth.slug },
	])
	expect(url).toBe('https://api.example.com/v4/oauth/revoke')
	expect(init).toMatchObject({ method: 'POST', redirect: 'manual' })
	const headers = new Headers(init.headers)
	expect(headers.has('Authorization')).toBe(false)
	expect(headers.get('Content-Type')).toBe('application/x-www-form-urlencoded')
	expect(Object.fromEntries(new URLSearchParams(String(init.body)))).toEqual({
		client_id: bodyAuth.clientId,
		client_secret: bodyAuth.clientSecret,
		token: 'fixture-refresh-newsletter',
		token_type_hint: 'refresh_token',
	})
	const row = await details()
	expect(row).toMatchObject({
		upstreamRevocation: 'token_invalidated',
		upstreamStatus: 200,
	})
	expect(JSON.stringify(row)).not.toContain('fixture-')
})

test('a stale disconnect leaves the replacement connection and its grants intact', async () => {
	const { sqlite, calls, args, connections } = await setup()
	const existing = await getJoinedIntegration(args)
	sqlite
		.prepare("UPDATE user_integrations SET id = 'replacement' WHERE name = ?")
		.run(args.name)
	sqlite
		.prepare(`INSERT INTO credential_org_grants (credential_id, user_id, org_id, created_at)
		VALUES ('replacement', ?, 'other-org', ?)`)
		.run(userId, new Date().toISOString())
	const grants = () =>
		sqlite.prepare('SELECT credential_id FROM credential_org_grants').all()
	expect(
		await disconnectIntegrationConnection({
			env: args.env,
			existing: existing!,
		}),
	).toEqual({ deleted: false })
	expect(connections()).toEqual([{ name: args.name }])
	expect(grants()).toEqual([{ credential_id: 'replacement' }])
	expect(calls).toHaveLength(0)
	expect(await deleteIntegration(args)).toBe(true)
	expect(grants()).toEqual([])
	expect(calls).toHaveLength(1)
})

test('a completed reconnect under the same app and credential id supersedes a pending disconnect', async () => {
	const { sqlite, args, calls } = await setup()
	const existing = await getJoinedIntegration(args)
	await persistIntegrationTokens({
		...args,
		accessToken: 'new-access',
		refreshToken: 'new-refresh',
		refreshPolicy: 'required',
		audit: null,
	})
	sqlite
		.prepare(`INSERT INTO credential_org_grants (credential_id, user_id, org_id, created_at)
		VALUES (?, ?, 'other-org', ?)`)
		.run(existing!.connection.credentialId, userId, new Date().toISOString())
	await expect(
		disconnectIntegrationConnection({ env: args.env, existing: existing! }),
	).resolves.toEqual({ deleted: false })
	expect(calls).toHaveLength(0)
	expect(
		sqlite.prepare('SELECT credential_id FROM credential_org_grants').all(),
	).toEqual([{ credential_id: existing!.connection.credentialId }])
	expect(await deleteIntegration(args)).toBe(true)
	expect(new URLSearchParams(String(calls[0]!.init.body)).get('token')).toBe(
		'new-refresh',
	)
})

test('disconnect waits for a rotating refresh and revokes the successor token', async () => {
	const { sqlite, calls, args, connections, details } = await setup()
	sqlite
		.prepare(`UPDATE user_integrations SET token_refresh_lease_id = 'working',
		token_refresh_lease_expires_at = ?`)
		.run(new Date(Date.now() + 60_000).toISOString())
	const batch = vi.spyOn(args.env.APP_DB, 'batch')
	const pending = deleteIntegration(args)
	await vi.waitFor(() => expect(batch).toHaveBeenCalled())
	expect(connections()).toHaveLength(1)
	expect(calls).toHaveLength(0)
	await persistIntegrationTokens({
		...args,
		accessToken: 'rotated-access',
		refreshToken: 'rotated-refresh',
		refreshPolicy: 'required',
		refreshLeaseId: 'working',
		audit: null,
	})
	sqlite.exec(
		'UPDATE user_integrations SET token_refresh_lease_id = NULL, token_refresh_lease_expires_at = NULL',
	)
	expect(await pending).toBe(true)
	expect(calls).toHaveLength(1)
	expect(new URLSearchParams(String(calls[0]!.init.body)).get('token')).toBe(
		'rotated-refresh',
	)
	expect(await details()).toMatchObject({
		upstreamRevocation: 'token_invalidated',
	})
})

test('an abandoned refresh cannot block deletion or confirm a successor was revoked', async () => {
	const { sqlite, calls, args, connections, details } = await setup()
	vi.useFakeTimers()
	sqlite
		.prepare(`UPDATE user_integrations SET token_refresh_lease_id = 'lost',
		token_refresh_lease_expires_at = ?`)
		.run(new Date(Date.now() + 60_000).toISOString())
	const pending = deleteIntegration(args)
	await vi.advanceTimersByTimeAsync(35_000)
	expect(await pending).toBe(true)
	expect(connections()).toEqual([])
	expect(calls).toHaveLength(1)
	expect(await details()).toMatchObject({
		upstreamRevocation: 'unconfirmed',
		upstreamStatus: 200,
	})
})

test('a replaced platform client never supplies a secret to the old client', async () => {
	const { sqlite, calls, args, connections } = await setup()
	const existing = await getJoinedIntegration(args)
	sqlite
		.prepare(
			"UPDATE platform_oauth_apps SET client_id = 'new-client' WHERE slug = ?",
		)
		.run(bodyAuth.slug)
	expect(
		await disconnectIntegrationConnection({
			env: args.env,
			existing: existing!,
		}),
	).toEqual({
		deleted: true,
		upstream: { outcome: 'failed', status: null },
	})
	expect(connections()).toEqual([])
	expect(calls).toHaveLength(0)
})

test('a configured disconnect skips upstream when the creator never completed consent', async () => {
	const { sqlite, calls, args, details } = await setup()
	sqlite.exec(
		'UPDATE user_integrations SET access_token_encrypted = NULL, refresh_token_encrypted = NULL',
	)
	expect(await deleteIntegration(args)).toBe(true)
	expect(calls).toHaveLength(0)
	expect(await details()).toMatchObject({
		upstreamRevocation: 'no_token',
		upstreamStatus: null,
	})
})

test('prefer-refresh accepts an access token when the connection has no refresh token', async () => {
	const { calls, args } = await setup({ refreshToken: null })
	expect(await deleteIntegration(args)).toBe(true)
	expect(
		Object.fromEntries(new URLSearchParams(String(calls[0]!.init.body))),
	).toMatchObject({
		token: 'fixture-access-newsletter',
		token_type_hint: 'access_token',
	})
})

test('refresh-only revocation uses only the removed refresh token and Basic authentication', async () => {
	const { calls, connect, args, details } = await setup({ app: basicAuth })
	await connect('other-company')
	expect(await deleteIntegration(args)).toBe(true)
	expect(await deleteIntegration(args)).toBe(false)
	expect(calls).toHaveLength(1)
	const { url, init, remaining } = calls[0]!
	expect(remaining).toEqual([{ name: 'other-company' }])
	expect(url).toBe('https://oauth.example.com/oauth/revoke')
	expect(init).toMatchObject({ method: 'POST', redirect: 'manual' })
	const headers = new Headers(init.headers)
	expect(headers.get('Authorization')).toBe(
		'Basic ' + btoa('tenant%3Aclient:s%2B1'),
	)
	expect(headers.get('Content-Type')).toBe('application/x-www-form-urlencoded')
	expect(Object.fromEntries(new URLSearchParams(String(init.body)))).toEqual({
		token: 'fixture-refresh-newsletter',
		token_type_hint: 'refresh_token',
	})
	const row = await details()
	expect(row).toMatchObject({
		upstreamRevocation: 'token_invalidated',
		upstreamStatus: 200,
	})
	expect(JSON.stringify(row)).not.toContain('fixture-')
})

test.each([202, 204, 307, 400, 503])(
	'HTTP status %i does not confirm the upstream uninstall',
	async (status) => {
		const { args, connections, details } = await setup({
			app: basicAuth,
			status,
		})
		expect(await deleteIntegration(args)).toBe(true)
		expect(connections()).toEqual([])
		expect(await details()).toMatchObject({
			upstreamRevocation: 'failed',
			upstreamStatus: status,
		})
	},
)

test('refresh-only cannot report an uninstall with only an access token', async () => {
	const { calls, args, connections, details } = await setup({
		app: basicAuth,
		refreshToken: null,
	})
	expect(await deleteIntegration(args)).toBe(true)
	expect(connections()).toEqual([])
	expect(calls).toHaveLength(0)
	expect(await details()).toMatchObject({
		upstreamRevocation: 'failed',
		upstreamStatus: null,
	})
})

test('a built-in without revocation settings only disconnects locally', async () => {
	const { calls, args, details } = await setup({ app: { tokenOptions: null } })
	expect(await deleteIntegration(args)).toBe(true)
	expect(calls).toHaveLength(0)
	expect(await details()).not.toHaveProperty('upstreamRevocation')
})

test.each([307, 503, new Error('offline')])(
	'a revocation failure %s leaves no local grant',
	async (status) => {
		const { calls, connections, details, args } = await setup({ status })
		expect(await deleteIntegration(args)).toBe(true)
		expect(calls).toHaveLength(1)
		expect(connections()).toEqual([])
		expect(await details()).toMatchObject({
			upstreamRevocation: 'failed',
			upstreamStatus: typeof status === 'number' ? status : null,
		})
	},
)

test('a failed disconnect reports the upstream risk and cause without logging provider text', async () => {
	const { args, connections } = await setup({
		status: new DOMException('fixture-refresh-newsletter', 'TimeoutError'),
	})
	const info = vi.spyOn(console, 'info').mockImplementation(() => {})
	expect(await deleteIntegration(args)).toBe(true)
	expect(connections()).toEqual([])
	const log = info.mock.calls.flat().join('\n')
	expect(log).toContain('platform-disconnect')
	expect(log).toContain('revocation request')
	expect(log).toContain('TimeoutError')
	expect(log).toContain('provider grant may still be active')
	expect(log).not.toContain('fixture-')
})

test('a new revocation path cannot receive a stale disconnect', async () => {
	const { sqlite, calls, args, connections } = await setup()
	const existing = await getJoinedIntegration(args)
	sqlite
		.prepare(
			'UPDATE platform_oauth_apps SET token_options_json = ? WHERE slug = ?',
		)
		.run(JSON.stringify(basicAuth.tokenOptions), bodyAuth.slug)
	await expect(
		disconnectIntegrationConnection({ env: args.env, existing: existing! }),
	).resolves.toMatchObject({ deleted: true, upstream: { outcome: 'failed' } })
	expect(connections()).toEqual([])
	expect(calls).toHaveLength(0)
})

test('a missing encryption key does not block local disconnect or transmit credentials', async () => {
	const { calls, connections, details, args } = await setup()
	expect(
		await deleteIntegration({ ...args, env: { APP_DB: args.env.APP_DB } }),
	).toBe(true)
	expect(connections()).toEqual([])
	expect(calls).toHaveLength(0)
	expect(await details()).toMatchObject({
		upstreamRevocation: 'failed',
		upstreamStatus: null,
	})
})

test('an invalid stored token origin cannot block a local disconnect', async () => {
	const { sqlite, calls, connections, details, args } = await setup()
	sqlite
		.prepare('UPDATE platform_oauth_apps SET token_url = ? WHERE slug = ?')
		.run('invalid', bodyAuth.slug)
	expect(await deleteIntegration(args)).toBe(true)
	expect(connections()).toEqual([])
	expect(calls).toHaveLength(0)
	expect(await details()).toMatchObject({
		upstreamRevocation: 'failed',
		upstreamStatus: null,
	})
})
