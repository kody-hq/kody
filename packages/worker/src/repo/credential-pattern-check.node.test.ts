import { expect, test } from 'vitest'
import { durablePublishRefusalReason } from '#worker/package-runtime/durable-publish-result.ts'
import { buildCredentialPatternCheck } from './credential-pattern-check.ts'

const hintsHeading = 'Credential migration options (ADR 0068):'
const injectHint =
	"- Header, query, or basic auth placeholders: a Key with an inject (credentialUpdate) can be opened with credential(key), and its client places the value and sends it only to the Key's hosts."
const oauthHint =
	'- Integration token headers: credential(key) for an OAuth connection sends Authorization: Bearer and refreshes the token for you.'
const loginHint =
	'- Password or token exchange bodies: a login credential (secretSet kind "login") runs the exchange on the host and places the session token.'

function manifest(kody: Record<string, unknown> = {}) {
	return JSON.stringify({
		name: '@kody/hints',
		exports: { '.': './src/index.ts' },
		kody: { id: 'hints', description: 'Hints test.', ...kody },
	})
}

async function check(source: string, kody: Record<string, unknown> = {}) {
	return await buildCredentialPatternCheck({
		'package.json': manifest(kody),
		'src/index.ts': source,
	})
}

function hintLines(text: string) {
	const lines = text.split('\n')
	const index = lines.indexOf(hintsHeading)
	return index === -1 ? [] : lines.slice(index)
}

test('buildCredentialPatternCheck hard-fails non-literal createAuthenticatedFetch', async () => {
	const result = await check(
		'export const run = (name: string) => createAuthenticatedFetch(name)',
	)
	expect(result.ok).toBe(false)
	expect(result.message).toMatch(/Credential stamp publish gate/)
	expect(result.message).toMatch(/Publish failed/)
	expect(result.message).toMatch(/Declare each need in kody.credentials/)
	expect(result.message).toMatch(/credentials call map/)
})

test('buildCredentialPatternCheck auto-writes missing keys and fails without descriptions', async () => {
	const result = await check(
		"export const send = () => fetch('https://api.example.com', { headers: { Authorization: 'Bearer {{secret:TOKEN}}' } })",
	)
	expect(result.ok).toBe(false)
	expect(result.stampKeys).toEqual(['TOKEN'])
	expect(result.message).toMatch(/missing a description/)
	expect(result.message).toMatch(/Missing kody.credentials keys/)
	expect(result.message).not.toMatch(/Auto-wrote/)
	const parsed = JSON.parse(result.sourceFiles['package.json']!) as {
		kody: { credentials: Record<string, unknown> }
	}
	expect(parsed.kody.credentials.TOKEN).toEqual({})
})

test('buildCredentialPatternCheck passes when literal uses have descriptions', async () => {
	const result = await check(
		"export const send = () => fetch('https://api.example.com', { headers: { Authorization: 'Bearer {{secret:TOKEN}}' } })",
		{
			credentials: {
				TOKEN: { kind: 'secret', description: 'API token.' },
			},
		},
	)
	expect(result.ok).toBe(true)
	expect(result.stampKeys).toEqual(['TOKEN'])
	expect(result.message).toMatch(/Credential stamp keys \(sorted\): TOKEN/)
	expect(result.message).toMatch(/deprecated/i)
})

test('oauth hints are only Authorization Bearer integration headers', async () => {
	// Undeclared slots fail the stamp gate on missing descriptions; hints still
	// appear on the failure message for undeclared placements.
	const otherShapes = await check(
		"export const send = () => fetch('https://api.example.com', { headers: { 'X-Token': '{{integration-token:github}}', Authorization: 'Token {{integration-token:gitlab}}', 'X-Api-Key': '{{secret:KEY}}' } })",
	)
	expect(otherShapes.ok).toBe(false)
	expect(hintLines(otherShapes.message)).toEqual([hintsHeading, injectHint])

	const bearer = await check(
		"export const gh = () => fetch('https://api.github.com/user', { headers: { Authorization: 'Bearer {{integration-token:github}}', 'X-Token': '{{integration-token:github}}' } })",
	)
	expect(bearer.ok).toBe(false)
	expect(hintLines(bearer.message)).toEqual([hintsHeading, oauthHint])
})

