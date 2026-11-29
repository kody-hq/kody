import * as Result from 'effect/Result'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	d1,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import {
	listScannableModulePaths,
	parseModule,
	resolveRelativeModulePath,
} from '#worker/credentials/module-placeholder-scan.ts'
import { getSavedPackageByName } from '#worker/package-registry/repo.ts'
import { loadPackageSourceBySourceId } from '#worker/package-registry/source.ts'
import type {
	AuthoredPackageJson,
	SavedPackageRecord,
} from '#worker/package-registry/types.ts'
import {
	collectBundlerResolvedSpecifiers,
	collectModuleImportNodes,
} from '#worker/package-runtime/import-specifiers.ts'
import { resolvePackageExportSourcePath } from '#worker/package-runtime/module-graph-workspace.ts'
import {
	packageSpecifierPrefix,
	parseKodyPackageSpecifier,
} from '#worker/package-runtime/package-import-resolution.ts'
import { collectModuleKodyCalls } from './codemods/0017-detect-package-app-visitor-authority.ts'
import type { PackageAppCapabilityHostFacts } from './types.ts'

/** Bounds one app's closure walk; anything past it counts as unresolved. */
const maxClosurePackages = 50

export type ClosurePackage = {
	id: string
	files: Record<string, string>
	manifest: AuthoredPackageJson
}

/**
 * Loads an imported package by registry name, as the app's owner would at
 * run time. Null when it does not resolve.
 */
export type ClosurePackageLoader = (
	packageName: string,
) => Effect.Effect<ClosurePackage | null, unknown>

function isPackageSpecifier(specifier: string) {
	return specifier.startsWith(packageSpecifierPrefix)
}

const countComputedImports = Effect.fn(
	'package-app-capability-closure.countComputedImports',
)(function* (source: string) {
	return yield* Effect.gen(function* () {
		return (yield* legacy('collectModuleImportNodes', () =>
			collectModuleImportNodes(source),
		)).dynamicImportExpressions.filter((node) => node.literalSpecifier == null)
			.length
	}).pipe(
		Effect.catchCause(() =>
			Effect.sync(() => {
				return 1
			}),
		),
	)
})

/**
 * Kody calls reachable from an app through the packages it imports: each
 * `kody:@scope/name/export` is followed from that export's entry module along
 * relative imports, and into the packages those modules import. Only what an
 * import can reach counts, so an app never gains a capability a helper merely
 * contains.
 */
export const scanPackageAppImportClosure = Effect.fn(
	'package-app-capability-closure.scanPackageAppImportClosure',
)(function* (input: {
	appPackageId: string
	appFiles: Record<string, string>
	loadPackage: ClosurePackageLoader
}): Effect.fn.Return<PackageAppCapabilityHostFacts['closure'], unknown> {
	const names = new Set<string>()
	let computedCalls = 0
	let mcpCalls = 0
	let unresolvedImports = 0
	const loaded = new Map<string, ClosurePackage | null>()
	const visitedModules = new Set<string>()
	const pendingImports: Array<string> = []

	const queueImportsFrom = (source: string) =>
		Effect.gen(function* () {
			const specifiers = yield* legacy('collectBundlerResolvedSpecifiers', () =>
				collectBundlerResolvedSpecifiers(source),
			)
			if (specifiers == null) {
				unresolvedImports += 1
				return []
			}
			unresolvedImports += yield* countComputedImports(source)
			const relative: Array<string> = []
			for (const specifier of specifiers) {
				if (isPackageSpecifier(specifier)) pendingImports.push(specifier)
				else relative.push(specifier)
			}
			return relative
		})

	for (const path of yield* legacy('listScannableModulePaths', () =>
		listScannableModulePaths(input.appFiles),
	)) {
		yield* queueImportsFrom(input.appFiles[path]!)
	}

	while (pendingImports.length > 0) {
		const specifier = pendingImports.pop()!
		const parsedSpecifier = Result.try({
			try: () => parseKodyPackageSpecifier(specifier),
			catch: (cause) => cause,
		})
		if (Result.isFailure(parsedSpecifier)) {
			unresolvedImports += 1
			continue
		}
		const { packageName, exportName } = parsedSpecifier.success
		if (!loaded.has(packageName)) {
			if (loaded.size >= maxClosurePackages) {
				unresolvedImports += 1
				continue
			}
			loaded.set(packageName, yield* input.loadPackage(packageName))
		}
		const dependency = loaded.get(packageName) ?? null
		if (dependency == null) {
			unresolvedImports += 1
			continue
		}
		// An app importing itself is already covered by its own scan.
		if (dependency.id === input.appPackageId) continue
		const resolvedExport = Result.try({
			try: () =>
				resolvePackageExportSourcePath({
					files: dependency.files,
					manifest: dependency.manifest,
					exportName,
				}),
			catch: (cause) => cause,
		})
		if (Result.isFailure(resolvedExport)) {
			unresolvedImports += 1
			continue
		}
		const entry = resolvedExport.success
		const modulePaths = new Set(
			yield* legacy('listScannableModulePaths', () =>
				listScannableModulePaths(dependency.files),
			),
		)
		const queue = [entry]
		while (queue.length > 0) {
			const path = queue.pop()!
			const key = `${dependency.id}\u0000${path}`
			if (visitedModules.has(key)) continue
			visitedModules.add(key)
			const source = dependency.files[path]
			const parsed =
				source == null
					? null
					: yield* legacy('parseModule', () => parseModule(source))
			if (source == null || !parsed) {
				unresolvedImports += 1
				continue
			}
			const calls = collectModuleKodyCalls(parsed)
			for (const name of calls.names) names.add(name)
			computedCalls += calls.computedCalls
			mcpCalls += calls.mcpCalls
			for (const relative of yield* queueImportsFrom(source)) {
				const target = resolveRelativeModulePath(path, relative, modulePaths)
				if (target) queue.push(target)
			}
		}
	}

	return {
		names: [...names].sort(),
		computedCalls,
		mcpCalls,
		unresolvedImports,
	}
})

