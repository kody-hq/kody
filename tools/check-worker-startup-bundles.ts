import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	stat,
	writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { publishBuilderArtifactPath } from '../packages/shared/src/publish-builder-artifact.ts'
import {
	buildServedPublishBuilder,
	publishBuilderDigestDefine,
} from './vite-publish-builder.ts'
import { ensureGuideCatalogModules } from './build-guide-catalog-modules.ts'
import {
	packageGraphFingerprint,
	packageGraphFingerprintDefine,
} from './package-graph-fingerprint.ts'
import { ensureWorkerBundlerModules } from './build-worker-bundler-modules.ts'
import { isExecutedDirectly, resolveLocalBinary } from './node-runtime.ts'
import { writeRuntimeDryRunConfig } from './local-runtime-dry-run-config.ts'
import {
	expectedKodyGeneratedUploadNames,
	guideGeneratedModuleNames,
} from './worker-additional-module-allowlist.ts'
import {
	buildOriginProductionViteBundle,
	findOriginViteDeferredAssets,
	findTwoByteOriginServerModules,
} from './origin-vite-startup-build.ts'
import { checkOriginTotalServerBudget } from './origin-total-server-budget.ts'
import { checkClientEntryBudget } from './site-perf/check-client-entry-budget.ts'
import {
	reportStartupBundleOverages,
	type StartupBundleOverage,
} from './startup-bundle-overage-report.ts'
import {
	attributeGeneratedBytes,
	diffAttributedSources,
	formatAttributedSources,
	formatSourceByteDeltas,
	parseStartupBundleCheckArgs,
	type StartupBundleCheckArgs,
} from './startup-bundle-attribution.ts'

const execFileAsync = promisify(execFile)
const repoRoot = fileURLToPath(new URL('..', import.meta.url))

export type StartupBundleName = 'origin' | 'platform' | 'runtime'

type StartupBundleDefinition = {
	name: StartupBundleName
	packageDir: string
	entryFile: string
	maxEntryBytes: number
	maxTotalServerBytes?: number
	forbiddenSources: ReadonlyArray<string>
	/**
	 * How the production entry is built for this check. Origin ships through
	 * Vite (`tools/deploy.ts`); platform and runtime still use Wrangler.
	 * Origin's slim `production-worker.ts` is deploy-generated only — the
	 * committed `packages/worker/wrangler.jsonc` never points `env.production`
	 * at it — so the Vite path writes a temporary config with that `main`.
	 */
	bundler: 'vite' | 'wrangler'
	/**
	 * Wrangler 4.131+ applies the local sqlite-class map on `deploy --dry-run`.
	 * Runtime's committed production chain transfers then deletes
	 * `PackageServiceInstance`; localize that chain for this check only.
	 */
	localizeMigrationsForDryRun?: boolean
	/**
	 * Positional entry-point override passed to `wrangler deploy`, relative
	 * to `packageDir`. Platform and runtime already commit their own
	 * top-level `main`, so they need no override.
	 */
	entryOverride?: string
}

const sharedDeferredGuideSources = [
	'/packages/worker/src/guides/catalog.ts',
	'/packages/worker/src/guides/parse-frontmatter.ts',
	'/docs/guides/',
] as const

/**
 * The full parsed guide catalog (with bodies) must never end up inlined into
 * any of these three main modules — see the `find_additional_modules` rule
 * in each package's `wrangler.jsonc` and the doc comment on
 * `tools/build-guide-catalog-modules.ts`. Checked for every bundle,
 * independent of `forbiddenSources`. Web and MCP consumers share one
 * deferred catalog. Indexes can import the compact metadata directly.
 */
const guideCatalogGeneratedModuleSourcePath =
	'/packages/worker/src/generated/guide-catalog.mjs'
const workerBundlerGeneratedModuleSourcePath =
	'/packages/worker/.generated/worker-bundler.mjs'
/**
 * `#worker/oauth-helpers.ts` loads the OAuth provider from this generated
 * module when `OAUTH_PROVIDER` is absent. Origin imports the library
 * statically for its `fetch` wrapper; platform and runtime must not, so the
 * package source is a forbidden main-module source there.
 */
const oauthProviderGeneratedModuleSourcePath =
	'/packages/worker/.generated/oauth-provider.mjs'
