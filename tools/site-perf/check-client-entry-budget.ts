import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { isExecutedDirectly } from '../node-runtime.ts'
import {
	attributeGeneratedBytes,
	formatAttributedSources,
} from '../startup-bundle-attribution.ts'
import { defaultBudgetPath, loadSitePerfBudget } from './collect.ts'

type StartManifestRoute = {
	preloads?: ReadonlyArray<string>
	scripts?: ReadonlyArray<{ attrs?: { src?: string } }>
}

type StartManifest = {
	routes?: Record<string, StartManifestRoute | undefined>
}

export type ClientEntryBudgetResult = {
	asset: string
	bytes: number
	budgetBytes: number
	totalGzipBytes: number
	totalGzipBudgetBytes: number
	checkedAssets: Array<string>
}

const compress = promisify(gzip)

const homepageRouteIds = ['__root__', '/'] as const

function collectRouteJsAssets(
	manifest: StartManifest,
	routeIds: ReadonlyArray<string> = homepageRouteIds,
): Array<string> {
	const assets = new Set<string>()
	for (const routeId of routeIds) {
		const route = manifest.routes?.[routeId]
		if (!route) {
			throw new Error(
				`TanStack Start manifest is missing route "${routeId}"; cannot verify homepage client JS budget.`,
			)
		}
		for (const preload of route.preloads ?? []) {
			if (preload.endsWith('.js')) assets.add(preload)
		}
		for (const script of route.scripts ?? []) {
			const src = script.attrs?.src
			if (src?.endsWith('.js')) assets.add(src)
		}
	}
	return [...assets]
}

async function loadStartManifest(
	serverAssetsDir: string,
): Promise<StartManifest> {
	const assetNames = await readdir(serverAssetsDir)
	const manifestFile = assetNames.find((name) =>
		/^_tanstack-start-manifest_v-[^/]+\.js$/.test(name),
	)
	if (!manifestFile) {
		throw new Error(
			`Could not find _tanstack-start-manifest_v-*.js in ${serverAssetsDir}.`,
		)
	}
	const manifestUrl = pathToFileURL(path.join(serverAssetsDir, manifestFile))
	// Bust Node's ESM cache when the same temp path is reused across tests.
	manifestUrl.searchParams.set('t', String(Date.now()))
	const mod = (await import(manifestUrl.href)) as {
		tsrStartManifest?: () => StartManifest
	}
	if (typeof mod.tsrStartManifest !== 'function') {
		throw new Error(
			`Manifest module ${manifestFile} did not export tsrStartManifest().`,
		)
	}
	return mod.tsrStartManifest()
}

async function formatLargestContributors(chunkPath: string): Promise<string> {
	const sourceMapPath = `${chunkPath}.map`
	try {
		const [generated, sourceMapText] = await Promise.all([
			readFile(chunkPath, 'utf8'),
			readFile(sourceMapPath, 'utf8'),
		])
		const attributed = attributeGeneratedBytes(generated, sourceMapText)
		return formatAttributedSources(attributed, 15)
	} catch {
		return ''
	}
}

export async function checkClientEntryBudget(options: {
	buildDir: string
	budgetPath?: string
}): Promise<ClientEntryBudgetResult> {
	const budgetPath = options.budgetPath ?? defaultBudgetPath
	const budget = await loadSitePerfBudget(budgetPath)
	const budgetBytes = budget.sameOriginJsBytes
	const totalGzipBudgetBytes = budget.homepageJsGzipBytes
	if (
		!Number.isSafeInteger(totalGzipBudgetBytes) ||
		totalGzipBudgetBytes <= 0
	) {
		throw new Error(`Invalid homepageJsGzipBytes budget in ${budgetPath}`)
	}
	if (!Number.isInteger(budgetBytes) || budgetBytes <= 0) {
		throw new Error(
			`Invalid sameOriginJsBytes budget in ${budgetPath}: ${String(budgetBytes)}`,
		)
	}

	const serverAssetsDir = path.join(options.buildDir, 'server', 'assets')
	const clientDir = path.join(options.buildDir, 'client')
	const manifest = await loadStartManifest(serverAssetsDir)
	const checkedAssets = collectRouteJsAssets(manifest)
	if (checkedAssets.length === 0) {
		throw new Error(
			`TanStack Start manifest listed no homepage .js assets in ${serverAssetsDir}.`,
		)
	}

	const sized = await Promise.all(
		checkedAssets.map(async (asset) => {
			const relativePath = asset.replace(/^\/+/, '')
			const fullPath = path.join(clientDir, relativePath)
			const { size } = await stat(fullPath)
			return { asset, fullPath, bytes: size }
		}),
	)
	sized.sort((left, right) => right.bytes - left.bytes)
	const largest = sized[0]
	if (!largest) {
		throw new Error('No homepage JS assets were measured.')
	}

	if (largest.bytes > budgetBytes) {
		const overBy = largest.bytes - budgetBytes
		const contributors = await formatLargestContributors(largest.fullPath)
		const details = contributors
			? `\nLargest contributing modules in ${largest.asset}:\n${contributors}`
			: ''
		throw new Error(
			`Homepage client JS chunk ${largest.asset} is ${largest.bytes} bytes, exceeding the ${budgetBytes} byte budget in tools/site-perf/budget.json by ${overBy} bytes. Move route-only or on-demand UI out of root imports (e.g. React.lazy).${details}`,
		)
	}

	// Assets are separate HTTP responses. Count each URL once, compressing
	// them independently without opening hundreds of gzip streams at once.
	let totalGzipBytes = 0
	for (const chunk of sized) {
		totalGzipBytes += (await compress(await readFile(chunk.fullPath))).length
	}
	if (totalGzipBytes > totalGzipBudgetBytes)
		throw new Error(
			`Homepage JS totals ${totalGzipBytes} bytes gzip across ${sized.length} assets, above ${totalGzipBudgetBytes}. Check shared imports and preload metadata.`,
		)
	return {
		totalGzipBytes,
		totalGzipBudgetBytes,
		asset: largest.asset,
		bytes: largest.bytes,
		budgetBytes,
		checkedAssets,
	}
}

if (isExecutedDirectly(import.meta.url)) {
	const buildDir = path.resolve(process.argv[2] ?? 'dist')
	const result = await checkClientEntryBudget({ buildDir })
	console.log(
		`homepage client JS: ${result.bytes} / ${result.budgetBytes} bytes (${result.asset}), ${result.totalGzipBytes} / ${result.totalGzipBudgetBytes} total gzip bytes`,
	)
}
