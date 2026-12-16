import { z } from 'zod'
import {
	openPlatformSecret,
	sealPlatformSecret,
} from '#worker/secrets/crypto.ts'
import { runWithoutRequestPermissions } from '#worker/authorization/authorize.ts'
import {
	parseJsonText,
	reportHandledError,
} from '#worker/outbound/typed-failure.ts'
import { sanitizeInvocationErrorMessage } from '#worker/package-invocations/invocation-error-summary.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import {
	servedPackageCapabilityApprovalFilterSql,
	servedPackageCapabilityApprovalOrderSql,
} from '#worker/package-capabilities/capability-approvals-repo.ts'
import {
	readPublishedCredentialNeedsRevision,
	type PublishedCredentialNeedsRevision,
	readPublishedCredentialNeeds,
	readPublishedSourceManifestSnapshot,
	readPublishedSourceSnapshot,
	reconcilePublishedCredentialNeedsKv,
	writePublishedCredentialNeeds,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	computeCredentialNeedsForPublishOrBackfill,
	packageSourceFiles,
	UnrecoverableDependencyClosureError,
	ConflictingDependencyCredentialNeedsError,
} from './credential-needs-closure.ts'
import { createCredentialNeedsEvidenceReader } from './credential-needs-identify-evidence.ts'

export const credentialNeedsBackfillMaxLimit = 50
export const credentialNeedsBackfillMaxTargets = 20
export const credentialNeedsIdentifyMaxLimit = 10
const cursorPurpose = 'credential-needs-backfill-cursor'
const cursorSchema = z.tuple([z.string().min(1), z.string().min(1)])

type BackfillMode = 'dryRun' | 'apply'
type PageMode = BackfillMode | 'identify'
type Target = { ownerId: string; packageId: string }
type VersionRow = {
	source_id: string
	user_id: string
	published_commit: string
}

function compareIds(a: string, b: string) {
	return a < b ? -1 : a > b ? 1 : 0
}

async function listVersionPage(input: {
	db: D1Database
	after: [string, string]
	limit: number
	targets?: string
	requireLivePackage: boolean
}) {
	// Bound the inventory work by seeking into the source id index first.
	// The cursor source may have no versions left, hence the extra source.
	const { results } = await input.db
		.prepare(
			`WITH sources AS MATERIALIZED (
				SELECT s.id, s.user_id, s.published_commit, s.serving_commit, s.held_commit
				FROM entity_sources s
				WHERE s.id >= ?1 AND s.entity_kind = 'package'${andLiveDeletedAtSql('s')}
					${
						input.requireLivePackage
							? `AND EXISTS (
						SELECT 1 FROM saved_packages p
						${
							input.targets
								? `JOIN json_each(?5) target
							ON p.user_id = json_extract(target.value, '$[0]')
							AND p.id = json_extract(target.value, '$[1]')`
								: ''
						}
						WHERE p.id = s.entity_id AND p.source_id = s.id
							AND p.user_id = s.user_id${andLiveDeletedAtSql('p')}
					)`
							: ''
					}
					AND (
						s.published_commit <> '' OR s.serving_commit <> '' OR s.held_commit <> ''
						OR EXISTS (
							SELECT 1 FROM published_bundle_artifacts a
							WHERE a.source_id = s.id AND a.user_id = s.user_id
								AND a.published_commit <> ''
						)
					)
				ORDER BY s.id LIMIT ?3
			), versions(source_id, user_id, published_commit) AS (
				SELECT id, user_id, published_commit FROM sources WHERE published_commit <> ''
				UNION SELECT id, user_id, serving_commit FROM sources WHERE serving_commit <> ''
				UNION SELECT id, user_id, held_commit FROM sources WHERE held_commit <> ''
				UNION SELECT s.id, s.user_id, a.published_commit FROM sources s
					JOIN published_bundle_artifacts a ON a.source_id = s.id AND a.user_id = s.user_id
					WHERE a.published_commit <> ''
			)
			SELECT source_id, user_id, published_commit FROM versions
			WHERE (source_id, published_commit) > (?1, ?2)
			ORDER BY source_id, published_commit LIMIT ?4`,
		)
		.bind(
			...input.after,
			input.limit + 2,
			input.limit + 1,
			...(input.targets ? [input.targets] : []),
		)
		.all<VersionRow>()
	return results
}

