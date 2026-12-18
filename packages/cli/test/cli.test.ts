import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock, test } from 'node:test'
import { Entry } from '@napi-rs/keyring'
import {
	apiUrlFrom,
	buildExecuteToolArgs,
	executeSourcesConflict,
	argvIncludesJsonFlag,
	formatCliErrorJson,
	packagePublishParams,
	readWorkingDirectoryPackageName,
	resolvePackagePublishTarget,
	positionalModuleFile,
	resolveApiToken,
	resolveCommand,
	resolveLocalExecuteBearer,
	runCli,
} from '../src/cli.js'
import { OpenApiError, clearOpenApiRouteCache } from '../src/open-api-client.js'
import { isPairedApiUrl } from '../src/api-token.js'
import type { StoredApiToken } from '../src/api-token-store.js'
import { redact } from '../src/redact.js'
import { localExecuteRunBeginPath } from '../src/local-execute-run-record.js'
import { readStoredContext } from '../src/execution-context/keystore.js'
import {
	createFileBackend,
	fileStorePath,
	loadCredentials,
	saveCredentials,
	saveInteractiveLogin,
	type StoredCredentials,
} from '../src/store.js'

/**
 * Point CLI store lookups at an empty temp config home so host `kody login`
 * / bootstrap files cannot change these tests (#4183).
 */
async function withTempKodyHome<T>(run: () => Promise<T>): Promise<T> {
	const home = mkdtempSync(join(tmpdir(), 'kody-cli-hermetic-'))
	const previousHome = process.env.HOME
	const previousXdg = process.env.XDG_CONFIG_HOME
	const previousToken = process.env.KODY_API_TOKEN
	const previousOrg = process.env.KODY_ORG
	const previousAppData = process.env.APPDATA
	process.env.HOME = home
	process.env.XDG_CONFIG_HOME = home
	// Windows keeps CLI config under %APPDATA%.
	process.env.APPDATA = home
	delete process.env.KODY_API_TOKEN
	delete process.env.KODY_ORG
	try {
		return await run()
	} finally {
		if (previousAppData === undefined) delete process.env.APPDATA
		else process.env.APPDATA = previousAppData
		if (previousHome === undefined) delete process.env.HOME
		else process.env.HOME = previousHome
		if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME
		else process.env.XDG_CONFIG_HOME = previousXdg
		if (previousToken === undefined) delete process.env.KODY_API_TOKEN
		else process.env.KODY_API_TOKEN = previousToken
		if (previousOrg === undefined) delete process.env.KODY_ORG
		else process.env.KODY_ORG = previousOrg
		rmSync(home, { recursive: true, force: true })
	}
}

function sampleLoginCredentials(
	overrides: Partial<StoredCredentials> = {},
): StoredCredentials {
	return {
		version: 1,
		mcpUrl: 'https://kody.codes/mcp',
		resource: 'https://kody.codes/mcp',
		authorizationServerUrl: 'https://kody.codes',
		clientId: 'client-1',
		accessToken: 'oauth-access-from-login',
		refreshToken: 'refresh-1',
		tokenType: 'bearer',
		expiresAt: Date.now() + 120_000,
		scope: 'profile email',
		...overrides,
	}
}

test('account use changes the default while --account only selects one command', async () => {
	await withTempKodyHome(async () => {
		const apiUrl = 'https://api.kody.codes'
		const first = { id: 'a'.repeat(64), username: 'first' }
		const second = { id: 'b'.repeat(64), username: 'second' }
		for (const identity of [first, second]) {
			saveInteractiveLogin(sampleLoginCredentials({ org: identity.username }), {
				apiUrl,
				identity,
			})
		}
		const run = async (...args: Array<string>) => {
			let output = ''
			assert.equal(
				await runCli(args, { stdout: (value) => (output += value) }),
				0,
			)
			return output
		}
		assert.match(await run('account', 'list'), /\* second/)
		await run('account', 'use', 'first')
		assert.match(await run('org', 'list', '--account', 'second'), /second/)
		assert.match(await run('org', 'list'), /first/)
		assert.match(await run('account', 'list'), /\* first/)
	})
})

test('a missing --account selector does not dispatch logout', async () => {
	await withTempKodyHome(async () => {
		const saved = sampleLoginCredentials({ org: 'work' })
		saveCredentials(saved)
		let errors = ''
		assert.equal(
			await runCli(['logout', '--account'], {
				stderr: (value) => (errors += value),
			}),
			1,
		)
		assert.match(errors, /Expected an account selector/)
		assert.equal(loadCredentials()?.accessToken, saved.accessToken)
	})
})

