#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { parseArgs } from 'node:util'
import { registerOAuthClient } from '../mcp-oauth-client.ts'
import { isExecutedDirectly } from '../node-runtime.ts'
import {
	checkProductionProbeBot,
	exchangeProbeOAuth,
	productionProbeSettingExists,
	startProductionProbeMeasurement,
	storeProductionProbeSecret,
} from './deploy-probe-oauth.ts'

const origin = new URL('https://kody.codes')
const org = 'release-probe-7c25'
const apiOrigin = 'https://api.kody.codes'
const botOrg = 'kody'
const redirectPath = '/oauth/callback'
const oauthNames = [
	'DEPLOY_PROBE_MCP_CLIENT_ID',
	'DEPLOY_PROBE_MCP_CLIENT_SECRET',
	'DEPLOY_PROBE_MCP_REFRESH_TOKEN',
] as const
const apiTokenName = 'DEPLOY_PROBE_API_TOKEN'
const botTokenName = 'DEPLOY_KODY_API_TOKEN'
const importName = 'DEPLOY_PROBE_PACKAGE_IMPORT'
const measurementName = 'DEPLOY_PROBE_MEASUREMENT_START'

type TokenInput = { name: string; scopes: Array<string> }
type Identity = { user_id?: string; org?: { slug?: string } }

function cliApi(operation: string, workspace: string, params = {}) {
	const result = spawnSync(
		process.execPath,
		[
			'--import',
			'tsx',
			'packages/cli/src/bin.ts',
			'api',
			operation,
			'--org',
			workspace,
			'--mcp-url',
			new URL('/mcp', origin).href,
			'--api-url',
			apiOrigin,
			'--params-file',
			'-',
		],
		{
			input: JSON.stringify(params),
			encoding: 'utf8',
			stdio: ['pipe', 'pipe', 'ignore'],
			timeout: 30_000,
		},
	)
	if (result.status !== 0)
		throw new Error(
			`Kody ${operation} failed in @${workspace}; check the saved CLI login and permissions.`,
		)
	try {
		return JSON.parse(result.stdout) as unknown
	} catch {
		throw new Error(`Kody ${operation} did not return valid JSON.`)
	}
}

export function mintOrgToken(
	workspace: string,
	input: TokenInput,
	api = cliApi,
) {
	const identity = api('metaGetCurrentUser', workspace) as Identity | null
	if (identity?.org?.slug !== workspace)
		throw new Error(`The CLI login must act in @${workspace} on the server.`)
	if (workspace === org) {
		const membership = api('orgMemberList', org) as {
			members?: Array<{ user_id: string; role: string }>
		}
		if (
			!identity.user_id ||
			!membership.members?.some(
				(member) =>
					member.user_id === identity.user_id && member.role === 'owner',
			)
		)
			throw new Error(
				`Sign in as an Owner of @${org} to mint the probe API token.`,
			)
	}
	const result = api('tokenCreate', workspace, {
		...input,
		org_binding: 'org',
		lifetime: 'long',
	}) as { org_binding?: string; token?: string } | null
	if (result?.org_binding !== 'org' || !result.token)
		throw new Error(
			`Kody did not return an org-bound API token for @${workspace}.`,
		)
	return result.token
}

async function consent() {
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
			`Open this URL on this machine, sign in as the probe org Owner (publishtest), confirm @${org}, and approve:`,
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
		return [client.clientId, client.clientSecret, tokens.refreshToken] as const
	} finally {
		server.close()
	}
}

const production = {
	exists: productionProbeSettingExists,
	mintOrgToken,
	checkBot: checkProductionProbeBot,
	storeSecret: storeProductionProbeSecret,
	consent,
	startMeasurement: startProductionProbeMeasurement,
	now: () => new Date(),
	report: console.log,
}

export async function provisionProductionProbe(
	input: {
		packageImport?: string
		replaceOAuth?: boolean
		skipOAuth: boolean
		startMeasurement: boolean
	},
	ops = production,
) {
	if (input.skipOAuth && input.replaceOAuth)
		throw new Error('Use either --skip-oauth or --replace-oauth, not both.')
	const has = (name: string, kind: 'secret' | 'variable' = 'secret') => {
		const exists = ops.exists(name, kind)
		if (exists) ops.report(`Skipped existing production ${kind} ${name}.`)
		return exists
	}
	let needsConsent = true
	if (!input.replaceOAuth) {
		const oauthStored = oauthNames.map((name) => has(name))
		needsConsent = !oauthStored.every(Boolean)
		if (needsConsent && (input.skipOAuth || oauthStored.some(Boolean)))
			throw new Error(
				'The production MCP OAuth secret set is incomplete. Use --replace-oauth to replace all three together; do not mix OAuth grants.',
			)
	}
	const hasImporter = has(importName)
	const packageImport = input.packageImport
	if (
		!hasImporter &&
		(!packageImport ||
			!/^kody:@release-probe-7c25\/[a-z\d][a-z\d-]*(?:\/[a-z\d][a-z\d-]*)*$/.test(
				packageImport,
			))
	)
		throw new Error(
			'Pass --package-import with the saved @release-probe-7c25 importer specifier.',
		)
	const store = async (name: string, value: string) => {
		await ops.storeSecret(name, value)
		ops.report(`Stored production secret ${name}.`)
	}
	if (!has(botTokenName)) {
		const token = ops.mintOrgToken(botOrg, {
			name: 'Production deployment probe GitHub bot',
			scopes: ['org:execute', 'package:execute', 'integration:use'],
		})
		ops.checkBot(token)
		await store(botTokenName, token)
	}
	if (!has(apiTokenName))
		await store(
			apiTokenName,
			ops.mintOrgToken(org, {
				name: 'Production deployment probe public API',
				scopes: ['org:execute', 'package:read', 'package:execute'],
			}),
		)
	if (!hasImporter && packageImport) await store(importName, packageImport)
	if (needsConsent) {
		const values = await ops.consent()
		for (const [index, name] of oauthNames.entries())
			await store(name, values[index]!)
		ops.report(
			'Stored the production MCP OAuth client and refresh grant. No token was printed.',
		)
	}
	if (input.startMeasurement && !has(measurementName, 'variable')) {
		ops.startMeasurement(ops.now().toISOString())
		ops.report(`Stored production variable ${measurementName}.`)
	}
}

if (isExecutedDirectly(import.meta.url)) {
	try {
		const { values } = parseArgs({
			options: {
				'package-import': { type: 'string' },
				'replace-oauth': { type: 'boolean', default: false },
				'skip-oauth': { type: 'boolean', default: false },
				'start-measurement': { type: 'boolean', default: false },
			},
		})
		if (process.env.KODY_API_TOKEN || process.env.DEPLOY_KODY_API_TOKEN)
			throw new Error(
				'Unset KODY_API_TOKEN and DEPLOY_KODY_API_TOKEN; this helper uses the two saved CLI logins.',
			)
		await provisionProductionProbe({
			...(values['package-import']
				? { packageImport: values['package-import'] }
				: {}),
			replaceOAuth: values['replace-oauth'],
			skipOAuth: values['skip-oauth'],
			startMeasurement: values['start-measurement'],
		})
	} catch (error) {
		console.error(
			error instanceof Error
				? error.message
				: 'Production probe provisioning failed.',
		)
		process.exitCode = 1
	}
}
