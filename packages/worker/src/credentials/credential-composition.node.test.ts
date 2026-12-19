import { expect, test } from 'vitest'
import {
	credentialCompositionSchema,
	prepareCredentialComposition,
} from './credential-composition.ts'

const endpoint = 'https://api.example.com/resource'
const target = {
	kind: 'composition',
	packageId: 'package',
	endpoint,
	method: 'POST',
	entryCredentialId: 'one',
}

const webhookEndpoint = 'https://api.example.com/hooks/:credential'
const pathSite = { kind: 'path', credentialId: 'two' }
const headerSite = {
	kind: 'header',
	name: 'Authorization',
	parts: ['Bearer ', { credentialId: 'one' }],
}
const webhook = {
	...target,
	endpoint: webhookEndpoint,
	sites: [pathSite, headerSite],
}

test('a composition body site must pin only the composition endpoint', async () => {
	const alternate = `${endpoint}/other`
	const bodySite = (
		destination: { endpoint: string } | { endpoints: Array<string> },
	) => ({
		kind: 'body',
		credentialId: 'two',
		placement: {
			kind: 'body',
			packageId: target.packageId,
			method: target.method,
			mediaType: 'application/json',
			fields: [['token']],
			...destination,
		},
	})
	const profile = (destination: Parameters<typeof bodySite>[0]) => ({
		...target,
		sites: [headerSite, bodySite(destination)],
	})
	expect(
		credentialCompositionSchema.safeParse(profile({ endpoint })).success,
	).toBe(true)
	const approved = credentialCompositionSchema.parse(
		profile({ endpoints: [endpoint] }),
	)
	for (const endpoints of [[alternate], [endpoint, alternate]]) {
		expect(
			credentialCompositionSchema.safeParse(profile({ endpoints })).success,
		).toBe(false)
	}
	const request = (url: string) =>
		new Request(url, {
			method: target.method,
			headers: { 'content-type': 'application/json' },
			body: '{}',
		})
	const apply = await prepareCredentialComposition(approved, request(endpoint))
	expect(
		apply(
			new Map([
				['one', 'header-value'],
				['two', 'body-value'],
			]),
		).placement,
	).toMatchObject({
		kind: 'composition',
		url: new URL(endpoint),
		body: '{"token":"body-value"}',
	})
	await expect(
		prepareCredentialComposition(approved, request(alternate)),
	).rejects.toMatchObject({
		code: 'invalid_request',
	})
})

test('composition binds exactly one path site to a whole marker segment', () => {
	expect(credentialCompositionSchema.safeParse(webhook).success).toBe(true)
	for (const endpoint of [
		'https://api.example.com/hooks',
		'https://api.example.com/hooks/prefix:credential',
		'https://api.example.com/hooks/:credential-suffix',
		'https://api.example.com/hooks/:credential/:credential',
		'https://api.example.com/hooks/:credential/../',
		'https://api.example.com/hooks/%3Acredential',
		'https://user:credential@api.example.com/hooks',
		'https://api.example.com:credential/hooks',
		'https://api.example.com/hooks?path=:credential',
		'https://api.example.com/hooks#:credential',
	]) {
		expect(
			credentialCompositionSchema.safeParse({ ...webhook, endpoint }).success,
		).toBe(false)
	}
	for (const sites of [
		[headerSite, pathSite, pathSite],
		[{ kind: 'basic', usernameId: 'one', passwordId: 'two' }],
	]) {
		expect(
			credentialCompositionSchema.safeParse({ ...webhook, sites }).success,
		).toBe(false)
	}
})

test('composition rechecks the path site and exact endpoint before filling', async () => {
	const profile = credentialCompositionSchema.parse(webhook)
	for (const url of [
		webhookEndpoint + '/extra',
		webhookEndpoint.replace(':credential', '%3Acredential'),
	]) {
		await expect(
			prepareCredentialComposition(
				profile,
				new Request(url, { method: 'POST' }),
			),
		).rejects.toThrow('does not match')
	}
	const request = new Request(webhookEndpoint, { method: 'POST' })
	await expect(
		prepareCredentialComposition(
			{ ...profile, sites: [...profile.sites, ...profile.sites] },
			request,
		),
	).rejects.toThrow('one path site')
	const apply = await prepareCredentialComposition(profile, request)
	for (const segment of [
		'a/b',
		'a\\b',
		'..',
		'a%2fb',
		'a?b',
		'a#b',
		'a\n',
		'a'.repeat(129),
	]) {
		expect(() =>
			apply(
				new Map([
					['one', 'token'],
					['two', segment],
				]),
			),
		).toThrow('not a valid single path segment')
	}
})