test('a registered runner resolves its original account after switching logins', async (t) => {
	await withTempKodyHome(async () => {
		const apiUrl = 'http://localhost:8787'
		const mcpUrl = `${apiUrl}/mcp`
		let ecid = 'ec_pinned'
		const firstToken = 'kody_at_first_fixture'
		const secondToken = 'kody_at_second_fixture'
		const keySet = JSON.parse(
			readFileSync(
				new URL(
					'../../shared/src/execution-context-protocol/vectors/signing.json',
					import.meta.url,
				),
				'utf8',
			),
		).keySet.document
		const previousTrust = process.env.KODY_ECP_TRUST_TEST_ROOT
		process.env.KODY_ECP_TRUST_TEST_ROOT = '1'
		t.after(() => {
			if (previousTrust === undefined)
				delete process.env.KODY_ECP_TRUST_TEST_ROOT
			else process.env.KODY_ECP_TRUST_TEST_ROOT = previousTrust
		})
		const registration: Array<string | null> = []
		const loginChecks: Array<string | null> = []
		let operator: string | undefined
		let legacyOwner = 'a'.repeat(64)
		t.mock.method(globalThis, 'fetch', (url: URL, init?: RequestInit) => {
			const authorization = new Headers(init?.headers).get('authorization')
			switch (url.pathname) {
				case '/v1/me':
					if (legacyOwner !== 'a'.repeat(64))
						setTimeout(() => process.emit('SIGTERM'), 0)
					return Response.json({
						user_id: legacyOwner,
						org: { slug: 'shared' },
					})
				case '/v1/execution-contexts/registration-challenge':
					registration.push(authorization)
					return Response.json({ challenge: 'fixture' })
				case '/v1/execution-contexts':
					if (init?.method !== 'POST') return Response.json({ contexts: [] })
					registration.push(authorization)
					return Response.json({
						ecid,
						name: 'runner',
						owner: { orgSlug: 'shared' },
					})
				case '/v1/execution-contexts/server-keys':
					return Response.json(keySet)
				case '/v1/execution-contexts/login':
					if (init?.method === 'GET') {
						assert.equal(authorization, null)
						assert.ok(new Headers(init?.headers).has('Kody-ECP-Signature'))
						return operator
							? Response.json({ operatorUserId: operator })
							: new Response(null, { status: 405 })
					}
					loginChecks.push(authorization)
					process.emit('SIGTERM')
					return Response.json({ changed: false })
				default:
					return new Response(null, { status: 404 })
			}
		})
		const save = (id: string, username: string, accessToken: string) =>
			saveInteractiveLogin(
				sampleLoginCredentials({ mcpUrl, org: 'shared', accessToken }),
				{ apiUrl, identity: { id: id.repeat(64), username } },
			)
		let stop: ReturnType<typeof setTimeout> | undefined
		const run = async (...args: Array<string>) => {
			let output = ''
			let errors = ''
			const code = await runCli(
				[...args, '--api-url', apiUrl, '--mcp-url', mcpUrl],
				{
					stdout: (value) => {
						output += value
						if (value.includes(`Starting runner (${ecid})`)) {
							clearTimeout(stop)
							stop = setTimeout(() => process.emit('SIGTERM'), 10_000)
						}
					},
					stderr: (value) => (errors += value),
				},
			)
			assert.equal(code, 0, errors)
			return output
		}
		save('b', 'second', secondToken)
		save('a', 'first', firstToken)
		await run(
			'context',
			'register',
			'--name',
			'runner',
			'--key-storage',
			'file',
			'--json',
		)
		assert.deepEqual(registration, [
			`Bearer ${firstToken}`,
			`Bearer ${firstToken}`,
		])
		await run('account', 'use', 'second')
		assert.match(await run('account', 'list'), /\* second/)
		try {
			await run('daemon', '--context', ecid)
		} finally {
			clearTimeout(stop)
		}
		assert.deepEqual(loginChecks, [`Bearer ${firstToken}`])
		const legacy = createFileBackend(
			fileStorePath(mcpUrl, process.env.HOME!, apiUrl),
		)
		const saved = JSON.parse(legacy.get()!)
		legacy.set(JSON.stringify(saved.accounts['a'.repeat(64)].store))
		try {
			await run('daemon', '--context', ecid)
			assert.deepEqual(loginChecks, [
				`Bearer ${firstToken}`,
				`Bearer ${firstToken}`,
			])
			legacyOwner = 'b'.repeat(64)
			legacy.set(JSON.stringify(saved.accounts[legacyOwner].store))
			assert.match(
				await run('daemon', '--context', ecid),
				/does not belong to this runner/,
			)
		} finally {
			clearTimeout(stop)
		}
		assert.equal(loginChecks.length, 2)
		ecid = 'ec_token_backed'
		process.env.KODY_API_TOKEN = 'kody_at_env_fixture'
		await run(
			'context',
			'register',
			'--name',
			'token-runner',
			'--key-storage',
			'file',
			'--json',
		)
		assert.deepEqual(registration.slice(-2), [
			'Bearer kody_at_env_fixture',
			'Bearer kody_at_env_fixture',
		])
		assert.equal(readStoredContext(apiUrl, ecid)?.credentialAccount, undefined)
		try {
			await run('daemon', '--context', ecid)
		} finally {
			clearTimeout(stop)
		}
		assert.equal(loginChecks.at(-1), 'Bearer kody_at_env_fixture')
		delete process.env.KODY_API_TOKEN
		try {
			await run('daemon', '--context', ecid, '--token', 'kody_at_flag_fixture')
			assert.equal(loginChecks.at(-1), 'Bearer kody_at_flag_fixture')
			await run('daemon', '--context', ecid)
			assert.equal(loginChecks.at(-1), `Bearer ${secondToken}`)
			legacy.set(JSON.stringify(saved))
			save('a', 'first', firstToken)
			await run('account', 'use', 'second')
			operator = 'a'.repeat(64)
			await run('daemon', '--context', ecid)
			assert.equal(loginChecks.at(-1), `Bearer ${firstToken}`)
			await run('daemon', '--context', ecid, '--token', 'kody_at_flag_fixture')
			assert.equal(loginChecks.at(-1), 'Bearer kody_at_flag_fixture')
			operator = 'c'.repeat(64)
			await run('daemon', '--context', ecid)
			assert.equal(loginChecks.at(-1), `Bearer ${secondToken}`)
		} finally {
			clearTimeout(stop)
		}
	})
})

test('resolveCommand maps subcommands and flags', () => {
	assert.equal(resolveCommand(['search', 'what can you do']).command, 'search')
	assert.equal(resolveCommand(['api', 'usageGet']).command, 'api')
	assert.equal(resolveCommand(['api', 'usageGet']).positionals[0], 'usageGet')
	assert.equal(
		resolveCommand(['package', 'publish', '@acme/pkg']).command,
		'package',
	)
	assert.equal(resolveCommand(['package', 'publish']).positionals[0], 'publish')
	assert.equal(resolveCommand(['install', '--yes']).command, 'install')
	assert.equal(
		resolveCommand(['auth', 'bootstrap', '--code', 'kody_bc_x']).command,
		'auth',
	)
	assert.equal(
		resolveCommand(['auth', 'bootstrap']).positionals[0],
		'bootstrap',
	)
	assert.equal(resolveCommand(['--help']).command, 'help')
	assert.equal(resolveCommand(['--version']).command, 'version')
	assert.equal(
		resolveCommand(['execute', '--file', 'mod.js']).values.file,
		'mod.js',
	)
	assert.equal(resolveCommand(['login', '--org', 'Acme']).values.org, 'Acme')
	assert.equal(
		resolveCommand(['execute', '--invoke', 'kody:@scope/pkg/export']).values
			.invoke,
		'kody:@scope/pkg/export',
	)
	assert.throws(() => resolveCommand(['explode']), /Unknown command "explode"/)
	assert.throws(() => resolveCommand(['explode']), /kody --help/)
	assert.throws(
		() => resolveCommand(['explode']),
		(error: unknown) =>
			error instanceof Error &&
			!error.message.includes('Install Kody as a remote MCP server'),
	)
})

test('packagePublishParams maps positional UUID vs kody_id; --params wins', () => {
	assert.deepEqual(packagePublishParams({}), {})
	assert.deepEqual(packagePublishParams({ positional: '@acme/pkg' }), {
		kody_id: '@acme/pkg',
	})
	assert.deepEqual(
		packagePublishParams({
			positional: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
		}),
		{ package_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
	)
	assert.deepEqual(
		packagePublishParams({
			positional: '@acme/pkg',
			params: { kody_id: '@other/x', allow_force: true },
		}),
		{ kody_id: '@other/x', allow_force: true },
	)
	assert.deepEqual(
		packagePublishParams({ workingDirectoryPackageName: '@kody/game-starter' }),
		{ name: '@kody/game-starter' },
		'no positional publishes the package in the working directory',
	)
	assert.deepEqual(
		packagePublishParams({
			positional: 'share-image',
			workingDirectoryPackageName: '@kody/game-starter',
		}),
		{ kody_id: 'share-image' },
	)
	assert.deepEqual(
		packagePublishParams({
			params: { package_id: 'given' },
			workingDirectoryPackageName: '@kody/game-starter',
		}),
		{ package_id: 'given' },
	)
})

test('only a scoped Kody package in the working directory names a publish target', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'kody-publish-cwd-'))
	try {
		const write = (manifest: object) =>
			writeFile(join(dir, 'package.json'), JSON.stringify(manifest))
		await write({ name: '@kody/game-starter', kody: { id: 'game-starter' } })
		assert.equal(
			await readWorkingDirectoryPackageName(dir),
			'@kody/game-starter',
		)
		await write({ name: 'game-starter', kody: {} })
		assert.equal(await readWorkingDirectoryPackageName(dir), undefined)
		await write({ name: '@kody/game-starter' })
		assert.equal(await readWorkingDirectoryPackageName(dir), undefined)
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
})

