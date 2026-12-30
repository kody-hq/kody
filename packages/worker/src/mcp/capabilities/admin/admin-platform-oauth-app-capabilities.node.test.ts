import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { createMcpCallerContext } from '#mcp/context.ts'

// These tests assert real `audit_events` rows written through the actual
// audit pipeline, so opt out of the shared audit-log-spy setup mock.
vi.unmock('#worker/audit-log.ts')
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import {
	getPlatformOauthAppBySlug,
	getPlatformOauthAppClientSecret,
} from '#worker/integrations/platform-apps.ts'
import { toPlatformOauthAppPublic } from '#mcp/capabilities/integrations/platform-app-shared.ts'
import { applyAllMigrations as applyRepositoryMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { adminPlatformOauthAppDeleteCapability } from './admin-platform-oauth-app-delete.ts'
import { adminPlatformOauthAppListCapability } from './admin-platform-oauth-app-list.ts'
import { adminPlatformOauthAppSaveCapability } from './admin-platform-oauth-app-save.ts'

const migrationsDirectory = new URL('../../../../migrations/', import.meta.url)
const auditMigrationsDirectory = new URL(
	'../../../../audit-migrations/',
	import.meta.url,
)

function createHarness() {
	const sqlite = new DatabaseSync(':memory:')
	applyRepositoryMigrations(sqlite, migrationsDirectory)
	const auditSqlite = new DatabaseSync(':memory:')
	applyRepositoryMigrations(auditSqlite, auditMigrationsDirectory)
	const env = {
		APP_DB: createD1FromSqlite(sqlite),
		AUDIT_DB: createD1FromSqlite(auditSqlite),
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	} as Env
	const ctx = {
		env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://example.com',
			user: {
				userId: personIdFromStored('admin-user-1'),
				email: 'admin@example.com',
				displayName: 'Admin',
				roles: ['admin'],
			},
		}),
	} as CapabilityContext
	return { sqlite, auditSqlite, env, ctx }
}

const saveInput = {
	slug: 'github',
	clientId: 'platform-github-client-id',
	clientSecret: 'platform-github-client-secret-value',
	tokenUrl: 'https://github.com/login/oauth/access_token',
	authorizeUrl: 'https://github.com/login/oauth/authorize',
	apiBaseUrl: 'https://api.github.com',
	flow: 'confidential' as const,
	allowedScopes: ['repo', 'read:user'],
	defaultScopes: ['read:user'],
	requiredHosts: ['api.github.com'],
}

test('a device-only app accepts only the selection policy and needs no client secret', async () => {
	const { ctx } = createHarness()
	const save = adminPlatformOauthAppSaveCapability.handler
	const app = {
		...saveInput,
		flow: 'device' as const,
		clientSecret: null,
		authorizeUrl: '',
		deviceAuthorizationUrl: 'https://accounts.example.com/device',
		tokenOptions: { requireScopeSelection: true },
	}
	const saved = await save(app, ctx)
	expect(saved.app).toMatchObject({
		flow: 'device',
		tokenOptions: app.tokenOptions,
	})
	for (const other of [
		{ requireExactScopes: true },
		{ jsonBody: false },
		{ refresh: { path: '/renew' } },
		{ apiRoute: { field: 'region', hosts: ['us.example.com'], path: '/api' } },
	]) {
		await expect(
			save({ ...app, tokenOptions: { ...app.tokenOptions, ...other } }, ctx),
		).rejects.toThrow(/confidential/)
	}
	expect(
		(await save({ ...app, tokenOptions: undefined }, ctx)).app.tokenOptions,
	).toEqual(app.tokenOptions)
})

test('admin preview shows the workspace and deadline, records them and clears on the next save', async () => {
	const { sqlite, auditSqlite, ctx } = createHarness()
	sqlite.exec(
		"INSERT INTO orgs (id,slug,created_at,updated_at) VALUES ('workspace-1','workshop',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
	)
	const preview = {
		orgId: 'workspace-1',
		expiresAt: new Date(Date.now() + 600_000).toISOString(),
	}
	const saved = await adminPlatformOauthAppSaveCapability.handler(
		{ ...saveInput, preview },
		ctx,
	)
	expect(saved.app.preview).toEqual(preview)
	expect(saved.app.visibility).toBe('draft')
	const listed = await adminPlatformOauthAppListCapability.handler({}, ctx)
	expect(listed.apps[0]?.preview).toEqual(preview)
	const registration = await getPlatformOauthAppBySlug({
		db: ctx.env.APP_DB,
		slug: saveInput.slug,
	})
	if (!registration) throw new Error('Missing test registration')
	expect(registration.registrationRevision).toBeTruthy()
	expect(toPlatformOauthAppPublic(registration)).not.toHaveProperty('preview')
	for (const app of [
		toPlatformOauthAppPublic(registration),
		saved.app,
		listed.apps[0],
	]) {
		expect(app).not.toHaveProperty('registrationRevision')
	}
	expect(JSON.stringify([saved, listed])).not.toContain(saveInput.clientSecret)
	expect(
		auditSqlite
			.prepare(
				"SELECT reason FROM audit_events WHERE action = 'adminPlatformOauthAppSave'",
			)
			.get(),
	).toMatchObject({
		reason: `platform_oauth_app=github preview_org=workspace-1 preview_until=${preview.expiresAt}`,
	})
	const closed = await adminPlatformOauthAppSaveCapability.handler(
		{ ...saveInput, clientSecret: undefined },
		ctx,
	)
	expect(closed.app.preview).toBeNull()
	expect(closed.app.visibility).toBe('draft')
})

