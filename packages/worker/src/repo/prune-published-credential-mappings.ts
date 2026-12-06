import { bumpCredentialMappingGeneration } from '#worker/credentials/credential-read-generation.ts'
import { savedCredentialNeeds } from '#worker/credentials/credential-needs.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'
import {
	commitOrgAuditOutbox,
	optionalOrgAuditWriter,
	orgAuditOutboxInsertStatement,
	planOrgAuditOutbox,
	type OrgAuditWriter,
} from '#worker/orgs/org-audit.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { readCredentialNeedsForScan } from '#worker/package-transfer/credential-needs-for-scan.ts'

const currentPackageSql = `
	SELECT 1 FROM entity_sources s
	JOIN saved_packages p ON p.id = s.entity_id AND p.source_id = s.id AND p.user_id = s.user_id
	WHERE s.id = ? AND s.user_id = ? AND p.id = ?
	  AND s.published_commit = ? AND COALESCE(s.serving_commit, s.published_commit) = s.published_commit
	  AND s.entity_kind = 'package' AND s.deleted_at IS NULL AND p.deleted_at IS NULL
`

export async function prunePublishedCredentialMappings(input: {
	env: Env
	ownerId: string
	packageId: string
	sourceId: string
	publishedCommit: string
	audit: OrgAuditWriter | null
	apply: boolean
}) {
	const { env, ownerId, packageId, sourceId, publishedCommit, audit, apply } =
		input
	const db = env.APP_DB
	const live = [sourceId, ownerId, packageId, publishedCommit]
	const { results: mappings } = await db
		.prepare(
			`SELECT id, need_key, target, updated_at, credential_ids_json
			 FROM credential_mappings WHERE org_id = ? AND package_id = ?
			   AND EXISTS (${currentPackageSql})
			 ORDER BY id`,
		)
		.bind(ownerId, packageId, ...live)
		.all<{
			id: string
			need_key: string
			target: string
			updated_at: string
			credential_ids_json: string
		}>()
	if (mappings.length === 0) return { stale: 0, deleted: 0, unreadable: false }

	const needs = await readCredentialNeedsForScan({
		env,
		ownerId,
		sourceId,
		publishedCommit,
		requireManifest: true,
	}).catch((error: unknown) => {
		reportHandledError('prune-published-credential-mapping-needs', error)
		return null
	})
	if (!needs) return { stale: 0, deleted: 0, unreadable: true }
	const keys = new Set(savedCredentialNeeds(needs).map((need) => need.key))
	const stale = mappings.filter((row) => !keys.has(row.need_key))
	if (!apply || !audit)
		return { stale: stale.length, deleted: 0, unreadable: false }

	let deleted = 0
	for (let start = 0; start < stale.length; start += 40) {
		const batch = stale.slice(start, start + 40)
		const plans = batch.map((row) =>
			planOrgAuditOutbox(audit, {
				orgId: ownerId,
				action: 'credential.mapping.pruned',
				resourceType: 'package',
				resourceId: packageId,
				details: {
					mappingId: row.id,
					needKey: row.need_key,
					target: row.target,
				},
			}),
		)
		const results = await runD1WithRetry(() =>
			db.batch(
				batch.flatMap((row, index) => [
					db
						.prepare(
							`DELETE FROM credential_mappings
							 WHERE id = ? AND org_id = ? AND package_id = ? AND need_key = ?
							   AND updated_at = ? AND credential_ids_json = ?
							   AND EXISTS (${currentPackageSql})`,
						)
						.bind(
							row.id,
							ownerId,
							packageId,
							row.need_key,
							row.updated_at,
							row.credential_ids_json,
							...live,
						),
					orgAuditOutboxInsertStatement(db, plans[index]!, {
						onlyIfChanged: true,
					}),
				]),
			),
		)
		bumpCredentialMappingGeneration(db)
		for (const [index, plan] of plans.entries()) {
			if (!results[index * 2]?.meta.changes) continue
			deleted += 1
			await commitOrgAuditOutbox(audit, plan)
		}
	}
	return { stale: stale.length, deleted, unreadable: false }
}

export async function pruneCredentialMappingsAfterPublish(input: {
	env: Env
	source: {
		id: string
		user_id: string
		entity_id: string
		entity_kind: string
	}
	publishedCommit: string
	actorUserId?: string | null
}) {
	if (input.source.entity_kind !== 'package') return
	try {
		const audit = optionalOrgAuditWriter(input.env, {
			userId: input.actorUserId ?? null,
		})
		if (!audit) return
		await prunePublishedCredentialMappings({
			env: input.env,
			ownerId: input.source.user_id,
			packageId: input.source.entity_id,
			sourceId: input.source.id,
			publishedCommit: input.publishedCommit,
			audit,
			apply: true,
		})
	} catch (error) {
		reportHandledError('repo.publish.prune-credential-mappings', error)
	}
}
