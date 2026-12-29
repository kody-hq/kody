import { createPrivateKey, createPublicKey } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { expect, test, vi } from 'vitest'
import { consoleError } from '#worker/test-support/console-spies.ts'
import {
	TEST_OIDC_SIGNING_KEY_ID,
	TEST_OIDC_SIGNING_PRIVATE_KEY_PEM,
} from '#worker/oidc/test-signing-key.ts'
import { isRetryableDeployFailure } from './retry-classifiers.ts'
import {
	buildSecrets,
	buildSpawnEnv,
	buildWranglerSecretBulkFlags,
	collectSpawnedProcessOutput,
	isSecretBulkUndeployedVersionError,
	parseDotenv,
	parseEnvSourceSpec,
	retrySecretBulkUpload,
	shouldFallbackToVersionedSecretBulk,
	toSecretBulkJson,
} from './sync-worker-secrets'

const baseOptions = {
	env: undefined,
	name: undefined,
	config: undefined,
	dotenvPaths: [],
	setPairs: [],
	setFromEnv: [],
	setFromEnvOptional: [],
	generateCookieSecret: false,
	includeEmpty: false,
	emptyAsSpace: false,
}

test('preview OIDC generation replaces the fixture and produces a unique RSA key pair', async () => {
	const options = {
		...baseOptions,
		generateOidcSigningKey: true,
		dotenvPaths: ['packages/worker/.env.example'],
	}
	const first = await buildSecrets(options)
	const second = await buildSecrets(options)
	const firstKid = first.get('OIDC_SIGNING_KEY_ID')
	const secondKid = second.get('OIDC_SIGNING_KEY_ID')
	expect(firstKid).toMatch(/^kody-oidc-preview-/)
	expect(secondKid).toMatch(/^kody-oidc-preview-/)
	expect(firstKid).not.toBe(secondKid)
	expect(firstKid).not.toBe(TEST_OIDC_SIGNING_KEY_ID)

	const firstPem = first.get('OIDC_SIGNING_PRIVATE_KEY_PEM') ?? ''
	const secondPem = second.get('OIDC_SIGNING_PRIVATE_KEY_PEM') ?? ''
	expect(firstPem).toMatch(/^-----BEGIN PRIVATE KEY-----/)
	const firstKey = createPrivateKey(firstPem)
	const secondKey = createPrivateKey(secondPem)
	expect(firstKey.asymmetricKeyType).toBe('rsa')
	expect(firstKey.asymmetricKeyDetails?.modulusLength).toBe(2048)
	const modulus = createPublicKey(firstKey).export({ format: 'jwk' }).n
	expect(modulus).not.toBe(
		createPublicKey(secondKey).export({ format: 'jwk' }).n,
	)
	expect(modulus).not.toBe(
		createPublicKey(createPrivateKey(TEST_OIDC_SIGNING_PRIVATE_KEY_PEM)).export(
			{
				format: 'jwk',
			},
		).n,
	)
})

test('OIDC generation is opt-in and works without dotenv inputs', async () => {
	const withoutGeneration = await buildSecrets(baseOptions)
	expect(withoutGeneration.has('OIDC_SIGNING_KEY_ID')).toBe(false)
	expect(withoutGeneration.has('OIDC_SIGNING_PRIVATE_KEY_PEM')).toBe(false)
	const generated = await buildSecrets({
		...baseOptions,
		generateOidcSigningKey: true,
	})
	expect(generated.get('OIDC_SIGNING_KEY_ID')).toMatch(/^kody-oidc-preview-/)
	expect(generated.get('OIDC_SIGNING_PRIVATE_KEY_PEM')).toMatch(
		/^-----BEGIN PRIVATE KEY-----/,
	)
})

