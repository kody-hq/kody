import { expect, test } from 'vitest'
import { renderStartPage } from './test-support/render-start-page.ts'
import {
	mergeConnectOauthConfig,
	toStoredIntegrationConfig,
	type ConnectOauthConfig,
	type StoredIntegrationConfig,
} from '../client/routes/connect-oauth-config.ts'
import { renderConnectStep } from './pages/connect-oauth-forms.tsx'
import {
	buildConnectOauthAuthorizeUrl,
	connectOauthDataWithChooserOrg,
	readStoredConnectOauthConfig,
	readConnectOauthQueryConfig,
} from './pages/connect-oauth-shared.ts'

/**
 * Reproduces hosted connect with only ?provider=… against a user-lane Google
 * OAuth app that has no connection yet (empty stored scopes). Before the fix,
 * authorize URLs omitted the scope parameter and Google returned Error 400.
 */

function installBrowserSession() {
	const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
	const originalSessionStorage = Object.getOwnPropertyDescriptor(
		globalThis,
		'sessionStorage',
	)
	const store = new Map<string, string>()
	Object.defineProperty(globalThis, 'window', {
		configurable: true,
		value: globalThis,
	})
	Object.defineProperty(globalThis, 'sessionStorage', {
		configurable: true,
		value: {
			getItem: (key: string) => store.get(key) ?? null,
			setItem: (key: string, value: string) => {
				store.set(key, value)
			},
			removeItem: (key: string) => {
				store.delete(key)
			},
		},
	})
	return {
		[Symbol.dispose]() {
			for (const [name, descriptor] of [
				['window', originalWindow],
				['sessionStorage', originalSessionStorage],
			] as const) {
				if (descriptor) Object.defineProperty(globalThis, name, descriptor)
				else Reflect.deleteProperty(globalThis, name)
			}
		},
	}
}

function googlePersonalQuery(href: string) {
	const parsed = readConnectOauthQueryConfig(
		new URL(href, 'https://kody.codes'),
	)
	if (!parsed.ok) throw new Error(parsed.error)
	return parsed.value
}

const googlePersonalStored: StoredIntegrationConfig = {
	name: 'google-personal',
	tokenUrl: 'https://oauth2.googleapis.com/token',
	apiBaseUrl: 'https://www.googleapis.com',
	flow: 'confidential',
	usePkce: false,
	clientId: 'google-personal-client-id',
	hasClientSecret: true,
	requiredHosts: ['www.googleapis.com'],
	authorization: {
		authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
		scopes: [],
		scopeSeparator: ' ',
		extraAuthorizeParams: {
			access_type: 'offline',
			prompt: 'consent',
		},
	},
}

test('a pinned connect link can select scopes but not override the team app', () => {
	const url = new URL(
		'/connect/oauth?provider=other&authorizeUrl=https://other.example/authorize&tokenUrl=https://other.example/token&scopes=email%20profile',
		'https://kody.codes',
	)
	const parsed = readConnectOauthQueryConfig(url, 'google-personal')
	if (!parsed.ok) throw new Error(parsed.error)
	const config = mergeConnectOauthConfig({
		queryConfig: parsed.value,
		storedIntegration: googlePersonalStored,
	})
	expect(config).toMatchObject({
		providerKey: 'google-personal',
		authorizeUrl: googlePersonalStored.authorization?.authorizeUrl,
		tokenUrl: googlePersonalStored.tokenUrl,
		scopes: ['email', 'profile'],
	})
})

test('a member reconnect adds linked scopes without replacing stored scopes', () => {
	const queryConfig = googlePersonalQuery(
		'/connect/oauth?provider=google-personal&scopes=email%20calendar',
	)
	const config = mergeConnectOauthConfig({
		queryConfig,
		storedIntegration: {
			...googlePersonalStored,
			pinnedAppSlug: 'google-personal',
			authorization: {
				...googlePersonalStored.authorization!,
				scopes: ['openid', 'email', 'contacts'],
			},
		},
	})
	expect(config?.scopes).toEqual(['openid', 'email', 'contacts', 'calendar'])
})

test('the OAuth callback restores a renamed member connection separately from the app key', async () => {
	using _browser = installBrowserSession()
	const config = mergeConnectOauthConfig({
		queryConfig: googlePersonalQuery('/connect/oauth?provider=google-personal'),
		storedIntegration: {
			...googlePersonalStored,
			pinnedAppSlug: 'google-personal',
			memberConnectionName: 'renamed-member-connection',
		},
	})
	if (!config) throw new Error('Expected OAuth config')
	await buildConnectOauthAuthorizeUrl({
		config,
		hasConfigError: false,
		redirectUri: 'https://kody.codes/connect/oauth',
	})
	expect(readStoredConnectOauthConfig()).toMatchObject({
		providerKey: 'google-personal',
		pinnedAppSlug: 'google-personal',
		memberConnectionName: 'renamed-member-connection',
	})
})

