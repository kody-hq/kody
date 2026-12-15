import { readFileSync, statSync } from 'node:fs'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test, vi } from 'vitest'
import {
	deployPackageAppRelease,
	deployPackageAppWorker,
	packageAppReleaseConfigs,
	packageAppServingSecrets,
	verifyPackageAppServingFront,
	waitForPackageAppFront,
} from './package-app-release.ts'
import { hashReleaseWorker } from './worker-release-bundles.ts'

test('waits for a newly deployed front to serve healthy JSON for the tested commit', async () => {
	const fetchImpl = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(new Response('<!DOCTYPE html>', { status: 404 }))
		.mockResolvedValueOnce(new Response('<!DOCTYPE html>'))
		.mockResolvedValueOnce(Response.json({ status: 'ok', commitSha: 'old' }))
		.mockResolvedValueOnce(Response.json({ status: 'ok', commitSha: 'tested' }))
	const pause = vi.fn(async () => {})
	await waitForPackageAppFront('https://front.example.test', 'tested', {
		fetchImpl,
		pause,
	})
	expect(fetchImpl).toHaveBeenCalledTimes(4)
	expect(fetchImpl.mock.calls[0]?.[0].toString()).toBe(
		'https://front.example.test/__runtime/health',
	)
	expect(pause).toHaveBeenCalledTimes(3)
})

test('fails the canary if the front never becomes healthy', async () => {
	const fetchImpl = vi.fn(
		async () => new Response('<!DOCTYPE html>', { status: 500 }),
	)
	await expect(
		waitForPackageAppFront('https://front.example.test', 'tested', {
			fetchImpl,
			pause: async () => {},
		}),
	).rejects.toThrow(
		'Package-app front or private compute RPC failed its canary.',
	)
	expect(fetchImpl).toHaveBeenCalledTimes(20)
})

test('requires non-health requests to return 404 for the production canary', async () => {
	const fetchImpl = vi
		.fn<typeof fetch>()
		.mockImplementation(async (input) =>
			new URL(String(input)).pathname === '/__runtime/health'
				? Response.json({ status: 'ok', commitSha: 'tested' })
				: new Response(null, { status: 200 }),
		)
	await expect(
		waitForPackageAppFront('https://front.example.test', 'tested', {
			fetchImpl,
			pause: async () => {},
			checkHealthOnly: true,
		}),
	).rejects.toThrow('failed its canary')
	expect(fetchImpl).toHaveBeenCalledTimes(40)
})

test('keeps compute private and forwards existing state ownership from the front', () => {
	const runtime = {
		routes: [{ pattern: '*.example.test' }],
		migrations: [{ tag: 'v1' }],
		workflows: [
			{
				binding: 'DYNAMIC_CALLABLE_WORKFLOWS',
				name: 'runtime-workflow',
				class_name: 'DynamicCallableWorkflow',
				limits: {},
			},
		],
		services: [{ binding: 'JOBS', service: 'jobs' }],
		kv_namespaces: [
			{ binding: 'BUNDLE_ARTIFACTS_KV', id: 'kv' },
			{ binding: 'OAUTH_KV', id: 'oauth' },
		],
		r2_buckets: [{ binding: 'PACKAGE_WASM', bucket_name: 'wasm' }],
		vars: { SENTRY_ENVIRONMENT: 'test' },
		durable_objects: {
			bindings: [
				{ name: 'STORAGE_RUNNER', class_name: 'StorageRunner' },
				{ name: 'LIMITER', class_name: 'Bucket', script_name: 'state' },
			],
		},
		queues: { producers: [], consumers: [{ queue: 'test' }] },
	}
	const { front, compute } = packageAppReleaseConfigs(
		runtime,
		'runtime',
		'compute',
		false,
	)
	expect(front).not.toHaveProperty('routes')
	expect(front).not.toHaveProperty('migrations')
	expect(front.workflows).toEqual([
		{
			binding: 'DYNAMIC_CALLABLE_WORKFLOWS',
			name: 'runtime-workflow',
			class_name: 'DynamicCallableWorkflow',
			script_name: 'runtime',
		},
	])
	expect(front.workers_dev).toBe(false)
	expect(front.services).toEqual([
		...runtime.services,
		{
			binding: 'RUNTIME_WORKER',
			service: 'runtime',
			entrypoint: 'RuntimeWorkerService',
		},
		{ binding: 'APP_COMPUTE', service: 'compute', entrypoint: 'AppCompute' },
	])
	expect(front.durable_objects.bindings).toEqual([
		{ ...runtime.durable_objects.bindings[0], script_name: 'runtime' },
		runtime.durable_objects.bindings[1],
	])
	expect(front.queues).toEqual({ producers: [] })
	expect(compute).toEqual({
		workers_dev: false,
		preview_urls: false,
		vars: { SENTRY_ENVIRONMENT: 'test' },
		kv_namespaces: [runtime.kv_namespaces[0]],
		r2_buckets: runtime.r2_buckets,
	})
	expect(
		packageAppReleaseConfigs(runtime, 'runtime', 'compute', true).front
			.workers_dev,
	).toBe(true)
})

