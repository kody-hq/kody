import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import {
	normalizePackageExportKey,
	normalizePackageWorkspacePath,
} from '#worker/package-registry/manifest.ts'
import { bytesToSnapshotString } from '#universal/package-file-media.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import { packageBindingRewriteVersion } from './pre-binding-artifact-repair.ts'
import {
	type BundleArtifactDependency,
	type BundleArtifactDynamicDependency,
	type BundleArtifactKind,
	type PublishedBundleArtifact,
	bundleArtifactVersion,
} from './published-runtime-artifacts.ts'
import {
	parseKodyPackageSpecifier,
	packageSpecifierPrefix,
} from './package-import-resolution.ts'
import {
	isNodeBuiltinBarePackageName,
	throwUnresolvedBarePackageImportsError,
} from './bare-package-import-declarations.ts'
import {
	collectLiteralImportSpecifiers,
	getBarePackageNameFromSpecifier,
	isBarePackageImportSpecifier,
	isKodyVirtualImportSpecifier,
} from './import-specifiers.ts'
import {
	createPackageSpecifierFromProxyPath,
	createRelativeImportSpecifier,
	dirname,
	dynamicPackageImportArtifactSegment,
	dynamicPackageImportResolvedMarker,
	dynamicPackageImportSpecifierExportName,
	encodePathKeyAsPath,
	joinPath,
	linkedPackageImportPrefix,
} from './module-graph-paths.ts'
import {
	createDynamicPackageImportProxySource,
	iterateModuleSourceTexts,
	refreshKodyRuntimeModules,
} from './runtime-source-modules.ts'

export function includeDynamicDependenciesWhenPresent(
	modules: WorkerLoaderModules,
) {
	const dynamicDependencies = collectDynamicKodyDependenciesFromModules(modules)
	return dynamicDependencies.length > 0 ? { dynamicDependencies } : {}
}

const collectUnresolvedImports = Effect.fn(
	'module-graph-artifacts.collectUnresolvedImports',
)(function* (modules: WorkerLoaderModules) {
	const unresolved = new Map<string, Set<string>>()
	const kodyVirtual = new Set<string>()
	for (const [modulePath, source] of iterateModuleSourceTexts(modules)) {
		for (const specifier of yield* collectLiteralImportSpecifiers(source)) {
			if (isKodyVirtualImportSpecifier(specifier)) {
				kodyVirtual.add(`${modulePath}: "${specifier}"`)
				continue
			}
			if (!isBarePackageImportSpecifier(specifier)) continue
			// Match the pre-bundle check: unprefixed Node builtins stay external
			// under nodejs_compat (e.g. fflate's `import … from "module"`). Prefixed
			// `node:` imports are already excluded by isBarePackageImportSpecifier.
			const packageName = getBarePackageNameFromSpecifier(specifier)
			if (packageName && isNodeBuiltinBarePackageName(packageName)) continue
			let existing = unresolved.get(modulePath)
			if (!existing) {
				existing = new Set()
				unresolved.set(modulePath, existing)
			}
			existing.add(specifier)
		}
	}
	return {
		kodyVirtual: [...kodyVirtual].sort(),
		bare: [...unresolved.entries()].map(([modulePath, specifiers]) => ({
			modulePath,
			specifiers: [...specifiers].sort((left, right) =>
				left.localeCompare(right),
			),
		})),
	}
})

