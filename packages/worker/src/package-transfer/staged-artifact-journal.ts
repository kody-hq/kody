import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { OrgTransferStagingError } from '#worker/org-transfer/staging-error.ts'
import type { PublishedBundleArtifactUpsertInput } from '#worker/repo/published-bundle-artifacts-repo.ts'
import type { TransferReleaseReview } from './release-plan.ts'
import type { TransferStage } from './stage-release.ts'

type ArtifactPlan = { stage: TransferStage; kodyId: string }

export type ArtifactPlanIndex = {
	sourceId: string
	bundleCount: number
}

function artifactPlans(review: TransferReleaseReview | undefined) {
	const plans: Array<ArtifactPlan> = []
	for (const pkg of review?.reviewed ?? []) {
		if (!('stage' in pkg.release)) continue
		if (!pkg.cutover) throw new Error('Staged release cutover is unavailable.')
		plans.push({ stage: pkg.release.stage, kodyId: pkg.cutover.kodyId })
	}
	return plans.sort((a, b) => a.stage.sourceId.localeCompare(b.stage.sourceId))
}

export async function saveOrgTransferArtifactPlans(input: {
	db: D1Database
	transferId: string
	review: TransferReleaseReview | undefined
}): Promise<Array<ArtifactPlanIndex>> {
	const plans = artifactPlans(input.review)
	if (!plans.length) return []
	const results = await input.db.batch(
		plans.map((plan) =>
			input.db
				.prepare(
					`INSERT INTO org_transfer_artifact_plans (transfer_id, source_id, plan_json)
		 SELECT transfer_id, ?, ? FROM org_transfer_staging
		 WHERE transfer_id = ? AND state = 'staging'
		  AND expires_at_ms > unixepoch('subsec') * 1000
		 ON CONFLICT (transfer_id, source_id) DO UPDATE
		 SET plan_json = CASE WHEN plan_json = excluded.plan_json
		  THEN plan_json ELSE json('staged artifact plan changed') END`,
				)
				.bind(plan.stage.sourceId, JSON.stringify(plan), input.transferId),
		),
	)
	if (results.some((result) => result.meta.changes !== 1))
		throw new OrgTransferStagingError('staging_inactive')
	return plans.map(({ stage }) => ({
		sourceId: stage.sourceId,
		bundleCount: stage.bundles.length,
	}))
}

export async function readActiveOrgTransferArtifactPlan(input: {
	db: D1Database
	transferId: string
	sourceId: string
}) {
	const row = await input.db
		.prepare(
			`SELECT p.plan_json, t.source_owner_id, t.target_owner_id, t.expires_at_ms
		 FROM org_transfer_artifact_plans p JOIN org_transfer_staging t USING (transfer_id)
		 WHERE p.transfer_id = ? AND p.source_id = ? AND t.state = 'staging'
		  AND t.expires_at_ms > unixepoch('subsec') * 1000`,
		)
		.bind(input.transferId, input.sourceId)
		.first<{
			plan_json: string
			source_owner_id: OwnerId
			target_owner_id: OwnerId
			expires_at_ms: number
		}>()
	if (!row) throw new OrgTransferStagingError('staging_inactive')
	return {
		...(JSON.parse(row.plan_json) as ArtifactPlan),
		from: row.source_owner_id,
		to: row.target_owner_id,
		expiresAt: row.expires_at_ms,
	}
}

export async function registerOrgTransferArtifactKey(input: {
	db: D1Database
	transferId: string
	key: string
	sha256: string
}) {
	const { db, transferId, key, sha256 } = input
	const result = await db
		.prepare(
			`INSERT INTO org_transfer_staged_resources (transfer_id, kind, resource_key, content_sha256)
		 SELECT transfer_id, 'artifact', ?, ? FROM org_transfer_staging
		 WHERE transfer_id = ? AND state = 'staging' AND expires_at_ms > unixepoch('subsec') * 1000
		 ON CONFLICT DO UPDATE SET content_sha256 = CASE WHEN content_sha256 = excluded.content_sha256
		 THEN content_sha256 ELSE json('staged artifact payload changed') END`,
		)
		.bind(key, sha256, transferId)
		.run()
	if (result.meta.changes !== 1)
		throw new OrgTransferStagingError('staging_inactive')
}

