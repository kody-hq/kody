import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
	loadStoredApiToken,
	saveStoredApiToken,
} from '../src/api-token-store.js'
import { refreshStoredCredentials } from '../src/auth.js'
import { runCli } from '../src/cli.js'
import { defaultApiUrl, defaultMcpUrl } from '../src/defaults.js'
import { authRemoveGit } from '../src/setup-git.js'
import {
	accountForMcpUrl,
	createFileBackend,
	fileStorePath,
	listStoredOrgs,
	loadCredentialStore,
	loadCredentials,
	parseCredentialStore,
	saveCredentials,
	saveInteractiveLogin,
	setActiveCredentialAccount,
	withCredentialAccount,
	type StoredCredentials,
} from '../src/store.js'

const previewApiUrl = 'https://pr-1234-api.example.workers.dev'
const previewMcpUrl = 'https://pr-1234.example.workers.dev/mcp'
const bootstrapCode = `kody_bc_${'a'.repeat(16)}_${'B'.repeat(32)}`

function sampleCreds(
	overrides: Partial<StoredCredentials> = {},
): StoredCredentials {
	return {
		version: 1,
		mcpUrl: defaultMcpUrl,
		org: 'prod-alpha',
		resource: defaultMcpUrl,
		authorizationServerUrl: 'https://kody.codes',
		clientId: 'https://kody.codes/oauth/cli-client-metadata.json',
		accessToken: 'kody_at_prod_alpha_token',
		tokenType: 'bearer',
		expiresAt: Date.now() + 3_600_000,
		scope: 'org:execute package:read',
		apiUrl: defaultApiUrl,
		orgBinding: 'user',
		...overrides,
	}
}

