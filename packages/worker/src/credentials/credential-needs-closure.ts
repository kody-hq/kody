/**
 * Computing, storing, and loading a package's credential needs closure
 * (ADR 0068). Publish computes it from the package's own needs and the
 * closures of the packages it statically imports, then stores it keyed by
 * source and published commit.
 */
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import { resolveSavedPackageImport } from '#worker/package-runtime/package-import-resolution.ts'
import {
	readPublishedCredentialNeeds,
	readPublishedSourceSnapshot,
	writePublishedCredentialNeeds,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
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
 * Each statically imported package's current closure, which is what the
 * dependent's bundle snapshots. A package that is not in this org is left to
 * the bundle check, which reports it; any other failure throws, so a partial
 * closure is never stored.
 *
 * Resolves every import name first, then loads all entity-source rows in one
 * `IN (…)` (KODY-AK). Awaiting `resolveSavedPackageImport` before each
 * `getEntitySourceById` used to defeat the microtask batcher and leave an N+1
 * on KodyFetchGateway credential-need checks.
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
}): Promise<Array<DependencyCredentialNeeds>> {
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
			return resolution ? { packageName, resolution } : null
		}),
	)
	const found = resolutions.filter(
		(entry): entry is NonNullable<typeof entry> => entry !== null,
	)
	if (found.length === 0) return []
	const sourceIds = found.map(({ resolution }) => resolution.row.sourceId)
	const [singleId] = sourceIds
	const sourceRows =
		sourceIds.length === 1 && singleId
			? await getEntitySourceById(input.env.APP_DB, singleId).then((row) =>
					row ? [row] : [],
				)
			: await listEntitySourcesByIds(input.env.APP_DB, sourceIds)
	const sourcesById = new Map(sourceRows.map((row) => [row.id, row]))
	const dependencies = await Promise.all(
		found.map(async ({ packageName, resolution }) => {
			const sourceId = resolution.row.sourceId
			if (input.visiting.has(sourceId)) return { packageName, needs: [] }
			const published = {
				env: input.env,
				userId: resolution.row.userId,
				sourceId,
				source: sourcesById.get(sourceId) ?? null,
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
	return dependencies
}

export class UnresolvedStagedCredentialDependencyError extends Error {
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

/**
 * Stores the closure for one package publish. Conflicts were refused by checks.
 */
export async function storePublishedCredentialNeeds(input: {
	env: Env
	source: EntitySourceRow
	publishedCommit: string
	files: Record<string, string>
	stagedTransfer?: true
}) {
	if (input.source.entity_kind !== 'package') return
	try {
		const artifact = {
			env: input.env,
			sourceId: input.source.id,
			publishedCommit: input.publishedCommit,
		}
		if (
			input.stagedTransfer &&
			readStoredCredentialNeeds(
				await readPublishedCredentialNeeds(artifact).catch((error: unknown) => {
					if (error instanceof SyntaxError) return null
					throw error
				}),
			)
		)
			return
		const { files, manifestContent } = packageSourceFiles(input)
		if (typeof manifestContent !== 'string')
			throw new Error('The package manifest is missing.')
		const { needs, conflicts } =
			await computeCredentialNeedsForPublishOrBackfill({
				env: input.env,
				userId: input.source.user_id,
				manifest: parseAuthoredPackageJson({
					content: manifestContent,
					mode: 'published',
				}),
				files,
				visiting: new Set([input.source.id]),
				requireResolvedDependencies: input.stagedTransfer,
			})
		if (input.stagedTransfer && conflicts.length > 0)
			throw new Error('Staged credential needs conflict with a dependency.')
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