const oauthProviderPackageSourcePath =
	'/node_modules/@cloudflare/workers-oauth-provider/'

type StartupBundleSpec = Omit<StartupBundleDefinition, 'maxEntryBytes'>

export type StartupBundleBudget = Record<StartupBundleName, number> & {
	originTotalServerBytes: number
}

export type StartupEntrySizeResult = {
	name: StartupBundleName
	size: number
	maxEntryBytes: number
}

type StartupEntryInspection = StartupEntrySizeResult & {
	entryPath: string
	sourceMapPath: string
}

const startupBundleNames = ['origin', 'platform', 'runtime'] as const

/** Structural defs only. Byte ceilings: worker-startup-bundle-budget.json. */
export const startupBundles: ReadonlyArray<StartupBundleSpec> = [
	{
		name: 'origin',
		packageDir: 'packages/worker',
		entryFile: 'index.js',
		bundler: 'vite',
		forbiddenSources: [
			'/packages/worker/src/index.ts',
			'/packages/worker/src/repo/repo-session-do.ts',
		],
	},
	{
		name: 'platform',
		packageDir: 'packages/platform-worker',
		entryFile: 'platform-worker.js',
		bundler: 'wrangler',
		forbiddenSources: [
			'/node_modules/@univerjs/',
			...sharedDeferredGuideSources,
			oauthProviderPackageSourcePath,
			'/packages/worker/src/package-runtime/rewrite-inlined-local-runtime.ts',
			'/packages/worker/src/package-runtime/local-execute-runtime-support.ts',
			'/packages/worker/src/repo/isomorphic-git-module.ts',
			'/node_modules/isomorphic-git/',
			'/node_modules/@cloudflare/shell/dist/git/',
			'/node_modules/postal-mime/',
			'/node_modules/acorn/',
			'/node_modules/@babel/parser/',
			'/packages/worker/src/identity/disposable-email-domains.ts',
		],
	},
	{
		name: 'runtime',
		packageDir: 'packages/runtime-worker',
		entryFile: 'runtime-worker.js',
		bundler: 'wrangler',
		localizeMigrationsForDryRun: true,
		forbiddenSources: [
			'/node_modules/@univerjs/',
			...sharedDeferredGuideSources,
			'/packages/worker/src/repo/repo-session-do.ts',
			oauthProviderPackageSourcePath,
			'/packages/worker/src/package-runtime/rewrite-inlined-local-runtime.ts',
			'/packages/worker/src/package-runtime/local-execute-runtime-support.ts',
			'/packages/worker/src/repo/isomorphic-git-module.ts',
			'/node_modules/isomorphic-git/',
			'/node_modules/@cloudflare/shell/dist/git/',
			'/node_modules/postal-mime/',
			'/node_modules/acorn/',
			'/node_modules/@babel/parser/',
			'/packages/worker/src/identity/disposable-email-domains.ts',
		],
	},
]

async function readStartupBundleBudget(): Promise<StartupBundleBudget> {
	const budgetPath = path.join(
		repoRoot,
		'tools',
		'worker-startup-bundle-budget.json',
	)
	const parsed = JSON.parse(await readFile(budgetPath, 'utf8')) as unknown
	if (!parsed || typeof parsed !== 'object') {
		throw new Error(`Invalid startup bundle budget file at ${budgetPath}`)
	}
	const budget = parsed as Record<string, unknown>
	const resolved = {} as StartupBundleBudget
	for (const name of startupBundleNames) {
		const maxEntryBytes = budget[name]
		if (
			typeof maxEntryBytes !== 'number' ||
			!Number.isSafeInteger(maxEntryBytes) ||
			maxEntryBytes <= 0
		) {
			throw new Error(
				`Invalid startup bundle budget for ${name} at ${budgetPath}`,
			)
		}
		resolved[name] = maxEntryBytes
	}
	const originTotalServerBytes = budget.originTotalServerBytes
	if (
		typeof originTotalServerBytes !== 'number' ||
		!Number.isSafeInteger(originTotalServerBytes) ||
		originTotalServerBytes <= 0
	) {
		throw new Error(
			`Invalid startup bundle budget for originTotalServerBytes at ${budgetPath}`,
		)
	}
	resolved.originTotalServerBytes = originTotalServerBytes
	return resolved
}