test('toSecretBulkJson stages JSON, PEM, and backslash values verbatim for wrangler secret bulk', () => {
	const frameKeys = JSON.stringify([
		{
			kid: 'ecp-frame-test',
			privateKeyJwk: { kty: 'OKP', crv: 'Ed25519', x: 'x', d: 'd' },
			notAfter: 1,
		},
	])
	const secrets = new Map([
		['ECP_FRAME_SIGNING_KEYS', frameKeys],
		[
			'OIDC_SIGNING_PRIVATE_KEY_PEM',
			'-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----',
		],
		['LITERAL_ESCAPE', '\\n "quoted" \\"'],
	])
	const staged = JSON.parse(toSecretBulkJson(secrets)) as Record<string, string>
	expect(Object.keys(staged)).toEqual([
		'ECP_FRAME_SIGNING_KEYS',
		'LITERAL_ESCAPE',
		'OIDC_SIGNING_PRIVATE_KEY_PEM',
	])
	for (const [key, value] of secrets) expect(staged[key]).toBe(value)
	expect(JSON.parse(staged.ECP_FRAME_SIGNING_KEYS!)).toEqual(
		JSON.parse(frameKeys),
	)
})

test('parseDotenv reads escaped multiline PEM values and literal backslash-n', () => {
	expect(
		parseDotenv(
			'OIDC_SIGNING_PRIVATE_KEY_PEM="-----BEGIN PRIVATE KEY-----\\nMIIE\\n-----END PRIVATE KEY-----"\nLITERAL_ESCAPE="\\\\n"\n',
		),
	).toEqual(
		new Map([
			[
				'OIDC_SIGNING_PRIVATE_KEY_PEM',
				'-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----',
			],
			['LITERAL_ESCAPE', '\\n'],
		]),
	)
})

test('parseDotenv strips trailing inline comments after quoted values while preserving hashes inside quotes', () => {
	expect(
		parseDotenv(
			[
				`ECP_FRAME_SIGNING_KEYS='[{"kid":"ecp-frame-test-1"}]' # local key`,
				`DOUBLE_QUOTED="hello \\"world\\" # keep" # trailing comment`,
				`TRAILING_BACKSLASH="ends-with-slash\\\\" # comment`,
				`SINGLE_ESCAPED='it\\'s # fine' # comment`,
				`NO_SPACE_COMMENT="value"#comment`,
				`EMPTY_SINGLE='' # empty`,
				`EMPTY_DOUBLE="" # empty`,
				`INNER_APOSTROPHE='[{"kid":"bob's-key"}]'`,
				`INNER_APOSTROPHE_COMMENT='[{"kid":"bob's-key"}]' # local key`,
				`SINGLE_TRAILING_SLASH='abc\\'`,
				`COMMENT_WITH_QUOTE="bar" # "note"`,
				`UNQUOTED_HASH=abc#123`,
				`TRAILING_GARBAGE="bar" baz`,
			].join('\n'),
		),
	).toEqual(
		new Map([
			['ECP_FRAME_SIGNING_KEYS', '[{"kid":"ecp-frame-test-1"}]'],
			['DOUBLE_QUOTED', 'hello "world" # keep'],
			['TRAILING_BACKSLASH', 'ends-with-slash\\'],
			['SINGLE_ESCAPED', "it's # fine"],
			['NO_SPACE_COMMENT', 'value'],
			['EMPTY_SINGLE', ''],
			['EMPTY_DOUBLE', ''],
			['INNER_APOSTROPHE', '[{"kid":"bob\'s-key"}]'],
			['INNER_APOSTROPHE_COMMENT', '[{"kid":"bob\'s-key"}]'],
			['SINGLE_TRAILING_SLASH', 'abc\\'],
			['COMMENT_WITH_QUOTE', 'bar'],
			['UNQUOTED_HASH', 'abc#123'],
			['TRAILING_GARBAGE', '"bar" baz'],
		]),
	)
})

