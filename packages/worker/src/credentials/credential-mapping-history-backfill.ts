import { legacyMigrationOutcomeSchema } from './legacy-migration-outcomes.ts'

const defaultCredentialHistoryPageSize = 64
export const maxCredentialHistoryPageSize = 2_000
const maxPageBytes = 2_000_000
const pauseMs = 2_000
const leaseMs = 45_000

type AuditRow = {
	over_budget: number
	row_id: number
	created_at: string
	action: string | null
	resource_id: string | null
	details_json: string | null
	is_policy: number
}
type Coverage = {
	cutoff_at: string
	cursor_at: string
	cursor_rowid: number | null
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
	if (details.reason === 'legacy_migration_grandfathered') return null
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
	pageSize = defaultCredentialHistoryPageSize,
) {
	if (
		!Number.isInteger(pageSize) ||
		pageSize < 1 ||
		pageSize > maxCredentialHistoryPageSize
	)
		throw new Error('Credential history page size is out of range')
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
		RETURNING cutoff_at, cursor_at, cursor_rowid, complete_at`,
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
	const {
		cutoff_at: cutoff,
		cursor_at: cursor,
		cursor_rowid: cursorRowId,
	} = lease
	const continuation = cursorRowId !== null && cursorRowId !== 0
	const oldest = continuation
		? { created_at: cursor }
		: await env.AUDIT_DB.prepare(
				`SELECT created_at FROM org_audit_events INDEXED BY idx_org_audit_org_time
		WHERE org_id = ?1 AND created_at ${cursorRowId === 0 ? '>' : '>='} ?2 AND created_at < ?3
		ORDER BY created_at ASC LIMIT 1`,
			)
				.bind(orgId, cursor, cutoff)
				.first<{ created_at: string }>()
	let nextCursor = cursor
	let nextCursorRowId = cursorRowId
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
		const projectRows = (keys: 'page' | 'bounded') => `
			SELECT row_id, created_at, over_budget, is_policy, CASE WHEN is_mapping THEN action END AS action,
				CASE WHEN is_mapping OR is_policy THEN resource_id END AS resource_id,
				CASE WHEN is_mapping THEN
					CASE WHEN length(details_json) <= 16384 THEN details_json
						WHEN action = 'package.serving.legacy_credential_migration' THEN
							CASE WHEN json_valid(details_json) THEN json_object(
								'servingCommit', CASE WHEN length(json_extract(details_json, '$.servingCommit')) <= 256
									THEN json_extract(details_json, '$.servingCommit') END,
								'needKey', CASE WHEN length(json_extract(details_json, '$.needKey')) <= 1024
									THEN json_extract(details_json, '$.needKey') END,
								'outcome', substr(json_extract(details_json, '$.outcome'), 1, 64),
								'reason', substr(json_extract(details_json, '$.reason'), 1, 64)) END
						ELSE json_object(
							'reason', substr(json_extract(details_json, '$.reason'), 1, 64),
							'needKey', CASE WHEN length(json_extract(details_json, '$.needKey')) <= 1024
								THEN json_extract(details_json, '$.needKey') END,
							'type', substr(json_extract(details_json, '$.type'), 1, 64),
							'packageId', CASE WHEN length(json_extract(details_json, '$.packageId')) <= 256
								THEN json_extract(details_json, '$.packageId') END,
							'beforeCredentialIds', CASE WHEN json_type(details_json, '$.beforeCredentialIds') = 'array'
								AND length(json_extract(details_json, '$.beforeCredentialIds')) <= 4096
								THEN json_extract(details_json, '$.beforeCredentialIds') END,
							'afterCredentialIds', CASE WHEN json_type(details_json, '$.afterCredentialIds') = 'null'
								OR (json_type(details_json, '$.afterCredentialIds') = 'array'
									AND json_array_length(details_json, '$.afterCredentialIds') = 0)
								THEN NULL WHEN json_type(details_json, '$.afterCredentialIds') = 'array'
									AND length(json_extract(details_json, '$.afterCredentialIds')) <= 4096
								THEN json_extract(details_json, '$.afterCredentialIds') ELSE json('false') END)
					END
				END AS details_json
			FROM (
				SELECT keys.row_id, keys.created_at, event.action, event.resource_id, event.details_json,
					${keys === 'bounded' ? 'page_bytes > ?5' : '0'} AS over_budget,
					(action = 'credential.mapping.update' AND resource_type = 'package')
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
				FROM ${keys} AS keys
				${
					keys === 'bounded'
						? 'LEFT JOIN org_audit_events AS event ON event.rowid = keys.row_id AND page_bytes <= ?5 WHERE prior_bytes <= ?5'
						: 'CROSS JOIN org_audit_events AS event ON event.rowid = keys.row_id'
				}
			)`
		const { results } = await env.AUDIT_DB.prepare(
			`WITH page AS MATERIALIZED (
				SELECT rowid AS row_id, created_at
				FROM org_audit_events INDEXED BY idx_org_audit_org_time
				WHERE org_id = ?1 AND ${continuation ? 'created_at = ?2 AND rowid < ?3' : 'created_at >= ?2 AND created_at < ?3'}
				ORDER BY created_at ASC, rowid DESC LIMIT ?4
			), projected AS NOT MATERIALIZED (
				${projectRows('page')}
			), sized AS (
				SELECT row_id, created_at, sum(
					coalesce(length(CAST(details_json AS BLOB)), 0) +
					coalesce(length(CAST(resource_id AS BLOB)), 0) +
					length(CAST(created_at AS BLOB))
				) OVER (ORDER BY created_at ASC, row_id DESC ROWS UNBOUNDED PRECEDING) AS page_bytes
				FROM projected
			), bounded AS (
				SELECT *, lag(page_bytes, 1, 0) OVER (ORDER BY created_at ASC, row_id DESC) AS prior_bytes
				FROM sized
			)
			${projectRows('bounded')}
			ORDER BY created_at ASC, row_id DESC`,
		)
			.bind(
				orgId,
				time,
				continuation ? cursorRowId : upper,
				pageSize + 1,
				maxPageBytes,
			)
			.all<AuditRow>()
		scanned = results.length
		const byteLimit = results.findIndex((row) => row.over_budget)
		const count =
			byteLimit < 0
				? Math.min(results.length, pageSize)
				: Math.min(byteLimit, pageSize)
		if (byteLimit === 0)
			throw new Error('Credential history row exceeds the page byte budget')
		const last = results[count - 1]
		const extra = results[count]
		const splitTimestamp = extra && last?.created_at === extra.created_at
		nextCursor = splitTimestamp
			? last.created_at
			: (extra?.created_at ?? (continuation ? time : upper))
		nextCursorRowId = splitTimestamp ? last.row_id : continuation ? 0 : null
		for (const row of results.slice(0, count)) {
			if (row.action === 'package.serving.legacy_credential_migration') {
				let details
				try {
					details = JSON.parse(row.details_json ?? '{}')
				} catch {
					continue
				}
				const outcome = legacyMigrationOutcomeSchema.safeParse(details)
				if (
					outcome.success &&
					row.resource_id &&
					typeof details?.servingCommit === 'string'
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
		SET cursor_at = ?3, next_batch_at = ?4, lease_id = NULL, complete_at = ?5, cursor_rowid = ?6
		WHERE org_id = ?1 AND lease_id = ?2`,
			)
			.bind(
				orgId,
				leaseId,
				nextCursor,
				retryAt ?? '',
				complete ? finishedAt.toISOString() : null,
				nextCursorRowId,
			),
	)
	const result = await db.batch(statements)
	if (!(result.at(-1)?.meta.changes ?? 0))
		throw new Error('Credential mapping history lease expired')
	return { complete, cursor: nextCursor, retryAt, scanned }
}