test('composition emits two-secret Basic auth, cookies, and a query credential', async () => {
	const profile = credentialCompositionSchema.parse({
		...target,
		sites: [
			{ kind: 'basic', usernameId: 'one', passwordId: 'two' },
			{
				kind: 'header',
				name: 'Cookie',
				parts: ['a=', { credentialId: 'one' }, '; b=', { credentialId: 'two' }],
			},
			{ kind: 'query', param: 'token', credentialId: 'three' },
		],
	})
	const values = new Map([
		['one', 'user'],
		['two', 'pass'],
		['three', 'token+1'],
	])
	const apply = await prepareCredentialComposition(
		profile,
		new Request(endpoint, {
			method: 'POST',
			headers: { 'X-HTTP-Method-Override': 'DELETE' },
		}),
	)
	const result = apply(values)
	expect(result).toMatchObject({
		placement: { kind: 'composition', sealed: false },
	})
	if (result.placement.kind !== 'composition')
		throw new Error('Expected composition')
	expect(result.placement.headers.get('authorization')).toBe(
		'Basic dXNlcjpwYXNz',
	)
	expect(result.placement.headers.get('cookie')).toBe('a=user; b=pass')
	expect(result.placement.headers.has('X-HTTP-Method-Override')).toBe(false)
	expect(result.placement.url.href).toBe(endpoint + '?token=token%2B1')
	expect(result.substitutedValues).toContain('dXNlcjpwYXNz')

	for (const url of [
		endpoint + '?token=override',
		'https://other.example/resource',
	]) {
		await expect(
			prepareCredentialComposition(
				profile,
				new Request(url, { method: 'POST' }),
			),
		).rejects.toThrow('does not match')
	}
	await expect(
		prepareCredentialComposition(profile, new Request(endpoint)),
	).rejects.toThrow('does not match')
	await expect(
		prepareCredentialComposition(
			profile,
			new Request(endpoint, {
				method: 'POST',
				headers: { cookie: 'override' },
			}),
		),
	).rejects.toThrow('distinct')
})

test('composition refuses duplicate locations case-insensitively and Basic auth collisions', async () => {
	const profile = credentialCompositionSchema.parse({
		...target,
		sites: [
			{ kind: 'basic', usernameId: 'one', passwordId: 'two' },
			{
				kind: 'header',
				name: 'AUTHORIZATION',
				parts: [{ credentialId: 'one' }],
			},
		],
	})
	await expect(
		prepareCredentialComposition(
			profile,
			new Request(endpoint, { method: 'POST' }),
		),
	).rejects.toThrow('distinct')
})

test('two-Key Basic auth can carry an explicitly approved public JSON body', async () => {
	const profile = credentialCompositionSchema.parse({
		...target,
		sites: [{ kind: 'basic', usernameId: 'one', passwordId: 'two' }],
	})
	const jsonRequest = (contentType = 'application/json') =>
		new Request(endpoint, {
			method: 'POST',
			headers: { 'content-type': contentType },
			body: '{"limit":10}',
		})
	await expect(
		prepareCredentialComposition(profile, jsonRequest()),
	).rejects.toThrow('explicitly approve')
	const approved = credentialCompositionSchema.parse({
		...profile,
		publicBody: 'application/json',
	})
	const apply = await prepareCredentialComposition(approved, jsonRequest())
	const { placement } = apply(
		new Map([
			['one', 'user'],
			['two', 'pass'],
		]),
	)
	expect(placement).toMatchObject({ kind: 'composition', body: '{"limit":10}' })
	if (placement.kind !== 'composition') throw new Error('Expected composition')
	expect(placement.headers.get('content-type')).toBe('application/json')
	expect(placement.headers.get('authorization')).toBe('Basic dXNlcjpwYXNz')
	await expect(
		prepareCredentialComposition(approved, jsonRequest('text/plain')),
	).rejects.toThrow('application/json')
})
