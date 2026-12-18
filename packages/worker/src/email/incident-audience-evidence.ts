import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import type { PublicStatusComponentId } from '@kody-internal/shared/status-manual-incident.ts'
import { liveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	queryAnalyticsEngineSql,
	resolveUsageEventsDataset,
} from '#worker/usage/aggregate-rollups.ts'

export const incidentEmailEligibleUser = `u.deleting_at IS NULL AND u.suspended_at IS NULL
	AND u.email_verified_at IS NOT NULL`

export const incidentEmailUnsuppressed = `NOT EXISTS (
	SELECT 1 FROM email_recipient_suppressions s
	WHERE s.recipient = lower(trim(u.email)) AND s.suppressed_at IS NOT NULL
)`

const dayMs = 86_400_000
const evidenceLimit = 5_000
const analyticsWindowMs = 90 * dayMs
type EvidenceSource =
	| 'failedPackageRuns'
	| 'executeErrors'
	| 'tokenAuthFailures'
export const evidenceSources = [
	'failedPackageRuns',
	'executeErrors',
	'tokenAuthFailures',
] as const
export type EvidenceCoverage =
	| 'observed'
	| 'incomplete'
	| 'unavailable'
	| 'not_applicable'

type EvidenceRow = {
	metric: string
	actor: string
	owner: string
	sampled: number
}
type EvidenceIds = Record<EvidenceSource, Set<number>>
type Evidence = {
	ids: EvidenceIds
	coverage: Record<EvidenceSource, EvidenceCoverage>
}

export function emptyIncidentEvidence(
	coverage: EvidenceCoverage = 'not_applicable',
): Evidence {
	return {
		ids: {
			failedPackageRuns: new Set(),
			executeErrors: new Set(),
			tokenAuthFailures: new Set(),
		},
		coverage: {
			failedPackageRuns: coverage,
			executeErrors: coverage,
			tokenAuthFailures: coverage,
		},
	}
}

const authDenialActions = [
	'mcp_token_rejected',
	'mcp_capability_denied',
	'api_token_principal_denied',
	'cli_token_principal_denied',
]

function toAnalyticsTime(value: string, round: (n: number) => number) {
	return new Date(round(Date.parse(value) / 1000) * 1000)
		.toISOString()
		.slice(0, 19)
		.replace('T', ' ')
}

async function resolveActors(
	db: D1Database,
	evidence: Array<EvidenceRow>,
	windowEnd: string,
) {
	const ids = new Set<number>()
	for (let offset = 0; offset < evidence.length; offset += 500) {
		const rows = evidence
			.slice(offset, offset + 500)
			.filter(
				({ actor, owner }) =>
					!actor.startsWith('automation:') && !owner.startsWith('automation:'),
			)
		if (!rows.length) continue
		const { results } = await db
			.prepare(`
			WITH observations AS (
				SELECT json_extract(value, '$.actor') AS actor, json_extract(value, '$.owner') AS owner
				FROM json_each(?)
			), targets AS (
				SELECT DISTINCT CASE WHEN actor <> '' THEN actor ELSE owner END AS id,
					actor = '' AS org_first
				FROM observations
			)
			SELECT u.id FROM targets t JOIN users u ON u.stable_user_id = t.id
			WHERE ${liveDeletedAtSql('u')} AND ${incidentEmailEligibleUser}
				AND (NOT t.org_first OR NOT EXISTS (SELECT 1 FROM orgs owned WHERE owned.id = t.id))
			UNION
			SELECT u.id FROM targets t
			JOIN orgs o ON o.id = t.id AND o.deleted_at IS NULL AND o.deleting_at IS NULL
			JOIN org_memberships m ON m.org_id = o.id AND m.deleted_at IS NULL
				AND julianday(m.created_at) <= julianday(?)
			JOIN users u ON u.stable_user_id = m.user_id
			WHERE ${liveDeletedAtSql('u')} AND ${incidentEmailEligibleUser}
				AND (t.org_first OR NOT EXISTS (SELECT 1 FROM users matched WHERE matched.stable_user_id = t.id))
		`)
			.bind(JSON.stringify(rows), windowEnd)
			.all<{ id: number }>()
		for (const { id } of results) ids.add(id)
	}
	return ids
}