test('resolvePackagePublishTarget turns a package name into the package_id the route needs', async () => {
	const packages = [
		{
			package_id: 'id-asteroids',
			kody_id: 'asteroids',
			name: '@kentcdodds/asteroids',
		},
		{
			package_id: 'id-kit',
			kody_id: 'package-app-kit',
			name: '@kentcdodds/package-app-kit',
		},
		{ package_id: 'id-dup-a', kody_id: 'dup', name: '@a/dup' },
		{ package_id: 'id-dup-b', kody_id: 'dup', name: '@b/dup' },
	]
	const calls: Array<string> = []
	const call = async (operationId: string) => {
		calls.push(operationId)
		return { packages }
	}
	assert.deepEqual(
		await resolvePackagePublishTarget(
			{ kody_id: '@kentcdodds/asteroids', allow_force: true },
			call,
		),
		{ package_id: 'id-asteroids', allow_force: true },
	)
	assert.deepEqual(
		await resolvePackagePublishTarget({ kody_id: 'package-app-kit' }, call),
		{
			package_id: 'id-kit',
		},
	)
	assert.deepEqual(calls, ['packageList', 'packageList'])
	assert.deepEqual(
		await resolvePackagePublishTarget({ package_id: 'given' }, call),
		{
			package_id: 'given',
		},
	)
	assert.equal(calls.length, 2, 'a package_id needs no lookup')
	await assert.rejects(
		resolvePackagePublishTarget({ kody_id: '@someone/asteroids' }, call),
		/No saved package named "@someone\/asteroids".*@kentcdodds\/asteroids/,
	)
	await assert.rejects(
		resolvePackagePublishTarget({ kody_id: 'dup' }, call),
		/matches several saved packages \(@a\/dup = id-dup-a, @b\/dup = id-dup-b\)/,
	)
})

test('unknown commands write a short error to stderr only (no help on stdout)', async () => {
	let stdout = ''
	let stderr = ''
	const code = await runCli(['git-credential-typo'], {
		stdout: (text) => {
			stdout += text
		},
		stderr: (text) => {
			stderr += text
		},
	})
	assert.equal(code, 1)
	assert.equal(stdout, '')
	assert.match(stderr, /Unknown command "git-credential-typo"/)
})

test('argvIncludesJsonFlag and formatCliErrorJson expose additive sent', () => {
	assert.equal(argvIncludesJsonFlag(['package', 'publish', '--json']), true)
	assert.equal(argvIncludesJsonFlag(['package', 'publish']), false)
	assert.deepEqual(
		formatCliErrorJson(
			new OpenApiError('not sent', { sent: false, code: 'network' }),
		),
		{
			error: true,
			message: 'not sent',
			code: 'network',
			sent: false,
		},
	)
	assert.deepEqual(
		formatCliErrorJson(new OpenApiError('maybe', { sent: 'unknown' })),
		{
			error: true,
			message: 'maybe',
			sent: 'unknown',
		},
	)
	assert.deepEqual(
		formatCliErrorJson(
			new OpenApiError('run may still be going', {
				status: 503,
				code: 'internal_error',
				runId: 'run-1',
				idempotencyKey: 'key-1',
			}),
		),
		{
			error: true,
			message: 'run may still be going',
			status: 503,
			code: 'internal_error',
			runId: 'run-1',
			idempotencyKey: 'key-1',
		},
	)
})

test('runCli --json prints sent:false on connect-phase Open API failures', async () => {
	const server = createServer()
	await new Promise<void>((resolve) =>
		server.listen(0, '127.0.0.1', () => resolve()),
	)
	const { port } = server.address() as AddressInfo
	await new Promise<void>((resolve, reject) => {
		server.close((error) => (error ? reject(error) : resolve()))
	})

	let stdout = ''
	let stderr = ''
	const code = await runCli(
		[
			'api',
			'metaGetCurrentUser',
			'--token',
			'kody_at_test_token_for_network',
			'--api-url',
			`http://127.0.0.1:${port}`,
			'--json',
		],
		{
			stdout: (text) => {
				stdout += text
			},
			stderr: (text) => {
				stderr += text
			},
		},
	)
	assert.equal(code, 1)
	assert.match(stderr, /The request was not sent/)
	const body = JSON.parse(stdout) as {
		error: boolean
		sent?: false | 'unknown'
		message: string
	}
	assert.equal(body.error, true)
	assert.equal(body.sent, false)
	assert.match(body.message, /The request was not sent/)
})

test('resolveCommand parses execute flags', () => {
	const { values } = resolveCommand([
		'execute',
		'--allow-private-network',
		'--token',
		'tok',
		'--api-url',
		'http://localhost:8787',
		'--file',
		'mod.js',
	])
	assert.equal(values['allow-private-network'], true)
	assert.equal(values.token, 'tok')
	assert.equal(values['api-url'], 'http://localhost:8787')
})

test('unknown --code-file is rejected and suggests --file', () => {
	assert.throws(
		() => resolveCommand(['execute', '--code-file', 'mod.js']),
		/--code-file.*--file/,
	)
	assert.throws(
		() => resolveCommand(['execute', '--file', '--code-file', 'mod.js']),
		/--code-file.*--file/,
	)
	assert.equal(
		resolveCommand(['execute', '--file=--code-file']).values.file,
		'--code-file',
	)
})

test('execute rejects removed --local with migration guidance', () => {
	assert.throws(
		() => resolveCommand(['execute', '--local']),
		/Unknown option "--local".*omit it to run locally or pass --remote/,
	)
})

test('unknown flags write a usage error to stderr and do not run the module path', async () => {
	let stdout = ''
	let stderr = ''
	const code = await runCli(['execute', '--code-file', '/tmp/m.js'], {
		stdout: (text) => {
			stdout += text
		},
		stderr: (text) => {
			stderr += text
		},
	})
	assert.equal(code, 1)
	assert.equal(stdout, '')
	assert.match(stderr, /Unknown option "--code-file"/)
	assert.match(stderr, /--file/)
	assert.doesNotMatch(stderr, /Invalid regular expression/)
	assert.doesNotMatch(stderr, /workerd/)
})

