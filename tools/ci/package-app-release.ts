import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { runtimeWorkerHealthPath } from '../../packages/shared/src/runtime-worker.ts'
import { buildAppWorker, prepareAppBuild } from '../build-app-front.ts'
import { isExecutedDirectly, resolveLocalBinary } from '../node-runtime.ts'
import { cloudflareApiRequest } from './resource-utils.ts'
import {
	packageAppReleaseWorkers,
	readReleaseBundles,
	stageReleaseConfig,
} from './worker-release-bundles.ts'

type Config = Record<string, unknown>
type Binding = { binding: string }
type PackageAppWorker = (typeof packageAppReleaseWorkers)[number]
type CloudflareAccount = { accountId: string; apiToken: string }

const productionFrontName = 'kody-package-app-front'
const productionComputeName = 'kody-app-compute'
const productionCanaryName = 'kody-package-app-front-canary'
const productionRuntimeName = 'kody-runtime'
const servingSecretNames = {
	COOKIE_SECRET: 'COOKIE_SECRET',
	CLOUDFLARE_API_TOKEN: 'CLOUDFLARE_RUNTIME_API_TOKEN',
	SECRET_STORE_KEY: 'SECRET_STORE_KEY',
	AI_GATEWAY_ID: 'AI_GATEWAY_ID',
	PACKAGE_APP_TICKET_KEYS: 'PACKAGE_APP_TICKET_KEYS',
	SENTRY_DSN: 'SENTRY_DSN',
} as const

export function packageAppServingSecrets(env: NodeJS.ProcessEnv) {
	if (!env.COOKIE_SECRET?.trim() || !env.CLOUDFLARE_RUNTIME_API_TOKEN?.trim())
		throw new Error(
			'Serving front requires the runtime cookie and API secrets.',
		)
	return Object.fromEntries(
		Object.entries(servingSecretNames).flatMap(([name, source]) => {
			const value = env[source]
			return value?.trim() ? [[name, value]] : []
		}),
	)
}

export async function waitForPackageAppFront(
	origin: string,
	commit: string,
	{
		fetchImpl = fetch,
		pause = wait,
		checkHealthOnly = false,
	}: {
		fetchImpl?: typeof fetch
		pause?: (ms: number) => Promise<void>
		checkHealthOnly?: boolean
	} = {},
) {
	const url = new URL(runtimeWorkerHealthPath, origin)
	let failure: unknown
	for (let attempt = 1; attempt <= 20; attempt++) {
		try {
			const response = await fetchImpl(url, {
				headers: { accept: 'application/json' },
				redirect: 'error',
				signal: AbortSignal.timeout(15_000),
			})
			if (!response.ok) {
				await response.body?.cancel()
				throw new Error(`HTTP ${response.status}`)
			}
			const health = (await response.json().catch(() => null)) as {
				status?: unknown
				commitSha?: unknown
			} | null
			if (health?.status !== 'ok' || health.commitSha !== commit)
				throw new Error('Expected healthy JSON for the deployed commit.')
			if (checkHealthOnly) {
				const outsideHealth = await fetchImpl(
					new URL('/packages/test', origin),
					{
						redirect: 'error',
						signal: AbortSignal.timeout(15_000),
					},
				)
				await outsideHealth.body?.cancel()
				if (outsideHealth.status !== 404)
					throw new Error('Expected a health-only package-app canary.')
			}
			return
		} catch (error) {
			failure = error
			if (attempt < 20) await pause(3_000)
		}
	}
	throw new Error(
		'Package-app front or private compute RPC failed its canary.',
		{
			cause: failure,
		},
	)
}