test('secret-basic pairs do not get an inject hint', async () => {
	const pair = await check(
		"export const send = () => fetch('https://api.example.com', { headers: { Authorization: 'Basic {{secret-basic:username=USER,password=PASS}}' } })",
	)
	expect(pair.ok).toBe(false)
	expect(hintLines(pair.message)).toEqual([])
})

test('login hints require an exchange endpoint and an exact credential field', async () => {
	const exchange = await check(
		"export const login = () => fetch('https://api.example.com/oauth/token', { method: 'POST', body: JSON.stringify({ pass: '{{secret:PASSWORD}}', refreshToken: '{{secret:REFRESH}}', client_secret: '{{secret:CLIENT}}' }) })",
	)
	expect(exchange.ok).toBe(false)
	expect(hintLines(exchange.message)).toEqual([hintsHeading, loginHint])

	const createSession = await check(
		"export const login = () => fetch('https://bsky.social/xrpc/com.atproto.server.createSession', { method: 'POST', body: JSON.stringify({ identifier: 'me.example.com', password: '{{secret:blueskyAppPassword}}' }) })",
		{
			credentials: {
				blueskyAppPassword: {
					kind: 'secret',
					description: 'Bluesky app password.',
				},
			},
		},
	)
	expect(hintLines(createSession.message)).toEqual([])
	const undeclared = await check(
		"export const login = () => fetch('https://bsky.social/xrpc/com.atproto.server.createSession', { method: 'POST', body: JSON.stringify({ identifier: 'me.example.com', password: '{{secret:blueskyAppPassword}}' }) })",
	)
	expect(undeclared.ok).toBe(false)
	expect(hintLines(undeclared.message)).toEqual([hintsHeading, loginHint])

	const notASession = await check(
		"export const send = () => fetch('https://bsky.social/xrpc/app.bsky.feed.createSessionLog', { method: 'POST', body: JSON.stringify({ password: '{{secret:PASSWORD}}' }) })",
	)
	expect(hintLines(notASession.message)).toEqual([])
})

test('hints skip placeholders a declared slot of the same kind already covers', async () => {
	const covered = await check(
		[
			"export const send = () => fetch('https://api.example.com', { headers: { Authorization: 'Bearer {{secret:TOKEN}}' } })",
			"export const gh = () => fetch('https://api.github.com/user', { headers: { Authorization: 'Bearer {{integration-token:github}}' } })",
		].join('\n'),
		{
			credentials: {
				TOKEN: { kind: 'secret', provider: 'api', description: 'API token.' },
				github: { kind: 'oauth', provider: 'github', description: 'GitHub.' },
			},
		},
	)
	expect(covered.ok).toBe(true)
	expect(hintLines(covered.message)).toEqual([])
})

const signingHint =
	'- Signing (secretJwtSign or signature key material): a signing credential (secretSet kind "signing") signs through credential(key).sign() without exposing the key.'

test('declared signing keys do not get a signing hint from jwtSignCalls', async () => {
	const covered = await check(
		"export const sign = () => kody.secretJwtSign({ private_key_secret_name: 'KEY', claims: {} })",
		{
			credentials: {
				KEY: { kind: 'secret', description: 'Signing key.' },
			},
		},
	)
	expect(covered.ok).toBe(true)
	expect(hintLines(covered.message)).toEqual([])
})

test('secretJwtSign with a non-literal key name fails the stamp gate', async () => {
	const dynamic = await check(
		[
			"const keyName = 'APNS_KEY'",
			'export const sign = () => kody.secretJwtSign({ private_key_secret_name: keyName, claims: {} })',
		].join('\n'),
	)
	expect(dynamic.ok).toBe(false)
	expect(dynamic.message).toMatch(/non-literal/)
	expect(hintLines(dynamic.message)).toEqual([hintsHeading, signingHint])
})

