import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	upsertIntegration,
	upsertPlatformIntegration,
	upsertOauthAppWithoutConnection,
} from '#worker/integrations/service.ts'
import { upsertPlatformOauthApp } from '#worker/integrations/platform-apps.ts'
import { insertMcpServerSettingRow } from '#worker/mcp-client/settings-repo.ts'
import { loadConnectOauthChooser } from './connect-oauth-chooser.ts'
import { buildNeedCreateUrl } from '#worker/credentials/need-create-url.ts'
import { credentialCreateHandoffHref } from '../../client/routes/connect-credential-shared.ts'
import {
	loadPlatformIntegrationCatalog,
	onboardingFeaturedPlatformIntegrationSlugs,
} from './platform-integration-catalog.ts'
import {
	loadAccountIntegrationByName,
	loadAccountIntegrationsData,
	loadAccountOauthAppBySlug,
	loadIntegrationPackageOptions,
	readConnectOauthLookupOptions,
} from './account-integrations-data.ts'

const migrationsDirectory = new URL('../../migrations/', import.meta.url)
const secretLeakPattern =
	/"access_token"\s*:|"refresh_token"\s*:|sk_|secret_value/

type LoaderUser = Parameters<typeof loadAccountIntegrationByName>[1]
type LookupOptions = Parameters<typeof loadAccountIntegrationByName>[3]

function fakeUser(userId: string) {
	return {
		email: 'user@example.com',
		username: 'user',
		mcpUser: { userId, email: 'user@example.com', username: 'user' },
		request: deriveRequestContext({
			user: { userId: personIdFromStored(userId) },
			source: { kind: 'session' },
			orgBinding: {
				org: { id: ownerIdFromStored(userId), slug: 'user' },
				role: 'owner',
			},
		}),
	} as LoaderUser
}

function createEnv(userId: string, queries?: Array<string>) {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, migrationsDirectory)
	const env = { APP_DB: createD1FromSqlite(sqlite, { queries }) } as Env
	const user = fakeUser(userId)
	return {
		env,
		user,
		platformEnv: {
			...env,
			SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
		} as Env,
		lookup: (name: string, options?: LookupOptions) =>
			loadAccountIntegrationByName(env, user, name, options),
	}
}

const googleConfig = {
	name: 'google',
	tokenUrl: 'https://oauth2.googleapis.com/token',
	apiBaseUrl: 'https://www.googleapis.com',
	flow: 'pkce' as const,
	clientId: 'shared-google-client',
	requiredHosts: ['www.googleapis.com'],
	authorization: {
		authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
		scopes: ['openid', 'email'],
		scopeSeparator: null,
		extraAuthorizeParams: { access_type: 'offline' },
	},
}

const googleCalendarConfig = {
	...googleConfig,
	name: 'google-calendar',
	authorization: {
		...googleConfig.authorization,
		scopes: ['calendar.readonly'],
	},
}

const notionAppConfig = {
	name: 'notion',
	tokenUrl: 'https://api.notion.com/v1/oauth/token',
	flow: 'confidential' as const,
	clientId: 'notion-client-from-setup',
	authorization: { authorizeUrl: 'https://api.notion.com/v1/oauth/authorize' },
}

const githubTokenUrl = 'https://github.com/login/oauth/access_token'
const githubAuthorizeUrl = 'https://github.com/login/oauth/authorize'