async function readCursor(env: Env, scope: string, cursor?: string) {
	if (cursor === undefined) return ['', ''] as [string, string]
	try {
		return cursorSchema.parse(
			JSON.parse(await openPlatformSecret(env, cursorPurpose, scope, cursor)),
		)
	} catch {
		throw new Error(
			'Invalid backfill cursor. Restart this mode without a cursor.',
		)
	}
}

async function readVersionPage(input: {
	env: Env
	mode: PageMode
	cursor?: string
	limit: number
	targets?: Array<Target>
}) {
	const { env, mode, limit } = input
	const targets =
		input.targets &&
		JSON.stringify(
			input.targets
				.map(({ ownerId, packageId }) => [ownerId, packageId] as const)
				.sort(
					([ownerA, packageA], [ownerB, packageB]) =>
						compareIds(ownerA, ownerB) || compareIds(packageA, packageB),
				),
		)
	const scope = targets ? mode + ':' + targets : mode
	const rows = await listVersionPage({
		db: env.APP_DB,
		after: await readCursor(env, scope, input.cursor),
		limit,
		targets,
		requireLivePackage: mode !== 'identify',
	})
	const page = rows.slice(0, limit)
	const last = page.at(-1)
	const nextCursor =
		rows.length > limit && last
			? await sealPlatformSecret(
					env,
					cursorPurpose,
					scope,
					JSON.stringify([last.source_id, last.published_commit]),
				)
			: null
	return { page, nextCursor }
}

function computeBackfillClosure(
	env: Env,
	row: VersionRow,
	manifest: ReturnType<typeof parseAuthoredPackageJson>,
	files: Record<string, string>,
) {
	return runWithoutRequestPermissions(() =>
		computeCredentialNeedsForPublishOrBackfill({
			env,
			userId: row.user_id,
			manifest,
			files,
			visiting: new Set([row.source_id]),
			persistRecoveredSnapshots: false,
		}),
	)
}

function readBackfillSource(
	snapshot: NonNullable<
		Awaited<ReturnType<typeof readPublishedSourceSnapshot>>
	>,
) {
	return packageSourceFiles({
		source: {
			manifest_path: snapshot.manifestPath,
			source_root: snapshot.sourceRoot,
		},
		files: snapshot.files,
	})
}

function requireMatchingClosure(
	revision: { payload_json: string } | null,
	stored: unknown,
) {
	if (
		revision &&
		(stored === null || revision.payload_json !== JSON.stringify(stored))
	)
		throw new Error(
			'Published credential needs disagree between D1 and KV. Retry the refresh after reconciling the closure.',
		)
}

