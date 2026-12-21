import { expect, test } from 'vitest'
import {
	approvedBodyEndpoints,
	bodyPlacementSchema,
	prepareBodyPlacement,
	prepareBodyPlacements,
} from './body-placement.ts'
import { readCredentialInject } from './credential-fields.ts'

const endpoint = 'https://api.example.com/resources/approved'
const config = {
	kind: 'body',
	packageId: 'approved-package',
	endpoint,
	method: 'PUT',
	mediaType: 'application/json',
	fields: [['variables', 'updates', 0, 'value']],
	selectors: [
		{ path: ['variables', 'resource'], value: 'approved-resource' },
		{ path: ['variables', 'updates', 0, 'name'], value: 'approved-field' },
	],
	graphql: {
		document:
			'mutation Set($resource: ID!, $updates: [Update!]!) { set(resource: $resource, updates: $updates) { ok } }',
		operationName: 'Set',
	},
} as const

const approved = bodyPlacementSchema.parse(config)
const validBody =
	'{"variables":{"resource":"approved-resource","updates":[{"name":"approved-field"}]}}'
const otherEndpoint = 'https://api.example.com/resources/second'

function outbound(
	body: string,
	url = endpoint,
	method = 'PUT',
	headers = { 'content-type': 'application/json' },
) {
	return new Request(url, { method, headers, body })
}

test('fills only the pinned GraphQL field and uses the owner operation', async () => {
	const place = await prepareBodyPlacement(approved, outbound(validBody))
	const value = 'synthetic"\nvalue'
	const wire = place(value)
	expect(JSON.parse(wire.body)).toEqual({
		query: config.graphql.document,
		operationName: config.graphql.operationName,
		variables: {
			resource: 'approved-resource',
			updates: [{ name: 'approved-field', value }],
		},
	})
	expect(wire.substitutedValues).toEqual([value])
})

const jsonProfile = {
	kind: 'body',
	packageId: 'approved-package',
	method: 'PUT',
	mediaType: 'application/json',
	fields: [['token']],
} as const

test('reads a legacy stored body placement without changing its endpoint', async () => {
	const stored = readCredentialInject(
		JSON.stringify({ ...jsonProfile, endpoint }),
	)
	expect(stored).toEqual({
		...jsonProfile,
		endpoint,
		selectors: [],
		output: { format: 'plaintext' },
	})
	if (stored?.kind !== 'body') throw new Error('Expected a body placement.')
	if (stored.mediaType !== 'application/json') throw new Error('Expected JSON.')
	expect(approvedBodyEndpoints(stored)).toEqual([endpoint])
	const apply = await prepareBodyPlacement(stored, outbound('{}'))
	expect(JSON.parse(apply('synthetic').body)).toEqual({ token: 'synthetic' })
	await expect(
		prepareBodyPlacement(stored, outbound('{}', otherEndpoint)),
	).rejects.toMatchObject({ code: 'invalid_request' })
})

test('fills the same JSON field at each exact approved endpoint and nowhere else', async () => {
	const endpoints = [endpoint, otherEndpoint]
	const stored = readCredentialInject(
		JSON.stringify({ ...jsonProfile, endpoints }),
	)
	if (stored?.kind !== 'body') throw new Error('Expected a body placement.')
	if (stored.mediaType !== 'application/json') throw new Error('Expected JSON.')
	expect(approvedBodyEndpoints(stored)).toEqual(endpoints)
	for (const url of endpoints) {
		const apply = await prepareBodyPlacement(stored, outbound('{}', url))
		expect(JSON.parse(apply('synthetic').body)).toEqual({ token: 'synthetic' })
	}
	for (const url of [
		'https://other.example.com/resources/approved',
		'https://api.example.com/resources/unlisted',
		`${endpoint}/extra`,
		`${endpoint}-extra`,
		`${endpoint}?other=1`,
		`${otherEndpoint}#fragment`,
		otherEndpoint.replace('second', '%73econd'),
	]) {
		await expect(
			prepareBodyPlacement(stored, outbound('{}', url)),
		).rejects.toMatchObject({ code: 'invalid_request' })
	}
})

test('each grouped body placement must approve the request endpoint', async () => {
	const first = bodyPlacementSchema.parse({ ...jsonProfile, endpoint })
	const second = bodyPlacementSchema.parse({
		...jsonProfile,
		endpoints: [endpoint, otherEndpoint],
		fields: [['secondToken']],
	})
	const apply = await prepareBodyPlacements([first, second], outbound('{}'))
	expect(JSON.parse(apply(['one', 'two']).body)).toEqual({
		token: 'one',
		secondToken: 'two',
	})
	for (const placements of [
		[first, second],
		[second, first],
	]) {
		await expect(
			prepareBodyPlacements(placements, outbound('{}', otherEndpoint)),
		).rejects.toMatchObject({ code: 'invalid_request' })
	}
})

