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
import {
	readCredentialNeedsForPrune,
	type PruneDependencyVersion,
} from '#worker/package-transfer/credential-needs-for-scan.ts'

const currentPackageSql = `
	SELECT 1 FROM entity_sources s
	JOIN saved_packages p ON p.id = s.entity_id AND p.source_id = s.id AND p.user_id = s.user_id
	WHERE s.id = ? AND s.user_id = ? AND p.id = ?
	  AND s.published_commit = ? AND COALESCE(s.serving_commit, s.published_commit) = s.published_commit
	  AND s.entity_kind = 'package' AND s.deleted_at IS NULL AND p.deleted_at IS NULL
`

type PruneScope = {
	env: Env
	ownerId: string
	packageId: string
	sourceId: string
	publishedCommit: string
}

type PruneRow = {
	id: string
	need_key: string
	target: string
	person_user_id: string
	enablement_id: string
	updated_at: string
	credential_ids_json: string
}

export async function planPublishedCredentialMappingPrune(input: PruneScope) {
	const { env, ownerId, packageId, sourceId, publishedCommit } = input
	const { results: mappings } = await env.APP_DB.prepare(
		`SELECT id, need_key, target, person_user_id, enablement_id, updated_at, credential_ids_json
			 FROM credential_mappings WHERE org_id = ? AND package_id = ?
			   AND EXISTS (${currentPackageSql})
			 ORDER BY id`,
	)
		.bind(ownerId, packageId, sourceId, ownerId, packageId, publishedCommit)
		.all<PruneRow>()
	const empty = { rows: [], dependencyVersions: [], checkedVersions: [] }
	if (mappings.length === 0) return { ...empty, unreadableReason: null }

	try {
		const closure = await readCredentialNeedsForPrune({
			env,
			ownerId,
			sourceId,
			publishedCommit,
		})
		if ('unreadableReason' in closure)
			return {
				...empty,
				unreadableReason: closure.unreadableReason,
			}
		const keys = new Set(
			savedCredentialNeeds(closure.needs).map((need) => need.key),
		)
		return {
			rows: mappings.filter((row) => !keys.has(row.need_key)),
			dependencyVersions: closure.dependencyVersions,
			checkedVersions: closure.checkedVersions,
			unreadableReason: null,
		}
	} catch (error: unknown) {
		reportHandledError('prune-published-credential-mapping-needs', error)
		return {
			...empty,
			unreadableReason: `Reading dependency records failed for ${sourceId}@${publishedCommit}.`,
		}
	}
}

export async function applyPublishedCredentialMappingPrune(
	input: PruneScope & { audit: OrgAuditWriter },
	plan: {
		rows: ReadonlyArray<PruneRow>
		dependencyVersions: ReadonlyArray<PruneDependencyVersion>
	},
) {
	const { env, ownerId, packageId, sourceId, publishedCommit, audit } = input
	const db = env.APP_DB
	const live = [sourceId, ownerId, packageId, publishedCommit]
	const stale = plan.rows
	const dependencyVersions = JSON.stringify(plan.dependencyVersions)
	const deleted: Array<PruneRow> = []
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
							   AND target = ? AND person_user_id = ? AND enablement_id = ?
							   AND updated_at = ? AND credential_ids_json = ?
							   AND EXISTS (${currentPackageSql})
							   AND NOT EXISTS (
							     SELECT 1 FROM json_each(?) expected
							     WHERE NOT EXISTS (
							       SELECT 1 FROM entity_sources d
							       WHERE d.id = json_extract(expected.value, '$[0]')
							         AND d.user_id = json_extract(expected.value, '$[1]')
							         AND d.published_commit IS json_extract(expected.value, '$[2]')
							         AND d.serving_commit IS json_extract(expected.value, '$[3]')
							         AND d.held_commit IS json_extract(expected.value, '$[4]')
							         AND d.deleted_at IS NULL
							     )
							   )`,
						)
						.bind(
							row.id,
							ownerId,
							packageId,
							row.need_key,
							row.target,
							row.person_user_id,
							row.enablement_id,
							row.updated_at,
							row.credential_ids_json,
							...live,
							dependencyVersions,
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
			deleted.push(batch[index]!)
			await commitOrgAuditOutbox(audit, plan)
		}
	}
	return deleted
}

export async function prunePublishedCredentialMappings(
	input: PruneScope & { audit: OrgAuditWriter | null; apply: boolean },
) {
	const plan = await planPublishedCredentialMappingPrune(input)
	const deleted =
		input.apply && input.audit
			? await applyPublishedCredentialMappingPrune(
					{ ...input, audit: input.audit },
					plan,
				)
			: []
	return {
		stale: plan.rows.length,
		deleted: deleted.length,
		unreadable: plan.unreadableReason !== null,
	}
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
