import { legacyMigrationOutcomeSchema } from './legacy-migration-outcomes.ts'

const pageSize = 64
const pauseMs = 2_000
const leaseMs = 45_000

type AuditRow = {
	created_at: string
	action: string | null
	resource_id: string | null
	details_json: string | null
	is_policy: number
}
type Coverage = {
	cutoff_at: string
	cursor_at: string
	complete_at: string | null
}

function refs(value: unknown) {
	return Array.isArray(value) && value.every((id) => typeof id === 'string')
		? JSON.stringify(value)
		: null
}

function decision(row: AuditRow) {
	if (!row.action) return null
	let details: Record<string, unknown> = {}
	if (row.details_json !== null) {
		const parsed: unknown = JSON.parse(row.details_json)
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
			details = parsed as Record<string, unknown>
	}
	if (row.action === 'approval.bundle.deny') {
		if (details.type !== 'credential-picks') return null
		if (typeof details.packageId !== 'string' || !details.packageId)
			throw new Error('Credential denial has no package in audit history')
		return {
			packageId: details.packageId,
			need: '',
			kind: 'declined',
			refs: null,
		}
	}
	if (!row.resource_id)
		throw new Error('Credential mapping event has no package in audit history')
	const after = details.afterCredentialIds
	const removed = after === null || (Array.isArray(after) && !after.length)
	return {
		packageId: row.resource_id,
		need: typeof details.needKey === 'string' ? details.needKey : '',
		kind: removed ? 'removed' : 'changed',
		refs: removed ? refs(details.beforeCredentialIds) : refs(after),
	}
}