test('large kody.app.assets client bundle does not fail the publish gate', async () => {
	const chunk =
		'function x(){eval("1");new Function("return 1");import(n);return 1}'
	const largeClient = `${chunk};`.repeat(
		Math.ceil((1.7 * 1024 * 1024) / (chunk.length + 1)),
	)
	const started = performance.now()
	const result = await buildCredentialPatternCheck({
		'package.json': JSON.stringify({
			name: '@kody/world-like',
			exports: { '.': './src/server.ts' },
			kody: {
				id: 'world-like',
				description: 'Large asset regression.',
				app: { entry: './src/server.ts', assets: './public' },
				credentials: {
					API_KEY: { kind: 'secret', description: 'API key.' },
				},
			},
		}),
		'src/server.ts': [
			"import { credential } from 'kody:runtime'",
			'export default {',
			'  async fetch() {',
			'    await credential("API_KEY")',
			'    return new Response("ok")',
			'  },',
			'}',
		].join('\n'),
		'public/client/main.js': largeClient,
	})
	const elapsedMs = performance.now() - started
	expect(result.ok).toBe(true)
	expect(result.stampKeys).toEqual(['API_KEY'])
	expect(result.message).not.toMatch(/server_eval|eval|new Function/)
	expect(elapsedMs).toBeLessThan(2_000)
})

test('manifest-only secretMounts is an ok compat note', async () => {
	const result = await check(
		[
			"import { credential } from 'kody:runtime'",
			'export default async function wake() {',
			'  return await credential("wakeToken")',
			'}',
		].join('\n'),
		{
			credentials: {
				wakeToken: { kind: 'secret', description: 'Wake token.' },
			},
			secretMounts: {
				wakeToken: { name: 'wakeToken', scope: 'package' },
			},
		},
	)
	expect(result.ok).toBe(true)
	expect(result.message).not.toMatch(/Publish failed/)
})

test('packageSecrets.get still fails the stamp gate when secretMounts remain', async () => {
	const result = await check(
		[
			"import { packageSecrets } from 'kody:runtime'",
			'export default async function wake() {',
			'  return await packageSecrets.get("wakeToken")',
			'}',
		].join('\n'),
		{
			credentials: {
				wakeToken: { kind: 'secret', description: 'Wake token.' },
			},
			secretMounts: {
				wakeToken: { name: 'wakeToken', scope: 'package' },
			},
		},
	)
	expect(result.ok).toBe(false)
	expect(result.message).toMatch(/packageSecrets\.get/)
	expect(result.message).toMatch(/Publish failed/)
})

test('server_eval-only failures skip the credential declaration guidance', async () => {
	const result = await buildCredentialPatternCheck({
		'package.json': manifest(),
		'src/index.ts':
			'export default async (r: { module: string }) => import(r.module)',
	})
	expect(result.ok).toBe(false)
	expect(result.message).toMatch(/^Credential stamp publish gate/)
	expect(result.message).toMatch(/non-literal specifier/)
	expect(result.message).toMatch(/statically analyzable/)
	expect(result.message).not.toMatch(/Declare each need in kody.credentials/)
	expect(result.message).not.toMatch(/Fix: declare every need/)
})

test('a stamp gate refusal leads with its items, so a run summary names every missing key', async () => {
	const keys = ['demo-login', 'second-key', 'third-key']
	const result = await check(
		`import { credential } from 'kody:runtime'\nexport const login = async () => [${keys.map((key) => `await credential('${key}')`).join(', ')}]`,
	)
	expect(result.ok).toBe(false)
	const lines = result.message.split('\n')
	expect(lines.slice(0, 2)).toEqual([
		'Credential stamp publish gate (issue #3836 phase 1):',
		'Publish failed. Fix each item below, then publish again.',
	])
	expect(lines[2]).toMatch(/^- /)
	const summary = durablePublishRefusalReason({
		status: 'checks_failed',
		failed_checks: [result],
	})
	for (const key of keys) expect(summary).toContain(key)
})
