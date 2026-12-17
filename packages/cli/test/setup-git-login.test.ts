import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { loadStoredApiToken } from '../src/api-token-store.js'
import { runCli } from '../src/cli.js'
import { setupGitDefaultScopes } from '../src/setup-git.js'
import {
	createFileBackend,
	fileStorePath,
	saveCredentials,
} from '../src/store.js'

const apiUrl = 'https://api.setup-git-login-cli.test'
const mcpUrl = 'https://login-setup-git.test/mcp'
const redeemedToken = `kody_at_${'r'.repeat(20)}_${'S'.repeat(43)}`

type Recorded = { url: string; authorization: string | null; body: unknown }

const openApiDocument = {
	paths: {
		'/v1/tokens/bootstrap': { post: { operationId: 'cliCredentialBootstrap' } },
		'/v1/tokens/current': { get: { operationId: 'tokenGetCurrent' } },
	},
}

const redeemResponse = {
	token: redeemedToken,
	token_type: 'Bearer',
	id: 'tok_setup_git_login',
	name: 'kody-cli-bootstrap',
	scopes: [...setupGitDefaultScopes],
	status: 'active',
	idle_ttl_seconds: 1_209_600,
	expires_at: '2026-10-27T19:00:00.000Z',
	max_expires_at: '2027-01-11T19:00:00.000Z',
	created_via: 'cli-bootstrap',
	org_binding: 'user',
}

async function withCliEnv<T>(
	fetchStub: (
		url: string,
		init: RequestInit | undefined,
	) => Promise<Response> | Response,
	run: (ctx: { home: string; requests: Array<Recorded> }) => Promise<T>,
): Promise<T> {
	const home = mkdtempSync(join(tmpdir(), 'kody-cli-setup-git-login-'))
	const saved = {
		HOME: process.env.HOME,
		XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
		KODY_API_TOKEN: process.env.KODY_API_TOKEN,
		KODY_MCP_URL: process.env.KODY_MCP_URL,
		KODY_API_URL: process.env.KODY_API_URL,
		GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
		GIT_CONFIG_SYSTEM: process.env.GIT_CONFIG_SYSTEM,
	}
	process.env.HOME = home
	process.env.XDG_CONFIG_HOME = home
	process.env.GIT_CONFIG_GLOBAL = join(home, 'gitconfig')
	process.env.GIT_CONFIG_SYSTEM = '/dev/null'
	delete process.env.KODY_API_TOKEN
	delete process.env.KODY_MCP_URL
	delete process.env.KODY_API_URL
	const requests: Array<Recorded> = []
	const previousFetch = globalThis.fetch
	globalThis.fetch = (async (
		input: Parameters<typeof fetch>[0],
		init?: RequestInit,
	) => {
		const url = input instanceof Request ? input.url : String(input)
		const headers = new Headers(
			input instanceof Request ? input.headers : init?.headers,
		)
		const rawBody = typeof init?.body === 'string' ? init.body : null
		requests.push({
			url,
			authorization: headers.get('authorization'),
			body: rawBody ? JSON.parse(rawBody) : null,
		})
		return fetchStub(url, init)
	}) as typeof fetch
	try {
		return await run({ home, requests })
	} finally {
		globalThis.fetch = previousFetch
		for (const [key, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[key]
			else process.env[key] = value
		}
	}
}

function requestPath(url: string): string {
	return new URL(url).pathname
}

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' },
	})
}

function saveLogin(url: string) {
	saveCredentials(
		{
			version: 1,
			mcpUrl: url,
			org: 'test-org',
			resource: url,
			authorizationServerUrl: new URL(url).origin,
			clientId: 'client-1',
			accessToken: 'kody_at_login_session',
			tokenType: 'bearer',
			expiresAt: Date.now() + 120_000,
			scope: 'org:execute package:write',
			apiUrl,
		},
		createFileBackend(fileStorePath(url, undefined, apiUrl)),
	)
}

async function capture(args: Array<string>, stdinText?: string) {
	let stdout = ''
	let stderr = ''
	const code = await runCli(args, {
		...(stdinText !== undefined ? { stdin: Readable.from([stdinText]) } : {}),
		stdout: (text) => (stdout += text),
		stderr: (text) => (stderr += text),
	})
	return { code, stdout, stderr }
}