export async function saveOrgTransferArtifactBatch(input: {
	db: D1Database
	transferId: string
	sourceId: string
	batchIndex: number
	rows: Array<PublishedBundleArtifactUpsertInput>
}) {
	const result = await input.db
		.prepare(
			`INSERT INTO org_transfer_artifact_batches (transfer_id, source_id, batch_index, rows_json)
		 SELECT transfer_id, ?, ?, ? FROM org_transfer_staging
		 WHERE transfer_id = ? AND state = 'staging'
		  AND expires_at_ms > unixepoch('subsec') * 1000
		 ON CONFLICT (transfer_id, source_id, batch_index) DO UPDATE
		 SET rows_json = CASE WHEN rows_json = excluded.rows_json
		  THEN rows_json ELSE json('staged artifact rows changed') END`,
		)
		.bind(
			input.sourceId,
			input.batchIndex,
			JSON.stringify(input.rows),
			input.transferId,
		)
		.run()
	if (result.meta.changes !== 1)
		throw new OrgTransferStagingError('staging_inactive')
}

export function publishOrgTransferArtifactsStatements(input: {
	db: D1Database
	transferId: string
	stage: TransferStage
	kodyId: string
	ownerId: OwnerId
	now: string
}) {
	const { db, transferId, stage, kodyId, ownerId, now } = input
	return [
		db
			.prepare(
				`SELECT CASE WHEN NOT EXISTS (
			  SELECT 1 FROM org_transfer_artifact_plans
			  WHERE transfer_id = ? AND source_id = ? AND plan_json = ?
			 ) OR (
			  SELECT COALESCE(SUM(json_array_length(rows_json)), 0)
			  FROM org_transfer_artifact_batches WHERE transfer_id = ? AND source_id = ?
			 ) != ? THEN json('staged artifacts do not match reviewed plan') END`,
			)
			.bind(
				transferId,
				stage.sourceId,
				JSON.stringify({ stage, kodyId }),
				transferId,
				stage.sourceId,
				stage.bundles.length,
			),
		db
			.prepare(
				`INSERT INTO published_bundle_artifacts (
			  id, user_id, source_id, published_commit, artifact_kind, artifact_name,
			  entry_point, kv_key, dependencies_json, built_in, built_context_name,
			  bundle_sha256, created_at, updated_at
			 )
			 SELECT lower(hex(randomblob(16))), ?, ?, ?, json_extract(j.value, '$.artifactKind'),
			  json_extract(j.value, '$.artifactName'), json_extract(j.value, '$.entryPoint'),
			  json_extract(j.value, '$.kvKey'), json_extract(j.value, '$.dependenciesJson'),
			  json_extract(j.value, '$.builtIn'), json_extract(j.value, '$.builtContextName'),
			  json_extract(j.value, '$.bundleSha256'), ?, ?
			 FROM org_transfer_artifact_batches b CROSS JOIN json_each(b.rows_json) j
			 WHERE b.transfer_id = ? AND b.source_id = ?`,
			)
			.bind(
				ownerId,
				stage.sourceId,
				stage.commit,
				now,
				now,
				transferId,
				stage.sourceId,
			),
		db
			.prepare(
				`INSERT INTO org_transfer_published_bundle_keys (source_id, kv_key)
			 SELECT b.source_id, json_extract(j.value, '$.kvKey')
			 FROM org_transfer_artifact_batches b CROSS JOIN json_each(b.rows_json) j
			 WHERE b.transfer_id = ? AND b.source_id = ?
			 ON CONFLICT (source_id, kv_key) DO NOTHING`,
			)
			.bind(transferId, stage.sourceId),
		db
			.prepare(
				`INSERT INTO org_transfer_artifact_publications (source_id, published_commit, transfer_id)
			 VALUES (?, ?, ?)
			 ON CONFLICT (source_id, published_commit) DO UPDATE SET transfer_id = excluded.transfer_id`,
			)
			.bind(stage.sourceId, stage.commit, transferId),
	]
}