test('buildSpawnEnv preserves optional vars only when they have values', () => {
	const options = {
		...baseOptions,
		setFromEnvOptional: ['CLOUDFLARE_API_BASE_URL', 'SENTRY_DSN'],
	}
	const withoutOptionalValues = buildSpawnEnv(options, {
		CLOUDFLARE_API_BASE_URL: '',
		COOKIE_SECRET: 'cookie',
		PATH: '/usr/bin',
		SENTRY_DSN: '',
	})
	expect(withoutOptionalValues).toMatchObject({
		COOKIE_SECRET: 'cookie',
		PATH: '/usr/bin',
	})
	expect(withoutOptionalValues.CLOUDFLARE_API_BASE_URL).toBeUndefined()
	expect(withoutOptionalValues.SENTRY_DSN).toBeUndefined()

	const optionalValues = {
		CLOUDFLARE_API_BASE_URL: 'https://api.cloudflare.com',
		PATH: '/usr/bin',
		SENTRY_DSN: 'https://examplePublicKey@o0.ingest.sentry.io/0',
	}
	expect(buildSpawnEnv(options, optionalValues)).toMatchObject(optionalValues)
})

test('NAME=SOURCE specs upload the source variable under the worker secret name', async () => {
	expect(parseEnvSourceSpec('SENTRY_DSN')).toEqual({
		key: 'SENTRY_DSN',
		sourceKey: 'SENTRY_DSN',
	})
	expect(
		parseEnvSourceSpec('CLOUDFLARE_API_TOKEN=CLOUDFLARE_RUNTIME_API_TOKEN'),
	).toEqual({
		key: 'CLOUDFLARE_API_TOKEN',
		sourceKey: 'CLOUDFLARE_RUNTIME_API_TOKEN',
	})

	vi.stubEnv('CLOUDFLARE_API_TOKEN', 'deploy-token')
	vi.stubEnv('CLOUDFLARE_RUNTIME_API_TOKEN', 'runtime-token')
	vi.stubEnv('COOKIE_SECRET', 'cookie')
	try {
		const secrets = await buildSecrets({
			...baseOptions,
			setFromEnv: ['COOKIE_SECRET'],
			setFromEnvOptional: ['CLOUDFLARE_API_TOKEN=CLOUDFLARE_RUNTIME_API_TOKEN'],
		})
		expect(secrets.get('CLOUDFLARE_API_TOKEN')).toBe('runtime-token')
		expect(secrets.get('COOKIE_SECRET')).toBe('cookie')
		expect(secrets.has('CLOUDFLARE_RUNTIME_API_TOKEN')).toBe(false)

		vi.stubEnv('CLOUDFLARE_RUNTIME_API_TOKEN', '')
		const withoutRuntimeToken = await buildSecrets({
			...baseOptions,
			setFromEnvOptional: ['CLOUDFLARE_API_TOKEN=CLOUDFLARE_RUNTIME_API_TOKEN'],
		})
		expect(withoutRuntimeToken.has('CLOUDFLARE_API_TOKEN')).toBe(false)
	} finally {
		vi.unstubAllEnvs()
	}

	// Required specs fail closed on the empty string GitHub Actions renders for
	// an unset secret instead of silently skipping it.
	vi.stubEnv('CLOUDFLARE_API_TOKEN', 'deploy-token')
	vi.stubEnv('CLOUDFLARE_RUNTIME_API_TOKEN', '')
	const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
		throw new Error('process.exit called')
	}) as never)
	consoleError.mockImplementation(() => {})
	try {
		await expect(
			buildSecrets({
				...baseOptions,
				setFromEnv: ['CLOUDFLARE_API_TOKEN=CLOUDFLARE_RUNTIME_API_TOKEN'],
			}),
		).rejects.toThrow('process.exit called')
		expect(consoleError).toHaveBeenCalledWith(
			'Missing required environment variable: CLOUDFLARE_RUNTIME_API_TOKEN',
		)
	} finally {
		exitSpy.mockRestore()
		vi.unstubAllEnvs()
	}

	const spawnEnv = buildSpawnEnv(
		{
			...baseOptions,
			setFromEnvOptional: ['CLOUDFLARE_API_TOKEN=CLOUDFLARE_RUNTIME_API_TOKEN'],
		},
		{ CLOUDFLARE_API_TOKEN: 'deploy-token', CLOUDFLARE_RUNTIME_API_TOKEN: '' },
	)
	expect(spawnEnv.CLOUDFLARE_API_TOKEN).toBe('deploy-token')
	expect(spawnEnv.CLOUDFLARE_RUNTIME_API_TOKEN).toBeUndefined()
})