test('binding a provider chooser to its org preserves pinned-only mode', () => {
	const data = connectOauthDataWithChooserOrg(
		{
			ok: true,
			provider: 'google',
			integration: null,
			chooser: { options: [], pinnedOnly: true },
		},
		'test-team',
	)
	expect(data.chooser?.pinnedOnly).toBe(true)
})

test('BYO Google connect with empty stored scopes fills openid defaults before authorize', async () => {
	using _browser = installBrowserSession()
	const queryConfig = googlePersonalQuery(
		'/connect/oauth?provider=google-personal',
	)
	const config = mergeConnectOauthConfig({
		queryConfig,
		storedIntegration: googlePersonalStored,
	})
	expect(config).not.toBeNull()
	expect(config?.scopes).toEqual(['openid', 'email', 'profile'])

	const href = await buildConnectOauthAuthorizeUrl({
		config: config!,
		hasConfigError: false,
		redirectUri: 'https://kody.codes/connect/oauth',
	})
	const authorize = new URL(href)
	expect(authorize.origin + authorize.pathname).toBe(
		'https://accounts.google.com/o/oauth2/v2/auth',
	)
	expect(authorize.searchParams.get('scope')).toBe('openid email profile')
	expect(authorize.searchParams.get('client_id')).toBe(
		'google-personal-client-id',
	)
})

test('explicit query scopes still win over empty stored Google scopes', async () => {
	using _browser = installBrowserSession()
	const queryConfig = googlePersonalQuery(
		'/connect/oauth?provider=google-personal&scopes=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fcalendar.readonly',
	)
	const config = mergeConnectOauthConfig({
		queryConfig,
		storedIntegration: googlePersonalStored,
	})
	expect(config?.scopes).toEqual([
		'https://www.googleapis.com/auth/calendar.readonly',
	])
	const href = await buildConnectOauthAuthorizeUrl({
		config: config!,
		hasConfigError: false,
		redirectUri: 'https://kody.codes/connect/oauth',
	})
	expect(new URL(href).searchParams.get('scope')).toBe(
		'https://www.googleapis.com/auth/calendar.readonly',
	)
})

test('a reconnect login hint affects authorization without changing the shared app settings', async () => {
	using _browser = installBrowserSession()
	const config = mergeConnectOauthConfig({
		queryConfig: googlePersonalQuery(
			'/connect/oauth?provider=google-personal&loginHint=person%40example.com',
		),
		storedIntegration: googlePersonalStored,
	})
	expect(config?.extraAuthorizeParams).toEqual(
		googlePersonalStored.authorization?.extraAuthorizeParams,
	)
	const href = await buildConnectOauthAuthorizeUrl({
		config: config!,
		hasConfigError: false,
		redirectUri: 'https://kody.codes/connect/oauth',
	})
	expect(new URL(href).searchParams.get('login_hint')).toBe(
		'person@example.com',
	)
})

test('a reconnect link applies consent parameters only to the authorization request', async () => {
	using _browser = installBrowserSession()
	const query = new URL(
		'/connect/oauth?provider=google-personal',
		'https://kody.codes',
	)
	query.searchParams.set(
		'extraAuthorizeParams',
		JSON.stringify({ prompt: 'consent' }),
	)
	const config = mergeConnectOauthConfig({
		queryConfig: googlePersonalQuery(query.href),
		storedIntegration: {
			...googlePersonalStored,
			appSlug: 'google-personal',
			authorization: {
				...googlePersonalStored.authorization!,
				extraAuthorizeParams: { access_type: 'offline' },
			},
		},
	})
	expect(config?.extraAuthorizeParams).toEqual({ access_type: 'offline' })
	const href = await buildConnectOauthAuthorizeUrl({
		config: config!,
		hasConfigError: false,
		redirectUri: 'https://kody.codes/connect/oauth',
	})
	expect(new URL(href).searchParams.get('prompt')).toBe('consent')
	expect(new URL(href).searchParams.get('access_type')).toBe('offline')
})

