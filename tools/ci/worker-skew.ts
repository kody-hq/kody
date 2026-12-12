import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import {
	Miniflare,
	convertV4MiniflareOptions,
	type V4ModuleDefinition,
	type V4WorkerOptions,
} from 'miniflare'
import { isExecutedDirectly } from '../node-runtime.ts'
import { parseJsonc } from './resource-utils.ts'
import {
	releaseWorkerNames,
	type ReleaseWorker,
} from './worker-release-bundles.ts'

type Config = {
	compatibility_date: string
	compatibility_flags: Array<string>
	env: {
		production: {
			services?: Array<{
				binding: string
				service: string
				entrypoint?: string
			}>
			durable_objects?: {
				bindings: Array<{
					name: string
					class_name: string
					script_name?: string
				}>
			}
			workflows?: Array<{
				binding: string
				name: string
				class_name: string
				script_name?: string
			}>
		}
	}
}

function moduleType(file: string): V4ModuleDefinition['type'] | undefined {
	if (/\.m?js$/.test(file)) return 'ESModule'
	if (file.endsWith('.wasm')) return 'CompiledWasm'
	if (/\.(?:css|md)$/.test(file)) return 'Text'
	return undefined
}

export async function bundleModules(directory: string, main: string) {
	const files = await readdir(directory, {
		recursive: true,
		withFileTypes: true,
	})
	const mainModule = path.join(directory, main)
	const modules: Array<V4ModuleDefinition> = [
		{ type: 'ESModule', path: mainModule },
	]
	for (const file of files) {
		if (!file.isFile()) continue
		const type = moduleType(file.name)
		const filePath = path.join(file.parentPath, file.name)
		if (type && filePath !== mainModule) modules.push({ type, path: filePath })
	}
	return modules
}

export function skewBindings(
	config: Config['env']['production'],
	worker: ReleaseWorker,
) {
	const workers = new Set<string>(Object.values(releaseWorkerNames))
	return {
		serviceBindings: Object.fromEntries(
			(config.services ?? [])
				.filter((service) => workers.has(service.service))
				.map((service) => [
					service.binding,
					{ name: service.service, entrypoint: service.entrypoint },
				]),
		),
		durableObjects: Object.fromEntries(
			(config.durable_objects?.bindings ?? [])
				.filter(
					(binding) => !binding.script_name || workers.has(binding.script_name),
				)
				.map((binding) => [
					binding.name,
					{
						className: binding.class_name,
						scriptName: binding.script_name,
						useSQLite: true,
					},
				]),
		),
		workflows: Object.fromEntries(
			(config.workflows ?? [])
				.filter(
					(binding) => !binding.script_name || workers.has(binding.script_name),
				)
				.map((binding) => [
					binding.binding,
					{
						name: binding.name,
						className: binding.class_name,
						scriptName: binding.script_name ?? releaseWorkerNames[worker],
					},
				]),
		),
	}
}

async function loadWorker(
	worker: ReleaseWorker,
	checkout: string,
	bundle: string,
): Promise<V4WorkerOptions> {
	const origin = worker === 'origin'
	const packageDir = origin ? 'worker' : worker + '-worker'
	const config = parseJsonc<Config>(
		await readFile(
			path.join(checkout, 'packages', packageDir, 'wrangler.jsonc'),
			'utf8',
		),
	)
	const directory = path.resolve(bundle, worker, origin ? 'server' : '')
	return {
		name: releaseWorkerNames[worker],
		modulesRoot: directory,
		modules: await bundleModules(
			directory,
			origin ? 'index.js' : worker + '-worker.js',
		),
		compatibilityDate: config.compatibility_date,
		compatibilityFlags: config.compatibility_flags,
		bindings: {
			APP_BASE_URL: 'https://skew.example.com',
			PACKAGE_APP_BASE_URL: 'https://packages.example.net',
			COOKIE_SECRET: 'local-skew-fixture',
			SENTRY_ENVIRONMENT: 'test',
			APP_COMMIT_SHA: worker,
		},
		...skewBindings(config.env.production, worker),
	}
}

export async function checkWorkerSkew(workers: Array<V4WorkerOptions>) {
	const runtime = new Miniflare(convertV4MiniflareOptions({ workers }))
	try {
		const origin = await runtime.getWorker(releaseWorkerNames.origin)
		const response = await origin.fetch(
			'https://packages.example.net/__runtime/health',
		)
		const health = (await response.json()) as {
			status?: string
			commitSha?: string
		}
		if (
			!response.ok ||
			health.status !== 'ok' ||
			health.commitSha !== 'runtime'
		)
			throw new Error(
				'Origin did not reach the runtime Worker through its named service.',
			)
		const namespace = await runtime.getDurableObjectNamespace(
			'FILE_ROOM',
			releaseWorkerNames.origin,
		)
		const room = await namespace
			.get(namespace.idFromName('release-skew'))
			.fetch('https://skew.example.com/')
		if (room.status !== 404 || (await room.text()) !== 'Not found')
			throw new Error(
				'Origin could not reach the platform FileRoom Durable Object.',
			)
	} finally {
		await runtime.dispose()
	}
}

if (isExecutedDirectly(import.meta.url)) {
	const [current, previousCheckout, previous] = process.argv.slice(2)
	if (!current || !previousCheckout || !previous)
		throw new Error(
			'Expected current bundle, previous checkout and previous bundle paths.',
		)
	const [origin, platform, runtime, oldOrigin, oldPlatform, oldRuntime] =
		await Promise.all([
			loadWorker('origin', '.', current),
			loadWorker('platform', '.', current),
			loadWorker('runtime', '.', current),
			loadWorker('origin', previousCheckout, previous),
			loadWorker('platform', previousCheckout, previous),
			loadWorker('runtime', previousCheckout, previous),
		])
	await checkWorkerSkew([origin, oldPlatform, oldRuntime])
	console.log('New origin accepted previous platform and runtime bundles.')
	await checkWorkerSkew([oldOrigin, platform, runtime])
	console.log('Previous origin accepted new platform and runtime bundles.')
	await checkWorkerSkew([oldOrigin, platform, oldRuntime])
	console.log('Previous origin accepted new platform with previous runtime.')
	await checkWorkerSkew([origin, oldPlatform, runtime])
	console.log('New origin accepted previous platform with new runtime.')
}