test('only an explicit preview in the selected workspace prefills a hidden app', async () => {
	const orgId = 'preview-workspace'
	const { env, user, platformEnv, lookup } = createEnv(orgId)
	const db = env.APP_DB
	await db
		.prepare(
			"INSERT INTO orgs (id,slug,created_at,updated_at) VALUES (?, 'workspace', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
		)
		.bind(orgId)
		.run()
	const app = await upsertPlatformOauthApp({
		db,
		env: platformEnv,
		app: {
			slug: 'workshop-draft',
			provider: 'workshop',
			flow: 'confidential',
			tokenUrl: 'https://api.example.com/token',
			authorizeUrl: 'https://example.com/authorize',
			clientId: 'workshop-web',
			clientSecret: 'fixture-only-value',
			description: 'Check your upcoming workshops.',
			tokenOptions: { requireScopeSelection: true },
			allowedScopes: ['schedule.read', 'schedule.write'],
			defaultScopes: ['schedule.read'],
			preview: {
				orgId,
				expiresAt: new Date(Date.now() + 600_000).toISOString(),
			},
		},
	})
	const direct = { platformSlug: app.slug }
	const name = 'trial'
	expect(
		(await loadAccountIntegrationsData(env, user)).platformCatalog,
	).toEqual([])
	expect(await lookup(name)).toBeNull()
	expect(await lookup(name, { appSlug: app.slug })).toBeNull()
	expect(
		await loadAccountIntegrationByName(
			env,
			fakeUser('unrelated'),
			name,
			direct,
		),
	).toBeNull()
	const record = await lookup(name, direct)
	expect(record).toMatchObject({
		platform: true,
		clientId: app.clientId,
		name,
		platformDescription:
			'Private preview for this workspace. Check your upcoming workshops.',
		platformAllowedScopes: app.allowedScopes,
		platformRequiresScopeSelection: true,
		authorization: { scopes: ['schedule.read'] },
	})
	expect(JSON.stringify(record)).not.toMatch(
		/fixture-only-value|preview-workspace|expiresAt/,
	)
	await upsertPlatformIntegration({
		env: platformEnv,
		userId: orgId,
		platformAppSlug: app.slug,
		browserApp: app,
		name,
		scopes: ['schedule.read'],
		audit: null,
	})
	const personal = await lookup(name)
	expect(personal).toMatchObject({ platform: false, clientId: '' })
	expect(personal?.platformRequiresScopeSelection).toBeUndefined()
	expect(await lookup(name, direct)).toMatchObject({
		platform: true,
		platformRequiresScopeSelection: true,
		platformDescription: record?.platformDescription,
	})
	expect(await lookup(name, { platformSlug: 'another' })).toMatchObject({
		platform: false,
		clientId: '',
	})
	await db
		.prepare('UPDATE platform_oauth_apps SET preview_until=? WHERE slug=?')
		.bind(new Date(0).toISOString(), app.slug)
		.run()
	expect(await lookup('another', direct)).toBeNull()
	expect(await lookup(name, direct)).toMatchObject({
		platform: false,
		clientId: '',
	})
})

test('published apps connect in the current workspace and onboarding leaves the destination open', async () => {
	const { env, platformEnv, user } = createEnv(ownerIdFromStored('onboarding'))
	for (const provider of [
		'airtable',
		'google',
		'linear',
		'slack',
		'todoist',
		'other',
	]) {
		await upsertPlatformOauthApp({
			db: env.APP_DB,
			env: platformEnv,
			app: {
				slug: `${provider}-platform`,
				provider,
				clientId: `${provider}-web`,
				tokenUrl: 'https://api.example.com/token',
				authorizeUrl: 'https://example.com/authorize',
				flow: 'pkce',
				visibility: provider === 'google' ? 'draft' : 'published',
				enabled: provider !== 'slack',
			},
		})
	}
	const featured = await loadPlatformIntegrationCatalog({
		env,
		userId: null,
		order: onboardingFeaturedPlatformIntegrationSlugs,
	})
	expect(featured.map(({ provider }) => provider)).toEqual([
		'todoist',
		'linear',
		'airtable',
	])
	for (const { slug, connectHref } of featured) {
		expect(connectHref).toBe(`/connect/oauth?provider=${slug}&platform=${slug}`)
	}
	const { platformCatalog } = await loadAccountIntegrationsData(env, user)
	expect(platformCatalog).toHaveLength(4)
	for (const { slug, connectHref } of platformCatalog) {
		expect(connectHref).toBe(
			`/connect/oauth?provider=${slug}&platform=${slug}&org=user`,
		)
	}
})

