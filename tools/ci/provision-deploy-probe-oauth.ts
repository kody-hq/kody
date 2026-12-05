#!/usr/bin/env node
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { registerOAuthClient } from '../mcp-oauth-client.ts'
import {
	exchangeProbeOAuth,
	storeProductionProbeSecret,
} from './deploy-probe-oauth.ts'

const origin = new URL('https://kody.codes')
const org = 'release-probe-7c25'
const redirectPath = '/oauth/callback'
const state = randomBytes(32).toString('base64url')
const verifier = randomBytes(32).toString('base64url')
const challenge = createHash('sha256').update(verifier).digest('base64url')
let complete: ((code: string) => void) | undefined
const authorizationCode = new Promise<string>((resolve) => {
	complete = resolve
})
const server = createServer((request, response) => {
	const url = new URL(request.url ?? '/', 'http://127.0.0.1')
	const code = url.searchParams.get('code')
	if (
		request.method !== 'GET' ||
		url.pathname !== redirectPath ||
		url.searchParams.get('state') !== state ||
		!code
	) {
		response.writeHead(400).end('Expected the OAuth callback for this run.')
		return
	}
	response
		.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
		.end(
			'Consent received. Return to the terminal for the provisioning result.',
		)
	complete?.(code)
})

await new Promise<void>((ready, fail) => {
	server.once('error', fail)
	server.listen(0, '127.0.0.1', ready)
})
const timer = AbortSignal.timeout(10 * 60 * 1000)
try {
	const address = server.address()
	if (!address || typeof address === 'string')
		throw new Error('Could not start the loopback OAuth callback.')
	const redirectUri = `http://127.0.0.1:${address.port}${redirectPath}`
	const client = await registerOAuthClient(origin.origin, {
		clientName: 'Kody production deployment probe',
		redirectUri,
	}).catch(() => {
		throw new Error('Could not register the production probe OAuth client.')
	})
	const authorize = new URL('/oauth/authorize', origin)
	authorize.search = new URLSearchParams({
		response_type: 'code',
		client_id: client.clientId,
		redirect_uri: redirectUri,
		scope: 'openid profile email',
		resource: new URL('/mcp', origin).href,
		org,
		state,
		code_challenge: challenge,
		code_challenge_method: 'S256',
	}).toString()
	console.log(
		`Open this URL on this machine, sign in as Kent, confirm @${org}, and approve:`,
	)
	console.log(authorize.href)
	const code = await Promise.race([
		authorizationCode,
		new Promise<never>((_, reject) =>
			timer.addEventListener(
				'abort',
				() => reject(new Error('OAuth consent timed out.')),
				{ once: true },
			),
		),
	])
	const tokens = await exchangeProbeOAuth(
		origin,
		{ client_id: client.clientId, client_secret: client.clientSecret },
		{
			grant_type: 'authorization_code',
			code,
			redirect_uri: redirectUri,
			code_verifier: verifier,
		},
	)
	if (!tokens.refreshToken)
		throw new Error('Kody did not return a production probe refresh grant.')
	await storeProductionProbeSecret(
		'DEPLOY_PROBE_MCP_CLIENT_ID',
		client.clientId,
	)
	await storeProductionProbeSecret(
		'DEPLOY_PROBE_MCP_CLIENT_SECRET',
		client.clientSecret,
	)
	await storeProductionProbeSecret(
		'DEPLOY_PROBE_MCP_REFRESH_TOKEN',
		tokens.refreshToken,
	)
	console.log(
		'Stored the production MCP OAuth client and refresh grant. No token was printed.',
	)
} finally {
	server.close()
}