function collectStartupBundleOverages(
	results: ReadonlyArray<StartupEntrySizeResult>,
): Array<StartupBundleOverage> {
	const overages: Array<StartupBundleOverage> = []
	for (const result of results) {
		if (result.size <= result.maxEntryBytes) continue
		overages.push({
			name: result.name,
			size: result.size,
			maxEntryBytes: result.maxEntryBytes,
			overage: result.size - result.maxEntryBytes,
		})
	}
	return overages
}

function withStartupBundleBudget(
	spec: StartupBundleSpec,
	budget: StartupBundleBudget,
): StartupBundleDefinition {
	return {
		...spec,
		maxEntryBytes: budget[spec.name],
		...(spec.name === 'origin'
			? { maxTotalServerBytes: budget.originTotalServerBytes }
			: {}),
	}
}

function normalizeSourcePath(source: string) {
	return source.replaceAll('\\', '/')
}

function readSourceMapSources(sourceMapText: string, name: string) {
	const sourceMap = JSON.parse(sourceMapText) as { sources?: unknown }
	if (
		!Array.isArray(sourceMap.sources) ||
		!sourceMap.sources.every((source) => typeof source === 'string')
	) {
		throw new Error(`${name} startup bundle emitted a malformed source map.`)
	}
	return sourceMap.sources.map(normalizeSourcePath)
}

function assertDeferredSourcesStayOutOfMain(
	definition: StartupBundleDefinition,
	sources: ReadonlyArray<string>,
) {
	const violations = definition.forbiddenSources.filter((forbiddenSource) =>
		sources.some((source) => source.includes(forbiddenSource)),
	)
	if (violations.length > 0) {
		throw new Error(
			`${definition.name} startup bundle includes deferred-only source(s): ${violations.join(', ')}`,
		)
	}
	if (
		sources.some((source) =>
			source.includes(guideCatalogGeneratedModuleSourcePath),
		)
	) {
		throw new Error(
			`${definition.name} startup bundle inlines the generated guide catalog (${guideCatalogGeneratedModuleSourcePath}) into its main module instead of loading it as a separate additional module.`,
		)
	}
	if (
		sources.some((source) =>
			source.includes(workerBundlerGeneratedModuleSourcePath),
		)
	) {
		throw new Error(
			`${definition.name} startup bundle inlines the generated worker bundler (${workerBundlerGeneratedModuleSourcePath}) into its main module instead of loading it as a separate additional module.`,
		)
	}
	if (
		sources.some((source) =>
			source.includes(oauthProviderGeneratedModuleSourcePath),
		)
	) {
		throw new Error(
			`${definition.name} startup bundle inlines the generated OAuth provider (${oauthProviderGeneratedModuleSourcePath}) into its main module instead of loading it as a separate additional module.`,
		)
	}
}

const strayKodyGeneratedModuleMarker = 'export const stray = 1\n'

/**
 * Creates this run's Friction #2504 fixture with `wx`. A `*.mjs` glob would
 * upload it; the allowlist must leave it out of the dry-run. The caller
 * deletes the file only after this create succeeds, so a pre-existing module
 * and any other run's fixture stay on disk.
 */
async function plantStrayKodyGeneratedModule(strayPath: string) {
	await writeFile(strayPath, strayKodyGeneratedModuleMarker, { flag: 'wx' })
}

async function readUploadedModuleNames(directory: string) {
	let names: Array<string>
	try {
		names = await readdir(directory)
	} catch {
		return []
	}
	return names.filter((name) => name.endsWith('.mjs') || name.endsWith('.wasm'))
}

function assertExactModuleSet(
	actual: ReadonlyArray<string>,
	expected: ReadonlyArray<string>,
	label: string,
) {
	const missing = expected.filter((name) => !actual.includes(name))
	const extra = actual.filter((name) => !expected.includes(name))
	if (missing.length === 0 && extra.length === 0) return
	const details = [
		missing.length > 0 ? `missing ${missing.join(', ')}` : null,
		extra.length > 0 ? `unexpected ${extra.join(', ')}` : null,
	].filter((detail) => detail !== null)
	throw new Error(
		`${label}: ${details.join('; ')} (find_additional_modules allowlist regression?).`,
	)
}

