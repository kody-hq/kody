import { afterEach, vi } from 'vitest'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { sessionRequestContext } from '#worker/test-support/request-context.ts'
import type { PersistConnectOauthTokensInput } from '../integrations/connect-oauth-persist.ts'
import { upsertPlatformOauthApp } from '../integrations/platform-apps.ts'
import type * as Subscriptions from '../integrations/package-subscriptions.ts'

const emit = vi.hoisted(() => vi.fn(async () => []))
vi.mock('../integrations/package-subscriptions.ts', async (importOriginal) => ({
	...(await importOriginal<typeof Subscriptions>()),
	dispatchIntegrationAuthSucceededSubscriptionEvents: emit,
}))
export { emit }
afterEach(() => {
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
	emit.mockClear()
})

export function harness() {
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

export async function signInFixture(kind: 'browser' | 'platform' | 'device') {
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
