import { canonicalJsonStringify } from '@kody-internal/shared/canonical-json.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import {
	loadPublishedSourceSnapshot,
	publishedSourceSnapshotFilesMatch,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	servingCommitForSource,
	toPinnedSourceView,
} from '#worker/repo/serving-commit.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { scanPackageCredentials } from './credential-inventory-scan.ts'
import { packageSourceFiles } from './credential-needs-closure.ts'
import { ownCredentialNeeds, savedCredentialNeeds } from './credential-needs.ts'
import { scanParsedCredentialKeys } from './legacy-credential-stamp-scan.ts'
import { scanModuleCredentialReferences } from './module-credential-references.ts'
import {
	forEachScannableModule,
	shareModulePasses,
} from './module-placeholder-scan.ts'

export async function readLegacyPlaceholderBaseline(input: {
	env: Env
	source: EntitySourceRow
	servingCommit: string
}) {
	try {
		return await loadLegacyPlaceholderBaseline(input)
	} catch (error) {
		reportHandledError('legacy-placeholder-publish-baseline', error)
		return null
	}
}

/** Null when no original snapshot is stored. Throws when it could not be read. */
async function loadLegacyPlaceholderBaseline(input: {
	env: Env
	source: EntitySourceRow
	servingCommit: string
}) {
	const snapshot = await loadPublishedSourceSnapshot({
		env: input.env,
		userId: input.source.user_id,
		source: toPinnedSourceView(input.source, input.servingCommit),
	})
	return snapshot && !snapshot.recoveredFromArtifacts ? snapshot : null
}

export async function scanLegacyPlaceholderSites(
	files: Record<string, string>,
) {
	const sites = new Map<string, number>()
	const { unparsedModules } = await scanPackageCredentials({
		files,
		slots: undefined,
		executableSites: sites,
	})
	return { sites, complete: unparsedModules === 0 }
}

/**
 * Whether `files` restore the exact source that served before the current one.
 *
 * `no_match` includes a prior commit with no stored snapshot: nothing can show
 * the publish is a restore, now or on a retry, so it is an ordinary publish.
 * `unverifiable` is a restore whose current serving source cannot be compared.
 * `unavailable` is a failed read that a retry can clear.
 */
export async function findExactServingRollback(input: {
	env: Env
	source: EntitySourceRow
	nextCommit?: string
	files: Record<string, string>
}) {
	const { source } = input
	if (!source.serving_commit) return { kind: 'no_match' } as const
	try {
		const history = await input.env.APP_DB.prepare(
			`SELECT previous_serving_commit FROM entity_sources
		WHERE id = ? AND user_id = ? AND entity_id = ? AND repo_id = ?
			AND serving_commit = ? AND previous_serving_commit IS NOT NULL
			AND deleted_at IS NULL`,
		)
			.bind(
				source.id,
				source.user_id,
				source.entity_id,
				source.repo_id,
				source.serving_commit,
			)
			.first<{ previous_serving_commit: string }>()
		if (!history) return { kind: 'no_match' } as const
		const prior = await loadLegacyPlaceholderBaseline({
			...input,
			servingCommit: history.previous_serving_commit,
		})
		if (
			!prior ||
			prior.repoId !== source.repo_id ||
			prior.entityId !== source.entity_id ||
			prior.manifestPath !== source.manifest_path ||
			prior.sourceRoot !== source.source_root ||
			!publishedSourceSnapshotFilesMatch(prior, input.files)
		)
			return { kind: 'no_match' } as const
		const direction = await readLegacyMigrationEvidence({
			...input,
			nextCommit: input.nextCommit ?? '',
			baseline: await loadLegacyPlaceholderBaseline({
				...input,
				servingCommit: source.serving_commit,
			}),
		})
		if (direction.status !== 'compared' || !direction.complete)
			return { kind: 'unverifiable' } as const
		if (direction.needKeys.length > 0) return { kind: 'no_match' } as const
		return { kind: 'match', commit: history.previous_serving_commit } as const
	} catch (error) {
		reportHandledError('legacy-placeholder-publish-rollback', error)
		return { kind: 'unavailable', error } as const
	}
}

export async function scanLegacyMigrationSites(files: Record<string, string>) {
	const oauthHelperSites = new Map<string, number>()
	const credentialCalls = new Map<string, number>()
	let indirectCredentialCalls = 0
	const recordHelper = (path: string, name: string | null) => {
		const key = JSON.stringify([path, name])
		oauthHelperSites.set(key, (oauthHelperSites.get(key) ?? 0) + 1)
	}
	const [placeholders] = await shareModulePasses(files, [
		() => scanLegacyPlaceholderSites(files),
		() =>
			scanModuleCredentialReferences(files, (path) => ({
				named: (name, _kind, via) => {
					if (via === 'createAuthenticatedFetch') recordHelper(path, name)
				},
				computed: (_kind, via) => {
					if (via === 'createAuthenticatedFetch') recordHelper(path, null)
				},
				unnamed: () => {},
			})),
		() =>
			forEachScannableModule(files, (path, parsed, constants) => {
				if (!parsed) return
				scanParsedCredentialKeys(parsed, constants, {
					key: () => {},
					computed: () => {},
					indirect: () => {
						indirectCredentialCalls++
					},
					named: () => {},
					site: (key, node, ancestors) => {
						const scope =
							ancestors.findLast(
								(ancestor) =>
									ancestor.type.endsWith('Statement') ||
									ancestor.type === 'VariableDeclarator',
							) ?? node
						const site = JSON.stringify([
							key,
							path,
							files[path]!.slice(Number(scope.start), Number(scope.end)),
						])
						credentialCalls.set(site, (credentialCalls.get(site) ?? 0) + 1)
					},
				})
			}),
	])
	return {
		...placeholders,
		oauthHelperSites,
		credentialCalls,
		indirectCredentialCalls,
	}
}