export const assertBundleHasNoUnresolvedBareImports = Effect.fn(
	'module-graph-artifacts.assertBundleHasNoUnresolvedBareImports',
)(function* (input: {
	modules: WorkerLoaderModules
	bundleLabel: string
	resolutionHint?: string
	/**
	 * Package snapshot used to decide whether unresolved bare imports are a
	 * caller-fixable missing declaration (UserCodeError) or a declared dep
	 * that failed to install/resolve (platform Error). Omit only when the
	 * caller has no snapshot (tests asserting the message phrase alone).
	 */
	sourceFiles?: Record<string, string>
}) {
	const { kodyVirtual, bare: unresolved } = yield* collectUnresolvedImports(
		input.modules,
	)
	if (kodyVirtual.length > 0) {
		// Not caller-fixable: the build should have rewritten these.
		return yield* Effect.fail(
			new Error(
				`${input.bundleLabel} still imports Kody virtual modules after bundling (${kodyVirtual.join('; ')}). The build did not rewrite them to modules Kody supplies at load time, so the bundle would fail to load.`,
			),
		)
	}
	if (unresolved.length === 0) return
	const details = unresolved
		.map(
			(entry) =>
				`${entry.modulePath}: ${entry.specifiers
					.map((specifier) => `"${specifier}"`)
					.join(', ')}`,
		)
		.join('; ')
	const message = `${input.bundleLabel} still contains unresolved bare package imports after bundling (${details}). ${input.resolutionHint ?? 'Declare supported runtime dependencies in package.json and ensure checks/publish can resolve them before execution.'}`
	const unresolvedSpecifiers = unresolved.flatMap((entry) => entry.specifiers)
	const sourceFiles = input.sourceFiles
	if (sourceFiles) {
		return yield* Effect.try({
			try: () =>
				throwUnresolvedBarePackageImportsError({
					message,
					unresolvedSpecifiers,
					sourceFiles,
				}),
			catch: (error) => error,
		})
	}
	return yield* Effect.fail(new Error(message))
})

function materializeArtifactModuleSource(input: {
	modulePath: string
	module: WorkerLoaderModules[string]
}): string {
	if (typeof input.module === 'string') {
		return input.module
	}
	if (typeof input.module.js === 'string') {
		return input.module.js
	}
	if (typeof input.module.cjs === 'string') {
		return input.module.cjs
	}
	if (typeof input.module.text === 'string') {
		return input.module.text
	}
	if (input.module.json !== undefined) {
		return JSON.stringify(input.module.json)
	}
	if (input.module.wasm !== undefined) {
		// Latin1, the encoding binary source files use, so the bytes survive
		// the string graph and the Wasm plugin or attach step reads them back.
		return bytesToSnapshotString(
			new Uint8Array(input.module.wasm),
			input.modulePath,
		)
	}
	throw new Error(
		`Saved package published bundle module "${input.modulePath}" uses an unsupported artifact module shape for import composition.`,
	)
}

export function hasWasmArtifactModules(modules: WorkerLoaderModules) {
	return Object.values(modules).some(
		(module) => typeof module !== 'string' && module.wasm !== undefined,
	)
}

export const materializePublishedArtifactModules = Effect.fn(
	'module-graph-artifacts.materializePublishedArtifactModules',
)(function* (input: {
	artifactPrefix: string
	modules: WorkerLoaderModules
	/**
	 * Skip writing the Kody runtime modules the artifact imports. Finding them
	 * parses every module, which is wasted when the caller strips runtime
	 * modules again before storing the result.
	 */
	omitRuntimeModules?: boolean
}) {
	const materializedModules: Record<string, string> = {}
	for (const [modulePath, module] of Object.entries(input.modules)) {
		materializedModules[joinPath(input.artifactPrefix, modulePath)] =
			materializeArtifactModuleSource({
				modulePath,
				module,
			})
	}
	if (input.omitRuntimeModules) return materializedModules
	return (yield* legacy('refreshKodyRuntimeModules', () =>
		refreshKodyRuntimeModules(materializedModules, {
			includeDefaultRuntimePath: false,
		}),
	)) as Record<string, string>
})

const linkedArtifactsRoot = joinPath(linkedPackageImportPrefix, 'artifacts')

/**
 * Linked artifact path for one dependency export at one commit. Linking
 * writes every artifact here at the bundle root, so a package several
 * dependencies import is stored once.
 */