test.each(['oauth', 'mcp', 'free'])(
	'a built-in skips a claimed name and checks both account types for its alias (%s)',
	async (alias) => {
		const orgId = ownerIdFromStored('catalog-conflict')
		const { env, platformEnv, lookup } = createEnv(orgId)
		for (const slug of ['mail', 'calendar']) {
			await upsertPlatformOauthApp({
				db: env.APP_DB,
				env: platformEnv,
				app: {
					slug,
					provider: slug,
					clientId: slug + '-web',
					tokenUrl: 'https://api.example.com/token',
					authorizeUrl: 'https://api.example.com/authorize',
					flow: 'pkce',
					visibility: 'published',
				},
			})
		}
		for (const name of alias === 'oauth'
			? ['calendar', 'calendar-2']
			: ['calendar']) {
			await upsertPlatformIntegration({
				env: platformEnv,
				userId: orgId,
				platformAppSlug: 'mail',
				scopes: [],
				name,
				audit: null,
			})
		}
		if (alias === 'mcp') {
			await insertMcpServerSettingRow({
				db: env.APP_DB,
				row: {
					id: 'other-server',
					user_id: orgId,
					name: 'calendar-2',
					url: 'https://tools.example.com/mcp',
					enabled: true,
					logo_key: null,
					logo_content_type: null,
					logo_source: null,
					favicon_source_host: null,
					usage_mode: 'any',
					allowedPackageIds: [],
					last_error: null,
				},
			})
		}
		const expected = alias === 'free' ? 'calendar-2' : 'calendar-3'
		const href = `/connect/oauth?provider=${expected}&platform=calendar&org=team`
		const apps = await loadPlatformIntegrationCatalog({
			env,
			userId: orgId,
			orgSlug: 'team',
		})
		expect(apps).toHaveLength(1)
		expect(apps[0]).toMatchObject({
			slug: 'calendar',
			connectHref: href,
		})
		const { options } = await loadConnectOauthChooser({
			env,
			userId: orgId,
			orgSlug: 'team',
			listScope: { kind: 'granted', ids: new Set() },
		})
		expect(
			options.find((option) => option.id === 'platform:calendar')?.href,
		).toBe(href)
		expect(options.some((option) => option.kind === 'connection')).toBe(false)
		expect(await lookup(expected, { platformSlug: 'calendar' })).toMatchObject({
			clientId: 'calendar-web',
		})
		expect(await lookup('calendar')).toMatchObject({ clientId: 'mail-web' })
	},
)