test('allow-private-network is limited to local execute', async () => {
	let stderr = ''
	const code = await runCli(
		[
			'execute',
			'--remote',
			'--allow-private-network',
			'--code',
			'export default () => 1',
		],
		{ stdout: () => {}, stderr: (text) => (stderr += text) },
	)
	assert.equal(code, 1)
	assert.match(
		stderr,
		/--allow-private-network can only be used with local execute or kody dev/,
	)
})

test('allow-private-network is allowed with execute --target mock', async () => {
	const previous = process.env.KODY_WORKERD_PATH
	process.env.KODY_WORKERD_PATH =
		'/nonexistent/workerd-for-private-network-guard'
	let stderr = ''
	try {
		await runCli(
			[
				'execute',
				'--target',
				'mock',
				'--allow-private-network',
				'--code',
				'export default () => ({ ok: true })',
			],
			{ stdout: () => {}, stderr: (text) => (stderr += text) },
		)
	} finally {
		if (previous === undefined) delete process.env.KODY_WORKERD_PATH
		else process.env.KODY_WORKERD_PATH = previous
	}
	// Must not fail the private-network guard (workerd path fails later).
	assert.doesNotMatch(stderr, /--allow-private-network can only be used/)
	assert.match(stderr, /workerd|ENOENT|nonexistent|spawn/i)
})

test('resolveApiToken prefers --token, falls back to KODY_API_TOKEN, and requires one', () => {
	assert.equal(
		resolveApiToken({ token: 'flag' }, { KODY_API_TOKEN: 'env' }),
		'flag',
	)
	assert.equal(resolveApiToken({}, { KODY_API_TOKEN: ' env ' }), 'env')
	assert.throws(
		() =>
			resolveApiToken({}, {}, 'this command', {
				loadApiToken: () => null,
			}),
		/not authenticated[\s\S]*operationId `cliCredentialBootstrap`[\s\S]*not `execute`[\s\S]*cli_command[\s\S]*never ask a human to paste a token[\s\S]*kody login[\s\S]*tokenCreate[\s\S]*KODY_API_TOKEN/,
	)
})

test('resolveLocalExecuteBearer prefers API token over login OAuth', async () => {
	const token = await resolveLocalExecuteBearer({
		tokenValues: { token: 'kody_at_flag' },
		env: { KODY_API_TOKEN: 'kody_at_env' },
		ensureCredentials: async () => {
			throw new Error('login should not be consulted when a token is set')
		},
	})
	assert.equal(token, 'kody_at_flag')
})

test('resolveLocalExecuteBearer uses login OAuth when no API token is set', async () => {
	await withTempKodyHome(async () => {
		const token = await resolveLocalExecuteBearer({
			tokenValues: {},
			env: {},
			loadApiToken: () => null,
			ensureCredentials: async () => sampleLoginCredentials(),
		})
		assert.equal(token, 'oauth-access-from-login')
	})
})

test('default paired API and MCP URLs allow login OAuth', async () => {
	await withTempKodyHome(async () => {
		let ensureCalls = 0
		const token = await resolveLocalExecuteBearer({
			tokenValues: {},
			env: {},
			loadApiToken: () => null,
			ensureCredentials: async () => {
				ensureCalls += 1
				return sampleLoginCredentials()
			},
		})
		assert.equal(token, 'oauth-access-from-login')
		assert.equal(ensureCalls, 1)
		assert.equal(isPairedApiUrl(), true)
	})
})

test('mismatched API origin rejects login OAuth before ensure or fetch', async () => {
	let ensureCalls = 0
	let fetchCalls = 0
	await assert.rejects(
		() =>
			resolveLocalExecuteBearer({
				tokenValues: {},
				env: {},
				mcpUrl: 'https://kody.codes/mcp',
				apiUrl: 'https://api.other.test',
				loadApiToken: () => null,
				fetchFn: (async () => {
					fetchCalls += 1
					throw new Error('fetch must not run')
				}) as typeof fetch,
				ensureCredentials: async () => {
					ensureCalls += 1
					return sampleLoginCredentials()
				},
			}),
		/kody login credentials.*https:\/\/api\.kody\.codes.*api\.other\.test/,
	)
	assert.equal(ensureCalls, 0)
	assert.equal(fetchCalls, 0)
})

test('explicit and stored API tokens remain usable on mismatched origins', async () => {
	const apiUrl = 'https://api.other.test'
	const mcpUrl = 'https://kody.codes/mcp'
	const explicitToken = await resolveLocalExecuteBearer({
		tokenValues: { token: 'explicit-token' },
		env: {},
		mcpUrl,
		apiUrl,
		ensureCredentials: async () => {
			throw new Error('login OAuth must not be consulted')
		},
	})
	assert.equal(explicitToken, 'explicit-token')

	const envToken = await resolveLocalExecuteBearer({
		tokenValues: {},
		env: { KODY_API_TOKEN: 'env-token' },
		mcpUrl,
		apiUrl,
		ensureCredentials: async () => {
			throw new Error('login OAuth must not be consulted')
		},
	})
	assert.equal(envToken, 'env-token')

	const storedToken = await resolveLocalExecuteBearer({
		tokenValues: {},
		env: {},
		mcpUrl,
		apiUrl,
		loadApiToken: (requestedApiUrl) => ({
			version: 1,
			apiUrl: requestedApiUrl ?? apiUrl,
			token: 'kody_at_stored-token',
			tokenId: 'stored-id',
		}),
		backend: createFileBackend(
			join(mkdtempSync(join(tmpdir(), 'kody-cli-mismatch-')), 'login.json'),
		),
		ensureCredentials: async () => {
			throw new Error('login OAuth must not be consulted')
		},
	})
	assert.equal(storedToken, 'kody_at_stored-token')
})

test('paired preview and loopback API origins allow login OAuth', async () => {
	await withTempKodyHome(async () => {
		for (const [apiUrl, mcpUrl] of [
			[
				'https://kody-pr-42-api.kody.workers.dev',
				'https://kody-pr-42.kody.workers.dev/mcp',
			],
			['http://localhost:8788', 'http://127.0.0.1:8787/mcp'],
		]) {
			assert.equal(isPairedApiUrl(apiUrl, mcpUrl), true)
			const token = await resolveLocalExecuteBearer({
				tokenValues: {},
				env: {},
				apiUrl,
				mcpUrl,
				loadApiToken: () => null,
				ensureCredentials: async () => sampleLoginCredentials({ mcpUrl }),
			})
			assert.equal(token, 'oauth-access-from-login')
		}
		assert.equal(
			isPairedApiUrl(
				'https://api.kody-pr-42.kody.workers.dev',
				'https://kody-pr-42.kody.workers.dev/mcp',
			),
			false,
		)
		assert.equal(
			isPairedApiUrl(
				'https://unrelated-api.workers.dev',
				'https://kody-pr-42.kody.workers.dev/mcp',
			),
			false,
		)
	})
})