test('failed renames and logo imports cannot open, extend or close a preview', async () => {
	const { sqlite, ctx, auditSqlite } = createHarness()
	sqlite.exec(
		"INSERT INTO orgs (id,slug,created_at,updated_at) VALUES ('workspace-1','workshop',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
	)
	const save = adminPlatformOauthAppSaveCapability.handler
	const preview = {
		orgId: 'workspace-1',
		expiresAt: new Date(Date.now() + 600_000).toISOString(),
	}
	const invalidLogo = 'aGVsbG8='
	await expect(
		save({ ...saveInput, preview, logoBase64: invalidLogo }, ctx),
	).rejects.toThrow(/must be SVG/)
	expect(sqlite.prepare('SELECT slug FROM platform_oauth_apps').all()).toEqual(
		[],
	)
	await save({ ...saveInput, preview }, ctx)
	const read = () => sqlite.prepare('SELECT * FROM platform_oauth_apps').all()
	const previous = read()
	for (const edit of [
		{ newSlug: 'renamed', clientSecret: null },
		{ newSlug: 'renamed', logoBase64: invalidLogo },
		{ logoBase64: invalidLogo },
		{
			logoBase64: invalidLogo,
			preview: {
				...preview,
				expiresAt: new Date(Date.now() + 3600_000).toISOString(),
			},
		},
	]) {
		await expect(save({ ...saveInput, ...edit }, ctx)).rejects.toThrow(
			/client secret|must be SVG/i,
		)
		expect(read()).toEqual(previous)
	}
	const rows = auditSqlite
		.prepare(
			"SELECT result,reason FROM audit_events WHERE action='adminPlatformOauthAppSave' AND result='success'",
		)
		.all()
	expect(rows).toEqual([
		{
			result: 'success',
			reason: `platform_oauth_app=github preview_org=workspace-1 preview_until=${preview.expiresAt}`,
		},
	])
	const changed = await save(
		{ ...saveInput, newSlug: 'renamed', clientSecret: undefined },
		ctx,
	)
	expect(changed.app).toMatchObject({
		slug: 'renamed',
		preview: null,
	})
	await expect(
		getPlatformOauthAppClientSecret({
			db: ctx.env.APP_DB,
			env: ctx.env,
			slug: 'renamed',
		}),
	).resolves.toBe(saveInput.clientSecret)
})

test('save/list/delete platform OAuth apps never expose the client secret and write audit rows', async () => {
	const { auditSqlite, ctx, env } = createHarness()

	const saved = await adminPlatformOauthAppSaveCapability.handler(
		saveInput,
		ctx,
	)
	expect(saved.app).toMatchObject({
		slug: 'github',
		clientId: 'platform-github-client-id',
		enabled: true,
		visibility: 'draft',
	})
	expect(JSON.stringify(saved)).not.toContain(
		'platform-github-client-secret-value',
	)

	const published = await adminPlatformOauthAppSaveCapability.handler(
		{
			slug: 'github',
			clientId: saveInput.clientId,
			tokenUrl: saveInput.tokenUrl,
			authorizeUrl: saveInput.authorizeUrl,
			flow: 'confidential',
			visibility: 'published',
		},
		ctx,
	)
	expect(published.app).toMatchObject({
		enabled: true,
		visibility: 'published',
	})

	const disabled = await adminPlatformOauthAppSaveCapability.handler(
		{
			slug: 'github',
			clientId: saveInput.clientId,
			tokenUrl: saveInput.tokenUrl,
			authorizeUrl: saveInput.authorizeUrl,
			flow: 'confidential',
			enabled: false,
		},
		ctx,
	)
	expect(disabled.app.enabled).toBe(false)
	// Disable is independent of visibility.
	expect(disabled.app.visibility).toBe('published')
	await expect(
		getPlatformOauthAppClientSecret({
			db: env.APP_DB,
			env,
			slug: 'github',
		}),
	).resolves.toBe('platform-github-client-secret-value')

	const listed = await adminPlatformOauthAppListCapability.handler({}, ctx)
	expect(listed.apps).toHaveLength(1)
	expect(listed.apps[0]).toMatchObject({
		slug: 'github',
		hasClientSecret: true,
	})
	expect(JSON.stringify(listed)).not.toContain(
		'platform-github-client-secret-value',
	)

	const deleted = await adminPlatformOauthAppDeleteCapability.handler(
		{ slug: 'github' },
		ctx,
	)
	expect(deleted).toEqual({ deleted: true })

	const auditActions = auditSqlite
		.prepare('SELECT action, result FROM audit_events ORDER BY id ASC')
		.all() as Array<{ action: string; result: string }>
	expect(auditActions).toEqual([
		{ action: 'adminPlatformOauthAppSave', result: 'success' },
		{ action: 'adminPlatformOauthAppSave', result: 'success' },
		{ action: 'adminPlatformOauthAppSave', result: 'success' },
		{ action: 'adminPlatformOauthAppList', result: 'success' },
		{ action: 'adminPlatformOauthAppDelete', result: 'success' },
	])
})