test('clearing the last required permission stops Continue until the owner chooses one', async () => {
	using _browser = installBrowserSession()
	const storedIntegration = toStoredIntegrationConfig({
		name: 'calendar-work',
		provider: 'calendar',
		appSlug: 'calendar',
		appLabel: 'Calendar',
		accountLabel: null,
		createdAt: '2026-01-01',
		updatedAt: '2026-01-01',
		clientId: 'calendar-web',
		flow: 'confidential',
		tokenUrl: 'https://accounts.example.com/token',
		platform: true,
		platformRequiresScopeSelection: true,
		platformAllowedScopes: ['read', 'write'],
		authorization: {
			authorizeUrl: 'https://accounts.example.com/authorize',
			scopes: ['read'],
		},
	})
	const config = mergeConnectOauthConfig({
		queryConfig: googlePersonalQuery('/connect/oauth?provider=calendar-work'),
		storedIntegration,
	})
	if (!config) throw Error('Missing built-in config')
	const render = (current: ConnectOauthConfig) =>
		renderStartPage(
			renderConnectStep({
				config: current,
				existingConnection: null,
				wouldReplace: false,
				replaceConfirmed: false,
				submitting: false,
				offeredScopeMenu: [],
				onConfirmReplace() {},
				onConnect() {},
				onToggleScope() {},
			}),
		)
	const authorize = (current: ConnectOauthConfig) =>
		buildConnectOauthAuthorizeUrl({
			config: current,
			hasConfigError: false,
			redirectUri: 'https://kody.local/connect/oauth',
		})
	expect(new URL(await authorize(config)).searchParams.get('scope')).toBe(
		'read',
	)
	const restored = readStoredConnectOauthConfig()
	if (!restored) throw Error('Missing callback config')
	const cleared = { ...restored, scopes: [] }
	const blocked = await render(cleared)
	expect(blocked).toMatch(/<button[^>]*disabled[^>]*>Continue to Calendar/)
	expect(blocked).toContain('at least one permission')
	expect(blocked).toContain('Change scopes (0 of 2)')
	await expect(authorize(cleared)).rejects.toThrow(/at least one permission/)
	const selected = { ...cleared, scopes: ['write'] }
	const enabled = await render(selected)
	expect(enabled).toContain('Continue to Calendar')
	expect(enabled).not.toMatch(/<button[^>]*disabled[^>]*>Continue to Calendar/)
	expect(new URL(await authorize(selected)).searchParams.get('scope')).toBe(
		'write',
	)
	const optional = { ...cleared, platformRequiresScopeSelection: false }
	expect(new URL(await authorize(optional)).searchParams.has('scope')).toBe(
		false,
	)
})

test('platform Google with cleared scopes refuses authorize instead of omitting scope', async () => {
	using _browser = installBrowserSession()
	const queryConfig = googlePersonalQuery(
		'/connect/oauth?provider=google-platform',
	)
	const config = mergeConnectOauthConfig({
		queryConfig,
		storedIntegration: {
			...googlePersonalStored,
			name: 'google-platform',
			platformAppSlug: 'google-platform',
			platformAllowedScopes: [
				'openid',
				'email',
				'profile',
				'https://www.googleapis.com/auth/calendar',
			],
			authorization: {
				authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
				scopes: [],
				scopeSeparator: ' ',
				extraAuthorizeParams: {},
			},
		},
	})
	expect(config?.scopes).toEqual([])
	expect(config?.platformAppSlug).toBe('google-platform')
	await expect(
		buildConnectOauthAuthorizeUrl({
			config: config!,
			hasConfigError: false,
			redirectUri: 'https://kody.codes/connect/oauth',
		}),
	).rejects.toThrow(/requires OAuth scopes/)
})

test('GitHub BYO with empty scopes may still omit the scope parameter', async () => {
	using _browser = installBrowserSession()
	const queryConfig = googlePersonalQuery('/connect/oauth?provider=github')
	const config = mergeConnectOauthConfig({
		queryConfig,
		storedIntegration: {
			name: 'github',
			tokenUrl: 'https://github.com/login/oauth/access_token',
			apiBaseUrl: 'https://api.github.com',
			flow: 'confidential',
			clientId: 'github-client',
			hasClientSecret: true,
			requiredHosts: ['api.github.com'],
			authorization: {
				authorizeUrl: 'https://github.com/login/oauth/authorize',
				scopes: [],
				scopeSeparator: ' ',
				extraAuthorizeParams: {},
			},
		},
	})
	expect(config?.scopes).toEqual([])
	const href = await buildConnectOauthAuthorizeUrl({
		config: config!,
		hasConfigError: false,
		redirectUri: 'https://kody.codes/connect/oauth',
	})
	expect(new URL(href).searchParams.has('scope')).toBe(false)
})