/**
 * Wrangler keeps an externalized `import()` specifier as written, so it must
 * resolve from the entry to a module the dry-run actually uploaded.
 */
async function assertRelativeDynamicImportsResolve(
	entryPath: string,
	name: string,
) {
	const source = await readFile(entryPath, 'utf8')
	const specifiers = new Set(
		Array.from(
			source.matchAll(/\bimport\(\s*["'](\.\.?\/[^"']+)["']\s*\)/g),
			(match) => match[1]!,
		),
	)
	const missing: Array<string> = []
	for (const specifier of specifiers) {
		try {
			await stat(path.resolve(path.dirname(entryPath), specifier))
		} catch {
			missing.push(specifier)
		}
	}
	if (missing.length === 0) return
	throw new Error(
		`${name} startup bundle imports ${missing.join(', ')}, which the dry-run did not upload at that path (find_additional_modules path mismatch?).`,
	)
}

async function assertWranglerAdditionalModules(
	outputDir: string,
	name: string,
) {
	const [kodyNames, guideNames] = await Promise.all([
		readUploadedModuleNames(
			path.join(outputDir, 'node_modules', '.kody-generated'),
		),
		readUploadedModuleNames(path.join(outputDir, 'generated')),
	])
	assertExactModuleSet(
		kodyNames,
		expectedKodyGeneratedUploadNames(),
		`${name} .kody-generated additional modules`,
	)
	assertExactModuleSet(
		guideNames,
		guideGeneratedModuleNames,
		`${name} generated guide modules`,
	)
}

function assertOriginViteDeferredChunks(
	assetNames: ReadonlyArray<string>,
	name: string,
) {
	const assets = findOriginViteDeferredAssets(assetNames)
	if (assets.guideCatalog.length === 0) {
		throw new Error(
			`${name} Vite startup bundle did not emit a separate guide-catalog chunk (dynamic import() regression?).`,
		)
	}
	if (assets.oauthProvider.length === 0) {
		throw new Error(
			`${name} Vite startup bundle did not emit a separate oauth-provider chunk (dynamic import() regression?).`,
		)
	}
	if (assets.workerBundler.length === 0) {
		throw new Error(
			`${name} Vite startup bundle did not emit a separate worker-bundler chunk (dynamic import() regression?).`,
		)
	}
	if (assets.esbuildWasm.length === 0) {
		throw new Error(
			`${name} Vite startup bundle did not emit esbuild.wasm as a separate asset (dynamic import() regression?).`,
		)
	}
}

async function assertOriginViteModulesStayOneByte(
	build: { entryPath: string; assetsDir: string },
	assetNames: ReadonlyArray<string>,
	name: string,
) {
	const modulePaths = [
		build.entryPath,
		...assetNames
			.filter((assetName) => assetName.endsWith('.js'))
			.map((assetName) => path.join(build.assetsDir, assetName)),
	]
	const modules = await Promise.all(
		modulePaths.map(async (modulePath) => ({
			name: path.basename(modulePath),
			source: await readFile(modulePath, 'utf8'),
		})),
	)
	const twoByteModules = findTwoByteOriginServerModules(modules)
	if (twoByteModules.length > 0) {
		throw new Error(
			`${name} Vite server build emitted ${twoByteModules.length} module(s) with characters above U+00FF. workerd keeps every module source on the isolate heap and V8 stores these at two bytes per character, which is what pushed the shared jobs isolate into "Worker exceeded memory limit". Keep the SSR codegen ASCII-only in vite.config.ts. Offenders: ${twoByteModules.slice(0, 10).join(', ')}`,
		)
	}
}

