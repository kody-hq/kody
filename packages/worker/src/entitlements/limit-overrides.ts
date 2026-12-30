import {
	isMonthlySafetyCapLimitKey,
	monthlySafetyCapLimitKeys,
} from '#universal/monthly-safety-caps.ts'
import {
	isLimitOverrideActive,
	parseLimitOverrideKey,
	type LimitOverride,
	type LimitOverrideValue,
} from '#universal/plans.ts'

/**
 * `org_limit_overrides` (APP_DB) is the single source of truth for admin
 * per-org limit overrides. Entitlement resolution reads active rows and
 * applies them with `applyLimitOverrides`; admin writes go through
 * `#worker/admin/org-limit-overrides.ts` so every change is audited.
 */

type OrgLimitOverrideRow = {
	limit_key: string
	limit_value: number | null
	reason: string
	expires_at: string | null
	set_by_user_id: string
	created_at: string
	updated_at: string
}

export type OrgLimitOverrideRecord = LimitOverride & {
	reason: string
	setByUserId: string
	createdAt: string
	updatedAt: string
	active: boolean
}

function toLimitOverrideValue(value: number | null): LimitOverrideValue {
	return value === null ? 'unlimited' : Number(value)
}

function toRecord(
	row: OrgLimitOverrideRow,
	now: Date,
): OrgLimitOverrideRecord | null {
	const key = parseLimitOverrideKey(row.limit_key)
	if (!key) return null
	const override: LimitOverride = {
		key,
		value: toLimitOverrideValue(row.limit_value),
		expiresAt: row.expires_at,
	}
	return {
		...override,
		reason: row.reason,
		setByUserId: row.set_by_user_id,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		active: isLimitOverrideActive(override, now),
	}
}

/** Override rows with this reason cap the plan limit (guest accounts). */
export const ceilingLimitOverrideReason = 'guest_account'

export const monthlyCapKeysSql = monthlySafetyCapLimitKeys
	.map((key) => `'${key}'`)
	.join(', ')

/**
 * Run before the mutation in the same D1 batch. Read the previous row in SQL
 * so two admins racing to edit a key cannot overwrite the first snapshot.
 * Guest claims remove all guest ceilings together.
 */
export function snapshotMonthlyCapsBeforeChange(
	db: D1Database,
	orgId: string,
	change: { key: string } | { guestClaim: true },
	now?: Date,
): Array<D1PreparedStatement> {
	if ('key' in change && !isMonthlySafetyCapLimitKey(change.key)) return []
	// A request may wait across midnight before D1 runs its batch.
	const filter =
		'key' in change
			? 'limit_key = ?'
			: `reason = ? AND limit_key IN (${monthlyCapKeysSql})`
	return [
		db
			.prepare(
				`INSERT INTO monthly_safety_cap_snapshots (
					month, org_id, limit_key, limit_value, ceiling, expires_at
				 )
				 SELECT strftime('%Y-%m', ?1, 'start of month', '-1 day'),
				        org_id, limit_key, limit_value, reason = ?2, expires_at
				 FROM org_limit_overrides
				 WHERE org_id = ?3 AND created_at < strftime('%Y-%m-01T00:00:00.000Z', ?1)
				   AND ${filter}
				 ON CONFLICT (month, org_id, limit_key) DO NOTHING`,
			)
			.bind(
				now?.toISOString() ?? 'now',
				ceilingLimitOverrideReason,
				orgId,
				'key' in change ? change.key : ceilingLimitOverrideReason,
			),
	]
}

type ActiveOverrideRow = Pick<
	OrgLimitOverrideRow,
	'limit_key' | 'limit_value' | 'reason' | 'expires_at'
>

function activeOverrideFilter(orgId: string, now: string) {
	return `org_id = ${orgId} AND (expires_at IS NULL OR expires_at > ${now})
		AND created_at <= ${now}`
}

/** Scalar projection of the same active rows for an owner admission read. */
export function ownerOverridesSql(now: '?2' | '?4') {
	return `SELECT json_group_array(json_object(
		'limit_key', limit_key, 'limit_value', limit_value,
		'reason', reason, 'expires_at', expires_at
	)) FROM org_limit_overrides WHERE ${activeOverrideFilter('owner.org_id', now)}`
}

export function parseOwnerOverrides(json: string): Array<LimitOverride> {
	return activeOverridesFromRows(JSON.parse(json) as Array<ActiveOverrideRow>)
}

/**
 * Overrides in effect for one org at `now`: unexpired and first set by then,
 * so a sweep of an ended month does not apply an override created since. Keys
 * this build does not know (rolled back after a newer build added one) are
 * ignored.
 */
export async function readActiveOrgLimitOverrides(
	db: D1Database,
	orgId: string,
	now: Date = new Date(),
	snapshotMonth?: string,
): Promise<Array<LimitOverride>> {
	// Overlay before filtering expiry: a renewal must not revive an expired
	// override for the ended month. One statement sees either side of a write.
	const current = `SELECT limit_key, limit_value, reason, expires_at FROM org_limit_overrides
			 WHERE ${activeOverrideFilter('?1', '?2')}`
	const statement = snapshotMonth
		? db
				.prepare(
					`WITH snapshots AS (
						SELECT * FROM monthly_safety_cap_snapshots WHERE org_id = ?1 AND month = ?3
					 )
					 ${current} AND limit_key NOT IN (SELECT limit_key FROM snapshots)
					 UNION ALL
					 SELECT limit_key, limit_value, CASE WHEN ceiling THEN ?4 ELSE '' END, expires_at
					 FROM snapshots WHERE expires_at IS NULL OR expires_at > ?2`,
				)
				.bind(
					orgId,
					now.toISOString(),
					snapshotMonth,
					ceilingLimitOverrideReason,
				)
		: db.prepare(current).bind(orgId, now.toISOString())
	const rows = await statement.all<ActiveOverrideRow>()
	return activeOverridesFromRows(rows.results ?? [])
}

function activeOverridesFromRows(
	rows: Array<ActiveOverrideRow>,
): Array<LimitOverride> {
	return rows.flatMap((row) => {
		const key = parseLimitOverrideKey(row.limit_key)
		return key
			? [
					{
						key,
						value: toLimitOverrideValue(row.limit_value),
						expiresAt: row.expires_at,
						...(row.reason === ceilingLimitOverrideReason
							? { ceiling: true }
							: {}),
					},
				]
			: []
	})
}

/** Every override row for an org (expired included), for admin views. */
export async function listOrgLimitOverrides(
	db: D1Database,
	orgId: string,
	now: Date = new Date(),
): Promise<Array<OrgLimitOverrideRecord>> {
	const rows = await db
		.prepare(
			`SELECT limit_key, limit_value, reason, expires_at, set_by_user_id,
				created_at, updated_at
			 FROM org_limit_overrides WHERE org_id = ? ORDER BY limit_key`,
		)
		.bind(orgId)
		.all<OrgLimitOverrideRow>()
	return (rows.results ?? []).flatMap((row) => {
		const record = toRecord(row, now)
		return record ? [record] : []
	})
}