test('secret bulk omits empty --env so --name pins the unsuffixed script', () => {
	const secretsFile = '/tmp/wrangler-secrets.env'
	expect(
		buildWranglerSecretBulkFlags(
			{
				...baseOptions,
				env: '',
				name: 'kody-runtime',
				config: 'packages/runtime-worker/wrangler-production.generated.json',
			},
			secretsFile,
		),
	).toEqual([
		'secret',
		'bulk',
		secretsFile,
		'--name',
		'kody-runtime',
		'--config',
		'packages/runtime-worker/wrangler-production.generated.json',
	])

	expect(
		buildWranglerSecretBulkFlags(
			{
				...baseOptions,
				env: 'production',
				config: 'packages/worker/wrangler-production.generated.json',
			},
			secretsFile,
		),
	).toEqual([
		'secret',
		'bulk',
		secretsFile,
		'--env',
		'production',
		'--config',
		'packages/worker/wrangler-production.generated.json',
	])
})

test('versioned secrets stage bindings without deploying pending code', () => {
	expect(
		buildWranglerSecretBulkFlags(
			{ ...baseOptions, versioned: true, env: '', name: 'kody-platform' },
			'/tmp/secrets.env',
		),
	).toEqual([
		'versions',
		'secret',
		'bulk',
		'/tmp/secrets.env',
		'--name',
		'kody-platform',
	])

	expect(
		buildWranglerSecretBulkFlags(
			{
				...baseOptions,
				versioned: true,
				env: 'production',
				config: 'packages/worker/wrangler-production.generated.json',
			},
			'/tmp/secrets.env',
		),
	).toEqual([
		'versions',
		'secret',
		'bulk',
		'/tmp/secrets.env',
		'--env',
		'production',
		'--config',
		'packages/worker/wrangler-production.generated.json',
	])
})

test('secret bulk detects Cloudflare 10215 undeployed-version refusals', () => {
	expect(
		isSecretBulkUndeployedVersionError(
			"Secret edit failed. You attempted to modify a secret, but the latest version of your Worker isn't currently deployed. [code: 10215]",
		),
	).toBe(true)
	expect(
		isSecretBulkUndeployedVersionError(
			'PATCH /accounts/acct/workers/scripts/kody-runtime/secrets-bulk -> 503 Service Unavailable',
		),
	).toBe(false)
	expect(
		shouldFallbackToVersionedSecretBulk(
			{ versioned: undefined },
			{
				exitCode: 1,
				output:
					"Secret edit failed. You attempted to modify a secret, but the latest version of your Worker isn't currently deployed. [code: 10215]",
			},
		),
	).toBe(true)
	expect(
		shouldFallbackToVersionedSecretBulk(
			{ versioned: true },
			{
				exitCode: 1,
				output:
					"Secret edit failed. You attempted to modify a secret, but the latest version of your Worker isn't currently deployed. [code: 10215]",
			},
		),
	).toBe(false)
})

test('live secret sync never falls back to staging a version', () => {
	expect(
		shouldFallbackToVersionedSecretBulk(
			{ requireLive: true },
			{
				exitCode: 1,
				output:
					"Secret edit failed. The latest version of your Worker isn't currently deployed. [code: 10215]",
			},
		),
	).toBe(false)
})

test('secret bulk rejects --env with --name so it cannot target name-env', () => {
	const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
		throw new Error('process.exit called')
	}) as never)
	consoleError.mockImplementation(() => {})
	try {
		expect(() =>
			buildWranglerSecretBulkFlags(
				{
					...baseOptions,
					env: 'production',
					name: 'kody-runtime',
				},
				'/tmp/wrangler-secrets.env',
			),
		).toThrow('process.exit called')
		expect(consoleError).toHaveBeenCalledWith(
			expect.stringContaining('kody-runtime-production'),
		)
	} finally {
		exitSpy.mockRestore()
	}
})

