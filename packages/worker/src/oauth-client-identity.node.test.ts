import { expect, test } from 'vitest'
import {
	describeOAuthClientForConsent,
	findReservedClientNameField,
	isReservedKodyClientName,
	screenOAuthClientRegistration,
} from './oauth-client-identity.ts'

const origin = 'https://kody.codes'
const cliClientId = 'https://kody.codes/oauth/cli-client-metadata.json'

test('Kody names are reserved however they are spelled', () => {
	const reserved = [
		'@kodycodes/cli',
		'Kody CLI',
		'kody-cli',
		'＠KodyCodes／CLI',
		'Kody',
		'kodycodes.com CLI',
	]
	expect(reserved.filter((name) => !isReservedKodyClientName(name))).toEqual([])
	const allowed = ['Claude', 'Cursor', 'Kody Home Connector', 'Cody']
	expect(allowed.filter((name) => isReservedKodyClientName(name))).toEqual([])
	expect(findReservedClientNameField({ 'client_name#ja': 'Kody CLI' })).toBe(
		'client_name#ja',
	)
	expect(findReservedClientNameField({ client_name: 'Claude' })).toBeNull()
})

test('only the official CLI metadata URL on this origin is labelled Kody CLI', () => {
	expect(
		describeOAuthClientForConsent({
			clientId: cliClientId,
			clientName: '@kodycodes/cli',
			origin,
		}),
	).toEqual({ name: 'Kody CLI', verification: 'kody', host: null })
	expect(
		describeOAuthClientForConsent({
			clientId: 'dcr-client-id',
			clientName: '@kodycodes/cli',
			origin,
		}),
	).toEqual({ name: 'Unverified app', verification: 'unverified', host: null })
	expect(
		describeOAuthClientForConsent({
			clientId: 'https://evil.example/oauth/client.json',
			clientName: 'Kody CLI',
			origin,
		}),
	).toEqual({
		name: 'evil.example',
		verification: 'domain',
		host: 'evil.example',
	})
	expect(
		describeOAuthClientForConsent({
			clientId: 'https://heykody.dev/oauth/cli-client-metadata.json',
			clientName: '@kodycodes/cli',
			origin,
		}).verification,
	).toBe('domain')
	expect(
		describeOAuthClientForConsent({
			clientId: 'dcr-client-id',
			clientName: 'Claude',
			origin,
		}),
	).toEqual({ name: 'Claude', verification: 'unverified', host: null })
})

function registrationRequest(body: string) {
	return new Request('https://kody.codes/oauth/register', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body,
	})
}

test('registration screening rejects reserved names and passes the body on otherwise', async () => {
	const rejected = await screenOAuthClientRegistration(
		registrationRequest(JSON.stringify({ client_name: '@kodycodes/cli' })),
	)
	expect('response' in rejected && rejected.response.status).toBe(400)
	if ('response' in rejected) {
		await expect(rejected.response.json()).resolves.toMatchObject({
			error: 'invalid_client_metadata',
		})
	}

	const body = JSON.stringify({ client_name: 'Claude' })
	const allowed = await screenOAuthClientRegistration(registrationRequest(body))
	expect('request' in allowed).toBe(true)
	if ('request' in allowed) {
		await expect(allowed.request.text()).resolves.toBe(body)
	}

	const invalid = await screenOAuthClientRegistration(
		registrationRequest('not json'),
	)
	if (!('request' in invalid)) throw new Error('expected pass-through')
	await expect(invalid.request.text()).resolves.toBe('not json')
})
