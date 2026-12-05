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
import {
	deployPackageProbeConfigFromEnv,
	runPackageProbes,
	validatePackageProbeConfig,
} from './deploy-package-probe.ts'
import { cloudflareApiRequest, parseJsonc } from './resource-utils.ts'
import {
	promoteWorkerVersion,
	readLiveWorkerVersion,
	uploadWorkerVersion,
} from './split-worker-deploy.ts'
import { runWorkerPromotion } from './worker-promotion.ts'

export const releaseWorkers = ['platform', 'runtime', 'origin'] as const
export type ReleaseWorker = (typeof releaseWorkers)[number]

type Bundle = { entry: string; sha256: string }
type ReleaseBundles = { tree: string; workers: Record<ReleaseWorker, Bundle> }
type WranglerConfig = Record<string, unknown>
const entries = {
	origin: 'origin/server/index.js',
	platform: 'platform/platform-worker.js',
	runtime: 'runtime/runtime-worker.js',
}

export const releaseWorkerNames = {
	platform: 'kody-platform',
	runtime: 'kody-runtime',
	origin: 'kody-production',
}
export const candidateOriginName = 'kody-branch-release-candidate'

const generatedFiles = new Set([
	'README.md',
	'server/wrangler.json',
	'release.wrangler.json',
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
		else if (!generatedFiles.has(name) && !name.endsWith('.map'))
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

export async function readReleaseBundles(root: string, tree: string) {
	const manifest = JSON.parse(
		await readFile(path.join(root, 'release.json'), 'utf8'),
	) as ReleaseBundles
	if (manifest.tree !== tree)
		throw new Error('Worker artifact was not built from the tested tree.')
	await Promise.all(
		releaseWorkers.map(async (worker) => {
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
	worker: ReleaseWorker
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
					vars: { ...vars, APP_BUILD_SHA: buildTree },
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
			releaseWorkers.map(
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
		JSON.stringify({ tree, workers }) + '\n',
	)
	await readReleaseBundles(root, tree)
}

export async function stageReleaseConfig(input: {
	root: string
	worker: ReleaseWorker
	generatedPath: string
	buildTree: string
	envName: string
}) {
	const configPath = path.join(
		path.dirname(path.join(input.root, entries[input.worker])),
		'release.wrangler.json',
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
	} = process.env
	if (
		!buildTree ||
		!commit ||
		!tag ||
		!ORIGIN_CONFIG ||
		!PLATFORM_CONFIG ||
		!RUNTIME_CONFIG ||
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
	const liveProbe = deployPackageProbeConfigFromEnv()
	validatePackageProbeConfig(liveProbe)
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
	const outputs = [`url=${APP_BASE_URL || 'https://kody.codes'}`]
	const versions = await runWorkerPromotion({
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
		async probe(phase) {
			if (phase === 'before') {
				if (process.env.CANDIDATE_PROBE_TREE !== buildTree)
					throw new Error(
						'The exact candidate tree must pass its isolated package probes.',
					)
				return
			}
			await runPackageProbes(liveProbe)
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
			const name = releaseWorkerNames[worker]
			const urls = result.output.match(/https:\/\/[a-z\d.-]+\.workers\.dev\b/gi)
			const url = urls?.findLast((value) =>
				new URL(value).hostname.split('.').includes(name),
			)
			if (url) outputs.push(`${worker}_url=${url}`)
		},
		async freeze() {
			const { freezeProductionMerges } =
				await import('./production-worker-ledger.ts')
			freezeProductionMerges()
		},
	})
	await appendFile(
		output,
		[...outputs, `versions=${JSON.stringify(versions)}`].join('\n') + '\n',
	)
}

async function deployCandidateBundles(root: string) {
	const {
		RELEASE_TREE: tree,
		DEPLOY_COMMIT_SHA: commit,
		ORIGIN_CONFIG,
		PLATFORM_CONFIG,
		RUNTIME_CONFIG,
		GITHUB_OUTPUT: output,
		CLOUDFLARE_ACCOUNT_ID: accountId,
		CLOUDFLARE_API_TOKEN: apiToken,
	} = process.env
	if (
		!tree ||
		!commit ||
		!ORIGIN_CONFIG ||
		!PLATFORM_CONFIG ||
		!RUNTIME_CONFIG ||
		!output ||
		!accountId ||
		!apiToken
	)
		throw new Error('Missing isolated candidate setup.')
	const probe = deployPackageProbeConfigFromEnv()
	validatePackageProbeConfig(probe)
	await readReleaseBundles(root, tree)
	const configs = {
		origin: ORIGIN_CONFIG,
		platform: PLATFORM_CONFIG,
		runtime: RUNTIME_CONFIG,
	}
	const command = resolveLocalBinary('wrangler')
	const subdomainResponse = await cloudflareApiRequest<{ subdomain: string }>({
		accountId,
		apiToken,
		pathname: '/workers/subdomain',
	})
	const subdomain = subdomainResponse.result?.subdomain
	if (
		!subdomain ||
		probe.mcpOrigin !==
			`https://${candidateOriginName}.${subdomain}.workers.dev` ||
		probe.apiOrigin !==
			`https://${candidateOriginName}-api.${subdomain}.workers.dev`
	)
		throw new Error(
			'Candidate probes must target the dedicated preview account and stack.',
		)
	const settings = await cloudflareApiRequest<{
		bindings: Array<WranglerConfig>
	}>({
		accountId,
		apiToken,
		pathname: `/workers/scripts/${candidateOriginName}-api/settings`,
	})
	if (
		!settings.result?.bindings.some(
			(binding) =>
				binding.name === 'KODY_API' &&
				binding.type === 'service' &&
				binding.service === candidateOriginName &&
				binding.entrypoint === 'KodyApi',
		)
	)
		throw new Error(
			'Candidate API edge does not bind to the isolated candidate origin.',
		)
	for (const worker of releaseWorkers) {
		const name =
			worker === 'origin'
				? candidateOriginName
				: `${candidateOriginName}-${worker}`
		const config = await stageReleaseConfig({
			root,
			worker,
			generatedPath: configs[worker],
			buildTree: tree,
			envName: 'preview',
		})
		const input = {
			command,
			tag: `candidate-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`,
			args: [
				'deploy',
				'--config',
				config,
				'--name',
				name,
				'--var',
				`APP_COMMIT_SHA:${commit}`,
			],
		}
		const uploaded = await uploadWorkerVersion(input)
		if (uploaded.status !== 0 || !uploaded.versionId)
			throw new Error(
				`Candidate ${worker} upload failed. Check the dedicated preview bootstrap.`,
			)
		const result = await promoteWorkerVersion({
			...input,
			versionId: uploaded.versionId,
		})
		if (result.status !== 0)
			throw new Error(`Could not promote isolated ${worker}.`)
	}
	await runPackageProbes(probe)
	await appendFile(output, `tree=${tree}\n`)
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
	} else if (command === 'candidate' && root && !value) {
		await deployCandidateBundles(root)
	} else {
		throw new Error(
			'Usage: worker-release-bundles.ts record <root> | verify <root> <tree> | deploy <root> | candidate <root>',
		)
	}
}
