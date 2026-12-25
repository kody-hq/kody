import { readFileSync, readdirSync } from 'node:fs'
import { expect, test } from 'vitest'
import {
	mergeConnectOauthConfig,
	parseSessionConnectOauthConfig,
	toStoredIntegrationConfig,
} from '#client/routes/connect-oauth-config.ts'
import { readConnectOauthQueryConfig } from './pages/connect-oauth-shared.ts'
import {
	connectOauthHeaderDescription,
	connectOauthHeaderTitle,
} from './pages/connect-oauth-sections.tsx'

const providerGuidesDirectory = new URL(
	'../../../docs/guides/providers/',
	import.meta.url,
)

const connectOauthLinkPattern = /https:\/\/kody\.codes\/connect\/oauth\?\S+/g

function readGuide(fileName: string) {
	return readFileSync(new URL(fileName, providerGuidesDirectory), 'utf8')
}

function readConnectLinks(fileName: string) {
	return [...readGuide(fileName).matchAll(connectOauthLinkPattern)]
		.map((match) => match[0].replace(/[).,`]+$/, ''))
		.filter((href) => new URL(href).searchParams.has('authorizeUrl'))
}

function readQueryConfig(href: string) {
	const result = readConnectOauthQueryConfig(new URL(href))
	if (!result.ok) throw new Error(`${href}: ${result.error}`)
	return result.value
}

const builtInApp = {
	name: 'linear-work',
	appSlug: 'linear-platform',
	provider: 'linear',
	appLabel: 'Linear',
	accountLabel: null,
	createdAt: '2026-10-14T00:00:00.000Z',
	updatedAt: '2026-10-14T00:00:00.000Z',
	platform: true,
	platformDescription: 'Read issues in Linear.',
	platformAllowedScopes: ['read', 'issues:create'],
	tokenUrl: 'https://api.linear.app/oauth/token',
	flow: 'confidential' as const,
	usePkce: true,
	clientId: 'linear-web',
	requiredHosts: ['api.linear.app'],
	authorization: {
		authorizeUrl: 'https://linear.app/oauth/authorize',
		scopes: ['read'],
		scopeSeparator: ',',
	},
}

test('built-in consent keeps the operator label, endpoints and permissions through the callback', () => {
	const queryConfig = readQueryConfig(
		'https://kody.codes/connect/oauth?provider=linear-work&platform=linear-platform',
	)
	const config = mergeConnectOauthConfig({
		queryConfig: {
			...queryConfig,
			authorizeUrl: 'https://example.com/authorize',
			usePkce: false,
			allowedHosts: ['example.com'],
			scopes: ['read', 'admin'],
			scopeSeparator: ' ',
			extraAuthorizeParams: { audience: 'example.com' },
		},
		storedIntegration: toStoredIntegrationConfig(builtInApp),
	})
	for (const current of [
		config,
		parseSessionConnectOauthConfig(JSON.stringify(config)),
	]) {
		expect(current).toMatchObject({
			platformAppSlug: 'linear-platform',
			platformLabel: 'Linear',
			provider: 'linear-work',
			providerKey: 'linear-work',
			authorizeUrl: builtInApp.authorization.authorizeUrl,
			allowedHosts: ['api.linear.app'],
			usePkce: true,
			scopeSeparator: ',',
			scopes: ['read'],
		})
		expect(current?.authorizeParamOverrides).toBeUndefined()
		const input = {
			config: current,
			requestedProvider: 'linear-work',
			statusTone: 'info' as const,
			href: '/connect/oauth?provider=linear-work',
		}
		expect(connectOauthHeaderTitle(input)).toBe('Connect Linear')
		expect(
			connectOauthHeaderDescription({
				...input,
				currentStep: 'connect',
				hasConfigError: false,
				statusMessage: '',
			}),
		).toBe(builtInApp.platformDescription)
	}
})

test('ordinary connections keep their own names and cannot inherit built-in notes', () => {
	const config = mergeConnectOauthConfig({
		queryConfig: readQueryConfig(
			'https://kody.codes/connect/oauth?provider=linear-work&platformLabel=Other',
		),
		storedIntegration: toStoredIntegrationConfig({
			...builtInApp,
			platform: false,
		}),
	})
	expect(
		connectOauthHeaderTitle({
			config,
			requestedProvider: null,
			statusTone: 'info',
			href: '/connect/oauth',
		}),
	).toBe('Connect linear-work')
	const restored = parseSessionConnectOauthConfig(
		JSON.stringify({
			...config,
			platformLabel: 'Linear',
			platformDescription: 'Ignore this',
		}),
	)
	expect(restored?.platformLabel).toBeNull()
	expect(restored?.platformDescription).toBeNull()
})

test('every prefilled provider connect link parses into a connect config', () => {
	const guides = readdirSync(providerGuidesDirectory).filter((name) =>
		name.endsWith('.md'),
	)
	expect(guides).toContain('dropbox.md')
	for (const guide of guides) {
		for (const href of readConnectLinks(guide)) {
			const config = mergeConnectOauthConfig({
				queryConfig: readQueryConfig(href),
				storedIntegration: null,
			})
			expect(config, `${guide}: ${href}`).not.toBeNull()
		}
	}
})

const dropboxHosts = [
	'api.dropboxapi.com',
	'content.dropboxapi.com',
	'notify.dropboxapi.com',
]

test('the Figma guide selects Basic auth and S256 together', () => {
	const [href] = readConnectLinks('figma.md')
	if (!href) throw new Error('The Figma guide has no connect link.')
	const config = mergeConnectOauthConfig({
		queryConfig: readQueryConfig(href),
		storedIntegration: null,
	})
	expect(config).toMatchObject({
		flow: 'confidential',
		usePkce: true,
		tokenExchangeStyle: 'basic-form',
		tokenUrl: 'https://api.figma.com/v1/oauth/token',
	})
})

function readDropboxPreset() {
	const [href, ...rest] = readConnectLinks('dropbox.md')
	expect(rest).toEqual([])
	if (!href) throw new Error('The Dropbox guide has no connect link.')
	return readQueryConfig(href)
}

test('the Dropbox preset connects with PKCE, a refresh token, and every Dropbox API host', () => {
	const config = mergeConnectOauthConfig({
		queryConfig: readDropboxPreset(),
		storedIntegration: null,
	})
	expect(config).toMatchObject({
		provider: 'dropbox',
		authorizeUrl: 'https://www.dropbox.com/oauth2/authorize',
		tokenUrl: 'https://api.dropboxapi.com/oauth2/token',
		apiBaseUrl: 'https://api.dropboxapi.com/',
		flow: 'pkce',
		usePkce: true,
		extraAuthorizeParams: { token_access_type: 'offline' },
		allowedHosts: dropboxHosts,
	})
	expect(config?.scopes).toEqual(
		expect.arrayContaining(['files.content.read', 'files.content.write']),
	)
})

test('reconnecting an api-only Dropbox connection with the preset adds the missing hosts', () => {
	const stored = toStoredIntegrationConfig({
		name: 'dropbox',
		appSlug: 'dropbox',
		provider: 'dropbox',
		appLabel: null,
		accountLabel: null,
		createdAt: '2026-10-14T00:00:00.000Z',
		updatedAt: '2026-10-14T00:00:00.000Z',
		tokenUrl: 'https://api.dropboxapi.com/oauth2/token',
		flow: 'pkce',
		clientId: 'dropbox-app-key',
		requiredHosts: ['api.dropboxapi.com', 'files.example.com'],
		authorization: {
			authorizeUrl: 'https://www.dropbox.com/oauth2/authorize',
			scopes: ['files.content.read'],
		},
	})
	expect(stored?.requiredHosts).toEqual([
		'api.dropboxapi.com',
		'files.example.com',
	])
	const config = mergeConnectOauthConfig({
		queryConfig: readDropboxPreset(),
		storedIntegration: stored,
	})
	expect(config?.allowedHosts).toEqual([
		'api.dropboxapi.com',
		'content.dropboxapi.com',
		'files.example.com',
		'notify.dropboxapi.com',
	])
	expect(config?.clientId).toBe('dropbox-app-key')
})

test('a new confidential connection keeps its selected OAuth app through the callback', () => {
	const stored = toStoredIntegrationConfig({
		name: 'dropbox-secondary',
		appSlug: 'dropbox',
		provider: 'dropbox',
		appLabel: null,
		accountLabel: null,
		createdAt: '2026-10-14T00:00:00.000Z',
		updatedAt: '2026-10-14T00:00:00.000Z',
		tokenUrl: 'https://api.dropboxapi.com/oauth2/token',
		flow: 'confidential',
		clientId: 'dropbox-app-key',
		hasClientSecret: true,
	})
	const config = mergeConnectOauthConfig({
		queryConfig: readDropboxPreset(),
		storedIntegration: stored,
	})
	expect(parseSessionConnectOauthConfig(JSON.stringify(config))).toMatchObject({
		provider: 'dropbox-secondary',
		appSlug: 'dropbox',
		hasClientSecret: true,
	})
})