test('delete refuses while connections exist and records the failure in the audit log', async () => {
	const { sqlite, auditSqlite, ctx } = createHarness()
	await adminPlatformOauthAppSaveCapability.handler(saveInput, ctx)
	sqlite
		.prepare(
			`INSERT INTO user_integrations (
				user_id, name, app_slug, platform_app_slug
			) VALUES (?, ?, NULL, ?)`,
		)
		.run('user-1', 'github', 'github')

	await expect(
		adminPlatformOauthAppDeleteCapability.handler({ slug: 'github' }, ctx),
	).rejects.toThrow('still has 1 user connection')

	const listed = await adminPlatformOauthAppListCapability.handler({}, ctx)
	expect(listed.apps[0]?.connectionCount).toBe(1)

	const failures = auditSqlite
		.prepare(
			`SELECT action FROM audit_events WHERE result = 'failure' ORDER BY id ASC`,
		)
		.all() as Array<{ action: string }>
	expect(failures).toEqual([{ action: 'adminPlatformOauthAppDelete' }])
})

test('enabling a confidential app without a client secret is an McpCallerError with audit failure', async () => {
	const { ctx, auditSqlite } = createHarness()
	await expect(
		adminPlatformOauthAppSaveCapability.handler(
			{
				slug: 'github',
				clientId: saveInput.clientId,
				clientSecret: null,
				tokenUrl: saveInput.tokenUrl,
				authorizeUrl: saveInput.authorizeUrl,
				flow: 'confidential',
			},
			ctx,
		),
	).rejects.toBeInstanceOf(McpCallerError)

	const failures = auditSqlite
		.prepare(
			`SELECT action, result FROM audit_events WHERE result = 'failure' ORDER BY id ASC`,
		)
		.all() as Array<{ action: string; result: string }>
	expect(failures).toEqual([
		{ action: 'adminPlatformOauthAppSave', result: 'failure' },
	])
})

test('admin-only token options survive partial updates and a rename and clear explicitly', async () => {
	const { ctx } = createHarness()
	const tokenOptions = {
		requireScopeSelection: true,
		requireExactScopes: true,
		jsonBody: true,
		refresh: { path: '/oauth/refresh', omitGrantType: true },
		revocation: {
			path: '/oauth/revoke',
			clientAuth: 'basic',
			token: 'refresh-only',
		},
	} as const
	const save = adminPlatformOauthAppSaveCapability.handler
	const saved = await save({ ...saveInput, usePkce: true, tokenOptions }, ctx)
	expect(saved.app.tokenOptions).toEqual(tokenOptions)
	const retained = await save(
		{ ...saveInput, clientSecret: undefined, newSlug: 'renamed' },
		ctx,
	)
	expect(retained.app.tokenOptions).toEqual(tokenOptions)
	const list = await adminPlatformOauthAppListCapability.handler({}, ctx)
	expect(list.apps[0]?.tokenOptions).toEqual(tokenOptions)
	const cleared = await save(
		{
			...saveInput,
			slug: 'renamed',
			clientSecret: undefined,
			tokenOptions: null,
		},
		ctx,
	)
	expect(cleared.app.tokenOptions).toBeNull()
})