function removedSites(before: Map<string, number>, after: Map<string, number>) {
	return [...before].flatMap(([site, count]) => {
		const removed = count - (after.get(site) ?? 0)
		return removed > 0 ? [{ site, count: removed }] : []
	})
}

/** Source evidence of removal only, not proof that a credential could be used. */
export function findRemovedLegacyMigrationSites(
	before: Awaited<ReturnType<typeof scanLegacyMigrationSites>>,
	after: Awaited<ReturnType<typeof scanLegacyMigrationSites>>,
) {
	return {
		complete: before.complete && after.complete,
		placeholders: removedSites(before.sites, after.sites),
		oauthHelpers: removedSites(before.oauthHelperSites, after.oauthHelperSites),
	}
}

function triggerFingerprint({
	kody,
}: ReturnType<typeof parseAuthoredPackageJson>) {
	return canonicalJsonStringify({
		jobs: kody.jobs,
		subscriptions: kody.subscriptions,
		webhooks: kody.webhooks,
	})
}

function needAuthority(need: ReturnType<typeof ownCredentialNeeds>[number]) {
	return canonicalJsonStringify({
		kind: need.kind,
		provider: need.provider,
		supplier: need.supplier,
		required: need.required,
		multiple: need.multiple,
		prefix: need.prefix,
	})
}

export async function readLegacyMigrationEvidence(input: {
	env: Env
	source: EntitySourceRow
	nextCommit: string
	files: Record<string, string>
	baseline?: Awaited<ReturnType<typeof readLegacyPlaceholderBaseline>>
}) {
	const { source, nextCommit } = input
	if (source.entity_kind !== 'package')
		return { status: 'not_applicable' } as const
	const servingCommit = servingCommitForSource(source)
	if (!servingCommit) return { status: 'no_baseline' } as const
	if (servingCommit === nextCommit) return { status: 'not_applicable' } as const

	const baseline =
		input.baseline === undefined
			? await readLegacyPlaceholderBaseline({
					env: input.env,
					source,
					servingCommit,
				})
			: input.baseline
	const unverifiable = {
		status: 'unverifiable_baseline',
		servingCommit,
	} as const
	if (!baseline) return unverifiable
	const before = packageSourceFiles({
		source: {
			manifest_path: baseline.manifestPath,
			source_root: baseline.sourceRoot,
		},
		files: baseline.files,
	})
	const after = packageSourceFiles(input)
	if (!before.manifestContent || !after.manifestContent) return unverifiable
	let beforeManifest: ReturnType<typeof parseAuthoredPackageJson>
	let afterManifest: ReturnType<typeof parseAuthoredPackageJson>
	try {
		beforeManifest = parseAuthoredPackageJson({
			content: before.manifestContent,
			mode: 'published',
		})
		afterManifest = parseAuthoredPackageJson({
			content: after.manifestContent,
			mode: 'published',
		})
	} catch {
		return unverifiable
	}
	const [beforeScan, afterScan] = await Promise.all([
		scanLegacyMigrationSites(before.files),
		scanLegacyMigrationSites(after.files),
	])
	const removed = findRemovedLegacyMigrationSites(beforeScan, afterScan)
	const nextNeeds = savedCredentialNeeds(
		ownCredentialNeeds(afterManifest.kody.credentials),
	)
	const changedCalls = new Set(
		removedSites(afterScan.credentialCalls, beforeScan.credentialCalls).map(
			({ site }) => (JSON.parse(site) as [string | null])[0],
		),
	)
	const changedDynamicCall =
		changedCalls.has(null) ||
		afterScan.indirectCredentialCalls > beforeScan.indirectCredentialCalls
	const prior = new Map(
		ownCredentialNeeds(beforeManifest.kody.credentials).map((need) => [
			need.key,
			needAuthority(need),
		]),
	)
	const needKeys =
		removed.placeholders.length || removed.oauthHelpers.length
			? nextNeeds
					.filter(
						(need) =>
							prior.get(need.key) !== needAuthority(need) ||
							changedCalls.has(need.key) ||
							changedDynamicCall,
					)
					.map((need) => need.key)
			: []
	return {
		status: 'compared',
		servingCommit,
		triggerChanged:
			triggerFingerprint(beforeManifest) !== triggerFingerprint(afterManifest),
		needKeys,
		declaredNeedKeys: nextNeeds.map(({ key }) => key),
		...removed,
	} as const
}