test.each([
	['empty list', { endpoints: [] }],
	['duplicate endpoint', { endpoints: [endpoint, endpoint] }],
	[
		'too many endpoints',
		{
			endpoints: Array.from(
				{ length: 17 },
				(_, index) => `${endpoint}/${index}`,
			),
		},
	],
	['both endpoint forms', { endpoint, endpoints: [endpoint] }],
	['neither endpoint form', {}],
	[
		'non-HTTPS endpoint',
		{ endpoints: [endpoint, 'http://api.example.com/resources/second'] },
	],
	[
		'user info',
		{ endpoints: [endpoint, 'https://user@api.example.com/resources/second'] },
	],
	['query', { endpoints: [endpoint, `${otherEndpoint}?query=1`] }],
	['fragment', { endpoints: [endpoint, `${otherEndpoint}#fragment`] }],
	[
		'encoded segment',
		{ endpoints: [endpoint, otherEndpoint.replace('second', '%73econd')] },
	],
	[
		'double-slash path',
		{ endpoints: [endpoint, otherEndpoint.replace('/second', '//second')] },
	],
])('rejects %s when approving body placement', (_, target) => {
	expect(
		bodyPlacementSchema.safeParse({ ...jsonProfile, ...target }).success,
	).toBe(false)
})

test.each([
	[
		'wrong origin',
		() => outbound(validBody, 'https://other.example.com/resources/approved'),
	],
	[
		'wrong endpoint',
		() => outbound(validBody, 'https://api.example.com/resources/other'),
	],
	['dynamic query', () => outbound(validBody, `${endpoint}?resource=other`)],
	['wrong method', () => outbound(validBody, endpoint, 'POST')],
	[
		'wrong media type',
		() =>
			outbound(validBody, endpoint, 'PUT', { 'content-type': 'text/plain' }),
	],
	[
		'wrong resource',
		() => outbound(validBody.replace('approved-resource', 'other-resource')),
	],
	[
		'wrong field',
		() => outbound(validBody.replace('approved-field', 'other-field')),
	],
	[
		'duplicate key',
		() =>
			outbound(
				validBody.replace(
					'"resource":',
					'"resource":"other","res\\u006furce":',
				),
			),
	],
	[
		'caller operation',
		() =>
			outbound(
				validBody.replace(
					'{"variables":',
					'{"query":"unapproved","variables":',
				),
			),
	],
	[
		'caller value',
		() => outbound(validBody.replace('"name":', '"value":null,"name":')),
	],
	[
		'ambiguous parent',
		() =>
			outbound(
				validBody
					.replace('"updates":[', '"updates":{"0":[')
					.replace(']}}', ']}}}'),
			),
	],
	['body overflow', () => outbound(validBody + ' '.repeat(256 * 1024))],
])('refuses %s', async (_, request) => {
	await expect(prepareBodyPlacement(approved, request())).rejects.toMatchObject(
		{
			code: 'invalid_request',
		},
	)
})

test('rejects overlapping paths and encoded endpoints at approval time', () => {
	expect(
		bodyPlacementSchema.safeParse({
			...config,
			fields: [...config.fields, ['variables', 'updates']],
		}).success,
	).toBe(false)
	expect(
		bodyPlacementSchema.safeParse({
			...config,
			endpoint: 'https://api.example.com/resources/%2fapproved',
		}).success,
	).toBe(false)
})

test('sets only the approved key id with sealed-box output, never plaintext', async () => {
	const encrypted = bodyPlacementSchema.parse({
		...config,
		output: {
			format: 'sealed-box-base64',
			keyIdField: ['variables', 'keyId'],
			recipientKeyId: 'approved-key',
			recipientPublicKey: 'NYBy1jZYgNGu6jKa35EhODhR7SGijjt16WXQ0s0WYlQ=',
		},
	})
	const place = await prepareBodyPlacement(encrypted, outbound(validBody))
	const value = 'synthetic plaintext'
	const wire = place(value)
	expect(wire.sealed).toBe(true)
	expect(wire.body).not.toContain(value)
	const variables = JSON.parse(wire.body).variables
	expect(variables.keyId).toBe('approved-key')
	expect(wire.substitutedValues).toEqual([value, variables.updates[0].value])
	await expect(
		prepareBodyPlacement(
			encrypted,
			outbound(
				validBody.replace('"resource":', '"keyId":"caller-key","resource":'),
			),
		),
	).rejects.toMatchObject({ code: 'invalid_request' })
})
