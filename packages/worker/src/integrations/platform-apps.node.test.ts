import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations as applyRepositoryMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	countConnectionsForPlatformApp,
	deletePlatformOauthApp,
	getConnectablePlatformOauthApp,
	getPlatformOauthAppBySlug,
	getPlatformOauthAppClientSecret,
	listDiscoverablePlatformOauthApps,
	listPlatformOauthApps,
	PlatformOauthAppValidationError,
	renamePlatformOauthApp,
	upsertPlatformOauthApp,
} from './platform-apps.ts'

const migrationsDirectory = new URL('../../migrations/', import.meta.url)
const githubSecret = 'platform-github-client-secret-value'

function createHarness() {
	const sqlite = new DatabaseSync(':memory:')
	applyRepositoryMigrations(sqlite, migrationsDirectory)
	const db = createD1FromSqlite(sqlite)
	const env = {
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	} as Pick<Env, 'SECRET_STORE_KEY'>
	const upsert = (app: Parameters<typeof upsertPlatformOauthApp>[0]['app']) =>
		upsertPlatformOauthApp({ db, env, app })
	const readSecret = (slug = 'github') =>
		getPlatformOauthAppClientSecret({ db, env, slug })
	const insertConnection = sqlite.prepare(
		`INSERT INTO user_integrations (
			user_id, name, app_slug, platform_app_slug
		) VALUES (?, ?, NULL, ?)`,
	)
	const connect = (userId: string, slug: string) =>
		insertConnection.run(userId, slug, slug)
	return { sqlite, db, env, upsert, readSecret, connect }
}

const coreGithubApp = {
	slug: 'github',
	clientId: 'platform-github-client-id',
	tokenUrl: 'https://github.com/login/oauth/access_token',
	authorizeUrl: 'https://github.com/login/oauth/authorize',
	flow: 'confidential' as const,
}

const baseGithubApp = {
	...coreGithubApp,
	clientSecret: githubSecret,
	apiBaseUrl: 'https://api.github.com',
	allowedScopes: ['repo', 'read:user', 'gist'],
	defaultScopes: ['read:user'],
	requiredHosts: ['api.github.com', 'github.com'],
}

test('requiring a selection needs a menu and cannot change policy for connected accounts', async () => {
	const { upsert, connect } = createHarness()
	const tokenOptions = { requireScopeSelection: true }
	await expect(
		upsert({ ...coreGithubApp, enabled: false, tokenOptions }),
	).rejects.toThrow(/permission/)
	await expect(
		upsert({ ...baseGithubApp, allowedScopes: ['read write'], tokenOptions }),
	).rejects.toThrow(/individual/)
	await expect(
		upsert({
			...baseGithubApp,
			flow: 'pkce',
			clientSecret: null,
			tokenOptions,
		}),
	).rejects.toThrow(/confidential/)
	const app = await upsert({ ...baseGithubApp, tokenOptions })
	connect('owner', app.slug)
	await expect(
		upsert({ ...coreGithubApp, tokenOptions: null }),
	).rejects.toThrow(/fresh consent/)
	expect(
		(await upsert({ ...coreGithubApp, label: 'Mail' })).tokenOptions,
	).toEqual(tokenOptions)

	const legacy = await upsert({ ...baseGithubApp, slug: 'legacy' })
	connect('owner', legacy.slug)
	await expect(
		upsert({ ...coreGithubApp, slug: legacy.slug, tokenOptions }),
	).rejects.toThrow(/fresh consent/)
})