test('a package need opens the published OAuth app for its provider through the credential handoff', async () => {
	const { env, platformEnv, lookup } = createEnv(ownerIdFromStored('user-need'))
	const app = {
		slug: 'workshop-cloud',
		provider: 'workshop',
		clientId: 'workshop-web',
		tokenUrl: 'https://api.example.com/token',
		authorizeUrl: 'https://api.example.com/authorize',
		flow: 'pkce' as const,
		visibility: 'published' as const,
	}
	const db = env.APP_DB
	const need = {
		key: 'schedule',
		provider: 'workshop',
		description: 'Read the workshop schedule.',
		multiple: false,
	}
	const create = async (kind?: 'secret' | 'oauth') =>
		new URL(
			await buildNeedCreateUrl({
				db,
				baseUrl: 'https://kody.codes',
				orgSlug: 'user',
				key: need.key,
				provider: need.provider,
				need: { ...need, kind },
				packageKodyId: 'brief',
			}),
		).searchParams

	await upsertPlatformOauthApp({ db, env: platformEnv, app })
	const required = await create('oauth')
	expect(Object.fromEntries(required)).toMatchObject({
		kind: 'oauth',
		kindMode: 'required',
		name: 'schedule',
		provider: 'workshop',
		platform: 'workshop-cloud',
		forPackage: 'brief',
		need: 'schedule',
	})
	const handoff = new URL(
		credentialCreateHandoffHref({
			kind: 'oauth',
			orgSlug: 'user',
			search: required,
			credentials: [],
		})!,
		'https://kody.codes',
	)
	expect(handoff.pathname).toBe('/connect/oauth')
	expect(handoff.searchParams.get('org')).toBe('user')
	expect(
		await lookup(
			handoff.searchParams.get('provider')!,
			readConnectOauthLookupOptions(handoff.searchParams),
		),
	).toMatchObject({
		platform: true,
		clientId: 'workshop-web',
		provider: 'workshop',
	})
	expect(Object.fromEntries(await create())).toMatchObject({
		kind: 'oauth',
		platform: 'workshop-cloud',
	})
	const key = await create('secret')
	expect(key.get('kind')).toBe('secret')
	expect(key.has('platform')).toBe(false)

	const other = { ...app, slug: 'workshop-tools', clientId: 'another-app' }
	await upsertPlatformOauthApp({ db, env: platformEnv, app: other })
	expect((await create('oauth')).get('platform')).toBeNull()
	await upsertPlatformOauthApp({
		db,
		env: platformEnv,
		app: { ...app, slug: 'workshop' },
	})
	expect((await create('oauth')).get('platform')).toBe('workshop')
	await upsertPlatformOauthApp({
		db,
		env: platformEnv,
		app: { ...app, slug: 'workshop', visibility: 'draft' },
	})
	await upsertPlatformOauthApp({
		db,
		env: platformEnv,
		app: { ...other, enabled: false },
	})
	expect((await create('oauth')).get('platform')).toBe('workshop-cloud')
	await upsertPlatformOauthApp({
		db,
		env: platformEnv,
		app: { ...app, visibility: 'draft' },
	})
	expect((await create()).get('kind')).toBe('secret')
	expect((await create('oauth')).get('platform')).toBeNull()
})

test('loadAccountIntegrationByName covers setup prefill, reconnect, and exact-slug apps', async () => {
	const userId = ownerIdFromStored('user-integrations-loader')
	const { env, lookup } = createEnv(userId)

	expect(await lookup('linear')).toBeNull()

	await upsertIntegration({ env, userId, config: googleConfig, audit: null })
	const calendarSetup = await lookup('google-calendar')
	expect(calendarSetup).toMatchObject({
		name: 'google-calendar',
		appSlug: 'google',
		provider: 'google',
		clientId: 'shared-google-client',
		tokenUrl: 'https://oauth2.googleapis.com/token',
		flow: 'pkce',
		authorization: {
			authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
			scopes: ['openid', 'email', 'profile'],
		},
		hasClientSecret: false,
	})
	expect(JSON.stringify(calendarSetup)).not.toMatch(secretLeakPattern)

	await upsertIntegration({
		env,
		userId,
		config: googleCalendarConfig,
		audit: null,
	})
	expect(await lookup('google-calendar')).toMatchObject({
		name: 'google-calendar',
		appSlug: 'google',
		clientId: 'shared-google-client',
		authorization: { scopes: ['calendar.readonly'] },
	})

	await upsertOauthAppWithoutConnection({
		env,
		userId: ownerIdFromStored('user-abandoned'),
		config: notionAppConfig,
	})
	expect(
		await loadAccountIntegrationByName(
			env,
			fakeUser('user-abandoned'),
			'notion',
		),
	).toMatchObject({
		name: 'notion',
		appSlug: 'notion',
		clientId: 'notion-client-from-setup',
	})
})