test('resolveLocalExecuteBearer fails clearly when neither login nor token is available', async () => {
	await withTempKodyHome(async () => {
		await assert.rejects(
			() =>
				resolveLocalExecuteBearer({
					tokenValues: {},
					env: {},
					loadApiToken: () => null,
					ensureCredentials: async () => {
						throw new Error('Not logged in')
					},
				}),
			/Local execute: not authenticated[\s\S]*cliCredentialBootstrap[\s\S]*cli_command[\s\S]*never ask a human to paste a token[\s\S]*kody login[\s\S]*tokenCreate/,
		)
	})
})

test('resolveApiToken falls back to a stored bootstrap token', () => {
	const stored: StoredApiToken = {
		version: 1,
		apiUrl: 'https://api.kody.codes',
		token: 'kody_at_stored',
		tokenId: 'tok_stored',
	}
	assert.equal(
		resolveApiToken({}, {}, 'this command', {
			loadApiToken: () => stored,
		}),
		'kody_at_stored',
	)
})

test('api command calls Open API by operationId with scoped token', async () => {
	clearOpenApiRouteCache()
	const previousFetch = globalThis.fetch
	const calls: Array<string> = []
	globalThis.fetch = (async (
		input: Parameters<typeof fetch>[0],
		init?: RequestInit,
	) => {
		const url = new URL(String(input))
		calls.push(`${(init?.method ?? 'GET').toUpperCase()} ${url.pathname}`)
		if (url.pathname === '/openapi.json') {
			return new Response(
				JSON.stringify({
					paths: {
						'/v1/account/usage': { get: { operationId: 'usageGet' } },
					},
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			)
		}
		if (url.pathname === '/v1/account/usage') {
			assert.equal(
				init?.headers && (init.headers as Record<string, string>).authorization,
				'Bearer kody_at_test',
			)
			return new Response(JSON.stringify({ plan: 'pro' }), {
				status: 200,
				headers: { 'content-type': 'application/json' },
			})
		}
		return new Response('nope', { status: 404 })
	}) as typeof fetch
	let stdout = ''
	let stderr = ''
	try {
		const code = await runCli(
			[
				'api',
				'usageGet',
				'--params',
				'{}',
				'--token',
				'kody_at_test',
				'--api-url',
				'https://api.kody.codes',
			],
			{
				stdout: (text) => {
					stdout += text
				},
				stderr: (text) => {
					stderr += text
				},
			},
		)
		assert.equal(code, 0, stderr)
		assert.match(stdout, /"plan": "pro"/)
		assert.deepEqual(calls, ['GET /openapi.json', 'GET /v1/account/usage'])
	} finally {
		globalThis.fetch = previousFetch
		clearOpenApiRouteCache()
	}
})

test('api command refuses bootstrap redeem and documents auth bootstrap', async () => {
	let stderr = ''
	const code = await runCli(
		[
			'api',
			'cliCredentialBootstrapRedeem',
			'--params',
			'{"code":"kody_bc_x"}',
			'--token',
			'tok',
		],
		{
			stdout: () => undefined,
			stderr: (text) => {
				stderr += text
			},
		},
	)
	assert.equal(code, 1)
	assert.match(stderr, /auth bootstrap --code/)
})

test('--org selects an org for org-scoped commands and rejects a blank slug', async () => {
	// The OS keyring is per user, not per HOME: use an origin no other test
	// (or a real `kody login`) saves to.
	const previousMcpUrl = process.env.KODY_MCP_URL
	process.env.KODY_MCP_URL = 'http://127.0.0.1:9/org-flag-unreachable-mcp'
	try {
		await withTempKodyHome(async () => {
			let stderr = ''
			const missing = await runCli(['search', '--org', 'acme'], {
				stderr: (text) => {
					stderr += text
				},
			})
			assert.equal(missing, 1)
			assert.match(stderr, /No login stored for org "acme"|Not logged in/)

			stderr = ''
			const blank = await runCli(['login', '--org', '   '], {
				stderr: (text) => {
					stderr += text
				},
			})
			assert.equal(blank, 1)
			assert.match(stderr, /kody login --org acme/)

			stderr = ''
			const wrongCommand = await runCli(['install', '--org', 'acme'], {
				stderr: (text) => {
					stderr += text
				},
			})
			assert.equal(wrongCommand, 1)
			assert.match(stderr, /`--org` is not used with `kody install`/)

			for (const command of ['secret', 'run']) {
				stderr = ''
				const orgScoped = await runCli([command, '--org', 'acme'], {
					stderr: (text) => {
						stderr += text
					},
				})
				assert.equal(orgScoped, 1)
				assert.doesNotMatch(stderr, /is not used with/)
				assert.match(stderr, new RegExp(`Usage: kody ${command}`))
			}
		})
	} finally {
		if (previousMcpUrl === undefined) delete process.env.KODY_MCP_URL
		else process.env.KODY_MCP_URL = previousMcpUrl
	}
})

type ApiStub = {
	apiUrl: string
	requests: Array<{
		method: string
		url: string
		authorization: string | null
		body: string
	}>
	close: () => Promise<void>
}

/** Loopback stand-in for api.kody.codes; CapabilityProxy requests go over node:http. */
async function startApiStub(
	respond: (request: { method: string; url: string }) => {
		status: number
		body: unknown
	},
): Promise<ApiStub> {
	const requests: ApiStub['requests'] = []
	const server = createServer(async (request, response) => {
		const chunks: Array<Buffer> = []
		for await (const chunk of request) chunks.push(Buffer.from(chunk))
		const entry = {
			method: request.method ?? '',
			url: request.url ?? '',
			authorization: request.headers.authorization ?? null,
			body: Buffer.concat(chunks).toString('utf8'),
		}
		requests.push(entry)
		const { status, body } = respond(entry)
		response.writeHead(status, { 'content-type': 'application/json' })
		response.end(JSON.stringify(body))
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const { port } = server.address() as AddressInfo
	return {
		apiUrl: `http://127.0.0.1:${port}`,
		requests,
		close: async () => {
			server.closeAllConnections()
			await new Promise<void>((resolve) => server.close(() => resolve()))
		},
	}
}

test('execute with --token --remote posts /v1/execute and never requires login', async () => {
	const previousMcpUrl = process.env.KODY_MCP_URL
	process.env.KODY_MCP_URL = 'http://127.0.0.1:9/unreachable-mcp'
	const api = await startApiStub(() => ({
		status: 200,
		body: { ok: true, result: { cloud: true }, logs: [] },
	}))
	let stdout = ''
	let stderr = ''
	try {
		const code = await runCli(
			[
				'execute',
				'--remote',
				'--token',
				'tok',
				'--api-url',
				api.apiUrl,
				'--code',
				'export default async () => ({ cloud: true })',
				'--params',
				'{"a":1}',
			],
			{
				stdout: (text) => (stdout += text),
				stderr: (text) => (stderr += text),
			},
		)
		assert.equal(code, 0, stderr)
	} finally {
		await api.close()
		if (previousMcpUrl === undefined) delete process.env.KODY_MCP_URL
		else process.env.KODY_MCP_URL = previousMcpUrl
	}
	assert.deepEqual(JSON.parse(stdout), { cloud: true })
	assert.deepEqual(
		api.requests.map((request) => `${request.method} ${request.url}`),
		['POST /v1/execute'],
	)
	assert.equal(api.requests[0]?.authorization, 'Bearer tok')
	assert.deepEqual(JSON.parse(api.requests[0]!.body), {
		code: 'export default async () => ({ cloud: true })',
		params: { a: 1 },
	})
})

const executeRoutingCases = [
	{ flags: ['--context', 'laptop'], routing: { context: 'laptop' } },
	{
		flags: ['--chain', 'laptop,cloud'],
		routing: { chain: ['laptop', 'cloud'] },
	},
	{ flags: ['--fallback', 'chain'], routing: { fallback: 'chain' } },
	{ flags: ['--requires', 'fs,lan'], routing: { requires: ['fs', 'lan'] } },
]

test('each routing flag opts execute into remote routing', async () => {
	const api = await startApiStub(() => ({ status: 200, body: { ok: true } }))
	const source = 'export default () => 1'
	try {
		for (const [index, { flags, routing }] of executeRoutingCases.entries()) {
			let stderr = ''
			const code = await runCli(
				[
					'execute',
					...flags,
					'--api-url',
					api.apiUrl,
					'--token',
					'tok',
					'--code',
					source,
				],
				{ stdout: () => {}, stderr: (text) => (stderr += text) },
			)
			assert.equal(code, 0, stderr)
			assert.equal(api.requests[index]?.url, '/v1/execute')
			assert.deepEqual(JSON.parse(api.requests[index]!.body), {
				code: source,
				...routing,
			})
		}
	} finally {
		await api.close()
	}
})

test('mock execute rejects remote and routing flags for both target selectors', async () => {
	for (const target of ['flag', 'env']) {
		const previous = process.env.KODY_TARGET
		try {
			if (target === 'env') process.env.KODY_TARGET = 'mock'
			const targetFlags = target === 'flag' ? ['--target', 'mock'] : []
			for (const flags of [
				['--remote'],
				...executeRoutingCases.map(({ flags }) => flags),
			]) {
				let stderr = ''
				const code = await runCli(
					[
						'execute',
						...targetFlags,
						...flags,
						'--code',
						'export default () => 1',
					],
					{ stdout: () => {}, stderr: (text) => (stderr += text) },
				)
				assert.equal(code, 1)
				assert.match(stderr, /mock target only supports local execute/)
			}
		} finally {
			if (previous === undefined) delete process.env.KODY_TARGET
			else process.env.KODY_TARGET = previous
		}
	}
})

test('default execute accepts private networking and reports an unavailable workerd without remote fallback', async () => {
	const previous = process.env.KODY_WORKERD_PATH
	process.env.KODY_WORKERD_PATH = '/nonexistent/kody-workerd'
	const api = await startApiStub(() => ({
		status: 200,
		body: { modules: [] },
	}))
	let stderr = ''
	try {
		const code = await runCli(
			[
				'execute',
				'--allow-private-network',
				'--token',
				'tok',
				'--api-url',
				api.apiUrl,
				'--code',
				'export default () => 1',
			],
			{ stdout: () => {}, stderr: (text) => (stderr += text) },
		)
		assert.equal(code, 1)
		assert.match(
			stderr,
			/Could not start workerd.*Pass --remote to run on Kody/s,
		)
		assert.ok(!api.requests.some(({ url }) => url === '/v1/execute'))
	} finally {
		await api.close()
		if (previous === undefined) delete process.env.KODY_WORKERD_PATH
		else process.env.KODY_WORKERD_PATH = previous
	}
})

test('default execute reports a disconnected API as a local setup failure', async () => {
	const api = await startApiStub(() => ({ status: 200, body: {} }))
	await api.close()
	let stdout = ''
	let stderr = ''
	const code = await runCli(
		[
			'execute',
			'--json',
			'--token',
			'tok',
			'--api-url',
			api.apiUrl,
			'--code',
			'export default () => 1',
		],
		{ stdout: (text) => (stdout += text), stderr: (text) => (stderr += text) },
	)
	assert.equal(code, 1)
	assert.match(stderr, /Pass --remote to run on Kody/)
	assert.match(stdout, /"moduleRan":\s*false/)
	assert.match(stdout, /Pass --remote to run on Kody/)
})

test('execute treats a lone positional module path like --file', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'kody-positional-file-'))
	const modulePath = join(dir, 'tick.ts')
	const source = 'export default async () => ({ fromFile: true })\n'
	await writeFile(modulePath, source)
	const api = await startApiStub(() => ({
		status: 200,
		body: { ok: true, result: { fromFile: true }, logs: [] },
	}))
	let stderr = ''
	try {
		const code = await runCli(
			[
				'execute',
				'--remote',
				'--token',
				'tok',
				'--api-url',
				api.apiUrl,
				modulePath,
			],
			{ stdout: () => {}, stderr: (text) => (stderr += text) },
		)
		assert.equal(code, 0, stderr)
	} finally {
		await api.close()
		await rm(dir, { recursive: true, force: true })
	}
	const body = JSON.parse(api.requests[0]?.body ?? '{}') as { code?: string }
	assert.equal(body.code, source)
})

test('execute rejects a positional module path that does not exist', async () => {
	let stderr = ''
	const code = await runCli(
		['execute', '--token', 'tok', '/nonexistent/kody-missing-module.ts'],
		{ stdout: () => {}, stderr: (text) => (stderr += text) },
	)
	assert.equal(code, 1)
	assert.match(
		stderr,
		/No module file at "\/nonexistent\/kody-missing-module\.ts"/,
	)
	assert.match(stderr, /--file <path>/)
	assert.doesNotMatch(stderr, /Invalid regular expression/)
})

test('apiUrlFrom pairs a preview --mcp-url with its -api host', () => {
	const preview = 'https://kody-pr-7.example.workers.dev/mcp'
	assert.equal(
		apiUrlFrom({}, {}, preview),
		'https://kody-pr-7-api.example.workers.dev',
	)
	assert.equal(
		apiUrlFrom(
			{ apiUrl: 'https://flag.test' },
			{ KODY_API_URL: 'https://env.test' },
			preview,
		),
		'https://flag.test',
	)
	assert.equal(
		apiUrlFrom({}, { KODY_API_URL: 'https://env.test' }, preview),
		'https://env.test',
	)
	assert.equal(
		apiUrlFrom({}, {}, 'https://kody.codes/mcp'),
		'https://api.kody.codes',
	)
	assert.equal(
		apiUrlFrom({}, {}, 'http://localhost:3742/mcp'),
		'https://api.kody.codes',
	)
	assert.equal(apiUrlFrom({}, {}), 'https://api.kody.codes')
})

test('positionalModuleFile keeps module source text as code', () => {
	const exists = (path: string) => path === 'mod.js'
	assert.equal(positionalModuleFile('mod.js', exists), 'mod.js')
	assert.equal(
		positionalModuleFile('export default () => 1', exists),
		undefined,
	)
	assert.equal(positionalModuleFile('', exists), undefined)
	assert.throws(
		() => positionalModuleFile('missing.mts', exists),
		/No module file/,
	)
})

test('execute without token or login prompts clearly', async () => {
	await withTempKodyHome(async () => {
		const previousMcpUrl = process.env.KODY_MCP_URL
		process.env.KODY_MCP_URL = 'http://127.0.0.1:9/unreachable-mcp'
		let stderr = ''
		try {
			const code = await runCli(
				['execute', '--remote', '--code', 'export default () => 1'],
				{
					stdout: () => {},
					stderr: (text) => (stderr += text),
				},
			)
			assert.equal(code, 1)
		} finally {
			if (previousMcpUrl === undefined) delete process.env.KODY_MCP_URL
			else process.env.KODY_MCP_URL = previousMcpUrl
		}
		assert.match(stderr, /Not authenticated/)
		assert.match(stderr, /cliCredentialBootstrap/)
		assert.match(stderr, /cli_command/)
		assert.match(stderr, /never ask a human to paste a token/)
		assert.match(stderr, /kody login/)
		assert.match(stderr, /tokenCreate/)
		assert.match(stderr, /org:execute/)
		assert.match(stderr, /KODY_API_TOKEN/)
	})
})

test('Local execute without token or login fails clearly', async () => {
	const previousToken = process.env.KODY_API_TOKEN
	const previousXdg = process.env.XDG_CONFIG_HOME
	const xdg = mkdtempSync(join(tmpdir(), 'kody-cli-no-login-'))
	process.env.XDG_CONFIG_HOME = xdg
	delete process.env.KODY_API_TOKEN
	let stderr = ''
	try {
		const code = await runCli(
			[
				'execute',
				'--mcp-url',
				'https://no-login-test.invalid/mcp',
				'--api-url',
				'https://api.no-login-test.invalid',
				'--code',
				'export default () => 1',
			],
			{ stdout: () => {}, stderr: (text) => (stderr += text) },
		)
		assert.equal(code, 1)
	} finally {
		if (previousToken === undefined) delete process.env.KODY_API_TOKEN
		else process.env.KODY_API_TOKEN = previousToken
		if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME
		else process.env.XDG_CONFIG_HOME = previousXdg
	}
	assert.match(stderr, /Local execute: not authenticated/)
	assert.match(stderr, /cliCredentialBootstrap/)
	assert.match(stderr, /cli_command/)
	assert.match(stderr, /never ask a human to paste a token/)
	assert.match(stderr, /kody login/)
	assert.match(stderr, /tokenCreate|KODY_API_TOKEN/)
	assert.doesNotMatch(stderr, /workerd did not start|Could not start workerd/)
})

test('Local execute with login (no API token) sends OAuth access token as Bearer', async () => {
	const previousToken = process.env.KODY_API_TOKEN
	const previousXdg = process.env.XDG_CONFIG_HOME
	const previousMcpUrl = process.env.KODY_MCP_URL
	const xdg = mkdtempSync(join(tmpdir(), 'kody-cli-login-local-'))
	process.env.XDG_CONFIG_HOME = xdg
	delete process.env.KODY_API_TOKEN
	// Loopback API origins pair only with a loopback MCP origin; the stored login is fresh, so it is never contacted.
	const mcpUrl = 'http://127.0.0.1:9/mcp'
	process.env.KODY_MCP_URL = mcpUrl
	const credentials = sampleLoginCredentials({ mcpUrl, resource: mcpUrl })
	saveCredentials(credentials, createFileBackend(fileStorePath(mcpUrl)))
	const api = await startApiStub(() => ({
		status: 403,
		body: {
			error: { code: 'feature_disabled', message: 'local-execute is off' },
		},
	}))

	let stderr = ''
	try {
		const code = await runCli(
			[
				'execute',
				'--mcp-url',
				mcpUrl,
				'--api-url',
				api.apiUrl,
				'--code',
				'export default () => 1',
			],
			{ stdout: () => {}, stderr: (text) => (stderr += text) },
		)
		assert.equal(code, 1)
	} finally {
		await api.close()
		if (previousToken === undefined) delete process.env.KODY_API_TOKEN
		else process.env.KODY_API_TOKEN = previousToken
		if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME
		else process.env.XDG_CONFIG_HOME = previousXdg
		if (previousMcpUrl === undefined) delete process.env.KODY_MCP_URL
		else process.env.KODY_MCP_URL = previousMcpUrl
	}
	// The local run record begin goes first with the same bearer as the run.
	assert.deepEqual(
		api.requests.map((request) => [
			new URL(request.url, api.apiUrl).pathname.endsWith(
				localExecuteRunBeginPath,
			),
			request.authorization,
		]),
		[
			[true, `Bearer ${credentials.accessToken}`],
			[false, `Bearer ${credentials.accessToken}`],
		],
	)
	assert.match(stderr, /feature_disabled[\s\S]*local-execute/)
	assert.equal(stderr.includes(credentials.accessToken), false)
})

test('Local execute prefers --token over a stored login session', async () => {
	const previousToken = process.env.KODY_API_TOKEN
	const previousXdg = process.env.XDG_CONFIG_HOME
	const previousMcpUrl = process.env.KODY_MCP_URL
	const xdg = mkdtempSync(join(tmpdir(), 'kody-cli-token-wins-'))
	process.env.XDG_CONFIG_HOME = xdg
	delete process.env.KODY_API_TOKEN
	const mcpUrl = 'https://token-wins.test/mcp'
	process.env.KODY_MCP_URL = mcpUrl
	saveCredentials(
		sampleLoginCredentials({
			mcpUrl,
			resource: mcpUrl,
			accessToken: 'oauth-should-not-win',
		}),
		createFileBackend(fileStorePath(mcpUrl)),
	)
	const api = await startApiStub(() => ({
		status: 403,
		body: {
			error: { code: 'feature_disabled', message: 'local-execute is off' },
		},
	}))

	let stderr = ''
	try {
		const code = await runCli(
			[
				'execute',
				'--token',
				'kody_at_explicit',
				'--mcp-url',
				mcpUrl,
				'--api-url',
				api.apiUrl,
				'--code',
				'export default () => 1',
			],
			{ stdout: () => {}, stderr: (text) => (stderr += text) },
		)
		assert.equal(code, 1)
	} finally {
		await api.close()
		if (previousToken === undefined) delete process.env.KODY_API_TOKEN
		else process.env.KODY_API_TOKEN = previousToken
		if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME
		else process.env.XDG_CONFIG_HOME = previousXdg
		if (previousMcpUrl === undefined) delete process.env.KODY_MCP_URL
		else process.env.KODY_MCP_URL = previousMcpUrl
	}
	// The local run record begin goes first with the same bearer as the run.
	assert.deepEqual(
		api.requests.map((request) => [
			new URL(request.url, api.apiUrl).pathname.endsWith(
				localExecuteRunBeginPath,
			),
			request.authorization,
		]),
		[
			[true, 'Bearer kody_at_explicit'],
			[false, 'Bearer kody_at_explicit'],
		],
	)
	assert.match(stderr, /feature_disabled/)
})

test('execute token paths surface feature_disabled and insufficient_scope', async () => {
	const previousToken = process.env.KODY_API_TOKEN
	delete process.env.KODY_API_TOKEN
	let statusBody: unknown = null
	const server = createServer((request, response) => {
		request.resume()
		response.writeHead(403, { 'content-type': 'application/json' })
		response.end(JSON.stringify(statusBody))
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const { port } = server.address() as AddressInfo
	const moduleArgs = [
		'--api-url',
		`http://127.0.0.1:${port}`,
		'--code',
		'export default () => 1',
	]
	const cases: Array<{
		args: Array<string>
		statusBody: unknown
		pattern: RegExp
	}> = [
		{
			args: ['execute', '--token', 'tok', ...moduleArgs],
			statusBody: {
				error: { code: 'feature_disabled', message: 'local-execute is off' },
			},
			pattern: /feature_disabled[\s\S]*local-execute/,
		},
		{
			args: ['execute', '--token', 'tok', ...moduleArgs],
			statusBody: {
				error: {
					code: 'insufficient_scope',
					message: 'need local-execute',
					details: { required_scope: 'local-execute' },
				},
			},
			pattern:
				/insufficient_scope[\s\S]*cliCredentialBootstrap[\s\S]*tokenCreate[\s\S]*local-execute/,
		},
		{
			args: ['execute', '--remote', '--token', 'tok', ...moduleArgs],
			statusBody: {
				error: { code: 'feature_disabled', message: 'local-execute is off' },
			},
			pattern: /feature_disabled[\s\S]*local-execute/,
		},
		{
			args: ['execute', '--remote', '--token', 'tok', ...moduleArgs],
			statusBody: {
				error: {
					code: 'insufficient_scope',
					message: 'need email:send',
					details: { required_scopes: ['local-execute', 'email:send'] },
				},
			},
			pattern: /insufficient_scope[\s\S]*email:send[\s\S]*tokenCreate/,
		},
	]
	try {
		for (const entry of cases) {
			statusBody = entry.statusBody
			let stderr = ''
			const code = await runCli(entry.args, {
				stdout: () => {},
				stderr: (text) => (stderr += text),
			})
			assert.equal(code, 1, stderr)
			assert.match(stderr, entry.pattern)
		}
	} finally {
		server.closeAllConnections()
		await new Promise<void>((resolve) => server.close(() => resolve()))
		if (previousToken === undefined) delete process.env.KODY_API_TOKEN
		else process.env.KODY_API_TOKEN = previousToken
	}
})

test('Local execute --invoke rejects non-package export keys outside a package', async () => {
	const previous = process.cwd()
	const root = await mkdtemp(join(tmpdir(), 'kody-invoke-bad-'))
	let stderr = ''
	try {
		process.chdir(root)
		const code = await runCli(['execute', '--invoke', './not-an-export'], {
			stdout: () => {},
			stderr: (text) => (stderr += text),
		})
		assert.equal(code, 1)
		assert.match(
			stderr,
			/neither a local package export nor a published package specifier/,
		)
	} finally {
		process.chdir(previous)
		await rm(root, { recursive: true, force: true, maxRetries: 10 })
	}
})

test('buildExecuteToolArgs mints invoke into code and keeps params', () => {
	assert.deepEqual(
		buildExecuteToolArgs({
			invoke: '@acme/skills#skill-get',
			params: { name: 'demo' },
			conversationId: 'conv-1',
		}),
		{
			code: `import action from "kody:@acme/skills/skill-get"

export default async function main(params) {
	return await action(params)
}`,
			params: { name: 'demo' },
			conversationId: 'conv-1',
		},
	)
	assert.throws(
		() => buildExecuteToolArgs({ invoke: 'https://example.com/mod.js' }),
		/Unsupported execute invoke specifier/,
	)
})

test('buildExecuteToolArgs rejects invoke combined with code', () => {
	assert.throws(
		() =>
			buildExecuteToolArgs({
				invoke: 'kody:@scope/pkg/export',
				code: 'export default async function main() {}',
			}),
		/--invoke cannot be combined/,
	)
})

test('executeSourcesConflict rejects invoke with code or file flags', () => {
	assert.equal(
		executeSourcesConflict({
			invoke: 'kody:@scope/pkg/export',
			hasCodeFlag: true,
			hasFileFlag: false,
			positionalModule: '',
		}),
		true,
	)
	assert.equal(
		executeSourcesConflict({
			invoke: 'kody:@scope/pkg/export',
			hasCodeFlag: false,
			hasFileFlag: true,
			positionalModule: '',
		}),
		true,
	)
	assert.equal(
		executeSourcesConflict({
			invoke: 'kody:@scope/pkg/export',
			hasCodeFlag: false,
			hasFileFlag: false,
			positionalModule: '',
		}),
		false,
	)
})

test('buildExecuteToolArgs errors when neither invoke nor code is provided', () => {
	assert.throws(
		() => buildExecuteToolArgs({}),
		/Provide --invoke, --code, --file/,
	)
	assert.throws(
		() => buildExecuteToolArgs({ code: '' }),
		/Provide --invoke, --code, --file/,
	)
	assert.throws(
		() => buildExecuteToolArgs({ invoke: '' }),
		/Provide a non-empty --invoke value/,
	)
})

test('redact strips token-looking assignments', () => {
	assert.equal(
		redact('access_token=abc123 refresh_token: xyz'),
		'access_token=[redacted] refresh_token=[redacted]',
	)
})

test('version checks never open stored keychain credentials', async () => {
	const password = mock.method(Entry.prototype, 'getPassword', () => {
		throw new Error('Informational commands cannot read credentials')
	})
	try {
		for (const command of ['version', '--version']) {
			let output = ''
			const code = await runCli([command], {
				stdout: (text) => {
					output += text
				},
				stderr: (text) => assert.fail(text),
			})
			assert.equal(code, 0)
			assert.ok(output.length > 0)
		}
		assert.equal(password.mock.callCount(), 0)
	} finally {
		password.mock.restore()
	}
})

test('local daemon status never opens stored keychain credentials', async () => {
	const password = mock.method(Entry.prototype, 'getPassword', () => {
		throw new Error('daemon status must not read credentials')
	})
	try {
		let stdout = ''
		let stderr = ''
		const code = await runCli(['daemon', 'status', '--json'], {
			stdout: (text) => {
				stdout += text
			},
			stderr: (text) => {
				stderr += text
			},
		})
		assert.ok(code === 0 || code === 1, stderr)
		assert.ok(stdout.length > 0 || stderr.length > 0)
		assert.equal(password.mock.callCount(), 0)
		assert.doesNotMatch(stderr, /daemon status must not read credentials/)
	} finally {
		password.mock.restore()
	}
})