export async function backfillCredentialMappingHistory(
	env: Env,
	orgId: string,
) {
	const db = env.APP_DB
	const now = new Date()
	const leaseId = crypto.randomUUID()
	await db
		.prepare(
			`INSERT INTO credential_mapping_history_coverage (org_id, cutoff_at)
		SELECT id, ?2 FROM orgs WHERE id = ?1 AND deleted_at IS NULL
		ON CONFLICT DO NOTHING`,
		)
		.bind(orgId, now.toISOString())
		.run()
	const lease = await db
		.prepare(
			`UPDATE credential_mapping_history_coverage
		SET lease_id = ?2, next_batch_at = ?3
		WHERE org_id = ?1 AND complete_at IS NULL AND next_batch_at <= ?4
			AND EXISTS (SELECT 1 FROM orgs WHERE id = ?1 AND deleted_at IS NULL)
		RETURNING cutoff_at, cursor_at, complete_at`,
		)
		.bind(
			orgId,
			leaseId,
			new Date(now.getTime() + leaseMs).toISOString(),
			now.toISOString(),
		)
		.first<Coverage>()
	if (!lease) {
		const current = await db
			.prepare(
				`SELECT cursor_at, complete_at, next_batch_at FROM credential_mapping_history_coverage
			WHERE org_id = ?`,
			)
			.bind(orgId)
			.first<Coverage & { next_batch_at: string }>()
		if (!current)
			throw new Error('Credential history backfill requires a live org')
		return {
			complete: Boolean(current?.complete_at),
			cursor: current?.cursor_at ?? '',
			retryAt: current?.complete_at ? null : (current?.next_batch_at ?? null),
			scanned: 0,
		}
	}
	const statements: Array<D1PreparedStatement> = []
	const { cutoff_at: cutoff, cursor_at: cursor } = lease
	const oldest = await env.AUDIT_DB.prepare(
		`SELECT created_at FROM org_audit_events INDEXED BY idx_org_audit_org_time
		WHERE org_id = ?1 AND created_at >= ?2 AND created_at < ?3
		ORDER BY created_at ASC LIMIT 1`,
	)
		.bind(orgId, cursor, cutoff)
		.first<{ created_at: string }>()
	let nextCursor = cursor
	let scanned = 0
	let complete = false
	if (oldest) {
		const time = oldest.created_at
		if (
			!/^\d{4}-\d{2}-\d{2}[T ]/.test(time) ||
			!Number.isFinite(Date.parse(time))
		)
			throw new Error('Credential mapping audit has an invalid timestamp')
		const dayEnd = new Date(Date.parse(time.slice(0, 10)) + 86_400_000)
			.toISOString()
			.slice(0, 10)
		const upper = dayEnd < cutoff ? dayEnd : cutoff
		const { results } = await env.AUDIT_DB.prepare(
			`WITH page AS MATERIALIZED (
				SELECT created_at, action, resource_type, resource_id, result, details_json
				FROM org_audit_events INDEXED BY idx_org_audit_org_time
				WHERE org_id = ?1 AND created_at >= ?2 AND created_at < ?3
				ORDER BY created_at ASC LIMIT ?4
			), relevant AS (
				SELECT *, (action = 'credential.mapping.update' AND resource_type = 'package')
					OR (action = 'approval.bundle.deny' AND result = 'success')
					OR (action = 'package.serving.legacy_credential_migration' AND resource_type = 'package'
						AND result = 'success') AS is_mapping,
					(result = 'success' AND resource_type IN ('credential', 'secret', 'integration') AND (
						action IN (
							'credential.renamed', 'credential.fields_updated', 'credential.hosts_updated',
							'credential.allowed_packages_updated', 'credential.placement_declaration_repaired',
							'credential.pinned_connection_moved'
						) OR (action = 'credential.details_updated' AND EXISTS (
							SELECT 1 FROM json_each(details_json, '$.fields')
							WHERE value IN ('name', 'provider', 'inject', 'placement', 'hosts', 'account_label', 'config')
						))
					)) AS is_policy
				FROM page
			)
			SELECT created_at, is_policy, CASE WHEN is_mapping THEN action END AS action,
				CASE WHEN is_mapping OR is_policy THEN resource_id END AS resource_id,
				CASE WHEN is_mapping THEN
					CASE WHEN length(details_json) > 16384 THEN 'oversized' ELSE details_json END
				END AS details_json FROM relevant ORDER BY created_at ASC`,
		)
			.bind(orgId, time, upper, pageSize + 1)
			.all<AuditRow>()
		scanned = results.length
		nextCursor = results[pageSize]?.created_at ?? upper
		if (nextCursor === time)
			throw new Error(
				'Credential mapping audit timestamp exceeds the page budget',
			)
		for (const row of results) {
			if (row.created_at >= nextCursor) break
			if (row.action === 'package.serving.legacy_credential_migration') {
				const details = JSON.parse(row.details_json ?? '{}')
				const outcome = legacyMigrationOutcomeSchema.safeParse(details)
				if (
					outcome.success &&
					row.resource_id &&
					typeof details.servingCommit === 'string'
				) {
					statements.push(
						db
							.prepare(
								`INSERT INTO legacy_credential_migration_outcomes
						(org_id, package_id, commit_sha, need_key, details_json, recorded_at)
						SELECT ?1, ?2, ?3, ?4, ?5, ?6 FROM credential_mapping_history_coverage
						WHERE org_id = ?1 AND lease_id = ?7
						ON CONFLICT DO UPDATE SET details_json = excluded.details_json,
							recorded_at = excluded.recorded_at WHERE excluded.recorded_at > recorded_at`,
							)
							.bind(
								orgId,
								row.resource_id,
								details.servingCommit,
								outcome.data.needKey,
								JSON.stringify(outcome.data),
								row.created_at,
								leaseId,
							),
					)
				}
				continue
			}
			if (row.is_policy && row.resource_id) {
				statements.push(
					db
						.prepare(
							`INSERT INTO credential_policy_history (org_id, credential_id, changed_at)
					SELECT ?1, ?2, julianday(?3) FROM credential_mapping_history_coverage
					WHERE org_id = ?1 AND lease_id = ?4
					ON CONFLICT DO UPDATE SET changed_at = max(credential_policy_history.changed_at, excluded.changed_at)`,
						)
						.bind(orgId, row.resource_id, row.created_at, leaseId),
				)
			}
			const entry = decision(row)
			if (!entry) continue
			statements.push(
				db
					.prepare(
						`INSERT INTO credential_mapping_decisions
					(org_id, package_id, need_key, kind, credential_refs_json, decided_at)
				SELECT ?1, ?2, ?3, ?4, ?5, ?6 FROM credential_mapping_history_coverage
				WHERE org_id = ?1 AND lease_id = ?7
				ON CONFLICT DO UPDATE SET credential_refs_json = excluded.credential_refs_json,
					decided_at = excluded.decided_at WHERE excluded.decided_at > decided_at`,
					)
					.bind(
						orgId,
						entry.packageId,
						entry.need,
						entry.kind,
						entry.refs,
						row.created_at,
						leaseId,
					),
			)
		}
	} else {
		const pending = await db
			.prepare(
				`SELECT 1 FROM org_audit_outbox INDEXED BY idx_org_audit_outbox_org_time
			WHERE org_id = ? AND created_at < ? LIMIT 1`,
			)
			.bind(orgId, cutoff)
			.first()
		complete = !pending
	}
	const finishedAt = new Date()
	const retryAt = complete
		? null
		: new Date(finishedAt.getTime() + pauseMs).toISOString()
	statements.push(
		db
			.prepare(
				`UPDATE credential_mapping_history_coverage
		SET cursor_at = ?3, next_batch_at = ?4, lease_id = NULL, complete_at = ?5
		WHERE org_id = ?1 AND lease_id = ?2`,
			)
			.bind(
				orgId,
				leaseId,
				nextCursor,
				retryAt ?? '',
				complete ? finishedAt.toISOString() : null,
			),
	)
	const result = await db.batch(statements)
	if (!(result.at(-1)?.meta.changes ?? 0))
		throw new Error('Credential mapping history lease expired')
	return { complete, cursor: nextCursor, retryAt, scanned }
}