test('platform= never converts an existing connection and wins over a same-slug personal app only while published', async () => {
	const userId = ownerIdFromStored('user-platform-precedence')
	const { env, platformEnv, lookup } = createEnv(userId)
	const githubApp = {
		slug: 'github-platform',
		label: 'GitHub',
		clientId: 'platform-github-client',
		clientSecret: 'platform-github-secret',
		tokenUrl: githubTokenUrl,
		authorizeUrl: githubAuthorizeUrl,
		flow: 'confidential' as const,
		defaultScopes: ['read:user'],
		allowedScopes: ['read:user'],
		visibility: 'published' as const,
	}
	await upsertPlatformOauthApp({
		db: env.APP_DB,
		env: platformEnv,
		app: githubApp,
	})
	const personalGithub = {
		tokenUrl: githubTokenUrl,
		flow: 'confidential' as const,
		authorization: { authorizeUrl: githubAuthorizeUrl, scopes: [] },
	}
	await upsertIntegration({
		env,
		userId,
		config: {
			...personalGithub,
			name: 'github-mine',
			clientId: 'user-github-client',
		},
		audit: null,
	})
	const existingByo = await lookup('github-mine', {
		platformSlug: 'github-platform',
	})
	expect(existingByo).toMatchObject({
		name: 'github-mine',
		clientId: 'user-github-client',
	})
	expect(existingByo?.platform).toBeFalsy()

	await upsertOauthAppWithoutConnection({
		env,
		userId,
		config: {
			...personalGithub,
			name: 'github-platform',
			clientId: 'personal-same-slug-client',
		},
	})
	const personalOnly = await lookup('github-platform-2', {
		appSlug: 'github-platform',
	})
	expect(personalOnly).toMatchObject({ clientId: 'personal-same-slug-client' })
	expect(personalOnly?.platform).toBeFalsy()
	expect(
		await lookup('github-platform-2', {
			appSlug: 'github-platform',
			platformSlug: 'github-platform',
		}),
	).toMatchObject({ platform: true, clientId: 'platform-github-client' })

	await upsertPlatformOauthApp({
		db: env.APP_DB,
		env: platformEnv,
		app: { ...githubApp, clientSecret: undefined, visibility: 'draft' },
	})
	const draftBuiltIn = await lookup('github-platform-2', {
		appSlug: 'github-platform',
		platformSlug: 'github-platform',
	})
	expect(draftBuiltIn).toMatchObject({ clientId: 'personal-same-slug-client' })
	expect(draftBuiltIn?.platform).toBeFalsy()
})

test('loadAccountIntegrationsData includes OAuth apps with their connections', async () => {
	const userId = ownerIdFromStored('user-integrations-apps-loader')
	const { env, user } = createEnv(userId)

	await upsertIntegration({ env, userId, config: googleConfig, audit: null })
	await upsertIntegration({
		env,
		userId,
		config: googleCalendarConfig,
		audit: null,
	})
	await upsertOauthAppWithoutConnection({
		env,
		userId,
		config: notionAppConfig,
	})

	const payload = await loadAccountIntegrationsData(env, user)
	expect(payload.ok).toBe(true)
	expect(payload.integrations.map((entry) => entry.name).sort()).toEqual([
		'google',
		'google-calendar',
	])
	expect(payload.apps).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				slug: 'google',
				provider: 'google',
				clientId: 'shared-google-client',
				connectionCount: 2,
				connections: expect.arrayContaining([
					expect.objectContaining({ name: 'google' }),
					expect.objectContaining({ name: 'google-calendar' }),
				]),
			}),
			expect.objectContaining({
				slug: 'notion',
				provider: 'notion',
				clientId: 'notion-client-from-setup',
				connectionCount: 0,
				connections: [],
			}),
		]),
	)
	expect(JSON.stringify(payload)).not.toMatch(secretLeakPattern)

	expect(await loadAccountOauthAppBySlug(env, user, 'google')).toMatchObject({
		slug: 'google',
		clientId: 'shared-google-client',
		connectionCount: 2,
	})
	expect(await loadAccountOauthAppBySlug(env, user, 'missing')).toBeNull()
	expect(
		await loadAccountOauthAppBySlug(env, fakeUser('other-user'), 'google'),
	).toBeNull()
})