export async function runCredentialNeedsBackfill(input: {
	env: Env
	mode: BackfillMode
	cursor?: string
	limit?: number
	targets?: Array<Target>
}) {
	const { env, mode } = input
	const limit =
		mode === 'apply'
			? Math.min(input.limit ?? 5, 10)
			: (input.limit ?? credentialNeedsBackfillMaxLimit)
	const { page, nextCursor } = await readVersionPage({ ...input, limit })
	const counts = {
		totalScanned: page.length,
		alreadyStored: 0,
		pendingRevision: 0,
		kvReconciled: 0,
		kvReconcileNeeded: 0,
		totalLegacy: 0,
		backfillable: 0,
		noSnapshot: 0,
		written: 0,
		failed: 0,
		nextCursor,
	}

	for (const row of page) {
		const artifact = {
			env,
			userId: row.user_id,
			sourceId: row.source_id,
			publishedCommit: row.published_commit,
		}
		try {
			const reconcile = async (
				revision: NonNullable<PublishedCredentialNeedsRevision>,
				stored: unknown,
			) => {
				const outcome = await reconcilePublishedCredentialNeedsKv(
					artifact,
					revision,
					stored,
					mode === 'dryRun',
				)
				if (outcome === 'skipped') counts.alreadyStored++
				else counts[outcome]++
				if (outcome === 'kvReconcileNeeded' && mode === 'apply') counts.failed++
			}
			const observedRevision =
				await readPublishedCredentialNeedsRevision(artifact)
			if (observedRevision?.complete === 0) {
				counts.pendingRevision++
				if (mode === 'dryRun') continue
				await writePublishedCredentialNeeds({
					...artifact,
					needs: JSON.parse(observedRevision.payload_json),
					observedRevision,
				})
				counts.written++
				continue
			}
			const stored = await readPublishedCredentialNeeds(artifact)
			if (observedRevision?.current) {
				await reconcile(observedRevision, stored)
				continue
			}
			if (stored !== null || observedRevision) {
				counts.pendingRevision++
				if (mode === 'dryRun') continue
				requireMatchingClosure(observedRevision, stored)
				await writePublishedCredentialNeeds({
					...artifact,
					needs: stored,
					observedRevision,
				})
				counts.written++
				continue
			}
			const snapshot = await readPublishedSourceSnapshot(artifact)
			counts.totalLegacy++
			if (!snapshot) {
				counts.noSnapshot++
				continue
			}
			counts.backfillable++
			if (mode === 'dryRun') continue

			const { files, manifestContent } = readBackfillSource(snapshot)
			if (manifestContent === null) {
				throw new Error('Published source snapshot has no package manifest.')
			}
			const manifest = parseAuthoredPackageJson({
				content: manifestContent,
				manifestPath: snapshot.manifestPath,
				mode: 'published',
			})
			const { needs, conflicts } = await computeBackfillClosure(
				env,
				row,
				manifest,
				files,
			)
			if (conflicts.length > 0) {
				throw new Error(
					'Published credential needs conflict with a dependency.',
				)
			}
			const latestRevision =
				await readPublishedCredentialNeedsRevision(artifact)
			const latest =
				latestRevision?.complete === 0
					? JSON.parse(latestRevision.payload_json)
					: await readPublishedCredentialNeeds(artifact)
			if (latestRevision?.current) {
				await reconcile(latestRevision, latest)
				continue
			}
			if (latestRevision?.complete === 1)
				requireMatchingClosure(latestRevision, latest)
			await writePublishedCredentialNeeds({
				...artifact,
				needs: latest ?? needs,
				observedRevision: latestRevision,
			})
			counts.written++
		} catch (error) {
			reportHandledError('credential-needs-backfill-version', error)
			if (mode === 'dryRun') {
				throw new Error(
					'Could not classify all versions on this page. Retry this dry-run page.',
				)
			}
			counts.failed++
		}
	}
	return counts
}

type LegacyClassification = {
	version: string | null
} & (
	| {
			reason:
				| 'no_snapshot'
				| 'unrecoverable_dependency_closure'
				| 'conflicting_declarations'
				| 'backfillable'
	  }
	| {
			reason: 'other'
			errorClass: string
			errorName: string
			errorMessage: string | null
			errorCauseName?: string
			errorCauseMessage?: string
	  }
)

const versionSchema = z.object({ version: z.string() })