export function packageAppReleaseConfigs(
	runtime: Config,
	runtimeName: string,
	computeName: string,
	canary: boolean,
) {
	const {
		routes: _routes,
		route: _route,
		migrations: _migrations,
		workflows,
		triggers: _triggers,
		queues,
		durable_objects,
		vars,
		services,
		...rest
	} = runtime
	if (
		((services ?? []) as Array<Binding>).some(
			({ binding }) => binding === 'APP_COMPUTE',
		)
	)
		throw new Error('APP_COMPUTE must not be bound to the runtime Worker.')
	const { bindings = [] } = (durable_objects ?? {}) as {
		bindings?: Array<{ script_name?: string }>
	}
	const { producers = [] } = (queues ?? {}) as { producers?: Array<unknown> }
	const visibility = { workers_dev: false, preview_urls: false }
	const compute = {
		...visibility,
		vars: { SENTRY_ENVIRONMENT: (vars as Config).SENTRY_ENVIRONMENT },
		kv_namespaces: (runtime.kv_namespaces as Array<Binding>).filter(
			({ binding }) => binding === 'BUNDLE_ARTIFACTS_KV',
		),
		r2_buckets: (runtime.r2_buckets as Array<Binding>).filter(
			({ binding }) => binding === 'PACKAGE_WASM',
		),
	}
	if (compute.kv_namespaces.length !== 1 || compute.r2_buckets.length !== 1)
		throw new Error('Missing package-app compute policy bindings.')
	const front = {
		...rest,
		...visibility,
		workers_dev: canary,
		vars: { ...(vars as Config), PACKAGE_APP_COMPUTE_CANARY: String(canary) },
		services: [
			...((services ?? []) as Array<Binding>),
			{
				binding: 'RUNTIME_WORKER',
				service: runtimeName,
				entrypoint: 'RuntimeWorkerService',
			},
			{
				binding: 'APP_COMPUTE',
				service: computeName,
				entrypoint: 'AppCompute',
			},
		],
		durable_objects: {
			bindings: bindings.map((binding) => ({
				...binding,
				script_name: binding.script_name ?? runtimeName,
			})),
		},
		queues: { producers },
		workflows: ((workflows ?? []) as Array<Record<string, unknown>>).map(
			({ binding, name, class_name, script_name }) => ({
				binding,
				name,
				class_name,
				script_name: script_name ?? runtimeName,
			}),
		),
	}
	return { compute, front }
}

export async function deployPackageAppRelease(
	input: {
		root: string
		tree: string
		commit: string
		runtimePath: string
		envName: 'preview' | 'production'
		runtimeName: string
		frontName: string
		computeName: string
		canary?: boolean
		assertBindings?: (config: Config) => void
		production?: {
			canaryOrigin: string
			servingSecrets: Record<string, string>
			verifyServing: () => Promise<void>
		}
	},
	{
		deploy = deployPackageAppWorker,
		probe = waitForPackageAppFront,
	}: {
		deploy?: (
			input: Parameters<typeof deployPackageAppWorker>[0],
		) => void | Promise<void>
		probe?: typeof waitForPackageAppFront
	} = {},
) {
	const {
		root,
		tree,
		commit,
		runtimePath,
		envName,
		runtimeName,
		frontName,
		computeName,
		canary = false,
		production,
	} = input
	await readReleaseBundles(root, tree, packageAppReleaseWorkers)
	const { env, compatibility_date, compatibility_flags } = JSON.parse(
		await readFile(runtimePath, 'utf8'),
	) as {
		env: Record<string, Config>
		compatibility_date: string
		compatibility_flags: Array<string>
	}
	const configs = packageAppReleaseConfigs(
		env[envName]!,
		runtimeName,
		computeName,
		canary,
	)
	for (const config of Object.values(configs)) input.assertBindings?.(config)
	const staged = async (worker: PackageAppWorker, workerConfig: Config) => {
		const generatedPath = path.join(root, worker, 'package-app.wrangler.json')
		await writeFile(
			generatedPath,
			JSON.stringify({
				compatibility_date,
				compatibility_flags,
				env: { [envName]: workerConfig },
			}),
		)
		return stageReleaseConfig({
			root,
			worker,
			generatedPath,
			buildTree: tree,
			envName,
		})
	}
	await deploy({
		name: computeName,
		config: await staged('compute', configs.compute),
		commit,
	})
	if (production) {
		const { front } = packageAppReleaseConfigs(
			env[envName]!,
			runtimeName,
			computeName,
			true,
		)
		await deploy({
			name: productionCanaryName,
			config: await staged('front', front),
			commit,
		})
		await probe(production.canaryOrigin, commit, { checkHealthOnly: true })
		console.log(
			`Package-app front and private compute RPC passed the canary at ${commit}.`,
		)
	}
	await deploy({
		name: frontName,
		config: await staged('front', configs.front),
		commit,
		servingSecrets: production?.servingSecrets,
	})
	await production?.verifyServing()
}

export async function deployPackageAppWorker(
	{
		name,
		config,
		commit,
		servingSecrets,
	}: {
		name: string
		config: string
		commit: string
		servingSecrets?: Record<string, string>
	},
	run: (
		binary: string,
		args: Array<string>,
		options: { stdio: 'inherit' },
	) => void = execFileSync,
) {
	const wrangler = resolveLocalBinary('wrangler')
	const secretsDir = servingSecrets
		? await mkdtemp(path.join(tmpdir(), 'package-app-release-secrets-'))
		: null
	try {
		let secretsFile
		if (secretsDir && servingSecrets) {
			secretsFile = path.join(secretsDir, 'secrets.json')
			await writeFile(secretsFile, JSON.stringify(servingSecrets), {
				mode: 0o600,
				flag: 'wx',
			})
		} else if (process.env.SENTRY_DSN?.trim()) {
			secretsFile = fileURLToPath(
				new URL('./package-app-release.env', import.meta.url),
			)
		}
		run(
			wrangler,
			[
				'deploy',
				'--config',
				config,
				'--name',
				name,
				'--var',
				`APP_COMMIT_SHA:${commit}`,
				...(secretsFile ? ['--secrets-file', secretsFile] : []),
			],
			{ stdio: 'inherit' },
		)
	} finally {
		if (secretsDir) await rm(secretsDir, { recursive: true, force: true })
	}
}