async function mergeAuditDenials(input: {
	env: Env
	start: string
	end: string
	ids: Set<number>
}) {
	const { results } = await input.env.AUDIT_DB.prepare(`
		SELECT DISTINCT email_hash,
			(action = 'mcp_token_rejected' AND reason GLOB 'unidentified_grant:*') AS grant_identity
		FROM audit_events
		WHERE category = 'auth' AND result = 'failure' AND email_hash IS NOT NULL
			AND action IN (${authDenialActions.map(() => '?').join(',')})
			AND timestamp >= ? AND timestamp < ?
		LIMIT ?
	`)
		.bind(...authDenialActions, input.start, input.end, evidenceLimit)
		.all<{ email_hash: string; grant_identity: number | null }>()
	const hashes = new Set<string>()
	const grantHashes = new Set<string>()
	for (const row of results) {
		const matchingHashes = row.grant_identity ? grantHashes : hashes
		matchingHashes.add(row.email_hash)
	}
	for (let after = 0; hashes.size > 0 || grantHashes.size > 0;) {
		const { results: users } = await input.env.APP_DB.prepare(`
			SELECT u.id, u.email, u.stable_user_id FROM users u
			WHERE ${liveDeletedAtSql('u')} AND ${incidentEmailEligibleUser} AND u.id > ? ORDER BY u.id LIMIT 500
		`)
			.bind(after)
			.all<{ id: number; email: string; stable_user_id: string }>()
		if (!users.length) break
		await Promise.all(
			users.map(async (u) => {
				const emailHash = await sha256Hex(u.email.trim().toLowerCase())
				const resolvedEmail = hashes.delete(emailHash)
				const resolvedGrantEmail = grantHashes.delete(emailHash)
				const grantMatch =
					grantHashes.size > 0 &&
					grantHashes.delete(
						await sha256Hex(u.stable_user_id.trim().toLowerCase()),
					)
				if (resolvedEmail || resolvedGrantEmail || grantMatch)
					input.ids.add(u.id)
			}),
		)
		after = users.at(-1)!.id
	}
}

export async function readIncidentEvidence(input: {
	env: Env
	components: Array<PublicStatusComponentId>
	start: string
	end: string
	now: Date
}): Promise<Evidence> {
	const { env, components, start, end, now } = input
	const evidence = emptyIncidentEvidence()
	const broad =
		!components.length ||
		components.some((c) => c !== 'jobs' && c !== 'package_execution')
	const packageMetrics: Array<string> = []
	if (broad || components.includes('package_execution'))
		packageMetrics.push('package_export', 'package_static_call')
	if (broad || components.includes('jobs'))
		packageMetrics.push('job_run', 'workflow_run')
	const filters = {
		failedPackageRuns: `blob2 IN (${packageMetrics.map((m) => `'${m}'`).join(', ')})`,
		executeErrors:
			broad || components.includes('package_execution')
				? "blob2 = 'execute'"
				: null,
		tokenAuthFailures: broad
			? `blob2 = 'api_call' AND (
			endsWith(blob3, ':unauthorized') OR endsWith(blob3, ':email_verification_required')
			OR endsWith(blob3, ':account_suspended')
		)`
			: null,
	}
	await Promise.all(
		evidenceSources.map(async (source) => {
			const filter = filters[source]
			if (!filter) return
			const accountId = env.CLOUDFLARE_ACCOUNT_ID
			const apiToken = env.CLOUDFLARE_API_TOKEN
			evidence.coverage[source] = 'unavailable'
			if (env.USAGE_EVENTS && accountId && apiToken) {
				const observation = await (async () => {
					try {
						const rows = await queryAnalyticsEngineSql<EvidenceRow>({
							accountId,
							apiToken,
							baseUrl:
								env.CLOUDFLARE_API_BASE_URL || 'https://api.cloudflare.com',
							query: `SELECT blob2 AS metric, blob10 AS actor, blob1 AS owner, max(_sample_interval) AS sampled
						FROM ${resolveUsageEventsDataset(env)}
						WHERE timestamp >= toDateTime('${toAnalyticsTime(start, Math.floor)}')
							AND timestamp < toDateTime('${toAnalyticsTime(end, Math.ceil)}')
							AND blob4 = 'error' AND (${filter})
						GROUP BY metric, actor, owner LIMIT ${evidenceLimit}
						FORMAT JSON`,
						})
						const ids = await resolveActors(env.APP_DB, rows, end)
						return { kind: 'observed' as const, ids, rows }
					} catch {
						return { kind: 'unavailable' as const }
					}
				})()
				if (observation.kind === 'observed') {
					const { ids, rows } = observation
					evidence.ids[source] = ids
					evidence.coverage[source] =
						source === 'tokenAuthFailures' ||
						Date.parse(start) < now.getTime() - analyticsWindowMs ||
						rows.length === evidenceLimit ||
						rows.some((row) => Number(row.sampled) !== 1)
							? 'incomplete'
							: 'observed'
				}
			}
			if (source === 'tokenAuthFailures') {
				const audit = await mergeAuditDenials({
					env,
					start,
					end,
					ids: evidence.ids[source],
				})
					.then(() => ({ kind: 'observed' as const }))
					.catch(() => ({ kind: 'unavailable' as const }))
				if (audit.kind === 'observed') {
					if (
						evidence.coverage[source] === 'unavailable' &&
						evidence.ids[source].size > 0
					)
						evidence.coverage[source] = 'incomplete'
				} else {
					evidence.coverage[source] = 'unavailable'
				}
			}
		}),
	)
	return evidence
}
