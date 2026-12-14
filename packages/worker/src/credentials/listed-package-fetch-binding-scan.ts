/**
 * Read-only scan of the stored bundles of packages that appear on a
 * credential's allowed-packages list, for reads of `fetch` through the global
 * object (`globalThis.fetch`, `self.fetch`). Reports where each bundle would
 * land if those reads had to carry the package's own identity. Writes nothing.
 */
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	isPlatformRuntimeModulePath,
	isRepairableArtifactKind,
	moduleSource,
} from '#worker/package-runtime/pre-binding-artifact-repair.ts'
import {
	hasPublishedRuntimeArtifacts,
	readPublishedBundleArtifact,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { rewriteGlobalObjectFetchReads } from '#worker/package-runtime/rewrite-local-execute-secret-fetch.ts'
import { parseModuleSource, type ModuleAstNode } from '#worker/module-source.ts'
import {
	analyzeGlobalObjectFetchReads,
	type GlobalObjectFetchReadAnalysis,
} from './global-object-fetch-read-analysis.ts'
/**
 * Stored bundles read in one call. A package keeps a bundle for every
 * publish, so one package alone can hold more than a request can parse.
 */
export const listedPackageFetchBindingScanBundlesPerCall = 25
const shapesPerPackageMax = 8

const scanProbeName = '__kodyListedPackageScanFetch'
const analysisPrecheckPattern =
	/\b(?:globalThis|self|window|global)\b|return this|\beval\b/

type ScannedModules = {
	globalReads: boolean
	notParsed: boolean
	unboundShapes: Array<string>
	unresolvedShapes: Array<string>
	undefinedGlobalReads: number
}

export async function scanModulesForGlobalObjectFetch(
	modules: Record<string, unknown>,
): Promise<ScannedModules> {
	const scanned: ScannedModules = {
		globalReads: false,
		notParsed: false,
		unboundShapes: [],
		unresolvedShapes: [],
		undefinedGlobalReads: 0,
	}
	const unbound = new Set<string>()
	const unresolved = new Set<string>()
	for (const [modulePath, module] of Object.entries(modules)) {
		if (isPlatformRuntimeModulePath(modulePath)) continue
		const source = moduleSource(module as never)
		if (source == null || !source.includes('fetch')) continue
		if (!analysisPrecheckPattern.test(source)) continue
		let analysis: GlobalObjectFetchReadAnalysis
		try {
			analysis = analyzeGlobalObjectFetchReads(
				(await parseModuleSource(source)) as unknown as ModuleAstNode,
				source,
			)
		} catch (error) {
			reportHandledError('scan-modules-for-global-object-fetch-parse', error)
			// Unreadable, so it cannot be shown to have no such read.
			scanned.globalReads = true
			scanned.notParsed = true
			continue
		}
		scanned.undefinedGlobalReads += analysis.undefinedGlobalReads
		for (const shape of analysis.aliasReadShapes) unbound.add(shape)
		for (const shape of analysis.unresolvedReadShapes) unresolved.add(shape)
		if (analysis.directReads === 0) continue
		scanned.globalReads = true
		const bound =
			(await rewriteGlobalObjectFetchReads(source, scanProbeName)).split(
				scanProbeName,
			).length - 1
		if (bound < analysis.directReads) {
			unbound.add('globalThis.fetch or self.fetch that the bind leaves alone')
		}
	}
	scanned.unboundShapes = [...unbound].slice(0, shapesPerPackageMax)
	scanned.unresolvedShapes = [...unresolved].slice(0, shapesPerPackageMax)
	return scanned
}

export type StoredBundle = {
	kind?: string | null
	modules?: Record<string, unknown>
	dependencies?: Array<{ packageId?: string | null }>
	packageContext?: { packageId?: string | null } | null
}

/**
 * Reads the stored rows and payloads directly. The runtime loaders recover
 * and save a missing snapshot as they go, and this scan must not write.
 */
export async function readStoredBundles(input: {
	env: Env
	userId: OwnerId
	sourceId: string
	offset: number
	maxRows: number
}): Promise<{ bundles: Array<StoredBundle>; rows: number; more: boolean }> {
	if (!hasPublishedRuntimeArtifacts(input.env)) {
		return { bundles: [], rows: 0, more: false }
	}
	const result = await input.env.APP_DB.prepare(
		`SELECT kv_key, artifact_kind FROM published_bundle_artifacts
		 WHERE user_id = ? AND source_id = ?
		 ORDER BY kv_key
		 LIMIT ? OFFSET ?`,
	)
		.bind(input.userId, input.sourceId, input.maxRows + 1, input.offset)
		.all<{ kv_key: string; artifact_kind: string }>()
	const rows = (result.results ?? []).slice(0, input.maxRows)
	const more = (result.results ?? []).length > input.maxRows
	const bundles: Array<StoredBundle> = []
	for (const row of rows) {
		if (!isRepairableArtifactKind(row.artifact_kind)) continue
		const stored = await readPublishedBundleArtifact({
			env: input.env,
			kvKey: row.kv_key,
		})
		if (!stored?.modules) continue
		bundles.push({ ...stored, kind: stored.kind ?? row.artifact_kind })
	}
	return { bundles, rows: rows.length, more }
}