async function classifyLegacyVersion(
	env: Env,
	row: VersionRow,
): Promise<LegacyClassification> {
	const artifact = {
		env,
		sourceId: row.source_id,
		publishedCommit: row.published_commit,
	}
	let version: string | null = null
	try {
		const snapshot = await readPublishedSourceSnapshot(artifact)
		if (!snapshot) {
			const manifest = await readPublishedSourceManifestSnapshot(artifact)
			const decoded = manifest && parseJsonText(manifest.manifestContent)
			if (decoded?.kind === 'ok')
				version = versionSchema.safeParse(decoded.value).data?.version ?? null
			return { reason: 'no_snapshot', version }
		}
		const { files, manifestContent } = readBackfillSource(snapshot)
		if (manifestContent === null)
			return {
				reason: 'other',
				errorClass: 'MissingManifest',
				errorName: 'MissingManifest',
				errorMessage: 'The published source snapshot has no manifest.',
				version,
			}
		const manifest = parseAuthoredPackageJson({
			content: manifestContent,
			manifestPath: snapshot.manifestPath,
			mode: 'published',
		})
		version = manifest.version ?? null
		const { conflicts } = await computeBackfillClosure(
			env,
			row,
			manifest,
			files,
		)
		return {
			version,
			reason: conflicts.length ? 'conflicting_declarations' : 'backfillable',
		}
	} catch (error) {
		if (error instanceof UnrecoverableDependencyClosureError)
			return { reason: 'unrecoverable_dependency_closure', version }
		if (error instanceof ConflictingDependencyCredentialNeedsError)
			return { reason: 'conflicting_declarations', version }
		const errorClass =
			error instanceof z.ZodError
				? 'ZodError'
				: error instanceof SyntaxError
					? 'SyntaxError'
					: error instanceof TypeError
						? 'TypeError'
						: error instanceof Error
							? 'Error'
							: 'UnknownError'
		reportHandledError('credential-needs-identify-version', errorClass)
		return {
			reason: 'other',
			errorClass,
			errorName:
				error instanceof Error
					? sanitizeInvocationErrorMessage(error.name).slice(0, 200)
					: errorClass,
			errorMessage:
				error instanceof Error || typeof error === 'string'
					? sanitizeInvocationErrorMessage(
							error instanceof Error ? error.message : error,
						).slice(0, 200)
					: null,
			...(error instanceof Error && error.cause instanceof Error
				? {
						errorCauseName: sanitizeInvocationErrorMessage(
							error.cause.name,
						).slice(0, 200),
						errorCauseMessage: sanitizeInvocationErrorMessage(
							error.cause.message,
						).slice(0, 200),
					}
				: {}),
			version,
		}
	}
}

async function readLegacyVersionRoles(db: D1Database, rows: Array<VersionRow>) {
	const { results } = await db
		.prepare(
			`WITH legacy AS MATERIALIZED (
			SELECT json_extract(value, '$[0]') AS source_id,
				json_extract(value, '$[1]') AS commit_sha
			FROM json_each(?)
		), dependency_pins AS (
			SELECT legacy.source_id, legacy.commit_sha, COUNT(DISTINCT artifact.id) AS pin_count
			FROM published_bundle_artifacts AS artifact
			JOIN entity_sources AS dependent
				ON dependent.id = artifact.source_id
				AND dependent.user_id = artifact.user_id
				AND dependent.entity_kind = 'package'${andLiveDeletedAtSql('dependent')}
			CROSS JOIN json_each(artifact.dependencies_json) AS dependency
			JOIN legacy ON legacy.source_id = json_extract(dependency.value, '$.sourceId')
				AND legacy.commit_sha = json_extract(dependency.value, '$.publishedCommit')
			WHERE artifact.source_id != legacy.source_id
			GROUP BY legacy.source_id, legacy.commit_sha
		)
		SELECT legacy.source_id, legacy.commit_sha, source.entity_id, source.user_id,
			COALESCE(source.published_commit = legacy.commit_sha, 0) AS current_published,
			COALESCE(COALESCE(source.serving_commit, source.published_commit) = legacy.commit_sha, 0) AS serving,
			COALESCE(source.held_commit = legacy.commit_sha, 0) AS held,
			EXISTS (
				SELECT 1 FROM published_bundle_artifacts AS artifact
				WHERE artifact.source_id = source.id AND artifact.user_id = source.user_id
					AND artifact.published_commit = legacy.commit_sha
			) AS retained_artifact,
			listing.id IS NOT NULL AS community_listing_pin,
			listing.package_version AS listing_version,
			COALESCE(legacy.commit_sha = (
				SELECT approval.published_commit
				FROM package_capability_approvals AS approval
				JOIN saved_packages AS package
					ON package.id = approval.package_id AND package.user_id = approval.owner_user_id
				JOIN entity_sources AS source
					ON source.id = package.source_id AND source.user_id = package.user_id
					AND source.entity_id = package.id
				WHERE source.id = legacy.source_id AND package.has_app = 1
					AND package.is_internet_visible = 1 AND source.published_commit IS NOT NULL
					${andLiveDeletedAtSql('package')}
					AND ${servedPackageCapabilityApprovalFilterSql}
				ORDER BY ${servedPackageCapabilityApprovalOrderSql} LIMIT 1
			), 0) AS internet_visible_app_pin,
			COALESCE(dependency_pins.pin_count, 0) AS pinning_artifact_count
		FROM legacy
		JOIN entity_sources AS source ON source.id = legacy.source_id${andLiveDeletedAtSql('source')}
		LEFT JOIN community_listings AS listing ON listing.source_id = source.id
			AND listing.owner_user_id = source.user_id AND listing.package_id = source.entity_id
			AND listing.pinned_commit = legacy.commit_sha AND listing.status = 'active'
		LEFT JOIN dependency_pins ON dependency_pins.source_id = legacy.source_id
			AND dependency_pins.commit_sha = legacy.commit_sha
		ORDER BY legacy.source_id, legacy.commit_sha`,
		)
		.bind(
			JSON.stringify(rows.map((row) => [row.source_id, row.published_commit])),
		)
		.all<{
			source_id: string
			commit_sha: string
			entity_id: string
			user_id: string
			current_published: number
			serving: number
			held: number
			retained_artifact: number
			community_listing_pin: number
			internet_visible_app_pin: number
			listing_version: string | null
			pinning_artifact_count: number
		}>()
	return results
}

