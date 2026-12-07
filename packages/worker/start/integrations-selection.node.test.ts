import { expect, test } from 'vitest'
import type { AccountOauthAppListItem } from '#universal/loader-data.ts'
import {
	buildIntegrationHref,
	resolveIntegrationsSelection,
} from './pages/account-integrations-shared.ts'

function app(
	slug: string,
	input: { platform?: boolean; connections?: Array<string> } = {},
): AccountOauthAppListItem {
	return {
		slug,
		provider: slug,
		label: null,
		clientId: 'client',
		hasClientSecret: false,
		tokenUrl: 'https://provider.example/token',
		authorizeUrl: null,
		deviceAuthorizationUrl: null,
		apiBaseUrl: null,
		flow: 'pkce',
		usePkce: null,
		tokenExchangeStyle: null,
		scopeSeparator: null,
		extraAuthorizeParams: {},
		connectionCount: input.connections?.length ?? 0,
		connections: (input.connections ?? []).map((name) => ({
			name,
		})) as AccountOauthAppListItem['connections'],
		platform: input.platform,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
	} as AccountOauthAppListItem
}

test('decoded connection identity is used directly, including route-like characters', () => {
	const result = resolveIntegrationsSelection({
		selection: { kind: 'connection', connectionName: 'service/approve.new' },
		apps: [],
		integrations: [],
	})
	expect(result.managedConnectionName).toBe('service/approve.new')
	expect(result.missingKind).toBe('connection')
})

test('a connection listed on an app without a record still opens managed on that app', () => {
	const own = app('service', { connections: ['service-work'] })
	const result = resolveIntegrationsSelection({
		selection: { kind: 'connection', connectionName: 'service-work' },
		apps: [own],
		integrations: [],
	})
	expect(result.selectedApp).toBe(own)
	expect(result.managedConnectionName).toBe('service-work')
	expect(result.missingKind).toBeNull()
})

test('an app detail remains distinct from a connection with the same name', () => {
	const result = resolveIntegrationsSelection({
		selection: { kind: 'app', appSlug: 'approve', builtIn: false },
		apps: [],
		integrations: [],
	})
	expect(result.managedConnectionName).toBeNull()
	expect(result.missingKind).toBe('integration')
})

test('an app view manages no connection and keeps built-in and own apps apart', () => {
	const builtIn = app('service', { platform: true, connections: ['service'] })
	const own = app('service', { connections: ['service-work'] })
	for (const [selected, builtInLane] of [
		[builtIn, true],
		[own, false],
	] as const) {
		const result = resolveIntegrationsSelection({
			selection: { kind: 'app', appSlug: 'service', builtIn: builtInLane },
			apps: [builtIn, own],
			integrations: [],
		})
		expect(result.selectedApp).toBe(selected)
		expect(result.managedConnectionName).toBeNull()
	}
})

test('an app row opens the app view, never a connection', () => {
	expect(
		buildIntegrationHref(
			app('service', { platform: true, connections: ['service'] }),
		),
	).toBe('/account/integrations/built-in/service')
	expect(buildIntegrationHref(app('service'), 'q=work')).toBe(
		'/account/integrations/apps/service?q=work',
	)
})

test.each(['list', 'approval'] as const)(
	'%s has no missing selected entity',
	(kind) => {
		expect(
			resolveIntegrationsSelection({
				selection: { kind },
				apps: [],
				integrations: [],
			}),
		).toEqual({
			selectedApp: null,
			managedConnectionName: null,
			missingKind: null,
		})
	},
)
