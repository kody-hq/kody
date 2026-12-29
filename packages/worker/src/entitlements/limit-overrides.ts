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
): Promise<Array<LimitOverride>> {
	const rows = await db
		.prepare(
			`SELECT limit_key, limit_value, reason, expires_at FROM org_limit_overrides
			 WHERE org_id = ? AND (expires_at IS NULL OR expires_at > ?)
			   AND created_at <= ?`,
		)
		.bind(orgId, now.toISOString(), now.toISOString())
		.all<
			Pick<
				OrgLimitOverrideRow,
				'limit_key' | 'limit_value' | 'reason' | 'expires_at'
			>
		>()
	return (rows.results ?? []).flatMap((row) => {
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
