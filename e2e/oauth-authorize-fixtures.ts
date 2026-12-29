import { createHash, randomBytes } from 'node:crypto'
import { expect, type APIRequestContext } from '@playwright/test'

export const callbackRedirectUri = 'https://example.com/oauth/callback'

function createS256CodeChallenge(verifier: string) {
	return createHash('sha256').update(verifier).digest('base64url')
}

export function createCodeVerifier() {
	return randomBytes(32).toString('base64url')
}

export async function registerPublicClient(
	request: APIRequestContext,
	name = 'E2E GitHub Authorize Client',
) {
	const response = await request.post('/oauth/register', {
		data: {
			redirect_uris: [callbackRedirectUri],
			client_name: name,
			token_endpoint_auth_method: 'none',
			grant_types: ['authorization_code', 'refresh_token'],
			response_types: ['code'],
		},
	})
	expect(response.ok()).toBeTruthy()
	const payload = (await response.json()) as { client_id: string }
	expect(payload.client_id).toBeTruthy()
	return payload.client_id
}

export function buildAuthorizePath(input: {
	clientId: string
	verifier: string
	state: string
	prompt?: string
}) {
	const params = new URLSearchParams({
		response_type: 'code',
		client_id: input.clientId,
		redirect_uri: callbackRedirectUri,
		scope: 'profile email',
		code_challenge: createS256CodeChallenge(input.verifier),
		code_challenge_method: 'S256',
		state: input.state,
	})
	if (input.prompt) params.set('prompt', input.prompt)
	return `/oauth/authorize?${params.toString()}`
}