export async function identifyCredentialNeedsBackfillVersions(input: {
	env: Env
	cursor?: string
	limit?: number
}) {
	const { env } = input
	const { page, nextCursor } = await readVersionPage({
		...input,
		mode: 'identify',
		limit: input.limit ?? 5,
	})
	const legacy: Array<VersionRow> = []
	for (const row of page) {
		if (
			(await readPublishedCredentialNeeds({
				env,
				sourceId: row.source_id,
				publishedCommit: row.published_commit,
			})) !== null
		)
			continue
		legacy.push(row)
	}
	const roles = legacy.length
		? await readLegacyVersionRoles(env.APP_DB, legacy)
		: []
	const versions = []
	const readEvidence = createCredentialNeedsEvidenceReader(env)
	for (const row of roles) {
		const classification = await classifyLegacyVersion(env, {
			source_id: row.source_id,
			user_id: row.user_id,
			published_commit: row.commit_sha,
		})
		const currentPublished = Boolean(row.current_published)
		const serving = Boolean(row.serving)
		const held = Boolean(row.held)
		const communityListingPin = Boolean(row.community_listing_pin)
		const internetVisibleAppPin = Boolean(row.internet_visible_app_pin)
		versions.push({
			packageId: row.entity_id,
			ownerOrgId: row.user_id,
			commit: row.commit_sha,
			...classification,
			version: classification.version ?? row.listing_version,
			currentPublished,
			serving,
			held,
			retainedArtifactOnly:
				Boolean(row.retained_artifact) &&
				!currentPublished &&
				!serving &&
				!held,
			explicitPin:
				communityListingPin ||
				internetVisibleAppPin ||
				row.pinning_artifact_count > 0,
			communityListingPin,
			internetVisibleAppPin,
			pinningArtifactCount: row.pinning_artifact_count,
			sourceId: row.source_id,
			...(await readEvidence({
				ownerId: row.user_id,
				packageId: row.entity_id,
				sourceId: row.source_id,
				commit: row.commit_sha,
			})),
		})
	}
	return { totalScanned: page.length, versions, nextCursor }
}