test('exact scopes require PKCE and a dedicated registration with explicit permissions', async () => {
	const { upsert, connect } = createHarness()
	const exact = {
		...baseGithubApp,
		usePkce: true,
		tokenOptions: { requireExactScopes: true },
	}
	for (const app of [
		{ ...exact, usePkce: false },
		{ ...exact, flow: 'device' as const },
		{ ...exact, defaultScopes: [], allowedScopes: [] },
		{ ...exact, allowedScopes: ['read,write'] },
		{ ...exact, allowedScopes: ['read write'] },
	])
		await expect(upsert(app)).rejects.toBeInstanceOf(
			PlatformOauthAppValidationError,
		)
	expect(await upsert(exact)).toMatchObject({
		tokenOptions: exact.tokenOptions,
	})
	connect('already-connected', exact.slug)
	for (const edit of [
		{ clientId: 'second-client' },
		{ tokenUrl: 'https://github.com/token2' },
		{ authorizeUrl: 'https://github.com/connect2' },
	])
		await expect(upsert({ ...exact, ...edit })).rejects.toThrow(/fresh consent/)
	expect(await upsert({ ...coreGithubApp, label: 'Renamed' })).toMatchObject({
		tokenOptions: exact.tokenOptions,
	})
	const legacy = { ...baseGithubApp, slug: 'legacy' }
	await upsert(legacy)
	connect('existing', legacy.slug)
	await expect(upsert({ ...exact, slug: legacy.slug })).rejects.toThrow(
		/fresh consent/,
	)
	await expect(
		upsert({ ...coreGithubApp, tokenOptions: null }),
	).rejects.toThrow(/fresh consent/)
	await expect(
		upsert({ ...coreGithubApp, tokenOptions: { requireScopeSelection: true } }),
	).rejects.toThrow(/fresh consent/)
})

test('unsupported token options stop new sign-ins and secret lookup while leaving the app available for repair', async () => {
	const { db, sqlite, upsert, readSecret } = createHarness()
	const { slug } = await upsert({ ...baseGithubApp, visibility: 'published' })
	sqlite.exec(
		`UPDATE platform_oauth_apps SET token_options_json='{"futureOption":true}'`,
	)
	expect(await getConnectablePlatformOauthApp({ db, slug })).toBeNull()
	expect(await readSecret()).toBeNull()
	expect(
		await getPlatformOauthAppBySlug({ db, slug, includeDisabled: true }),
	).toMatchObject({ slug })
	await upsert({ ...baseGithubApp, tokenOptions: null })
	expect(await readSecret()).toBe(githubSecret)
})

test('renewal rechecks current permissions at secret lookup while revocation remains possible', async () => {
	const { db, env, upsert } = createHarness()
	const app = await upsert({
		...baseGithubApp,
		usePkce: true,
		tokenOptions: { requireExactScopes: true },
	})
	const lookup = { db, env, slug: app.slug, expectedApp: app }
	const renewal = () =>
		getPlatformOauthAppClientSecret({ ...lookup, renewalScopes: ['gist'] })
	expect(await renewal()).toBe(githubSecret)
	await upsert({ ...coreGithubApp, allowedScopes: ['read:user'] })
	expect(await renewal()).toBeNull()
	await upsert({ ...baseGithubApp, enabled: false })
	expect(await renewal()).toBeNull()
	expect(await getPlatformOauthAppClientSecret(lookup)).toBe(githubSecret)
})

test('changing the exact grant requirement checks the original registration through rename and upload', async () => {
	const { db, env, upsert, connect } = createHarness()
	await upsert(baseGithubApp)
	const slug = baseGithubApp.slug
	const newSlug = 'dedicated'
	const edit = {
		...baseGithubApp,
		slug: newSlug,
		usePkce: true,
		tokenOptions: { requireExactScopes: true },
	}
	const rename = () =>
		renamePlatformOauthApp({
			db,
			env,
			slug,
			newSlug,
			edit,
			prepareLogo: async () => {
				connect('during-upload', slug)
				return { logoKey: null, logoContentType: null }
			},
		})
	await expect(rename()).rejects.toThrow(/changed while saving/)
	await expect(rename()).rejects.toThrow(/fresh consent/)
	const apps = await listPlatformOauthApps({ db, includeDisabled: true })
	expect(apps.map((app) => app.slug)).toEqual([slug])
	expect(apps[0]?.tokenOptions).toBeNull()
})

