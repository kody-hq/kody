import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildAppWorker, prepareAppBuild } from '../build-app-front.ts'
import { isExecutedDirectly, resolveLocalBinary } from '../node-runtime.ts'
import {
	packageAppReleaseWorkers,
	readReleaseBundles,
	stageReleaseConfig,
} from './worker-release-bundles.ts'

type Config = Record<string, unknown>
type Binding = { binding: string }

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
		workflows: _workflows,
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
	}
	return { compute, front }
}

export async function deployPackageAppRelease(input: {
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
}) {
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
	const names = { compute: computeName, front: frontName }
	for (const worker of packageAppReleaseWorkers) {
		input.assertBindings?.(configs[worker])
		const generatedPath = path.join(root, worker, 'package-app.wrangler.json')
		await writeFile(
			generatedPath,
			JSON.stringify({
				compatibility_date,
				compatibility_flags,
				env: { [envName]: configs[worker] },
			}),
		)
		const config = await stageReleaseConfig({
			root,
			worker,
			generatedPath,
			buildTree: tree,
			envName,
		})
		execFileSync(
			resolveLocalBinary('wrangler'),
			[
				'deploy',
				'--config',
				config,
				'--name',
				names[worker],
				'--var',
				`APP_COMMIT_SHA:${commit}`,
				...(process.env.SENTRY_DSN?.trim()
					? [
							'--secrets-file',
							fileURLToPath(
								new URL('./package-app-release.env', import.meta.url),
							),
						]
					: []),
			],
			{ stdio: 'inherit' },
		)
	}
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
		} = process.env
		if (!tree || !commit || !runtimePath)
			throw new Error(
				'Missing tested package-app release tree, commit or runtime config.',
			)
		await deployPackageAppRelease({
			root,
			tree,
			commit,
			runtimePath,
			envName: 'production',
			runtimeName: 'kody-runtime',
			frontName: 'kody-package-app-front',
			computeName: 'kody-app-compute',
		})
	} else throw new Error('Expected build or deploy.')
}