test.each([false, true])(
	'only publishes the private serving front after the commit-checked probe (healthy: %s)',
	async (healthy) => {
		const root = await mkdtemp(path.join(tmpdir(), 'package-app-release-'))
		try {
			const workers = Object.fromEntries(
				await Promise.all(
					(
						[
							['compute', 'app-compute-worker.js'],
							['front', 'package-app-front.js'],
						] as const
					).map(async ([worker, entry]) => {
						const directory = path.join(root, worker)
						await mkdir(directory)
						await writeFile(path.join(directory, entry), 'export default {}')
						return [
							worker,
							{
								entry: `${worker}/${entry}`,
								sha256: await hashReleaseWorker(directory),
							},
						]
					}),
				),
			)
			const runtimePath = path.join(root, 'runtime.json')
			await writeFile(
				path.join(root, 'release.json'),
				JSON.stringify({ tree: 'tested-tree', workers }),
			)
			await writeFile(
				runtimePath,
				JSON.stringify({
					env: {
						production: {
							routes: [{ pattern: '*.example.test/*' }],
							kv_namespaces: [{ binding: 'BUNDLE_ARTIFACTS_KV' }],
							r2_buckets: [{ binding: 'PACKAGE_WASM' }],
							vars: { SENTRY_ENVIRONMENT: 'production' },
						},
					},
				}),
			)
			const order: Array<string> = []
			const canaryOrigin = 'https://canary.example.test'
			const servingSecrets = { COOKIE_SECRET: 'fixture-cookie' }
			const release = deployPackageAppRelease(
				{
					root,
					tree: 'tested-tree',
					commit: 'tested-commit',
					runtimePath,
					envName: 'production',
					runtimeName: 'runtime',
					frontName: 'front',
					computeName: 'compute',
					production: {
						canaryOrigin,
						servingSecrets,
						verifyServing: async () => {
							order.push('verify')
						},
					},
				},
				{
					deploy({ name, config, commit, servingSecrets: uploadedSecrets }) {
						order.push(name)
						const candidate = JSON.parse(readFileSync(config, 'utf8'))
						expect(commit).toBe('tested-commit')
						expect(candidate).not.toHaveProperty('routes')
						expect(candidate.preview_urls).toBe(false)
						const canary = name === 'kody-package-app-front-canary'
						expect(candidate.workers_dev).toBe(canary)
						expect(candidate.vars.PACKAGE_APP_COMPUTE_CANARY).toBe(
							name === 'compute' ? undefined : String(canary),
						)
						expect(uploadedSecrets).toEqual(
							name === 'front' ? servingSecrets : undefined,
						)
					},
					async probe(origin, commit, options) {
						order.push('probe')
						expect(origin).toBe(canaryOrigin)
						expect(commit).toBe('tested-commit')
						expect(options?.checkHealthOnly).toBe(true)
						if (!healthy) throw new Error('probe rejected')
					},
				},
			)
			if (healthy) {
				await release
				expect(order).toEqual([
					'compute',
					'kody-package-app-front-canary',
					'probe',
					'front',
					'verify',
				])
			} else {
				await expect(release).rejects.toThrow('probe rejected')
				expect(order).toEqual([
					'compute',
					'kody-package-app-front-canary',
					'probe',
				])
			}
		} finally {
			await rm(root, { recursive: true, force: true })
		}
	},
)