const observedCallNamesSql = `SELECT DISTINCT call_name FROM package_app_authority_rejections
	WHERE package_id = ? AND difference_kind = 'capability_not_declared'
	UNION
	SELECT DISTINCT capability_name AS call_name FROM package_app_capability_allowances
	WHERE package_id = ?`

/**
 * Undeclared calls the runtime saw this app make (rejected, or allowed for a
 * published version).
 * `credential:<name>` rows are `credential.named` refusals; no capability
 * entry covers those, so only their count is kept.
 */
export const loadObservedUndeclaredCalls = Effect.fn(
	'package-app-capability-closure.loadObservedUndeclaredCalls',
)(function* (
	db: D1Database,
	packageId: string,
): Effect.fn.Return<PackageAppCapabilityHostFacts['observed'], unknown> {
	const rows = yield* d1(
		'package-app-capability-closure.loadObservedUndeclaredCalls.all',
		() =>
			db
				.prepare(observedCallNamesSql)
				.bind(packageId, packageId)
				.all<{ call_name: string }>(),
	).pipe(Effect.mapError(outboundCause))
	const names = new Set<string>()
	let credentialNamedCalls = 0
	for (const row of rows.results ?? []) {
		const name = String(row.call_name)
		if (name.startsWith('credential:')) credentialNamedCalls += 1
		else names.add(name)
	}
	return { names: [...names].sort(), credentialNamedCalls }
})

const loadPlatformCapabilityNames = Effect.fn(
	'package-app-capability-closure.loadPlatformCapabilityNames',
)(function* () {
	// Lazy: the MCP registry imports the admin codemod capabilities.
	const { getStaticRegistry } = yield* outbound(
		'package-app-capability-closure.loadPlatformCapabilityNames.import.registry',
		() => import('#mcp/capabilities/registry.ts'),
		{ timeout: '30 seconds' },
	).pipe(Effect.mapError(outboundCause))
	const registry = yield* legacy('getStaticRegistry', () => getStaticRegistry())
	return Object.keys(registry.capabilityMap).sort()
})

/** Loads imported packages from `userId`'s saved, published packages. */
export function createSavedPackageClosureLoader(input: {
	env: Env
	baseUrl: string
	userId: string
}): ClosurePackageLoader {
	return (packageName) =>
		Effect.gen(function* () {
			const row = yield* getSavedPackageByName(input.env.APP_DB, {
				userId: input.userId,
				name: packageName,
			})
			if (!row) return null
			return yield* Effect.gen(function* () {
				const source = yield* loadPackageSourceBySourceId({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: row.userId,
					sourceId: row.sourceId,
				})
				if (source.source.published_commit == null) return null
				return { id: row.id, files: source.files, manifest: source.manifest }
			}).pipe(
				Effect.catchCause(() =>
					Effect.sync(() => {
						return null
					}),
				),
			)
		})
}

export const computePackageAppCapabilityHostFacts = Effect.fn(
	'package-app-capability-closure.computePackageAppCapabilityHostFacts',
)(function* (input: {
	env: Env
	baseUrl: string
	savedPackage: SavedPackageRecord
	files: Record<string, string>
}): Effect.fn.Return<PackageAppCapabilityHostFacts, unknown> {
	const { env, baseUrl, savedPackage } = input
	const loadPackage = createSavedPackageClosureLoader({
		env,
		baseUrl,
		userId: savedPackage.userId,
	})
	const [closure, observed, platformCapabilityNames] = yield* Effect.all(
		[
			scanPackageAppImportClosure({
				appPackageId: savedPackage.id,
				appFiles: input.files,
				loadPackage,
			}),
			loadObservedUndeclaredCalls(env.APP_DB, savedPackage.id),
			loadPlatformCapabilityNames(),
		],
		{ concurrency: 'unbounded' },
	)
	return { closure, observed, platformCapabilityNames }
})
