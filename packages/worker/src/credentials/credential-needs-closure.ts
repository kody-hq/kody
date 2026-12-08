/**
 * A published package's own credential needs plus the needs it inherits
 * through static imports, stored per source and commit (ADR 0068).
 */
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { canonicalJsonStringify } from '@kody-internal/shared/canonical-json.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import {
	normalizePackageExportKey,
	parseAuthoredPackageJson,
	resolvePackageExportPath,
} from '#worker/package-registry/manifest.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import {
	parseKodyPackageSpecifier,
	resolveSavedPackageImport,
} from '#worker/package-runtime/package-import-resolution.ts'
import {
	collectReachableSourceFilePaths,
	composedCredentialImportEvidence,
	resolvePackageExportSourcePath,
	type StagedCredentialImport,
	type StagedCredentialPin,
} from '#worker/package-runtime/module-graph-workspace.ts'
import {
	buildPublishedBundleArtifactKvKey,
	readPublishedBundleArtifact,
	readPublishedCredentialNeeds,
	readPublishedSourceSnapshot,
	writePublishedCredentialNeeds,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { matchesPublishedBundleArtifactIdentity } from '#worker/package-runtime/published-bundle-artifact-persist.ts'
import { collectStaticKodyPackageImportsFromFiles } from '#worker/package-runtime/static-kody-imports.ts'
import type { ModuleImportNodesCache } from '#worker/package-runtime/import-specifiers.ts'
import {
	getEntitySourceById,
	listEntitySourcesByIds,
} from '#worker/repo/entity-sources.ts'
import { normalizeRepoWorkspacePath } from '#worker/repo/manifest.ts'
import {
	loadPublishedEntityManifest,
	loadPublishedEntitySource,
	PublishedSourceUnavailableError,
} from '#worker/repo/published-source.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { isPackageCredentialSuppliersEnabled } from './credential-suppliers-flag.ts'
import {
	mergeCredentialNeeds,
	implicitWebhookCredentialNeeds,
	ownManifestCredentialNeeds,
	readStoredCredentialNeeds,
	type CredentialNeed,
	type DependencyCredentialNeeds,
} from './credential-needs.ts'

/**
 * The package's files relative to its source root, plus its manifest.
 * Repo-session snapshots key files from the repo root; check results key them
 * from the source root. Both shapes reach publish.
 */
export function packageSourceFiles(input: {
	source: Pick<EntitySourceRow, 'manifest_path' | 'source_root'>
	files: Record<string, string>
}) {
	const root = normalizeRepoWorkspacePath(input.source.source_root).replace(
		/\/+$/,
		'',
	)
	const manifestPath = normalizeRepoWorkspacePath(input.source.manifest_path)
	const prefix = `${root}/`
	if (root && manifestPath.startsWith(prefix)) {
		const relativeManifest = manifestPath.slice(prefix.length)
		if (typeof input.files[input.source.manifest_path] === 'string') {
			const files = Object.fromEntries(
				Object.entries(input.files)
					.map(
						([path, content]) =>
							[normalizeRepoWorkspacePath(path), content] as const,
					)
					.filter(([path]) => path.startsWith(prefix))
					.map(([path, content]) => [path.slice(prefix.length), content]),
			)
			return { files, manifestContent: files[relativeManifest] ?? null }
		}
		return {
			files: input.files,
			manifestContent: input.files[relativeManifest] ?? null,
		}
	}
	return {
		files: input.files,
		manifestContent: input.files[input.source.manifest_path] ?? null,
	}
}

export class PublishedCredentialNeedsMissingError extends Error {
	constructor() {
		super(
			'Published credential needs are missing. Ask the package owner to republish the package.',
		)
	}
}

type PublishedNeedsInput = {
	env: Env
	userId: string
	sourceId: string
	/**
	 * Preloaded entity-source row (same freshness as a direct
	 * {@link getEntitySourceById}). Callers that already batched
	 * `listEntitySourcesByIds` pass the row so the gateway path does not
	 * re-query. Omit to read from D1.
	 */
	source?: EntitySourceRow | null
	supplierSemanticsEnabled?: boolean
	request?: object | null
}

async function publishedNeedsContext(input: PublishedNeedsInput) {
	const source =
		input.source !== undefined
			? input.source
			: await getEntitySourceById(input.env.APP_DB, input.sourceId)
	if (
		!source ||
		source.id !== input.sourceId ||
		!source.published_commit ||
		source.user_id !== input.userId
	) {
		return null
	}
	const supplierSemanticsEnabled =
		input.supplierSemanticsEnabled ??
		(await isPackageCredentialSuppliersEnabled({
			db: input.env.APP_DB,
			orgId: input.userId,
			request: input.request,
		}))
	return {
		source,
		publishedCommit: source.published_commit,
		supplierSemanticsEnabled,
	}
}

export async function readStoredPublishedCredentialNeeds(input: {
	env: Env
	sourceId: string
	publishedCommit: string
	supplierSemanticsEnabled: boolean
	loadManifest: () => Promise<AuthoredPackageJson | null>
}) {
	const stored = readStoredCredentialNeeds(
		await readPublishedCredentialNeeds(input),
		{ supplierSemanticsEnabled: input.supplierSemanticsEnabled },
	)
	if (!stored) throw new PublishedCredentialNeedsMissingError()
	const manifest = await input.loadManifest()
	if (!manifest) return { needs: stored, hasManifest: false }
	const byKey = new Map(stored.map((need) => [need.key, need]))
	for (const need of implicitWebhookCredentialNeeds(manifest)) {
		if (!byKey.has(need.key) || byKey.get(need.key)?.from)
			byKey.set(need.key, need)
	}
	return {
		needs: [...byKey.values()].sort((left, right) =>
			left.key.localeCompare(right.key),
		),
		hasManifest: true,
	}
}

export function loadPublishedCredentialNeeds(input: PublishedNeedsInput) {
	return loadStoredNeedsForSource(input)
}

async function loadStoredNeedsForSource(
	input: PublishedNeedsInput,
	readOnly?: boolean,
): Promise<Array<CredentialNeed>> {
	const context = await publishedNeedsContext(input)
	if (!context) return []
	const { source, publishedCommit, supplierSemanticsEnabled } = context
	const { needs } = await readStoredPublishedCredentialNeeds({
		env: input.env,
		sourceId: source.id,
		publishedCommit,
		supplierSemanticsEnabled,
		loadManifest: () =>
			loadPublishedEntityManifest({ ...input, source, readOnly })
				.then(({ manifest }) => manifest)
				.catch((error: unknown) => {
					reportHandledError(
						'published-credential-needs-webhook-manifest',
						error,
					)
					return null
				}),
	})
	return needs
}

async function computeNeedsFromPublishedSource(
	input: PublishedNeedsInput & {
		visiting?: ReadonlySet<string>
		storedDependenciesOnly?: boolean
		persistRecoveredSnapshots?: false
	},
): Promise<Array<CredentialNeed>> {
	const context = await publishedNeedsContext(input)
	if (!context) return []
	const { source, supplierSemanticsEnabled } = context
	const { manifest, recoveredFiles } = await loadPublishedEntityManifest({
		env: input.env,
		userId: input.userId,
		sourceId: source.id,
		source,
		readOnly: input.persistRecoveredSnapshots === false,
	}).catch((error: unknown) => {
		if (
			input.persistRecoveredSnapshots === false &&
			error instanceof PublishedSourceUnavailableError
		)
			throw new UnrecoverableDependencyClosureError(
				'Published credential needs dependency source is unavailable.',
			)
		throw error
	})
	if (!manifest && input.persistRecoveredSnapshots === false)
		throw new UnrecoverableDependencyClosureError(
			'Published credential needs manifest is unavailable.',
		)
	if (!manifest)
		throw new Error('Published credential needs manifest is unavailable.')
	const snapshot = await readPublishedSourceSnapshot({
		env: input.env,
		sourceId: source.id,
		publishedCommit: source.published_commit,
	})
	const files =
		snapshot?.files ??
		(input.persistRecoveredSnapshots === false
			? (recoveredFiles ??
				(
					await loadPublishedEntitySource({
						env: input.env,
						userId: input.userId,
						sourceId: source.id,
						source,
						readOnly: true,
					}).catch((error: unknown) => {
						if (error instanceof PublishedSourceUnavailableError)
							throw new UnrecoverableDependencyClosureError(
								'Published credential needs dependency source is unavailable.',
							)
						throw error
					})
				).files)
			: undefined)
	if (!files) {
		if (input.persistRecoveredSnapshots === false)
			throw new Error(
				'Published credential needs source snapshot is unavailable.',
			)
		return ownManifestCredentialNeeds(manifest, {
			supplierSemanticsEnabled,
		})
	}
	const { needs, conflicts } = await computeCredentialNeedsClosure({
		env: input.env,
		userId: input.userId,
		manifest,
		files: packageSourceFiles({ source, files }).files,
		visiting: new Set([...(input.visiting ?? []), source.id]),
		supplierSemanticsEnabled,
		request: input.request,
		storedDependenciesOnly: input.storedDependenciesOnly,
		persistRecoveredSnapshots: input.persistRecoveredSnapshots,
	})
	if (input.persistRecoveredSnapshots === false && conflicts.length > 0)
		throw new ConflictingDependencyCredentialNeedsError(
			'Published dependency credential declarations conflict.',
		)
	return needs
}

export class UnrecoverableDependencyClosureError extends Error {}
export class ConflictingDependencyCredentialNeedsError extends Error {}

export function computePublishedSourceCredentialNeedsForPublish(
	input: PublishedNeedsInput,
) {
	return computeNeedsFromPublishedSource(input)
}

export function recomputeCredentialNeedsForEnforcementRetry(
	input: PublishedNeedsInput,
) {
	return computeNeedsFromPublishedSource({
		...input,
		storedDependenciesOnly: true,
	})
}

/**
 * Load the current closures for the static imports the bundle snapshots.
 * Normal publish leaves unresolved imports to the bundle check; staged
 * transfer can require every dependency to resolve here.
 *
 * Resolve import names before batching entity-source reads in one query.
 */
async function loadDependencyCredentialNeeds(input: {
	env: Env
	userId: string
	manifest: AuthoredPackageJson
	files: Record<string, string>
	visiting: ReadonlySet<string>
	supplierSemanticsEnabled: boolean
	request?: object | null
	importNodesCache?: ModuleImportNodesCache
	storedDependenciesOnly?: boolean
	persistRecoveredSnapshots?: false
	requireResolvedDependencies?: true
	verifiedDependencies?: Array<DependencyCredentialNeeds>
}): Promise<Array<DependencyCredentialNeeds>> {
	if (input.verifiedDependencies) return input.verifiedDependencies
	const names = [
		...new Set(
			(
				await collectStaticKodyPackageImportsFromFiles(input.files, {
					importNodesCache: input.importNodesCache,
				})
			)
				.map((imported) => imported.packageName)
				.filter((name) => name !== input.manifest.name),
		),
	].sort()
	const resolutions = await Promise.all(
		names.map(async (packageName) => {
			const resolution = await resolveSavedPackageImport({
				db: input.env.APP_DB,
				userId: input.userId,
				specifier: { packageName, exportName: '.' },
			})
			if (!resolution && input.requireResolvedDependencies)
				throw new UnresolvedStagedCredentialDependencyError(packageName)
			return resolution
				? {
						packageName,
						sourceId: resolution.row.sourceId,
						userId: resolution.row.userId,
					}
				: null
		}),
	)
	const found = resolutions.filter(
		(entry): entry is NonNullable<typeof entry> => entry !== null,
	)
	if (found.length === 0) return []
	const sourceIds = [...new Set(found.map(({ sourceId }) => sourceId))]
	const [singleId] = sourceIds
	const sourceRows =
		sourceIds.length === 1 && singleId
			? await getEntitySourceById(input.env.APP_DB, singleId).then((row) =>
					row ? [row] : [],
				)
			: await listEntitySourcesByIds(input.env.APP_DB, sourceIds)
	const sourcesById = new Map(sourceRows.map((row) => [row.id, row]))
	const dependencies = await Promise.all(
		found.map(async (entry) => {
			const { packageName, sourceId } = entry
			if (input.visiting.has(sourceId)) return { packageName, needs: [] }
			const source = sourcesById.get(sourceId)
			const published = {
				env: input.env,
				userId: entry.userId,
				sourceId,
				source: source ?? null,
				supplierSemanticsEnabled: input.supplierSemanticsEnabled,
				request: input.request,
			}
			const needs = await loadStoredNeedsForSource(
				published,
				input.persistRecoveredSnapshots === false,
			).catch((error: unknown) => {
				if (
					input.storedDependenciesOnly ||
					!(error instanceof PublishedCredentialNeedsMissingError)
				)
					throw error
				return computeNeedsFromPublishedSource({
					...published,
					visiting: input.visiting,
					persistRecoveredSnapshots: input.persistRecoveredSnapshots,
				})
			})
			return { packageName, needs }
		}),
	)
	return dependencies.sort((a, b) => a.packageName.localeCompare(b.packageName))
}

export class StagedCredentialVerificationError extends Error {}

export class StagedCredentialEvidenceReadError extends Error {}

export class UnresolvedStagedCredentialDependencyError extends StagedCredentialVerificationError {
	constructor(packageName: string) {
		super(
			`Dependency "${packageName}" is unavailable in the target organization. Make it available there before restaging the transfer.`,
		)
	}
}

type ComputeCredentialNeedsInput = {
	env: Env
	userId: string
	manifest: AuthoredPackageJson
	files: Record<string, string>
	visiting?: ReadonlySet<string>
	supplierSemanticsEnabled?: boolean
	request?: object | null
	importNodesCache?: ModuleImportNodesCache
	persistRecoveredSnapshots?: false
	requireResolvedDependencies?: true
	verifiedDependencies?: Array<DependencyCredentialNeeds>
}

type StagedCredentialDependencyPin = {
	sourceId: string
	publishedCommit: string
	transitive?: true
}

type RebuildCredentialExport = (input: {
	files: Record<string, string>
	packageId: string
	entryPoint: string
	exportName: string
}) => Promise<ReadonlyArray<StagedCredentialImport> | null>

export async function preparePinnedStagedCredentialNeeds(input: {
	env: Env
	source: EntitySourceRow
	files: Record<string, string>
	stagedDependencyPins: ReadonlyMap<string, StagedCredentialDependencyPin>
	credentialImportGraphs?: ReadonlyArray<ReadonlyArray<StagedCredentialImport>>
	rebuildExport?: RebuildCredentialExport
	signal?: AbortSignal
}) {
	const supplierSemanticsEnabled = await isPackageCredentialSuppliersEnabled({
		db: input.env.APP_DB,
		orgId: input.source.user_id,
	})
	const verifiedDependencies = await verifyStagedCredentialImports({
		env: input.env,
		userId: input.source.user_id,
		graphs: input.credentialImportGraphs ?? [],
		supplierSemanticsEnabled,
		sourceFallback: {
			...packageSourceFiles(input),
			stagedDependencyPins: input.stagedDependencyPins,
		},
		rebuildExport: input.rebuildExport,
		signal: input.signal,
	})
	const needs = await computePublishCredentialNeeds({
		...input,
		supplierSemanticsEnabled,
		verifiedDependencies,
		stagedTransfer: true,
	})
	return { needs, digest: await sha256Hex(canonicalJsonStringify(needs)) }
}

export async function canVerifyComposedCredentialImport(input: {
	env: Env
	userId: string
	edge: StagedCredentialImport
}) {
	try {
		await verifyStagedCredentialImports({
			env: input.env,
			userId: input.userId,
			graphs: [[input.edge]],
		})
		return true
	} catch (error) {
		if (error instanceof StagedCredentialVerificationError) return false
		throw new StagedCredentialEvidenceReadError(
			'Could not read staged credential evidence.',
			{ cause: error },
		)
	}
}

async function verifyStagedCredentialImports(input: {
	env: Env
	userId: string
	graphs: ReadonlyArray<ReadonlyArray<StagedCredentialImport>>
	supplierSemanticsEnabled?: boolean
	rebuildExport?: RebuildCredentialExport
	signal?: AbortSignal
	sourceFallback?: ReturnType<typeof packageSourceFiles> & {
		stagedDependencyPins: ReadonlyMap<string, StagedCredentialDependencyPin>
	}
}) {
	const badSnapshot = (name: string) =>
		new StagedCredentialVerificationError(
			`Credential needs for "${name}" could not be verified at its built dependency revisions. Republish "${name}" and run a fresh transfer dry run.`,
		)
	const sources = new Map<
		string,
		Promise<{
			files: Record<string, string>
			manifest: AuthoredPackageJson
			packageId: string
			invalidateArtifactsBefore?: string
		}>
	>()
	function load(pin: StagedCredentialPin, label: string) {
		const key = JSON.stringify([pin.sourceId, pin.publishedCommit])
		let pending = sources.get(key)
		if (!pending) {
			pending = (async () => {
				const source = await getEntitySourceById(input.env.APP_DB, pin.sourceId)
				if (!source || !pin.publishedCommit) throw badSnapshot(label)
				const snapshot = await loadPublishedEntitySource({
					env: input.env,
					userId: source.user_id,
					sourceId: source.id,
					source: { ...source, published_commit: pin.publishedCommit },
					readOnly: true,
				}).catch((error: unknown) => {
					if (
						error instanceof PublishedSourceUnavailableError ||
						error instanceof SyntaxError
					)
						throw badSnapshot(label)
					throw error
				})
				const { files, manifestContent } = packageSourceFiles({
					source,
					files: snapshot.files,
				})
				if (!manifestContent) throw badSnapshot(label)
				try {
					return {
						files,
						packageId: source.entity_id,
						invalidateArtifactsBefore: snapshot.invalidateArtifactsBefore,
						manifest: parseAuthoredPackageJson({
							content: manifestContent,
							mode: 'published',
						}),
					}
				} catch {
					throw badSnapshot(label)
				}
			})()
			sources.set(key, pending)
		}
		return pending
	}
	async function childSpecifiers(
		pin: StagedCredentialPin,
		specifier: string,
		label: string,
	) {
		const { files, manifest } = await load(pin, label)
		const { exportName } = parseKodyPackageSpecifier(specifier)
		let entryPoint: string
		try {
			entryPoint = resolvePackageExportSourcePath({
				files,
				manifest,
				exportName,
			})
		} catch {
			throw badSnapshot(label)
		}
		if (!Object.hasOwn(files, entryPoint)) throw badSnapshot(label)
		const reachable = await collectReachableSourceFilePaths({
			files,
			entryPoint,
			rootPackage: { manifest, prefix: '' },
			includeRequire: true,
		})
		const imports = await collectStaticKodyPackageImportsFromFiles(
			Object.fromEntries(
				Object.entries(files).filter(([path]) => reachable.has(path)),
			),
		)
		return [
			...new Set(
				imports
					.filter((entry) => entry.packageName !== manifest.name)
					.map((entry) => entry.specifier),
			),
		].sort()
	}
	async function merge(
		pin: StagedCredentialPin,
		dependencies: Array<DependencyCredentialNeeds>,
		label: string,
		supplierSemanticsEnabled: boolean,
	) {
		const { manifest } = await load(pin, label)
		const { needs, conflicts } = mergeCredentialNeeds({
			own: ownManifestCredentialNeeds(manifest, input),
			dependencies,
			supplierSemanticsEnabled,
		})
		if (conflicts.length > 0) throw badSnapshot(label)
		return needs
	}
	const verified: Array<DependencyCredentialNeeds> = []
	const covered = new Set<string>()
	const coveredPackages = new Set<string>()
	const coveredSources = new Set<string>()
	const graphs = new Map(
		input.graphs.map((graph) => [canonicalJsonStringify(graph), graph]),
	)
	function graphEdges(graph: ReadonlyArray<StagedCredentialImport>) {
		const edges = new Map<string | null, Map<string, StagedCredentialImport>>()
		for (const edge of graph) {
			const children = edges.get(edge.importer) ?? new Map()
			children.set(edge.specifier, edge)
			edges.set(edge.importer, children)
		}
		return { edges, memo: new Map<string, DependencyCredentialNeeds>() }
	}
	type Edges = ReturnType<typeof graphEdges>
	const fallback = input.sourceFallback
	const livePinsBySource = new Map(
		[...(fallback?.stagedDependencyPins.values() ?? [])].map((pin) => [
			pin.sourceId,
			pin,
		]),
	)
	const rootPins = new Map<string, Map<string, StagedCredentialPin>>()
	const builtRevisionsBySource = new Map<string, Set<string>>()
	const builtRevisionsByImport = new Map<string, Set<string>>()
	function importKey(edge: StagedCredentialImport) {
		return JSON.stringify([edge.pin.sourceId, edge.specifier])
	}
	function recordRevision(
		revisions: Map<string, Set<string>>,
		key: string,
		commit: string,
	) {
		const commits = revisions.get(key) ?? new Set()
		commits.add(commit)
		revisions.set(key, commits)
	}
	for (const graph of graphs.values()) {
		for (const edge of graph) {
			recordRevision(
				builtRevisionsBySource,
				edge.pin.sourceId,
				edge.pin.publishedCommit,
			)
			recordRevision(
				builtRevisionsByImport,
				importKey(edge),
				edge.pin.publishedCommit,
			)
			if (edge.importer !== null) continue
			const { packageName } = parseKodyPackageSpecifier(edge.specifier)
			const pins = rootPins.get(packageName) ?? new Map()
			pins.set(
				JSON.stringify([edge.pin.sourceId, edge.pin.publishedCommit]),
				edge.pin,
			)
			rootPins.set(packageName, pins)
		}
	}
	const fallbackPins = new Map<string, Promise<StagedCredentialImport>>()
	function resolveFallback(specifier: string) {
		let pending = fallbackPins.get(specifier)
		if (!pending) {
			pending = (async () => {
				const { packageName } = parseKodyPackageSpecifier(specifier)
				const namedPin = fallback?.stagedDependencyPins.get(packageName)
				const resolved = namedPin
					? null
					: await resolveSavedPackageImport({
							db: input.env.APP_DB,
							userId: input.userId,
							specifier,
						})
				const sourceId = namedPin?.sourceId ?? resolved?.row.sourceId
				if (!sourceId)
					throw new UnresolvedStagedCredentialDependencyError(packageName)
				const candidates = rootPins.get(packageName)
				const live = namedPin ?? livePinsBySource.get(sourceId)
				const rootPin =
					candidates?.size === 1 ? candidates.values().next().value : undefined
				if (candidates && (!rootPin || rootPin.sourceId !== sourceId))
					throw badSnapshot(packageName)
				const observed = rootPin ?? live
				const source = observed
					? null
					: await getEntitySourceById(input.env.APP_DB, sourceId)
				const publishedCommit =
					observed?.publishedCommit ??
					source?.serving_commit ??
					source?.published_commit
				if (!publishedCommit) throw badSnapshot(packageName)
				return {
					importer: null,
					specifier,
					pin: {
						sourceId,
						publishedCommit,
						packageName: resolved?.row.name ?? packageName,
					},
				}
			})()
			fallbackPins.set(specifier, pending)
		}
		return pending
	}
	const embeddedGraphs = new WeakMap<StagedCredentialImport, Edges>()
	const rebuiltGraphs = new WeakSet<Edges>()
	async function walk(
		edge: StagedCredentialImport,
		historical: boolean,
		stack: ReadonlySet<string>,
		edges: Edges,
		rebuiltRoot = false,
	): Promise<{ dependency: DependencyCredentialNeeds; complete: boolean }> {
		input.signal?.throwIfAborted()
		const { packageName, exportName } = parseKodyPackageSpecifier(
			edge.specifier,
		)
		const snapshot = await load(edge.pin, packageName)
		if (rebuiltGraphs.has(edges) && !historical) {
			const built =
				builtRevisionsByImport.get(importKey(edge)) ??
				builtRevisionsBySource.get(edge.pin.sourceId)
			const live = livePinsBySource.get(edge.pin.sourceId)
			if (
				built
					? built.size !== 1 || !built.has(edge.pin.publishedCommit)
					: live && live.publishedCommit !== edge.pin.publishedCommit
			)
				throw badSnapshot(packageName)
		}
		if (
			!historical &&
			packageName !== (edge.pin.packageName ?? snapshot.manifest.name)
		) {
			const resolved = await resolveSavedPackageImport({
				db: input.env.APP_DB,
				userId: input.userId,
				specifier: edge.specifier,
			})
			if (resolved?.row.sourceId !== edge.pin.sourceId)
				throw badSnapshot(packageName)
		}
		const revisionExport = JSON.stringify([
			edge.pin.sourceId,
			edge.pin.publishedCommit,
			normalizePackageExportKey(exportName),
			edge.specifier,
			edge.embeddedImports !== undefined,
			edge.embeddedPins?.length ?? null,
		])
		let nestedEdges = edges
		if (edge.embeddedImports !== undefined) {
			nestedEdges = embeddedGraphs.get(edge) ?? graphEdges(edge.embeddedImports)
			embeddedGraphs.set(edge, nestedEdges)
			if (rebuiltRoot) rebuiltGraphs.add(nestedEdges)
		}
		const contextStack = nestedEdges === edges ? stack : new Set<string>()
		if (contextStack.has(revisionExport))
			return { dependency: { packageName, needs: [] }, complete: false }
		const memoized = nestedEdges.memo.get(revisionExport)
		if (memoized) return { dependency: memoized, complete: true }
		const childEdges = nestedEdges.edges.get(
			edge.embeddedImports === undefined ? edge.specifier : null,
		)
		const dependencies: Array<DependencyCredentialNeeds> = []
		const children = await childSpecifiers(
			edge.pin,
			edge.specifier,
			packageName,
		)
		if (
			edge.embeddedPins !== undefined &&
			(children.length > 0 || edge.embeddedPins.length > 0)
		)
			throw badSnapshot(packageName)
		if (children.length !== (childEdges?.size ?? 0))
			throw badSnapshot(packageName)
		let complete = true
		const nextStack = new Set([...contextStack, revisionExport])
		for (const child of children) {
			const observed = childEdges?.get(child)
			if (!observed) throw badSnapshot(packageName)
			const result = await walk(
				observed,
				historical || (edge.embeddedImports !== undefined && !rebuiltRoot),
				nextStack,
				nestedEdges,
			)
			dependencies.push(result.dependency)
			complete &&= result.complete
		}
		const dependency = {
			packageName,
			needs:
				input.supplierSemanticsEnabled === undefined
					? []
					: await merge(
							edge.pin,
							dependencies,
							packageName,
							input.supplierSemanticsEnabled,
						),
		}
		if (complete) nestedEdges.memo.set(revisionExport, dependency)
		return { dependency, complete }
	}
	async function verifyUncovered(edge: StagedCredentialImport) {
		const { packageName, exportName } = parseKodyPackageSpecifier(
			edge.specifier,
		)
		const { files, manifest, packageId, invalidateArtifactsBefore } =
			await load(edge.pin, packageName)
		const edges = graphEdges([])
		const artifactName = normalizePackageExportKey(exportName)
		let entryPoint: string
		try {
			entryPoint = resolvePackageExportPath({ manifest, exportName })
		} catch {
			throw badSnapshot(packageName)
		}
		const identity = {
			kind: 'importable-module' as const,
			sourceId: edge.pin.sourceId,
			publishedCommit: edge.pin.publishedCommit,
			artifactName,
			entryPoint,
		}
		const artifact = await readPublishedBundleArtifact({
			env: input.env,
			kvKey: buildPublishedBundleArtifactKvKey(identity),
		})
		if (
			artifact &&
			(!invalidateArtifactsBefore ||
				artifact.createdAt >= invalidateArtifactsBefore) &&
			matchesPublishedBundleArtifactIdentity({ artifact, ...identity })
		) {
			try {
				return (
					await walk(
						{ ...edge, ...composedCredentialImportEvidence(artifact) },
						false,
						new Set(),
						edges,
					)
				).dependency
			} catch (error) {
				if (!(error instanceof StagedCredentialVerificationError)) throw error
			}
		}
		if (
			(await childSpecifiers(edge.pin, edge.specifier, packageName)).length ===
			0
		)
			return (await walk(edge, false, new Set(), edges)).dependency
		input.signal?.throwIfAborted()
		const rebuilt = await input.rebuildExport?.({
			files,
			packageId,
			entryPoint,
			exportName: artifactName,
		})
		if (!rebuilt) throw badSnapshot(packageName)
		return (
			await walk(
				{ ...edge, embeddedImports: [...rebuilt] },
				false,
				new Set(),
				edges,
				true,
			)
		).dependency
	}
	for (const key of [...graphs.keys()].sort()) {
		const edges = graphEdges(graphs.get(key)!)
		for (const edge of edges.edges.get(null)?.values() ?? []) {
			const { dependency } = await walk(edge, false, new Set(), edges)
			verified.push(dependency)
			covered.add(edge.specifier)
			coveredPackages.add(dependency.packageName)
			coveredSources.add(edge.pin.sourceId)
		}
	}
	if (fallback?.manifestContent) {
		const manifest = parseAuthoredPackageJson({
			content: fallback.manifestContent,
			mode: 'published',
		})
		for (const {
			packageName,
			specifier,
		} of await collectStaticKodyPackageImportsFromFiles(fallback.files)) {
			if (packageName === manifest.name || covered.has(specifier)) continue
			const edge = await resolveFallback(specifier)
			const dependency = await verifyUncovered(edge)
			verified.push(dependency)
			covered.add(specifier)
			coveredPackages.add(packageName)
			coveredSources.add(edge.pin.sourceId)
		}
		for (const [packageName, pin] of fallback.stagedDependencyPins) {
			if (
				pin.transitive ||
				coveredPackages.has(packageName) ||
				coveredSources.has(pin.sourceId) ||
				packageName === manifest.name
			)
				continue
			verified.push(
				await verifyUncovered(await resolveFallback(`kody:${packageName}`)),
			)
		}
	}
	return verified.sort((a, b) => a.packageName.localeCompare(b.packageName))
}

/** `files` are relative to the package's source root. */
export function computeCredentialNeedsForPublishOrBackfill(
	input: ComputeCredentialNeedsInput,
) {
	return computeCredentialNeedsClosure(input)
}

export function computeAppEntryCredentialNeeds(
	input: ComputeCredentialNeedsInput,
) {
	return computeCredentialNeedsClosure({
		...input,
		storedDependenciesOnly: true,
	})
}

async function computeCredentialNeedsClosure(
	input: ComputeCredentialNeedsInput & {
		storedDependenciesOnly?: boolean
	},
) {
	const supplierSemanticsEnabled =
		input.supplierSemanticsEnabled ??
		(await isPackageCredentialSuppliersEnabled({
			db: input.env.APP_DB,
			orgId: input.userId,
			request: input.request,
		}))
	const own = ownManifestCredentialNeeds(input.manifest, {
		supplierSemanticsEnabled,
	})
	const dependencies = await loadDependencyCredentialNeeds({
		...input,
		visiting: input.visiting ?? new Set(),
		supplierSemanticsEnabled,
		request: input.request,
	})
	const merged = mergeCredentialNeeds({
		own,
		dependencies,
		supplierSemanticsEnabled,
	})

	if (!supplierSemanticsEnabled) return merged
	const publisherKeys = new Set(
		merged.needs
			.filter((need) => need.supplier === 'publisher')
			.map((need) => need.key),
	)
	const visitorNeedConflicts = Object.entries(
		input.manifest.kody.app?.visitorNeeds ?? {},
	).flatMap(([visitorNeedKey, visitorNeed]) =>
		visitorNeed.credential && publisherKeys.has(visitorNeed.credential)
			? [
					`kody.app.visitorNeeds.${visitorNeedKey} cannot reference publisher-supplied credential need "${visitorNeed.credential}".`,
				]
			: [],
	)
	return {
		...merged,
		conflicts: [...merged.conflicts, ...visitorNeedConflicts],
	}
}

async function computePublishCredentialNeeds(input: {
	env: Env
	source: EntitySourceRow
	files: Record<string, string>
	stagedTransfer?: true
	verifiedDependencies?: Array<DependencyCredentialNeeds>
	supplierSemanticsEnabled?: boolean
}) {
	const { files, manifestContent } = packageSourceFiles(input)
	if (typeof manifestContent !== 'string')
		throw new StagedCredentialVerificationError(
			'The package manifest is missing.',
		)
	const { needs, conflicts } = await computeCredentialNeedsForPublishOrBackfill(
		{
			env: input.env,
			userId: input.source.user_id,
			manifest: parseAuthoredPackageJson({
				content: manifestContent,
				mode: 'published',
			}),
			files,
			visiting: new Set([input.source.id]),
			requireResolvedDependencies: input.stagedTransfer,
			verifiedDependencies: input.verifiedDependencies,
			supplierSemanticsEnabled: input.supplierSemanticsEnabled,
		},
	)
	if (input.stagedTransfer && conflicts.length > 0)
		throw new StagedCredentialVerificationError(
			'Staged credential needs conflict with a dependency.',
		)
	return needs
}

/**
 * Stores the closure for a publish. Staged transfers reuse an existing
 * closure or check dependency resolution and conflicts before writing it.
 */
export async function storePublishedCredentialNeeds(input: {
	env: Env
	source: EntitySourceRow
	publishedCommit: string
	files: Record<string, string>
	stagedTransfer?: true
	verifiedStagedNeeds?: Array<CredentialNeed>
}) {
	if (input.source.entity_kind !== 'package') return
	try {
		const artifact = {
			env: input.env,
			sourceId: input.source.id,
			publishedCommit: input.publishedCommit,
		}
		if (input.stagedTransfer) {
			const stored = await readPublishedCredentialNeeds(artifact).catch(
				(error: unknown) => {
					if (error instanceof SyntaxError) return null
					throw error
				},
			)
			if (readStoredCredentialNeeds(stored)) {
				if (
					input.verifiedStagedNeeds &&
					canonicalJsonStringify(stored) !==
						canonicalJsonStringify(input.verifiedStagedNeeds)
				)
					throw new Error(
						'Staged credential needs no longer match the verified closure.',
					)
				return
			}
		}
		const needs =
			input.verifiedStagedNeeds ?? (await computePublishCredentialNeeds(input))
		await writePublishedCredentialNeeds({ ...artifact, needs })
	} catch (error) {
		if (input.stagedTransfer) throw error
		throw new Error(
			'Could not store published credential needs. Retry the publish.',
			{
				cause: error,
			},
		)
	}
}