test('serving front gets the narrow runtime API token, never the deploy token', () => {
	const env = {
		COOKIE_SECRET: 'fixture-cookie',
		CLOUDFLARE_API_TOKEN: 'fixture-deploy',
		CLOUDFLARE_RUNTIME_API_TOKEN: 'fixture-runtime',
		PACKAGE_APP_TICKET_KEYS: 'fixture-ticket',
	}
	expect(packageAppServingSecrets(env)).toEqual({
		COOKIE_SECRET: 'fixture-cookie',
		CLOUDFLARE_API_TOKEN: 'fixture-runtime',
		PACKAGE_APP_TICKET_KEYS: 'fixture-ticket',
	})
	expect(() =>
		packageAppServingSecrets({ ...env, CLOUDFLARE_RUNTIME_API_TOKEN: '' }),
	).toThrow('runtime cookie and API secrets')
})

test.each([false, true])(
	'uploads serving secrets in the deploy and deletes the file (deploy fails: %s)',
	async (fails) => {
		const servingSecrets = { COOKIE_SECRET: 'fixture-${DO_NOT_EXPAND}' }
		const failure = new Error('deploy failed')
		let secretsFile = ''
		const run = vi.fn((_binary: string, args: Array<string>) => {
			secretsFile = args.at(-1)!
			expect(args).toEqual([
				'deploy',
				'--config',
				'front.json',
				'--name',
				'front',
				'--var',
				'APP_COMMIT_SHA:tested',
				'--secrets-file',
				secretsFile,
			])
			expect(statSync(secretsFile).mode & 0o777).toBe(0o600)
			expect(JSON.parse(readFileSync(secretsFile, 'utf8'))).toEqual(
				servingSecrets,
			)
			if (fails) throw failure
		})
		const deployed = deployPackageAppWorker(
			{ name: 'front', config: 'front.json', commit: 'tested', servingSecrets },
			run,
		)
		if (fails) await expect(deployed).rejects.toBe(failure)
		else await deployed
		expect(run).toHaveBeenCalledTimes(1)
		expect(() => statSync(secretsFile)).toThrow(/ENOENT/)
	},
)

test.each(['ready', 'stale', 'public', 'no-cookie', 'canary'])(
	'checks the serving-front commit, compute binding, secrets, and visibility (%s)',
	async (state) => {
		const responses = new Map<string, unknown>([
			[
				'deployments',
				{
					deployments: [
						{ versions: [{ version_id: 'version', percentage: 100 }] },
					],
				},
			],
			['subdomain', { enabled: state === 'public', previews_enabled: false }],
			[
				'version',
				{
					id: 'version',
					resources: {
						bindings: [
							{
								name: 'APP_COMMIT_SHA',
								text: state === 'stale' ? 'old' : 'tested',
							},
							{
								name: 'PACKAGE_APP_COMPUTE_CANARY',
								text: String(state === 'canary'),
							},
							{
								name: 'APP_COMPUTE',
								type: 'service',
								service: 'kody-app-compute',
								entrypoint: 'AppCompute',
							},
							{
								name: 'RUNTIME_WORKER',
								type: 'service',
								service: 'kody-runtime',
								entrypoint: 'RuntimeWorkerService',
							},
							...(state === 'no-cookie'
								? []
								: [{ name: 'COOKIE_SECRET', type: 'secret_text' }]),
						],
					},
				},
			],
		])
		const verify = verifyPackageAppServingFront(
			{ accountId: 'fixture', apiToken: 'fixture' },
			'tested',
			['COOKIE_SECRET'],
			async <T>({ pathname }: { pathname: string }) => ({
				success: true,
				result: responses.get(path.basename(pathname)) as T,
			}),
		)
		if (state === 'ready') await expect(verify).resolves.toBeUndefined()
		else await expect(verify).rejects.toThrow(/serving.front/i)
	},
)
