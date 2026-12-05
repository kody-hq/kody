import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { isExecutedDirectly } from '../node-runtime.ts'
import { parseJsonc } from './resource-utils.ts'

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

if (isExecutedDirectly(import.meta.url)) {
	const [command, root, tree] = process.argv.slice(2)
	if (command === 'record' && root && !tree) {
		await recordReleaseBundles(
			root,
			execFileSync('git', ['rev-parse', 'HEAD^{tree}'], {
				encoding: 'utf8',
			}).trim(),
		)
	} else if (command === 'verify' && root && tree) {
		await readReleaseBundles(root, tree)
		console.log('Verified the tested Worker release bundles.')
	} else {
		throw new Error(
			'Usage: worker-release-bundles.ts record <artifact-directory> | verify <artifact-directory> <tree>',
		)
	}
}