async function readOriginStartupEntry(build: {
	entryPath: string
	sourceMapPath: string
}) {
	try {
		const [{ size }, sourceMapText] = await Promise.all([
			stat(build.entryPath),
			readFile(build.sourceMapPath, 'utf8'),
		])
		return {
			size,
			entryPath: build.entryPath,
			sourceMapPath: build.sourceMapPath,
			sourceMapTexts: [sourceMapText],
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
	}
	// When Rolldown emits `index.js` as a pure re-export facade with no
	// executable statements, it omits `index.js.map`. Follow its static
	// relative imports so deferred-source checks and attribution still run
	// against the synchronously loaded entry chunks.
	const entryCode = await readFile(build.entryPath, 'utf8')
	const entryDir = path.dirname(build.entryPath)
	const staticImports = [
		...new Set(
			Array.from(
				entryCode.matchAll(/\bfrom\s*["'](\.[^"']+\.js)["']/g),
				(match) => path.resolve(entryDir, match[1]!),
			),
		),
	]
	const candidates = (
		await Promise.all(
			staticImports.map(async (chunkPath) => {
				const mapPath = `${chunkPath}.map`
				try {
					const [{ size }, sourceMapText] = await Promise.all([
						stat(chunkPath),
						readFile(mapPath, 'utf8'),
					])
					return { chunkPath, mapPath, size, sourceMapText }
				} catch {
					return null
				}
			}),
		)
	).filter((item): item is NonNullable<typeof item> => item !== null)
	if (candidates.length === 0) {
		throw new Error(
			`Origin startup entry ${build.entryPath} has no source map and no mapped static imports.`,
		)
	}
	const primary =
		candidates.find((c) =>
			path.basename(c.chunkPath).startsWith('worker-entry-'),
		) ??
		candidates.reduce((best, item) => (item.size > best.size ? item : best))
	return {
		size: primary.size,
		entryPath: primary.chunkPath,
		sourceMapPath: primary.mapPath,
		sourceMapTexts: candidates.map((c) => c.sourceMapText),
	}
}

/**
 * Origin and platform cache a package graph only when both carry the same
 * fingerprint. Without this check a lost define would only show up as slow
 * runs.
 */
async function assertServerCarriesGraphFingerprint(
	serverDir: string,
	graphFingerprint: string,
) {
	for (const file of await readdir(serverDir, { recursive: true })) {
		if (!file.endsWith('.js')) continue
		const code = await readFile(path.join(serverDir, file), 'utf8')
		if (code.includes(graphFingerprint)) return
	}
	throw new Error(
		`No server module in ${serverDir} carries the package graph fingerprint`,
	)
}

async function inspectViteOriginStartupBundle(
	definition: StartupBundleDefinition,
	outputRoot: string,
	builderDigest: string,
	graphFingerprint: string,
) {
	const build = await buildOriginProductionViteBundle(
		path.join(outputRoot, definition.name),
	)
	const [entry, assetNames] = await Promise.all([
		readOriginStartupEntry(build),
		readdir(build.assetsDir),
	])
	await stat(
		path.join(build.clientDir, publishBuilderArtifactPath(builderDigest)),
	)
	await assertServerCarriesGraphFingerprint(
		path.dirname(build.entryPath),
		graphFingerprint,
	)
	const sources = entry.sourceMapTexts.flatMap((text) =>
		readSourceMapSources(text, definition.name),
	)
	assertDeferredSourcesStayOutOfMain(definition, sources)
	assertOriginViteDeferredChunks(assetNames, definition.name)
	await assertOriginViteModulesStayOneByte(build, assetNames, definition.name)
	if (definition.maxTotalServerBytes !== undefined) {
		const totalServerBudget = await checkOriginTotalServerBudget({
			serverDir: path.dirname(build.entryPath),
			maxBytes: definition.maxTotalServerBytes,
		})
		console.log(
			`${definition.name} total server JS: ${String(totalServerBudget.totalBytes)} / ${String(totalServerBudget.maxBytes)} bytes (${String(totalServerBudget.moduleCount)} modules)`,
		)
	}
	const clientBudget = await checkClientEntryBudget({
		buildDir: build.outDir,
	})
	console.log(
		`${definition.name} homepage client JS: ${String(clientBudget.bytes)} / ${String(clientBudget.budgetBytes)} bytes (${clientBudget.asset}), ${clientBudget.totalGzipBytes} / ${clientBudget.totalGzipBudgetBytes} total gzip bytes`,
	)
	return {
		name: definition.name,
		size: entry.size,
		maxEntryBytes: definition.maxEntryBytes,
		entryPath: entry.entryPath,
		sourceMapPath: entry.sourceMapPath,
	}
}

async function inspectWranglerStartupBundle(
	definition: StartupBundleDefinition,
	outputRoot: string,
	wranglerBinary: string,
	builderDigest: string,
	graphFingerprint: string,
) {
	const outputDir = path.join(outputRoot, definition.name)
	const cwd = path.join(repoRoot, definition.packageDir)
	const wranglerConfig = definition.localizeMigrationsForDryRun
		? path.relative(
				cwd,
				await writeRuntimeDryRunConfig({
					runtimeConfigPath: path.join(cwd, 'wrangler.jsonc'),
					envName: 'production',
				}),
			)
		: 'wrangler.jsonc'
	await execFileAsync(
		wranglerBinary,
		[
			'deploy',
			...(definition.entryOverride ? [definition.entryOverride] : []),
			'--dry-run',
			'--outdir',
			outputDir,
			'--config',
			wranglerConfig,
			'--env',
			'production',
			'--define',
			`${publishBuilderDigestDefine}:${JSON.stringify(builderDigest)}`,
			'--define',
			`${packageGraphFingerprintDefine}:${JSON.stringify(graphFingerprint)}`,
		],
		{
			cwd,
			maxBuffer: 10 * 1024 * 1024,
		},
	)

	const entryPath = path.join(outputDir, definition.entryFile)
	const sourceMapPath = `${entryPath}.map`
	const [{ size }, sourceMapText] = await Promise.all([
		stat(entryPath),
		readFile(sourceMapPath, 'utf8'),
	])
	const sources = readSourceMapSources(sourceMapText, definition.name)
	if (!(await readFile(entryPath, 'utf8')).includes(builderDigest)) {
		throw new Error(
			`${definition.name} bundle is missing the published builder digest`,
		)
	}
	if (definition.name === 'platform') {
		await assertServerCarriesGraphFingerprint(outputDir, graphFingerprint)
	}
	assertDeferredSourcesStayOutOfMain(definition, sources)
	await assertWranglerAdditionalModules(outputDir, definition.name)
	await assertRelativeDynamicImportsResolve(entryPath, definition.name)

	return {
		name: definition.name,
		size,
		maxEntryBytes: definition.maxEntryBytes,
		entryPath,
		sourceMapPath,
	}
}

async function inspectStartupBundle(
	definition: StartupBundleDefinition,
	outputRoot: string,
	wranglerBinary: string,
	builderDigest: string,
	graphFingerprint: string,
) {
	switch (definition.bundler) {
		case 'vite':
			return inspectViteOriginStartupBundle(
				definition,
				outputRoot,
				builderDigest,
				graphFingerprint,
			)
		case 'wrangler':
			return inspectWranglerStartupBundle(
				definition,
				outputRoot,
				wranglerBinary,
				builderDigest,
				graphFingerprint,
			)
		default: {
			const exhaustive: never = definition.bundler
			throw new Error(`Unhandled startup bundler: ${String(exhaustive)}`)
		}
	}
}

/**
 * Builds the three production entries, reports reviewed byte-budget overages,
 * and enforces deferred-source and additional-module boundaries.
 * `check-worker-startup-time.ts` separately checks sampled startup CPU.
 */
export async function checkWorkerStartupBundles(
	options: StartupBundleCheckArgs = {
		attribute: false,
		base: null,
		keepOutdir: null,
		compareOutdir: null,
	},
) {
	await Promise.all([ensureWorkerBundlerModules(), ensureGuideCatalogModules()])
	const [{ digest: builderDigest }, graphFingerprint] = await Promise.all([
		buildServedPublishBuilder(),
		packageGraphFingerprint(),
	])
	const budget = await readStartupBundleBudget()
	const compareOutdir = await resolveCompareOutdir(options)
	const outputRoot = options.keepOutdir
		? path.resolve(options.keepOutdir)
		: await mkdtemp(path.join(tmpdir(), 'kody-startup-bundles-'))
	if (options.keepOutdir) {
		await mkdir(outputRoot, { recursive: true })
	}
	const strayPath = path.join(
		repoRoot,
		'packages/worker/src/node_modules/.kody-generated',
		`stray-experiment-${String(process.pid)}-${randomUUID()}.mjs`,
	)
	const wranglerBinary = resolveLocalBinary('wrangler')
	let removeStray = false
	try {
		await plantStrayKodyGeneratedModule(strayPath)
		removeStray = true
		const results = await Promise.all(
			startupBundles.map((spec) =>
				inspectStartupBundle(
					withStartupBundleBudget(spec, budget),
					outputRoot,
					wranglerBinary,
					builderDigest,
					graphFingerprint,
				),
			),
		)
		if (options.keepOutdir || options.attribute) {
			await writeFile(
				path.join(outputRoot, 'artifacts.json'),
				`${JSON.stringify(startupBundleArtifacts(outputRoot, results), null, 2)}\n`,
			)
		}
		for (const result of results) {
			const ratio = `${String(result.size)} / ${String(result.maxEntryBytes)}`
			if (result.size > result.maxEntryBytes) {
				console.warn(`${result.name} startup entry: ${ratio} bytes (OVER)`)
			} else {
				console.log(`${result.name} startup entry: ${ratio} bytes`)
			}
			if (!options.attribute) continue
			const current = await attributeStartupEntry(
				result.entryPath,
				result.sourceMapPath,
			)
			if (compareOutdir) {
				const base = await attributeStartupEntryFromOutdir(
					compareOutdir,
					result.name,
				)
				const deltas = formatSourceByteDeltas(
					diffAttributedSources(current, base),
				)
				if (deltas.length > 0) console.log(deltas)
			} else {
				const sources = formatAttributedSources(current)
				if (sources.length > 0) console.log(sources)
			}
		}
		if (options.keepOutdir) {
			console.log(`startup bundle outdir: ${outputRoot}`)
		}
		reportStartupBundleOverages(collectStartupBundleOverages(results))
	} finally {
		await Promise.all([
			removeStray ? rm(strayPath, { force: true }) : undefined,
			options.keepOutdir
				? undefined
				: rm(outputRoot, { recursive: true, force: true }),
		])
	}
}

function startupBundleArtifacts(
	outputRoot: string,
	results: ReadonlyArray<StartupEntryInspection>,
) {
	return Object.fromEntries(
		results.map((result) => [
			result.name,
			{
				entryPath: path.relative(outputRoot, result.entryPath),
				sourceMapPath: path.relative(outputRoot, result.sourceMapPath),
			},
		]),
	)
}

async function resolveCompareOutdir(options: StartupBundleCheckArgs) {
	if (options.compareOutdir) return options.compareOutdir
	if (!options.base) return null
	try {
		const info = await stat(options.base)
		if (info.isDirectory()) return options.base
	} catch {
		// `--base origin/main` is the requested UX, but a git-ref rebuild
		// would have to re-root Vite and generated-module writers. Keep one
		// contract: compare two kept outdirs.
	}
	throw new Error(
		`--base ${options.base} is not a kept outdir. Build that ref first, then compare:\n` +
			`  node tools/check-worker-startup-bundles.ts --attribute --keep-outdir .tmp/startup-base\n` +
			`  node tools/check-worker-startup-bundles.ts --attribute --compare-outdir .tmp/startup-base`,
	)
}

async function attributeStartupEntry(entryPath: string, sourceMapPath: string) {
	const [generated, sourceMapText] = await Promise.all([
		readFile(entryPath, 'utf8'),
		readFile(sourceMapPath, 'utf8'),
	])
	return attributeGeneratedBytes(generated, sourceMapText)
}

async function attributeStartupEntryFromOutdir(
	outputRoot: string,
	name: StartupBundleName,
) {
	const artifactsPath = path.join(outputRoot, 'artifacts.json')
	try {
		const artifacts = JSON.parse(
			await readFile(artifactsPath, 'utf8'),
		) as Record<string, { entryPath?: unknown; sourceMapPath?: unknown }>
		const artifact = artifacts[name]
		if (
			artifact &&
			typeof artifact.entryPath === 'string' &&
			typeof artifact.sourceMapPath === 'string'
		) {
			return attributeStartupEntry(
				path.join(outputRoot, artifact.entryPath),
				path.join(outputRoot, artifact.sourceMapPath),
			)
		}
	} catch {
		// Fall through to the wrangler entry-file convention.
	}
	const spec = startupBundles.find((bundle) => bundle.name === name)
	if (!spec) {
		throw new Error(`Unknown startup bundle: ${name}`)
	}
	const entryPath = path.join(outputRoot, name, spec.entryFile)
	return attributeStartupEntry(entryPath, `${entryPath}.map`)
}

if (isExecutedDirectly(import.meta.url)) {
	await checkWorkerStartupBundles(
		parseStartupBundleCheckArgs(process.argv.slice(2)),
	)
}