test('auth setup-git after kody login uses the login credential and never mints', async () => {
	await withCliEnv(
		(url) => {
			if (requestPath(url).endsWith('/openapi.json'))
				return json(openApiDocument)
			if (url.includes('/v1/tokens/current')) {
				return json({
					id: 'tok_login_device',
					org_binding: 'user',
					scopes: [...setupGitDefaultScopes],
					expires_at: redeemResponse.expires_at,
				})
			}
			return json({ error: { code: 'not_found', message: url } }, 404)
		},
		async ({ home, requests }) => {
			saveLogin(mcpUrl)
			assert.equal(process.env.KODY_API_TOKEN, undefined)

			const result = await capture([
				'auth',
				'setup-git',
				'--mcp-url',
				mcpUrl,
				'--api-url',
				apiUrl,
			])
			assert.equal(result.code, 0, result.stderr || result.stdout)
			assert.match(result.stdout, /Git HTTPS credential helper installed/)
			assert.match(
				result.stdout,
				/credential: saved CLI credential tok_login_device \(org_binding=user\)/,
			)
			assert.doesNotMatch(result.stdout, /kody_at_|kody_bc_/)
			assert.ok(
				requests.every(
					(request) =>
						!requestPath(request.url).includes('/v1/tokens/bootstrap'),
				),
			)
			const current = requests.find((request) =>
				request.url.includes('/v1/tokens/current'),
			)
			assert.equal(current?.authorization, 'Bearer kody_at_login_session')
			assert.equal(loadStoredApiToken(apiUrl), null)

			const gitconfig = readFileSync(join(home, 'gitconfig'), 'utf8')
			assert.match(gitconfig, /https:\/\/login-setup-git\.test/)
			assert.match(gitconfig, /git-credential/)
			assert.match(
				gitconfig,
				new RegExp(
					`--mcp-url ${mcpUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} --api-url ${apiUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
				),
			)
			assert.match(gitconfig, /useHttpPath|usehttppath/i)
		},
	)
})

test('git-credential get with preview --mcp-url/--api-url returns preview credentials when KODY_MCP_URL is unset', async () => {
	const previewMcp = 'https://kody-pr-1234.kody-a99.workers.dev/mcp'
	const previewApi = 'https://kody-pr-1234-api.kody-a99.workers.dev'
	const previewToken = `kody_at_${'v'.repeat(20)}_${'W'.repeat(43)}`
	const prodToken = `kody_at_${'p'.repeat(20)}_${'Z'.repeat(43)}`
	await withCliEnv(
		(url) => json({ error: { code: 'unexpected', message: url } }, 500),
		async () => {
			saveCredentials(
				{
					version: 1,
					mcpUrl: 'https://kody.codes/mcp',
					org: 'prod-org',
					resource: 'https://kody.codes/mcp',
					authorizationServerUrl: 'https://kody.codes',
					clientId: 'client-prod',
					accessToken: prodToken,
					tokenType: 'bearer',
					expiresAt: Date.now() + 2 * 60 * 60 * 1000,
					scope: 'package:read package:write',
					apiUrl: 'https://api.kody.codes',
				},
				createFileBackend(
					fileStorePath(
						'https://kody.codes/mcp',
						undefined,
						'https://api.kody.codes',
					),
				),
			)
			saveCredentials(
				{
					version: 1,
					mcpUrl: previewMcp,
					org: 'test-org',
					resource: previewMcp,
					authorizationServerUrl: new URL(previewMcp).origin,
					clientId: 'client-preview',
					accessToken: previewToken,
					tokenType: 'bearer',
					expiresAt: Date.now() + 2 * 60 * 60 * 1000,
					scope: 'package:read package:write',
					apiUrl: previewApi,
				},
				createFileBackend(fileStorePath(previewMcp, undefined, previewApi)),
			)
			assert.equal(process.env.KODY_MCP_URL, undefined)
			assert.equal(process.env.KODY_API_URL, undefined)

			const result = await capture(
				[
					'git-credential',
					'--mcp-url',
					previewMcp,
					'--api-url',
					previewApi,
					'get',
				],
				'protocol=https\nhost=kody-pr-1234.kody-a99.workers.dev\npath=@test-org/pkg.git\n\n',
			)
			assert.equal(result.code, 0, result.stderr || result.stdout)
			assert.equal(result.stdout, `username=x\npassword=${previewToken}\n`)
		},
	)
})