export function linkedArtifactPrefix(input: {
	specifier: string
	sourceId: string
	publishedCommit: string
}) {
	return joinPath(
		linkedArtifactsRoot,
		encodePathKeyAsPath(
			`${input.specifier}#${input.sourceId}#${input.publishedCommit}`,
		),
	)
}

/**
 * {@link materializePublishedArtifactModules} for a dependency artifact
 * composed into another bundle: the linked artifacts it carries move up to
 * `linkedRoot`'s `.__kody_linked__/artifacts/` instead of nesting (a hub
 * artifact otherwise holds one copy of a shared package per dependency that
 * imports it), and the placeholder proxies that import `./artifacts/…` point
 * at the hoisted copies. `linkedRoot` must contain `artifactPrefix`: the root
 * of the artifact being written when linking (`''`), or the composed
 * artifact's own prefix when composing a load graph, so every module stays
 * under its package's prefix.
 */
export const materializeDependencyArtifactModules = Effect.fn(
	'module-graph-artifacts.materializeDependencyArtifactModules',
)(function* (input: {
	artifactPrefix: string
	modules: WorkerLoaderModules
	linkedRoot: string
	omitRuntimeModules?: boolean
}) {
	const rootPrefix = input.linkedRoot === '' ? '' : `${input.linkedRoot}/`
	if (!`${input.artifactPrefix}/`.startsWith(rootPrefix)) {
		return yield* Effect.fail(
			new Error(
				`Linked artifact root "${input.linkedRoot}" does not contain "${input.artifactPrefix}".`,
			),
		)
	}
	const marker = `/${linkedArtifactsRoot}/`
	const materialized: Record<string, string> = {}
	for (const [modulePath, source] of Object.entries(
		yield* materializePublishedArtifactModules(input),
	)) {
		const relative = modulePath.slice(rootPrefix.length)
		const nested = `/${relative}`.lastIndexOf(marker)
		materialized[
			nested === -1 ? modulePath : `${rootPrefix}${relative.slice(nested)}`
		] = source
	}
	for (const [modulePath, source] of Object.entries(materialized)) {
		if (!dirname(modulePath).endsWith(`/${linkedPackageImportPrefix}`)) {
			continue
		}
		materialized[modulePath] = source.replace(
			/(["'])\.\/artifacts\/([^"']+)\1/g,
			(_match, quote: string, artifactPath: string) =>
				`${quote}${createRelativeImportSpecifier(
					modulePath,
					`${rootPrefix}${joinPath(linkedArtifactsRoot, artifactPath)}`,
				)}${quote}`,
		)
	}
	return materialized
})

function isStandaloneDynamicPackageImportPlaceholder(source: string) {
	return source
		.trimStart()
		.startsWith(`export const ${dynamicPackageImportSpecifierExportName}`)
}

function readDynamicPackageImportSpecifier(input: {
	modulePath: string
	module: WorkerLoaderModules[string]
}) {
	const specifierFromProxyPath = createPackageSpecifierFromProxyPath(
		input.modulePath,
	)
	const source =
		typeof input.module === 'string'
			? input.module
			: typeof input.module.js === 'string'
				? input.module.js
				: typeof input.module.cjs === 'string'
					? input.module.cjs
					: typeof input.module.text === 'string'
						? input.module.text
						: ''
	if (!source.includes(dynamicPackageImportSpecifierExportName)) {
		if (source.includes(dynamicPackageImportResolvedMarker)) return null
		return specifierFromProxyPath
	}
	if (
		!specifierFromProxyPath &&
		!isStandaloneDynamicPackageImportPlaceholder(source)
	) {
		return null
	}
	const markerIndex = source.indexOf(dynamicPackageImportSpecifierExportName)
	const match = source.slice(markerIndex).match(/=\s*("(?:[^"\\]|\\.)*")/)
	const rawSpecifier = match?.[1]
	if (!rawSpecifier) return specifierFromProxyPath
	// effect-check: allow synchronous specifier parsing
	try {
		const specifier = JSON.parse(rawSpecifier) as unknown
		return typeof specifier === 'string' &&
			specifier.startsWith(packageSpecifierPrefix)
			? specifier
			: null
	} catch {
		return specifierFromProxyPath
	}
}

export function collectDynamicPackageImportsFromModules(
	modules: WorkerLoaderModules,
) {
	return Object.entries(modules)
		.map(([modulePath, module]) => ({
			modulePath,
			specifier: readDynamicPackageImportSpecifier({ modulePath, module }),
		}))
		.filter(
			(
				entry,
			): entry is {
				modulePath: string
				specifier: string
			} => entry.specifier != null,
		)
}

export function collectDynamicKodyDependenciesFromModules(
	modules: WorkerLoaderModules,
): Array<BundleArtifactDynamicDependency> {
	const dependencies = new Map<string, BundleArtifactDynamicDependency>()
	for (const { specifier } of collectDynamicPackageImportsFromModules(
		modules,
	)) {
		const parsed = parseKodyPackageSpecifier(specifier)
		dependencies.set(specifier, {
			specifier,
			packageName: parsed.packageName,
			exportName: normalizePackageExportKey(parsed.exportName),
		})
	}
	return [...dependencies.values()].sort(
		(left, right) =>
			left.packageName.localeCompare(right.packageName) ||
			left.exportName.localeCompare(right.exportName),
	)
}

export const installDynamicPackageArtifactModules = Effect.fn(
	'module-graph-artifacts.installDynamicPackageArtifactModules',
)(function* (input: {
	modules: WorkerLoaderModules
	modulePath: string
	specifier: string
	artifact: PublishedBundleArtifact
}) {
	const artifactPrefix = joinPath(
		dirname(input.modulePath),
		dynamicPackageImportArtifactSegment,
		encodePathKeyAsPath(
			`${input.specifier}#${input.artifact.sourceId}#${input.artifact.publishedCommit}`,
		),
	)
	for (const [artifactModulePath, module] of Object.entries(
		yield* materializePublishedArtifactModules({
			artifactPrefix,
			modules: input.artifact.modules,
		}),
	)) {
		input.modules[artifactModulePath] = module
	}
	input.modules[input.modulePath] = createDynamicPackageImportProxySource({
		targetPath: createRelativeImportSpecifier(
			input.modulePath,
			joinPath(artifactPrefix, input.artifact.mainModule),
		),
	})
	return joinPath(artifactPrefix, input.artifact.mainModule)
})

export function createDynamicPackageImportArtifactKey(input: {
	specifier: string
	artifact: PublishedBundleArtifact
}) {
	return `${input.specifier}:${input.artifact.sourceId}:${input.artifact.publishedCommit}`
}

export const createPublishedBundleArtifact = Effect.fn(
	'module-graph-artifacts.createPublishedBundleArtifact',
)(function* (input: {
	kind: BundleArtifactKind
	artifactName?: string | null
	sourceId: string
	publishedCommit: string
	entryPoint: string
	mainModule: string
	modules: WorkerLoaderModules
	dependencies: Array<BundleArtifactDependency>
	dynamicDependencies?: Array<BundleArtifactDynamicDependency>
	packageContext?: {
		packageId: string
		kodyId: string
		sourceId: string
	} | null
}): Effect.fn.Return<PublishedBundleArtifact> {
	return {
		version: bundleArtifactVersion,
		kind: input.kind,
		artifactName: input.artifactName?.trim() || null,
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
		entryPoint: normalizePackageWorkspacePath(input.entryPoint),
		mainModule: input.mainModule,
		modules: input.modules,
		dependencies: input.dependencies,
		dynamicDependencies: input.dynamicDependencies ?? [],
		packageContext: input.packageContext ?? null,
		createdAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
		packageBindingRewrite: packageBindingRewriteVersion,
	}
})
