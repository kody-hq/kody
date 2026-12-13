import { expect, test } from 'vitest'
import { createOpenApiTestHarness as createApi } from '#worker/test-support/open-api-http.ts'

const exchangeBody = {
	grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
	subject_token: 'eyJhbGciOiJSUzI1NiJ9.e30.sig',
	subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
	org: 'api-user',
	profile: 'release-bot',
}

test('the OIDC token exchange is listed without Bearer security', async () => {
	const api = await createApi()
	const doc = await api.call('GET', '/openapi.json')
	const paths = doc.body.paths as
		| Record<string, { post?: { operationId?: string; security?: unknown } }>
		| undefined
	const operation = paths?.['/v1/oidc/token']?.post
	expect(operation?.operationId).toBe('oidcTokenExchange')
	expect(operation?.security).toEqual([])
})

test('the exchange refuses a Bearer token, since the CI JWT is the credential', async () => {
	const api = await createApi()
	const token = await api.mint(['org:read'])
	const response = await api.call('POST', '/v1/oidc/token', {
		token,
		body: exchangeBody,
	})
	expect(response.status).toBe(400)
	expect(response.body.error?.message).toMatch(/Authorization/)
})

test('the exchange validates the RFC 8693 request shape', async () => {
	const api = await createApi()
	const wrongGrant = await api.call('POST', '/v1/oidc/token', {
		body: { ...exchangeBody, grant_type: 'client_credentials' },
	})
	expect(wrongGrant.status).toBe(400)
	const missingToken = await api.call('POST', '/v1/oidc/token', {
		body: { ...exchangeBody, subject_token: undefined },
	})
	expect(missingToken.status).toBe(400)
})

test('without a Bearer, an unknown profile is refused as unauthorized', async () => {
	const api = await createApi()
	const response = await api.call('POST', '/v1/oidc/token', {
		body: exchangeBody,
	})
	expect(response.status).toBe(401)
	expect(response.body.error?.code).toBe('unauthorized')
	expect(JSON.stringify(response.body)).not.toContain(
		exchangeBody.subject_token,
	)
})