test('operators can register account routing only on a dedicated confidential client with bounded hosts', async () => {
	const { ctx, env } = createHarness()
	const apiRoute = {
		field: 'host',
		hosts: ['east.example.com', 'west.example.com'],
		path: '/api/v2',
		refreshOnApiHost: true,
	}
	const app = {
		slug: 'regional-planner',
		clientId: 'planner-id',
		clientSecret: 'test-shared-secret',
		tokenUrl: 'https://login.example.com/token',
		authorizeUrl: 'https://login.example.com/authorize',
		flow: 'confidential' as const,
		usePkce: true,
		tokenOptions: { apiRoute },
	}
	const save = adminPlatformOauthAppSaveCapability.handler
	for (const invalid of [
		{ flow: 'pkce' as const },
		{ usePkce: false },
		{ requiredHosts: ['east.example.com'] },
		{ apiBaseUrl: 'https://api.example.com' },
		{ deviceAuthorizationUrl: 'https://login.example.com/device' },
		{ tokenUrl: 'https://login.example.net/token' },
		{ tokenOptions: { apiRoute: { ...apiRoute, hosts: ['*.example.com'] } } },
		{
			tokenOptions: {
				apiRoute: { ...apiRoute, path: '//outside.example.com' },
			},
		},
	])
		await expect(save({ ...app, ...invalid }, ctx)).rejects.toBeInstanceOf(
			McpCallerError,
		)
	const saved = await save(app, ctx)
	expect(saved.app.tokenOptions).toEqual({ apiRoute })
	const edited = await save(
		{
			...app,
			clientSecret: undefined,
			tokenOptions: undefined,
			label: 'Planner',
		},
		ctx,
	)
	expect(edited.app.tokenOptions).toEqual({ apiRoute })
	const registered = await getPlatformOauthAppBySlug({
		db: env.APP_DB,
		slug: app.slug,
	})
	expect(toPlatformOauthAppPublic(registered!)).not.toHaveProperty(
		'tokenOptions',
	)
	expect(JSON.stringify([saved, edited])).not.toContain(app.clientSecret)
})

test.each([
	'https://other.example/revoke',
	'//other.example',
	'/../revoke',
	'/a/./revoke',
	'/%2fother',
	'/a?key=value',
	'/test#frag',
	'/a\\b',
	'relative',
	'/a b',
	'/a\nb',
])('platform token options reject unsafe paths (%s)', async (path) => {
	const { ctx } = createHarness()
	await expect(
		adminPlatformOauthAppSaveCapability.handler(
			{ ...saveInput, tokenOptions: { refresh: { path } } },
			ctx,
		),
	).rejects.toThrow(/absolute path on the selected origin/i)
	await expect(
		adminPlatformOauthAppSaveCapability.handler(
			{
				...saveInput,
				tokenOptions: {
					revocation: { path, clientAuth: 'body', token: 'prefer-refresh' },
				},
			},
			ctx,
		),
	).rejects.toThrow(/absolute path on the selected origin/i)
})

test('token options reject nonconfidential clients and conflicting body encodings', async () => {
	const { ctx } = createHarness()
	const tokenOptions = { jsonBody: true }
	await expect(
		adminPlatformOauthAppSaveCapability.handler(
			{ ...saveInput, flow: 'pkce', clientSecret: undefined, tokenOptions },
			ctx,
		),
	).rejects.toThrow(/confidential/i)
	await expect(
		adminPlatformOauthAppSaveCapability.handler(
			{ ...saveInput, tokenExchangeStyle: 'basic-form', tokenOptions },
			ctx,
		),
	).rejects.toThrow(/exchange style/i)
})

test('adminPlatformOauthAppSave persists, lists, and clears authFailureDetection', async () => {
	const { ctx } = createHarness()
	const rule = {
		json: {
			equals: { ok: false },
			field: 'error',
			values: ['invalid_auth', 'token_expired'],
		},
		htmlResponseHosts: ['files.example.com'],
	}
	const saved = await adminPlatformOauthAppSaveCapability.handler(
		{ ...saveInput, authFailureDetection: rule },
		ctx,
	)
	expect(saved.app.authFailureDetection).toEqual(rule)

	const listed = await adminPlatformOauthAppListCapability.handler({}, ctx)
	expect(listed.apps[0]?.authFailureDetection).toEqual(rule)

	// Omitting authFailureDetection preserves the existing rule on update.
	const preserved = await adminPlatformOauthAppSaveCapability.handler(
		{ ...saveInput },
		ctx,
	)
	expect(preserved.app.authFailureDetection).toEqual(rule)

	// Passing null clears the rule.
	const cleared = await adminPlatformOauthAppSaveCapability.handler(
		{ ...saveInput, authFailureDetection: null },
		ctx,
	)
	expect(cleared.app.authFailureDetection).toBeNull()
})