test('a private preview accepts explicit sign-in in one org and never changes discovery', async () => {
	const { sqlite, db, upsert, env } = createHarness()
	sqlite.exec(
		`INSERT INTO orgs (id, slug, created_at, updated_at) VALUES ('org-a', 'alpha', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP), ('org-b', 'beta', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
	)
	const preview = {
		orgId: 'org-a',
		expiresAt: new Date(Date.now() + 600_000).toISOString(),
	}
	const app = await upsert({ ...baseGithubApp, preview })
	const resolve = (connectOrgId?: string) =>
		getConnectablePlatformOauthApp({ db, slug: app.slug, connectOrgId })
	const secret = (connectOrgId: string) =>
		getPlatformOauthAppClientSecret({
			db,
			env,
			slug: app.slug,
			expectedApp: app,
			connectOrgId,
		})
	expect(app.preview).toEqual(preview)
	expect(await listDiscoverablePlatformOauthApps({ db })).toEqual([])
	expect(await resolve()).toBeNull()
	expect(await resolve('org-b')).toBeNull()
	expect(await resolve('alpha')).toBeNull()
	expect(await resolve('org-a')).toMatchObject({
		slug: app.slug,
		visibility: 'draft',
	})
	expect(await secret('org-b')).toBeNull()
	expect(await secret('org-a')).toBe(githubSecret)
	sqlite
		.prepare('UPDATE platform_oauth_apps SET preview_until = ? WHERE slug = ?')
		.run(new Date(Date.now() - 1_000).toISOString(), app.slug)
	expect(await resolve('org-a')).toBeNull()
	expect(await secret('org-a')).toBeNull()
	// Expiry only limits enrollment. Existing connections can still refresh.
	expect(
		await getPlatformOauthAppClientSecret({ db, env, slug: app.slug }),
	).toBe(githubSecret)
	await upsert({ ...coreGithubApp, preview })
	await upsert({ ...coreGithubApp, label: 'Changed' })
	expect(await resolve('org-a')).toBeNull()
	await upsert({ ...coreGithubApp, preview })
	await upsert({ ...coreGithubApp, enabled: false })
	expect(await resolve('org-a')).toBeNull()
	await upsert({ ...coreGithubApp, enabled: true, visibility: 'published' })
	expect(await resolve('org-b')).toMatchObject({ slug: app.slug })
	await upsert({ ...coreGithubApp, visibility: 'draft' })
	expect(await resolve('org-a')).toBeNull()
})

test('invalid previews fail before changing the registration', async () => {
	const { sqlite, db, upsert } = createHarness()
	sqlite.exec(
		`INSERT INTO orgs (id, slug, created_at, updated_at) VALUES ('org-a', 'alpha', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
	)
	sqlite.exec(
		"INSERT INTO orgs (id,slug,created_at,updated_at,suspended_at) VALUES ('inactive','inactive',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
	)
	const preview = {
		orgId: 'org-a',
		expiresAt: new Date(Date.now() + 600_000).toISOString(),
	}
	for (const input of [
		{ ...baseGithubApp, preview: { ...preview, orgId: 'org-missing' } },
		{ ...baseGithubApp, preview: { ...preview, orgId: 'inactive' } },
		{ ...baseGithubApp, preview: { ...preview, expiresAt: 'invalid' } },
		{
			...baseGithubApp,
			preview: { ...preview, expiresAt: new Date(0).toISOString() },
		},
		{
			...baseGithubApp,
			preview: {
				...preview,
				expiresAt: new Date(Date.now() + 25 * 3_600_000).toISOString(),
			},
		},
		{ ...baseGithubApp, preview, enabled: false },
		{ ...baseGithubApp, preview, visibility: 'published' as const },
		{ ...baseGithubApp, preview, flow: 'pkce' as const, clientSecret: null },
	])
		await expect(upsert(input)).rejects.toThrow(PlatformOauthAppValidationError)
	expect(await listPlatformOauthApps({ db, includeDisabled: true })).toEqual([])
})

test('a partial save cannot overwrite a concurrent policy change in the same millisecond', async () => {
	const { sqlite, upsert, db } = createHarness()
	await upsert(baseGithubApp)
	// The SQLite adapter reads the snapshot synchronously. Change the policy
	// before the save resumes, deliberately keeping updated_at unchanged.
	const stale = upsert({ ...coreGithubApp, label: 'Stale' })
	const tokenOptions = {
		revocation: { path: '/revoke', clientAuth: 'basic', token: 'refresh-only' },
	}
	sqlite
		.prepare(
			'UPDATE platform_oauth_apps SET token_options_json = ? WHERE slug = ?',
		)
		.run(JSON.stringify(tokenOptions), coreGithubApp.slug)
	await expect(stale).rejects.toThrow('changed while saving')
	await expect(
		getPlatformOauthAppBySlug({ db, slug: coreGithubApp.slug }),
	).resolves.toMatchObject({ tokenOptions, label: null })
	await expect(
		upsert({ ...coreGithubApp, label: 'Retry' }),
	).resolves.toMatchObject({ tokenOptions, label: 'Retry' })
})

test.each([
	['client_secret_encrypted', 'replacement-ciphertext'],
	['token_url', 'https://example.com/changed'],
	['default_scopes_json', '[]'],
	['description', 'New description'],
	['enabled', 0],
] as const)(
	'a concurrent edit to %s survives a save with the same timestamp',
	async (column, value) => {
		const { sqlite, upsert } = createHarness()
		await upsert(baseGithubApp)
		const stale = upsert({ ...coreGithubApp, label: 'Stale' })
		sqlite
			.prepare(`UPDATE platform_oauth_apps SET ${column} = ? WHERE slug = ?`)
			.run(value, coreGithubApp.slug)
		await expect(stale).rejects.toThrow('changed while saving')
		expect(
			sqlite.prepare('SELECT * FROM platform_oauth_apps').get(),
		).toMatchObject({
			[column]: value,
			label: null,
		})
	},
)

test('a stale registration save cannot recreate a deleted app or overwrite a concurrent create', async () => {
	const { sqlite, upsert } = createHarness()
	await upsert(baseGithubApp)
	const stale = upsert(coreGithubApp)
	sqlite
		.prepare('DELETE FROM platform_oauth_apps WHERE slug = ?')
		.run(coreGithubApp.slug)
	await expect(stale).rejects.toThrow('changed while saving')
	const create = upsert(baseGithubApp)
	sqlite
		.prepare(`INSERT INTO platform_oauth_apps
		(slug, provider, client_id, token_url, authorize_url, flow, enabled)
		VALUES (?, 'github', 'current', ?, ?, 'confidential', 0)`)
		.run(coreGithubApp.slug, coreGithubApp.tokenUrl, coreGithubApp.authorizeUrl)
	await expect(create).rejects.toThrow('changed while saving')
	expect(
		sqlite.prepare('SELECT client_id FROM platform_oauth_apps').all(),
	).toEqual([{ client_id: 'current' }])
})

test('a partial save leaves unrecognized stored token options intact until explicitly replaced', async () => {
	const { sqlite, upsert } = createHarness()
	await upsert(baseGithubApp)
	const raw = JSON.stringify({ futureOption: true })
	sqlite
		.prepare('UPDATE platform_oauth_apps SET token_options_json = ?')
		.run(raw)
	await expect(upsert(coreGithubApp)).rejects.toThrow('Cannot preserve invalid')
	expect(
		sqlite.prepare('SELECT token_options_json FROM platform_oauth_apps').get(),
	).toEqual({ token_options_json: raw })
	await expect(
		upsert({ ...coreGithubApp, tokenOptions: null }),
	).resolves.toMatchObject({ tokenOptions: null })
})

test('resubmitting the same secret preserves ciphertext only under the original slug', async () => {
	const { sqlite, db, env, upsert, readSecret } = createHarness()
	const ciphertext = () =>
		sqlite
			.prepare('SELECT client_secret_encrypted FROM platform_oauth_apps')
			.get()?.client_secret_encrypted
	const original = await upsert(baseGithubApp)
	const stored = ciphertext()
	expect(stored).toBeTruthy()
	const edited = await upsert({ ...baseGithubApp, label: 'Renamed label' })
	expect(edited.registrationRevision).not.toBe(original.registrationRevision)
	expect(ciphertext()).toBe(stored)
	const renamed = await renamePlatformOauthApp({
		db,
		env,
		slug: original.slug,
		newSlug: 'other-app',
		edit: baseGithubApp,
	})
	expect(ciphertext()).not.toBe(stored)
	expect(await readSecret(renamed.slug)).toBe(githubSecret)
})

test('upsert lifecycle encrypts secrets, omits retain fields, null clears, and partial disable preserves data', async () => {
	const { sqlite, db, upsert, readSecret } = createHarness()
	await upsert({ ...baseGithubApp, description: 'Send-only Gmail, no inbox.' })
	const row = sqlite
		.prepare(
			'SELECT client_secret_encrypted FROM platform_oauth_apps WHERE slug = ?',
		)
		.get('github') as { client_secret_encrypted: string }
	expect(row.client_secret_encrypted).toBeTruthy()
	expect(row.client_secret_encrypted).not.toContain(githubSecret)
	expect(await readSecret()).toBe(githubSecret)

	const app = await getPlatformOauthAppBySlug({ db, slug: 'github' })
	expect(app).toMatchObject({
		slug: 'github',
		provider: 'github',
		hasClientSecret: true,
		enabled: true,
		description: 'Send-only Gmail, no inbox.',
	})
	expect(JSON.stringify(app)).not.toContain(githubSecret)
	expect(Object.keys(app ?? {})).not.toContain('client_secret_encrypted')

	const retained = await upsert(baseGithubApp)
	expect(retained.description).toBe('Send-only Gmail, no inbox.')
	expect(await readSecret()).toBe(githubSecret)
	await upsert({
		...baseGithubApp,
		clientSecret: undefined,
		label: 'GitHub (built-in)',
	})
	expect(await readSecret()).toBe(githubSecret)
	await upsert({ ...baseGithubApp, flow: 'pkce', clientSecret: null })
	expect(await readSecret()).toBeNull()

	await upsert({ ...baseGithubApp, description: 'Set again.' })
	const clearedDescription = await upsert({
		...baseGithubApp,
		description: null,
	})
	expect(clearedDescription.description).toBeNull()

	const disabled = await upsert({ ...coreGithubApp, enabled: false })
	expect(disabled).toMatchObject({
		enabled: false,
		allowedScopes: ['gist', 'read:user', 'repo'],
		defaultScopes: ['read:user'],
		requiredHosts: ['api.github.com', 'github.com'],
		apiBaseUrl: 'https://api.github.com',
	})
	expect(await readSecret()).toBe(githubSecret)

	const clearedFields = await upsert({
		...coreGithubApp,
		allowedScopes: [],
		defaultScopes: [],
		requiredHosts: [],
	})
	expect(clearedFields.allowedScopes).toEqual([])
	expect(clearedFields.requiredHosts).toEqual([])
})

test('confidential flow requires a client secret only while enabled', async () => {
	const { upsert } = createHarness()
	await expect(
		upsert({ ...baseGithubApp, clientSecret: null }),
	).rejects.toBeInstanceOf(PlatformOauthAppValidationError)
	const staged = await upsert({
		...baseGithubApp,
		clientSecret: null,
		enabled: false,
	})
	expect(staged.enabled).toBe(false)
	expect(staged.hasClientSecret).toBe(false)
	await expect(
		upsert({ ...coreGithubApp, enabled: true }),
	).rejects.toBeInstanceOf(PlatformOauthAppValidationError)
	const live = await upsert({
		...coreGithubApp,
		clientSecret: 'late-pasted-secret',
		enabled: true,
	})
	expect(live.enabled).toBe(true)
	expect(live.hasClientSecret).toBe(true)
})

test('allowedScopes always contains defaultScopes and disabled apps hide from the default list', async () => {
	const { db, upsert } = createHarness()
	await upsert({
		...baseGithubApp,
		allowedScopes: ['repo'],
		defaultScopes: ['read:user'],
		enabled: false,
	})
	const app = await getPlatformOauthAppBySlug({
		db,
		slug: 'github',
		includeDisabled: true,
	})
	expect(app?.allowedScopes).toEqual(['read:user', 'repo'])
	expect(await listPlatformOauthApps({ db })).toEqual([])
	expect(await getPlatformOauthAppBySlug({ db, slug: 'github' })).toBeNull()
	expect(
		await listPlatformOauthApps({ db, includeDisabled: true }),
	).toHaveLength(1)
})

test('deletePlatformOauthApp refuses while user connections reference the app', async () => {
	const { sqlite, db, upsert, connect } = createHarness()
	await upsert(baseGithubApp)
	connect('user-1', 'github')
	expect(await countConnectionsForPlatformApp({ db, slug: 'github' })).toBe(1)
	await expect(deletePlatformOauthApp({ db, slug: 'github' })).rejects.toThrow(
		'still has 1 user connection',
	)
	sqlite
		.prepare('DELETE FROM user_integrations WHERE user_id = ?')
		.run('user-1')
	expect(await deletePlatformOauthApp({ db, slug: 'github' })).toBe(true)
})

test('visibility defaults to draft, survives partial saves, and only enabled + published apps are discoverable', async () => {
	const { sqlite, db, env, upsert } = createHarness()
	const created = await upsert(baseGithubApp)
	expect(created.visibility).toBe('draft')
	expect(await listDiscoverablePlatformOauthApps({ db })).toEqual([])
	expect(
		await getConnectablePlatformOauthApp({ db, slug: 'github' }),
	).toBeNull()
	// Draft still resolves for existing-connection paths (refresh, fetch).
	expect(await getPlatformOauthAppBySlug({ db, slug: 'github' })).toMatchObject(
		{ enabled: true, visibility: 'draft' },
	)

	const published = await upsert({ ...coreGithubApp, visibility: 'published' })
	expect(published.visibility).toBe('published')
	expect(
		(await listDiscoverablePlatformOauthApps({ db })).map((app) => app.slug),
	).toEqual(['github'])
	expect(
		await getConnectablePlatformOauthApp({ db, slug: 'github' }),
	).toMatchObject({ slug: 'github', visibility: 'published' })

	const retained = await upsert({ ...coreGithubApp, label: 'GitHub' })
	expect(retained.visibility).toBe('published')

	// Disable is the hard kill: a published app stops being discoverable
	// without losing its visibility.
	const disabled = await upsert({ ...coreGithubApp, enabled: false })
	expect(disabled.visibility).toBe('published')
	expect(await listDiscoverablePlatformOauthApps({ db })).toEqual([])
	expect(
		await getConnectablePlatformOauthApp({ db, slug: 'github' }),
	).toBeNull()

	await upsert({ ...coreGithubApp, enabled: true, visibility: 'draft' })
	expect(await listDiscoverablePlatformOauthApps({ db })).toEqual([])

	await upsert({ ...coreGithubApp, visibility: 'published' })
	const renamed = await renamePlatformOauthApp({
		db,
		env,
		slug: 'github',
		newSlug: 'github-platform',
	})
	expect(renamed.visibility).toBe('published')

	expect(() =>
		sqlite
			.prepare('UPDATE platform_oauth_apps SET visibility = ? WHERE slug = ?')
			.run('public', 'github-platform'),
	).toThrow(/CHECK/i)
})

test('migration leaves pre-existing platform apps draft', async () => {
	const sqlite = new DatabaseSync(':memory:')
	const visibilityMigration = '0075-platform-oauth-app-visibility.sql'
	const migrationFiles = readdirSync(migrationsDirectory)
		.filter((file) => file.endsWith('.sql'))
		.sort()
	const applyMigrations = (files: Array<string>) => {
		for (const file of files) {
			sqlite.exec(readFileSync(new URL(file, migrationsDirectory), 'utf8'))
		}
	}
	applyMigrations(migrationFiles.filter((file) => file < visibilityMigration))
	sqlite
		.prepare(
			`INSERT INTO platform_oauth_apps (
				slug, provider, client_id, token_url, authorize_url, flow, enabled
			) VALUES (?, ?, ?, ?, ?, ?, 1)`,
		)
		.run(
			'google-platform',
			'google',
			'client',
			'https://oauth2.googleapis.com/token',
			'https://accounts.google.com/o/oauth2/v2/auth',
			'pkce',
		)
	applyMigrations(migrationFiles.filter((file) => file >= visibilityMigration))
	expect(
		sqlite
			.prepare('SELECT visibility FROM platform_oauth_apps WHERE slug = ?')
			.get('google-platform'),
	).toEqual({ visibility: 'draft' })
})

test('renamePlatformOauthApp carries the secret and moves connections atomically', async () => {
	const { sqlite, db, env, upsert, readSecret, connect } = createHarness()
	await upsert({ ...baseGithubApp, description: 'Kody-hosted GitHub app.' })
	sqlite
		.prepare(
			`UPDATE platform_oauth_apps SET logo_key = ?, logo_content_type = ?
			WHERE slug = ?`,
		)
		.run('platform-logos/github/abc123.png', 'image/png', 'github')
	connect('user-1', 'github')

	const rename = (slug: string, newSlug: string) =>
		renamePlatformOauthApp({ db, env, slug, newSlug })
	expect(await rename('github', 'github-platform')).toMatchObject({
		slug: 'github-platform',
		provider: 'github',
		description: 'Kody-hosted GitHub app.',
		hasClientSecret: true,
		logoKey: 'platform-logos/github/abc123.png',
	})
	// The write-only encrypted secret decrypts under the new slug.
	expect(await readSecret('github-platform')).toBe(githubSecret)
	// The old slug is gone; the connection moved but kept its name.
	expect(
		await getPlatformOauthAppBySlug({
			db,
			slug: 'github',
			includeDisabled: true,
		}),
	).toBeNull()
	expect(
		await countConnectionsForPlatformApp({ db, slug: 'github-platform' }),
	).toBe(1)
	expect(
		sqlite
			.prepare(
				`SELECT name, platform_app_slug FROM user_integrations WHERE user_id = ?`,
			)
			.get('user-1'),
	).toEqual({ name: 'github', platform_app_slug: 'github-platform' })

	// Guards: missing source, same slug, and collisions all reject.
	await expect(rename('missing', 'other')).rejects.toThrow('was not found')
	await expect(rename('github-platform', 'github-platform')).rejects.toThrow(
		'matches the current slug',
	)
	await upsert({ ...baseGithubApp, slug: 'occupied' })
	await expect(rename('github-platform', 'occupied')).rejects.toThrow(
		'already exists',
	)
})

function createPreviewHarness() {
	const harness = createHarness()
	harness.sqlite.exec(
		"INSERT INTO orgs (id,slug,created_at,updated_at) VALUES ('org-a','alpha',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
	)
	const preview = {
		orgId: 'org-a',
		expiresAt: new Date(Date.now() + 600_000).toISOString(),
	}
	return { ...harness, preview }
}

test.each(['rename', 'update'])(
	'a delayed %s cannot replace a newer secret or preview',
	async (operation) => {
		const { db, env, upsert, readSecret, connect, preview } =
			createPreviewHarness()
		await upsert(baseGithubApp)
		connect('user-1', 'github')
		const prepareLogo = async () => {
			await upsert({ ...coreGithubApp, clientSecret: 'new-secret', preview })
			return { logoKey: null, logoContentType: null }
		}
		const write =
			operation === 'rename'
				? renamePlatformOauthApp({
						db,
						env,
						slug: 'github',
						newSlug: 'other',
						prepareLogo,
					})
				: upsertPlatformOauthApp({ db, env, app: coreGithubApp, prepareLogo })
		await expect(write).rejects.toThrow('changed while saving')
		expect(await readSecret()).toBe('new-secret')
		expect(
			await getPlatformOauthAppBySlug({ db, slug: 'github' }),
		).toMatchObject({ preview })
		expect(await getPlatformOauthAppBySlug({ db, slug: 'other' })).toBeNull()
		expect(await countConnectionsForPlatformApp({ db, slug: 'github' })).toBe(1)
	},
)

test.each(['collision', 'move failed'])(
	'a rename rolls back on %s and preserves the original enrollment',
	async (failure) => {
		const { db, env, upsert, connect, readSecret, sqlite, preview } =
			createPreviewHarness()
		await upsert({ ...baseGithubApp, preview })
		connect('user-1', 'github')
		const original = sqlite.prepare(
			"SELECT * FROM platform_oauth_apps WHERE slug='github'",
		)
		const before = original.get()
		await expect(
			renamePlatformOauthApp({
				db,
				env,
				slug: 'github',
				newSlug: 'other',
				edit: { ...coreGithubApp, label: 'Edited' },
				async prepareLogo() {
					if (failure === 'collision') {
						await upsert({
							...baseGithubApp,
							slug: 'other',
							clientSecret: 'other-secret',
						})
					} else {
						sqlite.exec(
							"CREATE TRIGGER reject_move BEFORE UPDATE OF platform_app_slug ON user_integrations BEGIN SELECT RAISE(ABORT,'move failed'); END;",
						)
					}
					return { logoKey: null, logoContentType: null }
				},
			}),
		).rejects.toThrow(
			failure === 'collision'
				? /already exists|UNIQUE constraint/
				: /move failed/,
		)
		expect(original.get()).toEqual(before)
		expect(await readSecret()).toBe(githubSecret)
		expect(await readSecret('other')).toBe(
			failure === 'collision' ? 'other-secret' : null,
		)
		expect(await countConnectionsForPlatformApp({ db, slug: 'github' })).toBe(1)
		expect(await countConnectionsForPlatformApp({ db, slug: 'other' })).toBe(0)
	},
)

test('a workspace suspended during logo processing cannot enter a preview', async () => {
	const { db, env, sqlite, preview } = createPreviewHarness()
	await expect(
		upsertPlatformOauthApp({
			db,
			env,
			app: { ...baseGithubApp, preview },
			async prepareLogo() {
				sqlite.exec(
					"UPDATE orgs SET suspended_at = CURRENT_TIMESTAMP WHERE id='org-a'",
				)
				return { logoKey: null, logoContentType: null }
			},
		}),
	).rejects.toThrow('active workspace')
	expect(await listPlatformOauthApps({ db, includeDisabled: true })).toEqual([])
})

test('user_integrations enforces exactly one of app_slug / platform_app_slug', async () => {
	const { sqlite, upsert } = createHarness()
	await upsert(baseGithubApp)
	const insert = sqlite.prepare(
		`INSERT INTO user_integrations (
			user_id, name, app_slug, platform_app_slug
		) VALUES (?, ?, ?, ?)`,
	)
	expect(() => insert.run('user-1', 'github', 'github', 'github')).toThrow(
		/CHECK/i,
	)
	expect(() => insert.run('user-1', 'github', null, null)).toThrow(/CHECK/i)
})