test('secret bulk retries a Cloudflare 503 then fails fast on real errors', async () => {
	const secretBulk503 = {
		exitCode: 1,
		output: [
			'🚨 Secrets failed to upload',
			'',
			'Received a malformed response from the API',
			'',
			'  upstream connect error or disconnect/reset before headers. reset reason: connection termination',
			'  PATCH /accounts/acct/workers/scripts/kody-runtime/secrets-bulk -> 503 Service Unavailable',
		].join('\n'),
	}
	const upload = async (
		results: Array<{ exitCode: number; output: string }>,
	) => {
		let calls = 0
		const delays: Array<number> = []
		const retries: Array<number> = []
		const final = await retrySecretBulkUpload(
			async () => {
				const next = results[Math.min(calls, results.length - 1)]
				calls += 1
				if (!next) throw new Error('missing upload fixture')
				return next
			},
			{
				attempts: 3,
				baseDelayMs: 25,
				sleep: async (ms) => {
					delays.push(ms)
				},
				onRetry: ({ attempt }) => {
					retries.push(attempt)
				},
			},
		)
		return { ...final, calls, delays, retries }
	}

	expect(
		await upload([secretBulk503, { exitCode: 0, output: 'Uploaded' }]),
	).toEqual({
		exitCode: 0,
		output: 'Uploaded',
		calls: 2,
		delays: [25],
		retries: [1],
	})
	expect(await upload([secretBulk503])).toMatchObject({ exitCode: 1, calls: 3 })
	expect(
		await upload([
			{ exitCode: 1, output: 'Authentication error [code: 9109]' },
		]),
	).toMatchObject({ exitCode: 1, calls: 1, delays: [], retries: [] })
})

test('secret bulk retries the Cloudflare 10002 response without widening deploy retries', async () => {
	const output =
		'An unknown error has occurred. If this error persists, please file a report in the workers-sdk GitHub repository (https://github.com/cloudflare/workers-sdk/issues) or reach out to your account team. [code: 10002]'
	const run = vi
		.fn()
		.mockResolvedValueOnce({ exitCode: 1, output })
		.mockResolvedValueOnce({ exitCode: 0, output: 'Uploaded' })
	const sleep = vi.fn(async () => {})

	expect(
		await retrySecretBulkUpload(run, { sleep, onRetry: () => {} }),
	).toEqual({
		exitCode: 0,
		output: 'Uploaded',
	})
	expect(run).toHaveBeenCalledTimes(2)
	expect(sleep.mock.calls).toEqual([[10_000]])
	expect(isRetryableDeployFailure(output)).toBe(false)
})

test.each([
	'Authentication error [code: 10000]',
	'Invalid binding name [code: 10002]',
])('secret bulk fails immediately on %s', async (output) => {
	const run = vi.fn(async () => ({ exitCode: 1, output }))
	const sleep = vi.fn(async () => {})

	expect(await retrySecretBulkUpload(run, { sleep })).toEqual({
		exitCode: 1,
		output,
	})
	expect(run).toHaveBeenCalledOnce()
	expect(sleep).not.toHaveBeenCalled()
})

test('secret bulk output includes stderr that arrives after exit', async () => {
	const stdout = new PassThrough()
	const stderr = new PassThrough()
	const proc = Object.assign(new EventEmitter(), { stdout, stderr })
	const resultPromise = collectSpawnedProcessOutput(proc)

	proc.emit('exit', 1)
	stderr.write(
		'PATCH /accounts/acct/workers/scripts/kody-runtime/secrets-bulk -> 503 Service Unavailable\n',
	)
	stdout.end()
	stderr.end()
	proc.emit('close', 1)

	const result = await resultPromise
	expect(result.exitCode).toBe(1)
	expect(result.output).toContain('secrets-bulk -> 503 Service Unavailable')
})
