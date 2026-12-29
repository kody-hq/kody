import { expect, test } from 'vitest'
import {
	apiRouteHost,
	apiRouteBaseUrl,
	apiRouteRefreshUrl,
	apiRouteSchema,
	apiRouteMatchesIssuer,
	apiRouteConfirmed,
} from './platform-api-route.ts'

const regional = {
	field: 'host',
	hosts: ['us.example.com', 'eu.example.com'],
	path: '/rest/v2',
	refreshOnApiHost: true,
}
const company = {
	field: 'api_domain',
	hosts: ['*.example.com'],
	path: '/api/v1',
}
const tokenUrl = 'https://oauth.example.com/authorize/token'

test('a region selects one permitted host for the account and its renewal', () => {
	expect(apiRouteMatchesIssuer(regional, tokenUrl)).toBe(true)
	const host = apiRouteHost(regional, { host: 'eu.example.com' })
	expect(host).toBe('eu.example.com')
	expect(apiRouteBaseUrl(regional, [host!])).toBe(
		'https://eu.example.com/rest/v2',
	)
	expect(apiRouteBaseUrl(regional, [])).toBeNull()
	expect(
		apiRouteBaseUrl(regional, ['eu.example.com', 'us.example.com']),
	).toBeNull()
	expect(apiRouteBaseUrl(regional, ['other.example.com'])).toBeNull()
	expect(apiRouteRefreshUrl(regional, ['eu.example.com'], tokenUrl)).toBe(
		'https://eu.example.com/authorize/token',
	)
	expect(
		apiRouteRefreshUrl(regional, ['west.example.com'], tokenUrl),
	).toBeNull()
	expect(apiRouteConfirmed(regional, ['eu.example.com'], {})).toBe(true)
	expect(
		apiRouteConfirmed(regional, ['eu.example.com'], { host: 'eu.example.com' }),
	).toBe(true)
	expect(
		apiRouteConfirmed(regional, ['eu.example.com'], { host: 'us.example.com' }),
	).toBe(false)
	expect(apiRouteConfirmed(regional, ['eu.example.com'], { host: null })).toBe(
		false,
	)
})

test('a tenant origin can select one API host without moving renewal off the token origin', () => {
	expect(apiRouteMatchesIssuer(company, tokenUrl)).toBe(true)
	for (const api_domain of [
		'north.example.com',
		'https://north.example.com',
		'https://north.example.com/',
	]) {
		expect(apiRouteHost(company, { api_domain })).toBe('north.example.com')
	}
	expect(apiRouteRefreshUrl(company, ['north.example.com'], tokenUrl)).toBe(
		tokenUrl,
	)
	expect(apiRouteBaseUrl(company, ['north.example.com'])).toBe(
		'https://north.example.com/api/v1',
	)
	for (const value of [
		undefined,
		null,
		[],
		{},
		'',
		'*',
		'*.example.com',
		'example.com',
		'a.b.example.com',
		'https://user@north.example.com',
		'http://north.example.com',
		'https://north.example.com:443',
		'https://north.example.com/else',
		'https://north.example.com?x',
		'https://north.example.com#',
		'https://north.example.com/.',
		'https://north.example.com/%2e',
		'https://north.example.com\\',
		'https://north.example.com.',
		'https://north.example.com\n',
		'https://north%.example.com',
		' north.example.com',
		'-north.example.com',
		'north-.example.com',
		'north.EXAMPLE.com',
		'nørth.example.com',
		'https://north.example.com\r\n',
		'a'.repeat(64) + '.example.com',
	]) {
		expect(apiRouteHost(company, { api_domain: value })).toBeNull()
	}
	expect(
		apiRouteHost(company, Object.create({ api_domain: 'north.example.com' })),
	).toBeNull()
	expect(
		apiRouteHost(company, { account: { api_domain: 'north.example.com' } }),
	).toBeNull()
})

test('operators configure host patterns in the issuer domain and only explicit locations can handle refreshes', () => {
	expect(apiRouteSchema.safeParse(regional).success).toBe(true)
	expect(apiRouteSchema.safeParse(company).success).toBe(true)
	for (const bad of [
		{ ...company, refreshOnApiHost: true },
		{ ...company, path: '//elsewhere' },
		{ ...regional, path: '/api/..' },
		{ ...regional, field: 'origin.zone' },
		{ ...regional, field: '__proto__' },
		{ ...regional, field: 'access_token' },
		{ ...regional, field: 'refresh_token' },
		{ ...regional, field: 'id_token' },
		{ ...regional, hosts: [] },
		{ ...regional, hosts: ['*.us.com'] },
		{ ...regional, hosts: ['https://api.example.com'] },
		{ ...regional, hosts: ['localhost'] },
		{ ...regional, hosts: ['admin.home.arpa'] },
		{ ...regional, hosts: ['api.onion'] },
		{ ...regional, hosts: ['api.example'] },
		{ ...regional, hosts: ['api.unknownzone'] },
		{ ...regional, hosts: ['a.'.repeat(125) + 'example.com'] },
		{ ...regional, hosts: ['127.0.0.1'] },
		{ ...regional, hosts: ['a.example.com', 'a.example.com'] },
		{ ...regional, hosts: ['a.example.com.'] },
	]) {
		expect(apiRouteSchema.safeParse(bad).success).toBe(false)
	}
	expect(
		apiRouteMatchesIssuer(company, 'https://login.example.net/token'),
	).toBe(false)
	expect(
		apiRouteMatchesIssuer(
			{ ...company, hosts: ['*.one.us.com'] },
			'https://login.two.us.com/token',
		),
	).toBe(false)
	expect(apiRouteMatchesIssuer(company, 'http://localhost/token')).toBe(false)
	expect(
		apiRouteMatchesIssuer(regional, 'https://login.example.com:8443/token'),
	).toBe(false)
	expect(
		apiRouteMatchesIssuer(regional, 'https://login.example.com/token?dest=x'),
	).toBe(false)
	expect(
		apiRouteMatchesIssuer(
			{ ...regional, hosts: ['us.example.com', 'external.example.net'] },
			tokenUrl,
		),
	).toBe(false)
})