export async function verifyPackageAppServingFront(
	account: CloudflareAccount,
	commit: string,
	expectedSecrets: ReadonlyArray<string>,
	request = cloudflareApiRequest,
) {
	const pathname = `/workers/scripts/${productionFrontName}`
	const [history, subdomain] = await Promise.all([
		request<{
			deployments: Array<{
				versions: Array<{ version_id: string; percentage: number }>
			}>
		}>({ ...account, pathname: pathname + '/deployments' }),
		request<{ enabled: boolean; previews_enabled: boolean }>({
			...account,
			pathname: pathname + '/subdomain',
		}),
	])
	const live = history.result?.deployments[0]?.versions
	const versionId =
		live?.length === 1 && live[0]?.percentage === 100 && live[0].version_id
	if (
		!versionId ||
		subdomain.result?.enabled !== false ||
		subdomain.result.previews_enabled !== false
	)
		throw new Error(
			'Expected one serving-front version with public preview and workers.dev disabled.',
		)
	const version = await request<{
		id: string
		resources: {
			bindings: Array<{
				name: string
				type: string
				text?: string
				service?: string
				entrypoint?: string
			}>
		}
	}>({
		...account,
		pathname: pathname + '/versions/' + encodeURIComponent(versionId),
	})
	const bindings = version.result?.resources.bindings ?? []
	const named = (name: string) =>
		bindings.find((binding) => binding.name === name)
	const compute = named('APP_COMPUTE')
	const runtime = named('RUNTIME_WORKER')
	if (
		version.result?.id !== versionId ||
		named('APP_COMMIT_SHA')?.text !== commit ||
		named('PACKAGE_APP_COMPUTE_CANARY')?.text !== 'false' ||
		compute?.type !== 'service' ||
		compute.service !== productionComputeName ||
		compute.entrypoint !== 'AppCompute' ||
		runtime?.type !== 'service' ||
		runtime.service !== productionRuntimeName ||
		runtime.entrypoint !== 'RuntimeWorkerService' ||
		expectedSecrets.some((name) => named(name)?.type !== 'secret_text')
	)
		throw new Error(
			'The live serving front does not have the tested commit and expected bindings.',
		)
	console.log(
		`Verified private package-app serving front ${versionId} at ${commit}.`,
	)
}

if (isExecutedDirectly(import.meta.url)) {
	const [mode, root] = process.argv.slice(2)
	if (!root) throw new Error('Supply a release bundle directory.')
	if (mode === 'build') {
		const digest = await prepareAppBuild()
		console.log(
			'compute',
			await buildAppWorker(
				'app-compute-worker',
				path.join(root, 'compute'),
				digest,
			),
		)
		console.log(
			'front',
			await buildAppWorker(
				'package-app-front',
				path.join(root, 'front'),
				digest,
			),
		)
	} else if (mode === 'deploy') {
		const {
			RELEASE_TREE: tree,
			DEPLOY_COMMIT_SHA: commit,
			RUNTIME_CONFIG: runtimePath,
			CLOUDFLARE_ACCOUNT_ID: accountId,
			CLOUDFLARE_API_TOKEN: apiToken,
		} = process.env
		if (!tree || !commit || !runtimePath || !accountId || !apiToken)
			throw new Error(
				'Missing tested package-app release tree, commit or runtime config.',
			)
		const account = { accountId, apiToken }
		const servingSecrets = packageAppServingSecrets(process.env)
		const { result } = await cloudflareApiRequest<{ subdomain: string }>({
			...account,
			pathname: '/workers/subdomain',
		})
		if (!result?.subdomain || !/^[a-z\d-]+$/.test(result.subdomain))
			throw new Error('Production account has no workers.dev subdomain.')
		await deployPackageAppRelease({
			root,
			tree,
			commit,
			runtimePath,
			envName: 'production',
			runtimeName: productionRuntimeName,
			frontName: productionFrontName,
			computeName: productionComputeName,
			production: {
				canaryOrigin: `https://${productionCanaryName}.${result.subdomain}.workers.dev`,
				servingSecrets,
				verifyServing: () =>
					verifyPackageAppServingFront(
						account,
						commit,
						Object.keys(servingSecrets),
					),
			},
		})
	} else throw new Error('Expected build or deploy.')
}
