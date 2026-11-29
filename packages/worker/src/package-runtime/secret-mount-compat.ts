import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	type CredentialReferenceVia,
	scanModuleCredentialReferences,
} from '#worker/package-codemods/codemods/0010-detect-legacy-credential-patterns.ts'
import { readPublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { listStaticDependentBundleArtifactRows } from '#worker/repo/published-bundle-artifacts-repo.ts'
import { normalizeRepoWorkspacePath } from '#worker/repo/manifest.ts'
import {
	defaultStaticDependentArtifactsPerPackageLimit,
	defaultStaticDependentPackageLimit,
	getStaticPackageDependentsSummary,
	type StaticPackageDependentsSummary,
} from '#worker/package-runtime/static-package-dependents.ts'

const mountReadVias = new Set<CredentialReferenceVia>([
	'packageSecrets',
	'packageSecretGet',
	'packageSecretHas',
])

export type SecretMountDependentRead = {
	packageId: string
	name: string
	stale: boolean
	aliases: Array<string>
	/** True when the bundled snapshot could not be read or the alias is computed. */
	computed: boolean
}

type MountRead = { aliases: Array<string>; computed: boolean }

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value != null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Alias list when `kody.secretMounts` is present, or null when the key is
 * absent. An empty object is an empty list, not "no key".
 */
export function readSecretMountAliases(
	manifestSource: string | null | undefined,
): Array<string> | null {
	if (manifestSource == null) return null
	const parsedOption = Option.liftThrowable((source: string): unknown =>
		JSON.parse(source),
	)(manifestSource)
	if (Option.isNone(parsedOption)) return null
	const parsed = parsedOption.value
	if (!isPlainObject(parsed) || !isPlainObject(parsed.kody)) return null
	if (!Object.hasOwn(parsed.kody, 'secretMounts')) return null
	const mounts = parsed.kody.secretMounts
	if (!isPlainObject(mounts)) return []
	return Object.keys(mounts).sort()
}

export function scopePackageSourceFiles(
	files: Record<string, string>,
	sourceRoot = '',
) {
	const root = normalizeRepoWorkspacePath(sourceRoot).replace(/\/+$/, '')
	if (!root) return files
	const prefix = `${root}/`
	return Object.fromEntries(
		Object.entries(files)
			.filter(([path]) => path.startsWith(prefix))
			.map(([path, content]) => [path.slice(prefix.length), content]),
	)
}

/**
 * Repo snapshots key files from the repo root. Check results key them from
 * the source root. Prefer `sourceRoot/package.json` when that file is in the
 * map, and the unscoped `package.json` otherwise.
 */
export function readPackageManifestSource(
	files: Record<string, string> | null | undefined,
	sourceRoot = '',
) {
	if (!files) return null
	const root = normalizeRepoWorkspacePath(sourceRoot).replace(/\/+$/, '')
	if (root) {
		const scoped = manifestSourceFromFiles(scopePackageSourceFiles(files, root))
		// A source-root-relative tree can still contain a path under the same
		// prefix. Prefer the scoped manifest only when that file is present.
		if (scoped != null) return scoped
	}
	return manifestSourceFromFiles(files)
}

/** Gate/check note. Names the aliases; dependent names are added at publish. */
export function secretMountsKeptCompatNote(aliases: ReadonlyArray<string>) {
	const list = aliases.length > 0 ? aliases.join(', ') : '(none)'
	return `kody.secretMounts kept only for stale static dependents: ${list}. Removing a mount or deleting its secret breaks those dependents.`
}

/**
 * Literal `packageSecrets.get` / `packageSecretGet` / `has` aliases in a
 * bundled source snapshot. Computed aliases set `computed` so callers warn
 * without inventing a name.
 */
export const bundledPackageSecretMountReads = Effect.fn(
	'secret-mount-compat.bundledPackageSecretMountReads',
)(function* (
	files: Record<string, string>,
): Effect.fn.Return<MountRead, unknown> {
	const aliases = new Set<string>()
	let computed = false
	yield* legacy('scanModuleCredentialReferences', () =>
		scanModuleCredentialReferences(files, () => ({
			add: () => undefined,
			named: (name, _kind, via) => {
				if (mountReadVias.has(via)) aliases.add(name)
			},
			computed: (_kind, via) => {
				if (mountReadVias.has(via)) computed = true
			},
			unnamed: () => undefined,
		})),
	)
	return { aliases: [...aliases].sort(), computed }
})

function addReader(
	readers: Map<string, Set<string>>,
	alias: string,
	name: string,
) {
	const names = readers.get(alias) ?? new Set<string>()
	names.add(name)
	readers.set(alias, names)
}

function formatNames(names: ReadonlySet<string> | ReadonlyArray<string>) {
	return [...names].sort().join(', ')
}

export type SecretMountCompatReport = {
	notice: string | null
	actionByPackageId: Map<string, string>
}

/**
 * Names stale static dependents that still call `packageSecrets.get` for a
 * kept mount, and the ones a removed alias will break. Grants nothing.
 */
export function describeSecretMountCompat(input: {
	keptAliases: ReadonlyArray<string>
	/**
	 * Mounts on the previously published manifest, or declared on a bundled
	 * snapshot. Aliases absent from `keptAliases` are removals. Stale
	 * dependents whose snapshot could not be read are named for each removal.
	 */
	previousAliases?: ReadonlyArray<string>
	dependents: ReadonlyArray<SecretMountDependentRead>
	truncated?: boolean
}): SecretMountCompatReport {
	const kept = [...new Set(input.keptAliases)].sort()
	const keptSet = new Set(kept)
	const stale = input.dependents.filter((dependent) => dependent.stale)
	const readers = new Map<string, Set<string>>()
	const removed = new Set(
		(input.previousAliases ?? []).filter((alias) => !keptSet.has(alias)),
	)
	const unreadable = new Set<string>()
	const actionByPackageId = new Map<string, string>()
	for (const dependent of stale) {
		const readAliases = new Set<string>()
		const snapshotUnread = dependent.computed && dependent.aliases.length === 0
		// A computed packageSecrets.get can name any kept or removed mount,
		// including when the same snapshot also has a literal alias.
		if (dependent.computed) {
			if (snapshotUnread) unreadable.add(dependent.name)
			for (const alias of kept) {
				addReader(readers, alias, dependent.name)
				readAliases.add(alias)
			}
			for (const alias of removed) {
				addReader(readers, alias, dependent.name)
				readAliases.add(alias)
			}
		}
		for (const alias of dependent.aliases) {
			addReader(readers, alias, dependent.name)
			readAliases.add(alias)
		}
		const removedHere = [...readAliases].filter((alias) => !keptSet.has(alias))
		const keptHere = [...readAliases].filter((alias) => keptSet.has(alias))
		const parts: Array<string> = []
		if (removedHere.length > 0) {
			const guessed =
				dependent.computed &&
				removedHere.every((alias) => !dependent.aliases.includes(alias))
			parts.push(
				snapshotUnread
					? `This stale dependent's bundled snapshot could not be read. Removing secret mount ${removedHere.sort().join(', ')} may break ${dependent.name}. Deleting the secret may break it too.`
					: guessed
						? `This stale dependent calls packageSecrets.get with a computed alias. Removing secret mount ${removedHere.sort().join(', ')} may break ${dependent.name}. Deleting the secret may break it too.`
						: `Removing secret mount ${removedHere.sort().join(', ')} breaks ${dependent.name}. Deleting the secret breaks it too.`,
			)
		}
		if (keptHere.length > 0) {
			parts.push(
				snapshotUnread
					? `This stale dependent's bundled snapshot could not be read. It may still read kept secret mount ${keptHere.sort().join(', ')}. Removing that mount or deleting its secret may break ${dependent.name}.`
					: `This stale dependent still reads kept secret mount ${keptHere.sort().join(', ')}. Removing that mount or deleting its secret breaks ${dependent.name}.`,
			)
		}
		if (parts.length > 0)
			actionByPackageId.set(dependent.packageId, parts.join(' '))
	}
	const lines: Array<string> = []
	const removedAliases = [...removed].sort()
	if (removedAliases.length > 0) {
		const names = new Set<string>()
		for (const alias of removedAliases) {
			for (const name of readers.get(alias) ?? []) names.add(name)
		}
		if (names.size > 0) {
			const unreadNote =
				[...unreadable].filter((name) => names.has(name)).length > 0
					? ' Some of those bundled snapshots could not be read; they may still call packageSecrets.get for the removed mount.'
					: ''
			lines.push(
				`This publish removes secret mount ${removedAliases.join(', ')}. Stale static dependents still bundling ${removedAliases.length === 1 ? 'that mount' : 'those mounts'}: ${formatNames(names)}. Removing the mount or deleting the secret will break those dependents.${unreadNote}`,
			)
		}
	}
	const keptRead = kept.filter((alias) => (readers.get(alias)?.size ?? 0) > 0)
	if (keptRead.length > 0) {
		const names = new Set<string>()
		for (const alias of keptRead) {
			for (const name of readers.get(alias) ?? []) names.add(name)
		}
		lines.push(
			`kody.secretMounts kept only for stale static dependents: ${keptRead.join(', ')}. Still read by ${formatNames(names)}. Removing a mount or deleting its secret breaks those dependents.`,
		)
	} else if (kept.length > 0 && removedAliases.length === 0) {
		lines.push(
			`${secretMountsKeptCompatNote(kept)} No stale static dependent still reads them. Delete a mount only once static_dependents shows no stale bundle still calling packageSecrets.get for it.`,
		)
	}
	if (input.truncated && lines.length > 0) {
		lines.push(
			'The static_dependents list is truncated; more stale dependents may also break.',
		)
	}
	return {
		notice: lines.length > 0 ? lines.join(' ') : null,
		actionByPackageId,
	}
}

export function applySecretMountCompatToSummary(
	summary: StaticPackageDependentsSummary,
	report: SecretMountCompatReport,
): StaticPackageDependentsSummary {
	if (report.notice == null && report.actionByPackageId.size === 0) {
		return summary
	}
	return {
		...summary,
		recommended_next_action: report.notice
			? `${summary.recommended_next_action} ${report.notice}`
			: summary.recommended_next_action,
		items: summary.items.map((item) => {
			const extra = report.actionByPackageId.get(item.package_id)
			if (!extra) return item
			return {
				...item,
				recommended_action: `${item.recommended_action} ${extra}`,
			}
		}),
	}
}

export function appendSecretMountCompatNotice(
	message: string,
	notice: string | null | undefined,
) {
	if (!notice) return message
	return `${message}\n\n${notice}`
}

type SnapshotMountRead = MountRead & { declaredMounts: Array<string> }

function declaredMountsFromFiles(
	files: Record<string, string>,
	manifestPath?: string | null,
) {
	const source =
		(manifestPath ? files[manifestPath] : undefined) ?? files['package.json']
	return readSecretMountAliases(source) ?? []
}

const readsAtCommit = Effect.fnUntraced(function* (input: {
	env: Env
	sourceId: string
	commit: string
	cache: Map<string, SnapshotMountRead>
}) {
	const cached = input.cache.get(input.commit)
	if (cached) return cached
	const snapshot = yield* readPublishedSourceSnapshot({
		env: input.env,
		sourceId: input.sourceId,
		publishedCommit: input.commit,
	})
	const read: SnapshotMountRead = snapshot?.files
		? {
				...(yield* bundledPackageSecretMountReads(snapshot.files)),
				declaredMounts: declaredMountsFromFiles(
					snapshot.files,
					snapshot.manifestPath,
				),
			}
		: { aliases: [], computed: true, declaredMounts: [] }
	input.cache.set(input.commit, read)
	return read
})

const aliasesAtCommit = Effect.fnUntraced(function* (input: {
	env: Env
	sourceId: string
	commit: string | null | undefined
}) {
	if (!input.commit) return []
	const snapshot = yield* readPublishedSourceSnapshot({
		env: input.env,
		sourceId: input.sourceId,
		publishedCommit: input.commit,
	})
	if (!snapshot?.files) return []
	return declaredMountsFromFiles(snapshot.files, snapshot.manifestPath)
})

const dependentReads = Effect.fnUntraced(function* (input: {
	env: Env
	userId: string
	sourceId: string
	nextCommit: string
}): Effect.fn.Return<
	{
		dependents: Array<SecretMountDependentRead>
		/** Mounts declared on readable bundled snapshots. */
		declaredMounts: Array<string>
	},
	unknown
> {
	const rows = yield* legacy('listStaticDependentBundleArtifactRows', () =>
		listStaticDependentBundleArtifactRows(input.env.APP_DB, {
			userId: input.userId,
			sourceId: input.sourceId,
			currentDependencyCommit: input.nextCommit,
			packageLimit: defaultStaticDependentPackageLimit,
			artifactsPerPackageLimit: defaultStaticDependentArtifactsPerPackageLimit,
		}),
	)
	const cache = new Map<string, SnapshotMountRead>()
	const declaredMounts = new Set<string>()
	const byPackage = new Map<string, SecretMountDependentRead>()
	for (const row of rows) {
		const existing = byPackage.get(row.packageId) ?? {
			packageId: row.packageId,
			name: row.packageName,
			stale: false,
			aliases: [],
			computed: false,
		}
		byPackage.set(row.packageId, existing)
		if (!row.packageStale) continue
		existing.stale = true
		const commit = row.bundledDependencyCommit
		if (!commit) {
			existing.computed = true
			continue
		}
		const read = yield* readsAtCommit({
			env: input.env,
			sourceId: input.sourceId,
			commit,
			cache,
		})
		existing.aliases = [
			...new Set([...existing.aliases, ...read.aliases]),
		].sort()
		existing.computed = existing.computed || read.computed
		for (const alias of read.declaredMounts) declaredMounts.add(alias)
	}
	return {
		dependents: [...byPackage.values()],
		declaredMounts: [...declaredMounts].sort(),
	}
})

function previousMountAliases(input: {
	fromCommit: ReadonlyArray<string>
	fromFiles: string | null
}) {
	const fromFiles = readSecretMountAliases(input.fromFiles) ?? []
	return [...new Set([...input.fromCommit, ...fromFiles])].sort()
}

function manifestSourceFromFiles(
	files: Record<string, string> | null | undefined,
) {
	if (!files) return null
	return files['package.json'] ?? null
}

/**
 * Publish/approve warning from bundle-artifact rows plus the dependency
 * source snapshot those rows already pinned. Failures become "no notice"
 * so a dependents lookup cannot fail the publish itself.
 */
export const loadSecretMountCompatNotice = Effect.fn(
	'secret-mount-compat.loadSecretMountCompatNotice',
)(function* (input: {
	env: Env
	userId: string
	sourceId: string
	nextCommit: string
	nextFiles?: Record<string, string> | null
	/** Published manifest before this commit, when it is still the live pin. */
	previousCommit?: string | null
	previousFiles?: Record<string, string> | null
	sourceRoot?: string
}): Effect.fn.Return<string | null> {
	return yield* Effect.gen(function* () {
		let manifestSource = readPackageManifestSource(
			input.nextFiles,
			input.sourceRoot,
		)
		if (manifestSource == null) {
			const snapshot = yield* readPublishedSourceSnapshot({
				env: input.env,
				sourceId: input.sourceId,
				publishedCommit: input.nextCommit,
			})
			manifestSource =
				(snapshot?.manifestPath
					? snapshot.files[snapshot.manifestPath]
					: undefined) ??
				snapshot?.files['package.json'] ??
				null
		}
		if (manifestSource == null) return null
		const keptAliases = readSecretMountAliases(manifestSource) ?? []
		const summary = yield* getStaticPackageDependentsSummary({
			db: input.env.APP_DB,
			userId: input.userId,
			sourceId: input.sourceId,
			currentDependencyCommit: input.nextCommit,
		})
		const { dependents } = yield* dependentReads({
			env: input.env,
			userId: input.userId,
			sourceId: input.sourceId,
			nextCommit: input.nextCommit,
		})
		const previousCommit =
			input.previousCommit && input.previousCommit !== input.nextCommit
				? input.previousCommit
				: null
		const previousAliases = previousMountAliases({
			fromCommit: yield* aliasesAtCommit({
				env: input.env,
				sourceId: input.sourceId,
				commit: previousCommit,
			}),
			fromFiles: readPackageManifestSource(
				input.previousFiles,
				input.sourceRoot,
			),
		})
		if (
			keptAliases.length === 0 &&
			previousAliases.length === 0 &&
			dependents.every((row) => !row.stale)
		) {
			return null
		}
		return describeSecretMountCompat({
			keptAliases,
			previousAliases,
			dependents,
			truncated: summary.truncated,
		}).notice
	}).pipe(
		// Best-effort. A missing artifacts binding or a dependents query
		// failure omits the warning and does not fail the publish.
		Effect.catchCause(() => Effect.succeed(null)),
	)
})

export const annotateStaticDependentsWithSecretMounts = Effect.fn(
	'secret-mount-compat.annotateStaticDependentsWithSecretMounts',
)(function* (input: {
	env: Env
	userId: string
	sourceId: string
	nextCommit: string
	summary: StaticPackageDependentsSummary
	nextFiles?: Record<string, string> | null
	previousCommit?: string | null
}): Effect.fn.Return<StaticPackageDependentsSummary> {
	return yield* Effect.gen(function* () {
		let manifestSource = manifestSourceFromFiles(input.nextFiles)
		if (manifestSource == null) {
			const snapshot = yield* readPublishedSourceSnapshot({
				env: input.env,
				sourceId: input.sourceId,
				publishedCommit: input.nextCommit,
			})
			manifestSource =
				(snapshot?.manifestPath
					? snapshot.files[snapshot.manifestPath]
					: undefined) ??
				snapshot?.files['package.json'] ??
				null
		}
		if (manifestSource == null) return input.summary
		const keptAliases = readSecretMountAliases(manifestSource) ?? []
		const { dependents } = yield* dependentReads({
			env: input.env,
			userId: input.userId,
			sourceId: input.sourceId,
			nextCommit: input.nextCommit,
		})
		const previousCommit =
			input.previousCommit && input.previousCommit !== input.nextCommit
				? input.previousCommit
				: null
		const report = describeSecretMountCompat({
			keptAliases,
			previousAliases: previousMountAliases({
				fromCommit: yield* aliasesAtCommit({
					env: input.env,
					sourceId: input.sourceId,
					commit: previousCommit,
				}),
				fromFiles: null,
			}),
			dependents,
			truncated: input.summary.truncated,
		})
		return applySecretMountCompatToSummary(input.summary, report)
	}).pipe(Effect.catchCause(() => Effect.succeed(input.summary)))
})