async function withIsolatedHome<T>(
	run: (home: string) => Promise<T>,
): Promise<T> {
	const home = mkdtempSync(join(tmpdir(), 'kody-api-host-iso-'))
	const saved = {
		HOME: process.env.HOME,
		XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
		APPDATA: process.env.APPDATA,
		KODY_CLI_CREDENTIAL_STORE: process.env.KODY_CLI_CREDENTIAL_STORE,
		KODY_API_TOKEN: process.env.KODY_API_TOKEN,
		KODY_MCP_URL: process.env.KODY_MCP_URL,
		KODY_API_URL: process.env.KODY_API_URL,
		KODY_ORG: process.env.KODY_ORG,
	}
	process.env.HOME = home
	process.env.XDG_CONFIG_HOME = home
	process.env.APPDATA = home
	process.env.KODY_CLI_CREDENTIAL_STORE = 'file'
	delete process.env.KODY_API_TOKEN
	delete process.env.KODY_MCP_URL
	delete process.env.KODY_API_URL
	delete process.env.KODY_ORG
	try {
		return await run(home)
	} finally {
		for (const [key, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[key]
			else process.env[key] = value
		}
	}
}

async function captureCli(args: Array<string>) {
	let stdout = ''
	let stderr = ''
	const code = await runCli(args, {
		stdout: (text) => {
			stdout += text
		},
		stderr: (text) => {
			stderr += text
		},
	})
	return { code, stdout, stderr }
}

test('store keys production at legacy path and non-production per API host', () => {
	assert.equal(
		accountForMcpUrl(defaultMcpUrl, defaultApiUrl),
		'cli:https://kody.codes',
	)
	assert.equal(
		accountForMcpUrl(defaultMcpUrl, previewApiUrl),
		`cli:${previewApiUrl}`,
	)
	assert.ok(
		fileStorePath(defaultMcpUrl, '/tmp/home', defaultApiUrl).endsWith(
			'credentials-kody.codes.json',
		),
	)
	assert.ok(
		fileStorePath(defaultMcpUrl, '/tmp/home', previewApiUrl).endsWith(
			'credentials-pr-1234-api.example.workers.dev.json',
		),
	)
})

test('preview auth bootstrap leaves production credentials and activeOrg untouched', async () => {
	await withIsolatedHome(async (home) => {
		saveCredentials(
			sampleCreds({
				org: 'prod-alpha',
				accessToken: 'kody_at_prod_alpha',
				apiUrl: defaultApiUrl,
			}),
		)
		saveCredentials(
			sampleCreds({
				org: 'prod-beta',
				accessToken: 'kody_at_prod_beta',
				apiUrl: defaultApiUrl,
			}),
			undefined,
			undefined,
			{ activate: false, apiUrl: defaultApiUrl },
		)

		const prodPath = fileStorePath(defaultMcpUrl, home, defaultApiUrl)
		const previewPath = fileStorePath(defaultMcpUrl, home, previewApiUrl)
		const prodBefore = readFileSync(prodPath, 'utf8')
		assert.equal(existsSync(previewPath), false)

		const previousFetch = globalThis.fetch
		const seenUrls: Array<string> = []
		globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
			const url = input instanceof Request ? input.url : String(input)
			seenUrls.push(url)
			return new Response(
				JSON.stringify({
					token: 'kody_at_preview_token_secret',
					token_type: 'Bearer',
					id: 'tok_preview_1',
					name: 'kody-cli-bootstrap',
					scopes: ['org:execute', 'package:read'],
					status: 'active',
					idle_ttl_seconds: 3600,
					expires_at: '2027-01-01T00:00:00.000Z',
					max_expires_at: '2027-01-02T00:00:00.000Z',
					created_via: 'cli-bootstrap',
					login_org: { slug: 'preview-org' },
					org_binding: 'user',
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			)
		}) as typeof fetch

		try {
			const result = await captureCli([
				'auth',
				'bootstrap',
				'--code',
				bootstrapCode,
				'--api-url',
				previewApiUrl,
			])
			assert.equal(result.code, 0, result.stderr)
			assert.match(result.stdout, /isolated per API host/)
			assert.doesNotMatch(result.stdout, /kody_at_preview_token_secret/)
		} finally {
			globalThis.fetch = previousFetch
		}

		assert.deepEqual(seenUrls, [`${previewApiUrl}/v1/tokens/bootstrap/redeem`])
		// Production credentials file is byte-for-byte untouched.
		assert.equal(readFileSync(prodPath, 'utf8'), prodBefore)
		assert.equal(
			loadCredentialStore(defaultMcpUrl, undefined, undefined, {
				apiUrl: defaultApiUrl,
			})?.activeOrg,
			'prod-alpha',
		)
		assert.equal(
			loadCredentials(defaultMcpUrl, undefined, undefined, {
				apiUrl: defaultApiUrl,
			})?.accessToken,
			'kody_at_prod_alpha',
		)
		// Preview credentials live in their own API-host file.
		assert.equal(existsSync(previewPath), true)
		assert.equal(
			loadCredentialStore(defaultMcpUrl, undefined, undefined, {
				apiUrl: previewApiUrl,
			})?.activeOrg,
			'preview-org',
		)
		assert.equal(
			loadCredentials(defaultMcpUrl, undefined, undefined, {
				apiUrl: previewApiUrl,
			})?.accessToken,
			'kody_at_preview_token_secret',
		)
	})
})

test('switching org on one API host does not affect another host', async () => {
	await withIsolatedHome(async (home) => {
		saveCredentials(
			sampleCreds({
				org: 'prod-alpha',
				accessToken: 'kody_at_prod_a',
				apiUrl: defaultApiUrl,
			}),
		)
		saveCredentials(
			sampleCreds({
				org: 'prod-beta',
				accessToken: 'kody_at_prod_b',
				apiUrl: defaultApiUrl,
			}),
			undefined,
			undefined,
			{ activate: false, apiUrl: defaultApiUrl },
		)
		saveCredentials(
			sampleCreds({
				org: 'prev-alpha',
				accessToken: 'kody_at_prev_a',
				apiUrl: previewApiUrl,
			}),
		)
		saveCredentials(
			sampleCreds({
				org: 'prev-beta',
				accessToken: 'kody_at_prev_b',
				apiUrl: previewApiUrl,
			}),
			undefined,
			undefined,
			{ activate: false, apiUrl: previewApiUrl },
		)

		const prodPath = fileStorePath(defaultMcpUrl, home, defaultApiUrl)
		const previewPath = fileStorePath(defaultMcpUrl, home, previewApiUrl)
		const prodBefore = readFileSync(prodPath, 'utf8')

		// Switch active org on preview.
		const switchPreview = await captureCli([
			'org',
			'use',
			'prev-beta',
			'--api-url',
			previewApiUrl,
		])
		assert.equal(switchPreview.code, 0, switchPreview.stderr)
		assert.match(switchPreview.stdout, /Active org is now prev-beta/)
		assert.equal(readFileSync(prodPath, 'utf8'), prodBefore)
		assert.equal(
			loadCredentialStore(defaultMcpUrl, undefined, undefined, {
				apiUrl: defaultApiUrl,
			})?.activeOrg,
			'prod-alpha',
		)
		assert.equal(
			loadCredentialStore(defaultMcpUrl, undefined, undefined, {
				apiUrl: previewApiUrl,
			})?.activeOrg,
			'prev-beta',
		)

		// Switch active org on production; preview stays untouched.
		const previewBefore = readFileSync(previewPath, 'utf8')
		const switchProd = await captureCli(['org', 'use', 'prod-beta'])
		assert.equal(switchProd.code, 0, switchProd.stderr)
		assert.match(switchProd.stdout, /Active org is now prod-beta/)
		assert.equal(readFileSync(previewPath, 'utf8'), previewBefore)
		assert.equal(
			loadCredentialStore(defaultMcpUrl, undefined, undefined, {
				apiUrl: defaultApiUrl,
			})?.activeOrg,
			'prod-beta',
		)
		assert.equal(
			loadCredentialStore(defaultMcpUrl, undefined, undefined, {
				apiUrl: previewApiUrl,
			})?.activeOrg,
			'prev-beta',
		)
	})
})

test('migrates old v1 and v2 single-host production files safely and keeps v2 readable', async () => {
	await withIsolatedHome(async (home) => {
		const prodPath = fileStorePath(defaultMcpUrl, home, defaultApiUrl)
		// Write a pre-multi-org v1 file without apiUrl (old single-host shape).
		createFileBackend(prodPath).set(
			JSON.stringify({
				version: 1,
				mcpUrl: defaultMcpUrl,
				org: 'legacy-prod',
				resource: defaultMcpUrl,
				authorizationServerUrl: 'https://kody.codes',
				clientId: 'client-legacy',
				accessToken: 'kody_at_legacy_prod',
				tokenType: 'bearer',
			}),
		)

		// Production reads and treats it as production host.
		const prodCreds = loadCredentials(defaultMcpUrl, undefined, undefined, {
			apiUrl: defaultApiUrl,
		})
		assert.equal(prodCreds?.org, 'legacy-prod')
		assert.equal(prodCreds?.accessToken, 'kody_at_legacy_prod')
		assert.equal(prodCreds?.apiUrl, defaultApiUrl)

		// Preview NEVER reads the legacy production file.
		const previewCreds = loadCredentials(defaultMcpUrl, undefined, undefined, {
			apiUrl: previewApiUrl,
		})
		assert.equal(previewCreds, null)

		// Saving a second production org upgrades the file to v2 while remaining
		// compatible with older v2 parsers.
		saveCredentials(
			sampleCreds({
				org: 'second-prod',
				accessToken: 'kody_at_second_prod',
				apiUrl: defaultApiUrl,
			}),
		)
		const rawAfter = readFileSync(prodPath, 'utf8')
		const parsed = parseCredentialStore(rawAfter)
		assert.equal(parsed.version, 2)
		assert.equal(parsed.mcpUrl, defaultMcpUrl)
		assert.equal(parsed.activeOrg, 'second-prod')
		assert.deepEqual(Object.keys(parsed.orgs).sort(), [
			'legacy-prod',
			'second-prod',
		])

		// Legacy paired preview MCP file (written by an older CLI) is readable
		// when the paired preview MCP URL is passed.
		const legacyPreviewPath = fileStorePath(previewMcpUrl, home)
		writeFileSync(
			legacyPreviewPath,
			JSON.stringify({
				version: 2,
				mcpUrl: previewMcpUrl,
				activeOrg: 'old-preview',
				orgs: {
					'old-preview': {
						org: 'old-preview',
						resource: previewMcpUrl,
						authorizationServerUrl: 'https://pr-1234.example.workers.dev',
						clientId: 'client-prev',
						accessToken: 'kody_at_old_preview',
						tokenType: 'bearer',
					},
				},
			}),
		)
		const migratedPreview = loadCredentials(
			previewMcpUrl,
			undefined,
			undefined,
			{ apiUrl: previewApiUrl },
		)
		assert.equal(migratedPreview?.org, 'old-preview')
		assert.equal(migratedPreview?.accessToken, 'kody_at_old_preview')
	})
})

test('token refresh per API host updates only that host and leaves production untouched', async () => {
	await withIsolatedHome(async (home) => {
		saveCredentials(
			sampleCreds({
				org: 'prod-alpha',
				accessToken: 'kody_at_prod_live',
				expiresAt: Date.now() + 3_600_000,
				apiUrl: defaultApiUrl,
			}),
		)
		const expiredPreview = sampleCreds({
			org: 'prev-alpha',
			accessToken: 'kody_at_prev_sliding',
			expiresAt: Date.now() - 10_000,
			apiUrl: previewApiUrl,
		})
		saveCredentials(expiredPreview)

		const prodPath = fileStorePath(defaultMcpUrl, home, defaultApiUrl)
		const prodBefore = readFileSync(prodPath, 'utf8')
		const newExpiryIso = new Date(Date.now() + 7_200_000).toISOString()
		const seenUrls: Array<string> = []

		const refreshed = await refreshStoredCredentials({
			credentials: expiredPreview,
			apiUrl: previewApiUrl,
			fetchFn: (async (input: Parameters<typeof fetch>[0]) => {
				const url = input instanceof Request ? input.url : String(input)
				seenUrls.push(url)
				return new Response(
					JSON.stringify({
						id: 'tok_prev_1',
						expires_at: newExpiryIso,
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } },
				)
			}) as typeof fetch,
		})

		assert.equal(seenUrls.length, 1)
		assert.ok(seenUrls[0]!.startsWith(`${previewApiUrl}/v1/tokens/current`))
		assert.equal(refreshed.expiresAt, Date.parse(newExpiryIso))
		assert.equal(readFileSync(prodPath, 'utf8'), prodBefore)
		assert.equal(
			loadCredentials(defaultMcpUrl, undefined, undefined, {
				apiUrl: previewApiUrl,
			})?.expiresAt,
			Date.parse(newExpiryIso),
		)
	})
})

test('a sliding token refresh stays in its original account after the default switches', async () => {
	await withIsolatedHome(async () => {
		const first = { id: 'a'.repeat(64), username: 'first' }
		const second = { id: 'b'.repeat(64), username: 'second' }
		for (const identity of [second, first]) {
			saveInteractiveLogin(
				sampleCreds({
					accessToken: `kody_at_${identity.username}`,
					expiresAt: Date.now() - 10_000,
				}),
				{ apiUrl: defaultApiUrl, identity },
			)
		}
		const load = () =>
			loadCredentials(defaultMcpUrl, undefined, undefined, {
				apiUrl: defaultApiUrl,
			})
		const credentials = load()!
		const expiresAt = new Date(Date.now() + 3_600_000).toISOString()
		await refreshStoredCredentials({
			credentials,
			fetchFn: async () => {
				setActiveCredentialAccount(defaultMcpUrl, defaultApiUrl, second.id)
				return Response.json({ expires_at: expiresAt })
			},
		})
		assert.equal(load()?.accessToken, 'kody_at_second')
		assert.equal(
			withCredentialAccount(first.id, load)?.expiresAt,
			Date.parse(expiresAt),
		)
	})
})

test('token revoke (auth remove-git) revokes and deletes only the target API host', async () => {
	await withIsolatedHome(async (home) => {
		saveCredentials(
			sampleCreds({
				org: 'prod-alpha',
				accessToken: 'kody_at_prod_keep',
				apiUrl: defaultApiUrl,
			}),
		)
		saveStoredApiToken({
			version: 1,
			apiUrl: defaultApiUrl,
			token: 'kody_at_prod_old_slot',
			tokenId: 'tok_prod_old',
			scopes: ['package:read', 'package:write'],
		})
		saveStoredApiToken({
			version: 1,
			apiUrl: previewApiUrl,
			token: 'kody_at_prev_old_slot',
			tokenId: 'tok_prev_old',
			scopes: ['package:read', 'package:write'],
		})

		const prodPath = fileStorePath(defaultMcpUrl, home, defaultApiUrl)
		const prodBefore = readFileSync(prodPath, 'utf8')
		const revokeRequests: Array<{ url: string; auth: string | null }> = []

		const result = await authRemoveGit({
			apiUrl: previewApiUrl,
			mcpUrl: previewMcpUrl,
			runGitGet: () => ({ status: 1, stdout: '', stderr: '' }),
			runGit: () => ({ status: 0, stdout: '', stderr: '' }),
			fetchFn: (async (
				input: Parameters<typeof fetch>[0],
				init?: RequestInit,
			) => {
				const url = input instanceof Request ? input.url : String(input)
				const auth = new Headers(init?.headers).get('authorization')
				revokeRequests.push({ url, auth })
				return new Response(null, { status: 204 })
			}) as typeof fetch,
		})

		assert.equal(result.tokenRevoked, 'yes')
		assert.equal(result.tokenDeletedLocally, true)
		assert.deepEqual(revokeRequests, [
			{
				url: `${previewApiUrl}/v1/tokens/current`,
				auth: 'Bearer kody_at_prev_old_slot',
			},
		])
		assert.equal(loadStoredApiToken(previewApiUrl), null)
		assert.equal(
			loadStoredApiToken(defaultApiUrl)?.token,
			'kody_at_prod_old_slot',
		)
		assert.equal(readFileSync(prodPath, 'utf8'), prodBefore)
	})
})

test('commands that list or clear credentials (org list, status, logout) stay isolated per host', async () => {
	await withIsolatedHome(async (home) => {
		saveCredentials(
			sampleCreds({
				org: 'prod-alpha',
				accessToken: 'kody_at_prod_a',
				apiUrl: defaultApiUrl,
			}),
		)
		saveCredentials(
			sampleCreds({
				org: 'prod-beta',
				accessToken: 'kody_at_prod_b',
				apiUrl: defaultApiUrl,
			}),
			undefined,
			undefined,
			{ activate: false, apiUrl: defaultApiUrl },
		)
		saveCredentials(
			sampleCreds({
				org: 'prev-alpha',
				accessToken: 'kody_at_prev_a',
				apiUrl: previewApiUrl,
			}),
		)
		saveCredentials(
			sampleCreds({
				org: 'prev-beta',
				accessToken: 'kody_at_prev_b',
				apiUrl: previewApiUrl,
			}),
			undefined,
			undefined,
			{ activate: false, apiUrl: previewApiUrl },
		)

		// org list per host
		const prodList = await captureCli(['org', 'list', '--json'])
		assert.equal(prodList.code, 0, prodList.stderr)
		assert.deepEqual(JSON.parse(prodList.stdout), {
			orgs: [
				{ slug: 'prod-alpha', active: true },
				{ slug: 'prod-beta', active: false },
			],
		})

		const prevList = await captureCli([
			'org',
			'list',
			'--json',
			'--api-url',
			previewApiUrl,
		])
		assert.equal(prevList.code, 0, prevList.stderr)
		assert.deepEqual(JSON.parse(prevList.stdout), {
			orgs: [
				{ slug: 'prev-alpha', active: true },
				{ slug: 'prev-beta', active: false },
			],
		})

		// status per host
		const prodStatus = await captureCli(['status'])
		assert.equal(prodStatus.code, 0, prodStatus.stderr)
		assert.match(prodStatus.stdout, /active org: prod-alpha/)
		assert.match(prodStatus.stdout, new RegExp(`api: ${defaultApiUrl}`))

		const prevStatus = await captureCli(['status', '--api-url', previewApiUrl])
		assert.equal(prevStatus.code, 0, prevStatus.stderr)
		assert.match(prevStatus.stdout, /active org: prev-alpha/)
		assert.match(prevStatus.stdout, new RegExp(`api: ${previewApiUrl}`))

		// logout on preview clears only preview; production stays untouched
		const prodPath = fileStorePath(defaultMcpUrl, home, defaultApiUrl)
		const prodBefore = readFileSync(prodPath, 'utf8')

		const logoutPrevOne = await captureCli([
			'logout',
			'--api-url',
			previewApiUrl,
		])
		assert.equal(logoutPrevOne.code, 0, logoutPrevOne.stderr)
		assert.equal(readFileSync(prodPath, 'utf8'), prodBefore)
		assert.deepEqual(
			listStoredOrgs(defaultMcpUrl, undefined, undefined, {
				apiUrl: previewApiUrl,
			}),
			[{ slug: 'prev-beta', active: true }],
		)

		const logoutPrevLast = await captureCli([
			'logout',
			'--org',
			'prev-beta',
			'--api-url',
			previewApiUrl,
		])
		assert.equal(logoutPrevLast.code, 0, logoutPrevLast.stderr)
		assert.equal(readFileSync(prodPath, 'utf8'), prodBefore)
		assert.deepEqual(
			listStoredOrgs(defaultMcpUrl, undefined, undefined, {
				apiUrl: previewApiUrl,
			}),
			[],
		)
		assert.equal(
			existsSync(fileStorePath(defaultMcpUrl, home, previewApiUrl)),
			false,
		)
		assert.deepEqual(
			listStoredOrgs(defaultMcpUrl, undefined, undefined, {
				apiUrl: defaultApiUrl,
			}),
			[
				{ slug: 'prod-alpha', active: true },
				{ slug: 'prod-beta', active: false },
			],
		)
	})
})
