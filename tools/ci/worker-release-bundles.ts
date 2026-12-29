import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import {
	appendFile,
	cp,
	mkdir,
	readFile,
	readdir,
	stat,
	writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import { isExecutedDirectly, resolveLocalBinary } from '../node-runtime.ts'
import { retainClientAssets } from '../retain-client-assets.ts'
import { cloudflareApiRequest, parseJsonc } from './resource-utils.ts'
import { freezeProductionMerges } from './production-merge-freeze.ts'
import {
	promoteWorkerVersion,
	readLiveWorkerVersion,
	uploadWorkerVersion,
} from './split-worker-deploy.ts'
import { testRuntime } from './test-runtime.ts'
import { runWorkerPromotion } from './worker-promotion.ts'
import { createWorkerReleaseHealthCheck } from './worker-release-health.ts'

export const releaseWorkers = ['platform', 'runtime', 'origin'] as const
export type ReleaseWorker = (typeof releaseWorkers)[number]
export const packageAppReleaseWorkers = ['compute', 'front'] as const
type BundleWorker = ReleaseWorker | (typeof packageAppReleaseWorkers)[number]

type Bundle = { entry: string; sha256: string }
type ReleaseBundles = {
	tree: string
	runtime?: string
	workers: Record<BundleWorker, Bundle>
}
type WranglerConfig = Record<string, unknown>
const entries = {
	origin: 'origin/server/index.js',
	platform: 'platform/platform-worker.js',
	runtime: 'runtime/runtime-worker.js',
	compute: 'compute/app-compute-worker.js',
	front: 'front/package-app-front.js',
}

export const releaseWorkerNames = {
	platform: 'kody-platform',
	runtime: 'kody-runtime',
	origin: 'kody-production',
}

const generatedFiles = new Set([
	'README.md',
	'server/wrangler.json',
	'release.wrangler.json',
	'package-app.wrangler.json',
	'server/release.wrangler.json',
])

async function walk(root: string, parent = ''): Promise<Array<string>> {
	const files: Array<string> = []
	for (const entry of await readdir(path.join(root, parent), {
		withFileTypes: true,
	})) {
		const name = path.posix.join(parent, entry.name)
		if (entry.isDirectory()) files.push(...(await walk(root, name)))
		else if (!entry.isFile())
			throw new Error(`Unexpected bundle entry type: ${name}`)
		else if (
			!generatedFiles.has(name) &&
			!name.endsWith('.map') &&
			!/^(server\/)?release\.(?:kody-release-(?:candidate|rehearsal|gate)|kody-pr-[1-9]\d*-rehearsal(?:-gate)?)\.wrangler\.json$/.test(
				name,
			)
		)
			files.push(name)
	}
	return files
}

export async function hashReleaseWorker(root: string) {
	const hash = createHash('sha256')
	for (const file of (await walk(root)).sort()) {
		const contents = createHash('sha256')
		for await (const chunk of createReadStream(path.join(root, file)))
			contents.update(chunk)
		hash.update(JSON.stringify([file, contents.digest('hex')]))
	}
	return hash.digest('hex')
}

export async function readReleaseBundles(
	root: string,
	tree: string,
	workers: ReadonlyArray<BundleWorker> = [
		...releaseWorkers,
		...packageAppReleaseWorkers,
	],
) {
	const manifest = JSON.parse(
		await readFile(path.join(root, 'release.json'), 'utf8'),
	) as ReleaseBundles
	if (manifest.tree !== tree)
		throw new Error('Worker artifact was not built from the tested tree.')
	await Promise.all(
		workers.map(async (worker) => {
			const bundle = manifest.workers[worker]
			if (
				bundle?.entry !== entries[worker] ||
				!(
					await stat(path.join(root, bundle.entry)).catch(() => null)
				)?.isFile() ||
				bundle.sha256 !== (await hashReleaseWorker(path.join(root, worker)))
			) {
				throw new Error(`Worker artifact hash mismatch: ${worker}`)
			}
		}),
	)
	return manifest
}

function configForReleaseBundle(input: {
	worker: BundleWorker
	entry: string
	generated: WranglerConfig
	buildTree: string
	envName: string
}) {
	const { worker, generated, buildTree } = input
	const environments = generated.env as
		| Record<string, WranglerConfig>
		| undefined
	const selected = environments?.[input.envName]
	if (!selected)
		throw new Error(`Missing generated Wrangler environment: ${input.envName}`)
	const {
		$schema: _schema,
		build: _build,
		alias: _alias,
		base_dir: _baseDir,
		env: _env,
		...config
	} = { ...generated, ...selected }
	const vars = config.vars as WranglerConfig | undefined
	return {
		...config,
		main: input.entry,
		base_dir: path.dirname(input.entry),
		no_bundle: true,
		find_additional_modules: true,
		preserve_file_names: true,
		upload_source_maps: false,
		rules: [
			{ type: 'ESModule', globs: ['**/*.js', '**/*.mjs'] },
			{ type: 'CompiledWasm', globs: ['**/*.wasm'] },
			{ type: 'Text', globs: ['**/*.md', '**/*.css'] },
		],
		...(worker === 'origin'
			? {
					// Recovery must verify the exact origin version, including after
					// a secret rotation that changed its Cloudflare version ID.
					vars: { ...vars, APP_BUILD_SHA: buildTree, APP_BROWSER_VISITS: '1' },
					assets: {
						...(config.assets as WranglerConfig),
						directory: '../client',
					},
				}
			: {}),
	}
}

export async function recordReleaseBundles(root: string, tree: string) {
	const workers = Object.fromEntries(
		await Promise.all(
			[...releaseWorkers, ...packageAppReleaseWorkers].map(
				async (worker) =>
					[
						worker,
						{
							entry: entries[worker],
							sha256: await hashReleaseWorker(path.join(root, worker)),
						},
					] as const,
			),
		),
	)
	await writeFile(
		path.join(root, 'release.json'),
		JSON.stringify({ tree, workers, runtime: testRuntime() }) + '\n',
	)
	await readReleaseBundles(root, tree)
}

export async function stageReleaseConfig(input: {
	root: string
	worker: BundleWorker
	generatedPath: string
	buildTree: string
	envName: string
	configName?: string
}) {
	const configPath = path.join(
		path.dirname(path.join(input.root, entries[input.worker])),
		input.configName ?? 'release.wrangler.json',
	)
	const generated = parseJsonc<WranglerConfig>(
		await readFile(input.generatedPath, 'utf8'),
	)
	const config = configForReleaseBundle({
		worker: input.worker,
		entry: path.basename(entries[input.worker]),
		generated,
		buildTree: input.buildTree,
		envName: input.envName,
	})
	await writeFile(configPath, JSON.stringify(config) + '\n')
	return configPath
}

async function prepareReleaseFiles(root: string, worker: ReleaseWorker) {
	if (worker === 'origin') {
		retainClientAssets({
			clientDirectory: path.join(root, 'origin/client'),
			previousDirectory: '.tmp/previous-client-assets',
			archiveDirectory: '.tmp/deployed-client-assets',
		})
		await mkdir('dist', { recursive: true })
		for (const directory of ['server', 'client']) {
			await cp(
				path.join(root, 'origin', directory),
				path.join('dist', directory),
				{
					recursive: true,
				},
			)
		}
	} else {
		const bundle = path.join(
			`packages/${worker}-worker`,
			'.wrangler/sentry-bundle',
		)
		await mkdir(bundle, { recursive: true })
		await cp(path.join(root, worker), bundle, { recursive: true })
	}
}

export function releaseVersionMatches(
	live: { message?: string; hasUndeployedVersion: boolean },
	expected: string,
) {
	return !live.hasUndeployedVersion && live.message === expected
}

async function deployReleaseBundles(root: string) {
	const {
		RELEASE_TREE: buildTree,
		DEPLOY_COMMIT_SHA: commit,
		KODY_SPLIT_DEPLOY_TAG: tag,
		APP_DEPLOY_INFO: deployInfo,
		ORIGIN_CONFIG,
		PLATFORM_CONFIG,
		RUNTIME_CONFIG,
		GITHUB_OUTPUT: output,
		APP_BASE_URL,
		CLOUDFLARE_ACCOUNT_ID: accountId,
		CLOUDFLARE_API_TOKEN: apiToken,
	} = process.env
	if (
		!buildTree ||
		!commit ||
		!tag ||
		!ORIGIN_CONFIG ||
		!PLATFORM_CONFIG ||
		!RUNTIME_CONFIG ||
		!accountId ||
		!apiToken ||
		!output
	)
		throw new Error(
			'Tested Worker deployment needs a tree, commit, run tag, and all three generated configurations.',
		)
	const configs = {
		origin: ORIGIN_CONFIG,
		platform: PLATFORM_CONFIG,
		runtime: RUNTIME_CONFIG,
	}
	const manifest = await readReleaseBundles(root, buildTree)
	const command = resolveLocalBinary('wrangler')
	const targets = await Promise.all(
		releaseWorkers.map(async (worker) => {
			const config = await stageReleaseConfig({
				root,
				worker,
				generatedPath: configs[worker],
				buildTree,
				envName: 'production',
			})
			const message =
				'release-sha256:' +
				createHash('sha256')
					.update(manifest.workers[worker].sha256)
					.update(await readFile(config))
					.digest('hex')
			const input = {
				command,
				tag,
				message,
				args: [
					'deploy',
					'--config',
					config,
					'--name',
					releaseWorkerNames[worker],
					'--var',
					`APP_COMMIT_SHA:${commit}`,
					...(worker === 'origin' && deployInfo
						? ['--var', `APP_DEPLOY_INFO:${deployInfo}`]
						: []),
				],
			}
			return { worker, input, live: await readLiveWorkerVersion(input) }
		}),
	)
	const getTarget = (worker: ReleaseWorker) =>
		targets.find((target) => target.worker === worker)!
	const { result } = await cloudflareApiRequest<{ subdomain: string }>({
		accountId,
		apiToken,
		pathname: '/workers/subdomain',
	})
	const subdomain = result?.subdomain
	if (!subdomain || !/^[a-z\d-]+$/.test(subdomain))
		throw new Error('Missing Worker healthcheck subdomain.')
	const origin = APP_BASE_URL || 'https://kody.codes'
	const outputs = [`url=${origin}`]
	const checkWorkerReleaseHealth = createWorkerReleaseHealthCheck()
	const versions = await runWorkerPromotion({
		canRestoreOrigin: getTarget('origin').live.supportsBrowserVisits,
		async readLive() {
			return {
				platform: getTarget('platform').live.versionId,
				runtime: getTarget('runtime').live.versionId,
				origin: getTarget('origin').live.versionId,
			}
		},
		async upload(worker) {
			const { input, live } = getTarget(worker)
			if (releaseVersionMatches(live, input.message)) {
				console.log(
					`Skipping ${worker}: its tested bundle and bindings already serve traffic.`,
				)
				return live.versionId
			}
			await prepareReleaseFiles(root, worker)
			const uploaded = await uploadWorkerVersion(input)
			if (uploaded.status !== 0 || !uploaded.versionId)
				throw new Error(`Could not prepare candidate Worker: ${worker}`)
			return uploaded.versionId
		},
		async probe(phase, tuple) {
			if (phase === 'before') {
				if (process.env.CANDIDATE_PROBE_TREE !== buildTree)
					throw new Error(
						'The exact candidate tree must pass its isolated package probes.',
					)
				return
			}
			const healthTarget = (worker: ReleaseWorker, url: string) => {
				const { live } = getTarget(worker)
				const expectedCommit =
					tuple[worker] === live.versionId ? live.commit : commit
				if (!expectedCommit || !/^[a-f0-9]{40}$/.test(expectedCommit))
					throw new Error(
						`Missing expected commit for ${worker} health checks.`,
					)
				return { url, expectedCommit }
			}
			await checkWorkerReleaseHealth({
				origin: healthTarget('origin', origin),
				platform: healthTarget(
					'platform',
					`https://${releaseWorkerNames.platform}.${subdomain}.workers.dev`,
				),
				runtime: healthTarget(
					'runtime',
					`https://${releaseWorkerNames.runtime}.${subdomain}.workers.dev`,
				),
			})
		},
		async promote(worker, versionId) {
			const { input, live } = getTarget(worker)
			const restoring = live.versionId === versionId
			const result = await promoteWorkerVersion({
				...input,
				versionId,
				deployTriggers: !restoring,
			})
			if (result.status !== 0)
				throw new Error(`Could not promote Worker: ${worker}`)
			if (restoring) return
			outputs.push(`${worker}_changed=true`)
		},
		async freeze() {
			freezeProductionMerges()
		},
	})
	await appendFile(
		output,
		[...outputs, `versions=${JSON.stringify(versions)}`].join('\n') + '\n',
	)
}

if (isExecutedDirectly(import.meta.url)) {
	const [command, root, value] = process.argv.slice(2)
	if (command === 'record' && root && !value) {
		await recordReleaseBundles(
			root,
			execFileSync('git', ['rev-parse', 'HEAD^{tree}'], {
				encoding: 'utf8',
			}).trim(),
		)
	} else if (command === 'verify' && root && value) {
		await readReleaseBundles(root, value)
		console.log('Verified the tested Worker release bundles.')
	} else if (command === 'deploy' && root && !value) {
		await deployReleaseBundles(root)
	} else {
		throw new Error(
			'Usage: worker-release-bundles.ts record <root> | verify <root> <tree> | deploy <root>',
		)
	}
}