test('only reads saved packages for the usage picker or an approval', async () => {
	const queries: Array<string> = []
	const userId = ownerIdFromStored('user-integration-usage-picker')
	const { env, user } = await createEnv(userId, queries)
	await upsertIntegration({ env, userId, config: googleConfig, audit: null })

	queries.length = 0
	await loadAccountIntegrationsData(env, user, { includeSavedPackages: false })
	expect(queries.some((query) => query.includes('FROM saved_packages'))).toBe(
		false,
	)

	queries.length = 0
	await loadIntegrationPackageOptions(env, user)
	expect(
		queries.filter((query) => query.includes('FROM saved_packages')),
	).toHaveLength(1)

	queries.length = 0
	const payload = await loadAccountIntegrationsData(env, user, {
		includeSavedPackages: false,
		approvalName: 'google',
		approvalPackageId: 'pkg-example',
	})
	expect(
		queries.filter((query) => query.includes('FROM saved_packages')),
	).toEqual([expect.stringMatching(/\bid IN \(\?\)/i)])
	expect(payload.approval).toMatchObject({ packageId: 'pkg-example' })
})

test('a hosted service can fill an explicit MCP need while generic needs and OAuth keep the direct connection', async () => {
	const { env, platformEnv } = createEnv(ownerIdFromStored('test-ops'))
	const db = env.APP_DB
	const provider = 'studio'
	const url = 'https://tools.example.com/work/mcp'
	const preset = {
		name: provider,
		label: 'Studio',
		url,
		description: 'Choose a project.',
	}
	await db
		.prepare(
			"INSERT INTO platform_hosted_mcp_choices (name,label,url,description,visibility) VALUES (?,?,?,?,'draft')",
		)
		.bind(preset.name, preset.label, preset.url, preset.description)
		.run()
	const create = async (kind?: 'oauth' | 'mcp' | 'secret') =>
		new URL(
			await buildNeedCreateUrl({
				db,
				baseUrl: 'https://kody.codes',
				orgSlug: 'workshop',
				key: 'projects',
				provider,
				need: {
					key: 'projects',
					provider,
					kind,
					description: 'List my projects.',
					multiple: false,
				},
				packageKodyId: 'brief',
			}),
		)
	const missing = await create('mcp')
	expect(missing.searchParams.get('name')).toBe('projects')
	expect(missing.searchParams.has('url')).toBe(false)
	await db
		.prepare(
			"UPDATE platform_hosted_mcp_choices SET visibility='published',revision=revision+1 WHERE name=?",
		)
		.bind(provider)
		.run()
	const link = await create('mcp')
	expect(link.pathname).toBe('/@workshop/-/credentials/new')
	expect(Object.fromEntries(link.searchParams)).toMatchObject({
		name: provider,
		provider,
		kind: 'mcp',
		kindMode: 'required',
		url,
		listing: '2',
		need: 'projects',
		forPackage: 'brief',
	})
	expect(
		credentialCreateHandoffHref({
			kind: 'mcp',
			orgSlug: 'workshop',
			search: link.searchParams,
		}),
	).toBe(
		'/@workshop/-/mcp-servers/new?name=studio&url=' +
			encodeURIComponent(url) +
			'&listing=2',
	)
	for (const kind of [undefined, 'secret', 'oauth'] as const) {
		const target = await create(kind)
		expect(target.searchParams.has('url')).toBe(false)
		expect(target.searchParams.get('kind')).toBe(kind ?? 'secret')
	}
	await upsertPlatformOauthApp({
		db,
		env: platformEnv,
		app: {
			slug: 'studio-platform',
			provider,
			clientId: 'studio-web',
			tokenUrl: 'https://api.example.com/token',
			authorizeUrl: 'https://api.example.com/authorize',
			flow: 'pkce',
			visibility: 'published',
		},
	})
	for (const kind of [undefined, 'oauth'] as const) {
		expect(Object.fromEntries((await create(kind)).searchParams)).toMatchObject(
			{ kind: 'oauth', platform: 'studio-platform', name: 'projects' },
		)
	}
	expect((await create('mcp')).href).toBe(link.href)
})
