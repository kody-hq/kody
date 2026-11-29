/**
 * Admin per-org limit overrides. Shared by the admin users page and the
 * `adminOrgLimitOverrides*` capabilities so both validate, write
 * `org_limit_overrides`, invalidate the entitlement cache, and record the
 * same org audit event (admin, old and new values, reason).
 */
import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import { parseOwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	limitForOverrideKey,
	limitOverrideKeyLabels,
	limitOverrideKeys,
	resolveEntitlementLimits,
	resolvePlanLimits,
	type LimitOverrideKey,
	type LimitOverrideValue,
} from '#universal/plans.ts'
import type { AdminOrgLimits } from '#universal/loader-data.ts'
import {
	listOrgLimitOverrides,
	type OrgLimitOverrideRecord,
} from '#worker/entitlements/limit-overrides.ts'
import {
	getUserEntitlement,
	invalidateCachedUserEntitlement,
} from '#worker/entitlements/service.ts'
import {
	runAppDbBatchWithOrgAudit,
	type OrgAuditWriter,
} from '#worker/orgs/org-audit.ts'
import { getOrgById, getOrgBySlug, type OrgRecord } from '#worker/orgs/repo.ts'

export const orgLimitOverrideReasonMaxLength = 500

export const orgLimitOverrideAuditActions = {
	set: 'limit_override.set',
	changed: 'limit_override.changed',
	removed: 'limit_override.removed',
} as const

export class AdminOrgLimitOverrideError extends Error {
	readonly status: 400 | 404
	constructor(status: 400 | 404, message: string) {
		super(message)
		this.name = 'AdminOrgLimitOverrideError'
		this.status = status
	}
}

/** Exactly one of an org id or an org slug (handle, with or without `@`). */
export type AdminOrgTarget = { orgId?: string; org?: string }

export const resolveAdminOrgTarget = Effect.fn(
	'org-limit-overrides.resolveAdminOrgTarget',
)(function* (
	db: D1Database,
	target: AdminOrgTarget,
): Effect.fn.Return<OrgRecord, unknown> {
	const orgSlug = target.org ?? ''
	const org =
		target.orgId !== undefined
			? yield* loadOrgById(db, target.orgId)
			: target.org !== undefined
				? yield* legacy('getOrgBySlug', () =>
						getOrgBySlug(db, orgSlug.trim().replace(/^@/, '')),
					)
				: null
	if (!org) throw new AdminOrgLimitOverrideError(404, 'Org not found.')
	return org
})

const loadOrgById = Effect.fn('org-limit-overrides.loadOrgById')(function* (
	db: D1Database,
	orgId: string,
) {
	const id = parseOwnerId(orgId)
	return id ? yield* legacy('getOrgById', () => getOrgById(db, id)) : null
})

function withoutKey({
	key: _key,
	...override
}: OrgLimitOverrideRecord): Omit<OrgLimitOverrideRecord, 'key'> {
	return override
}

export const loadAdminOrgLimits = Effect.fn(
	'org-limit-overrides.loadAdminOrgLimits',
)(function* (input: {
	db: D1Database
	target: AdminOrgTarget
	now?: Date
}): Effect.fn.Return<AdminOrgLimits, unknown> {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const org = yield* resolveAdminOrgTarget(input.db, input.target)
	const [entitlement, records] = yield* Effect.all(
		[
			legacy('getUserEntitlement', () =>
				getUserEntitlement(input.db, { userId: org.id, email: null }),
			),
			legacy('listOrgLimitOverrides', () =>
				listOrgLimitOverrides(input.db, org.id, now),
			),
		],
		{ concurrency: 'unbounded' },
	)
	const planLimits = resolvePlanLimits(
		entitlement.plan,
		entitlement.ladder,
		entitlement.creditWallet,
		entitlement.seats,
	)
	const effectiveLimits = resolveEntitlementLimits(entitlement, now)
	const recordsByKey = new Map(records.map((record) => [record.key, record]))
	return {
		org: { id: org.id, slug: org.slug, displayName: org.display_name },
		plan: entitlement.plan,
		creditWallet: entitlement.creditWallet,
		seats: entitlement.seats ?? 1,
		limits: limitOverrideKeys.map((key) => {
			const record = recordsByKey.get(key)
			return {
				key,
				label: limitOverrideKeyLabels[key],
				planLimit: limitForOverrideKey(planLimits, key),
				effectiveLimit: limitForOverrideKey(effectiveLimits, key),
				override: record ? withoutKey(record) : null,
			}
		}),
	}
})

/** `null` removes the override for that key. */
export type AdminOrgLimitOverrideChange = {
	key: LimitOverrideKey
	value: LimitOverrideValue | null
	expiresAt?: string | null
}

export function normalizeOrgLimitOverrideReason(
	reason: unknown,
	maxLength = orgLimitOverrideReasonMaxLength,
): string {
	const trimmed = typeof reason === 'string' ? reason.trim() : ''
	if (!trimmed) {
		throw new AdminOrgLimitOverrideError(400, 'A reason is required.')
	}
	if (trimmed.length > maxLength) {
		throw new AdminOrgLimitOverrideError(
			400,
			`Keep the reason under ${maxLength} characters.`,
		)
	}
	return trimmed
}

function normalizeValue(
	key: LimitOverrideKey,
	value: LimitOverrideValue,
): LimitOverrideValue {
	if (value === 'unlimited') return value
	if (!Number.isSafeInteger(value) || value < 0) {
		throw new AdminOrgLimitOverrideError(
			400,
			`${key} must be a non-negative whole number or "unlimited".`,
		)
	}
	return value
}

function normalizeExpiresAt(
	expiresAt: string | null | undefined,
	now: Date,
): string | null {
	if (expiresAt === undefined || expiresAt === null || expiresAt === '') {
		return null
	}
	const ms = Date.parse(expiresAt)
	if (!Number.isFinite(ms)) {
		throw new AdminOrgLimitOverrideError(400, 'expiresAt must be ISO 8601.')
	}
	if (ms <= now.getTime()) {
		throw new AdminOrgLimitOverrideError(
			400,
			'expiresAt must be in the future.',
		)
	}
	return new Date(ms).toISOString()
}

function auditSnapshot(record: OrgLimitOverrideRecord | null | undefined) {
	return record
		? {
				value: record.value,
				expiresAt: record.expiresAt,
				reason: record.reason,
				setByUserId: record.setByUserId,
			}
		: null
}

/**
 * Apply a batch of override changes to one org with one reason. Each key
 * that actually changes writes D1 and one org audit event; unchanged keys
 * are skipped. The writer isolate's entitlement cache is dropped after the
 * writes; counted checks in every isolate read overrides live.
 */
export const applyAdminOrgLimitOverrideChanges = Effect.fn(
	'org-limit-overrides.applyAdminOrgLimitOverrideChanges',
)(function* (input: {
	db: D1Database
	audit: OrgAuditWriter
	target: AdminOrgTarget
	changes: ReadonlyArray<AdminOrgLimitOverrideChange>
	reason: unknown
	now?: Date
}): Effect.fn.Return<
	AdminOrgLimits & { changedKeys: Array<LimitOverrideKey> },
	unknown
> {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const adminUserId = input.audit.actorUserId
	if (!adminUserId) {
		throw new AdminOrgLimitOverrideError(400, 'An acting admin is required.')
	}
	if (input.changes.length === 0) {
		throw new AdminOrgLimitOverrideError(400, 'Provide at least one change.')
	}
	const seen = new Set<LimitOverrideKey>()
	for (const change of input.changes) {
		if (seen.has(change.key)) {
			throw new AdminOrgLimitOverrideError(
				400,
				`${change.key} appears more than once.`,
			)
		}
		seen.add(change.key)
	}
	const reason = normalizeOrgLimitOverrideReason(input.reason)
	const normalized = input.changes.map((change) => ({
		key: change.key,
		value:
			change.value === null ? null : normalizeValue(change.key, change.value),
		expiresAt:
			change.value === null ? null : normalizeExpiresAt(change.expiresAt, now),
	}))

	const org = yield* resolveAdminOrgTarget(input.db, input.target)
	const existing = new Map(
		(yield* legacy('listOrgLimitOverrides', () =>
			listOrgLimitOverrides(input.db, org.id, now),
		)).map((record) => [record.key, record]),
	)
	const changedKeys: Array<LimitOverrideKey> = []
	for (const change of normalized) {
		const previous = existing.get(change.key) ?? null
		if (change.value === null) {
			if (!previous) continue
			yield* d1('org-limit-overrides.applyAdminOrgLimitOverrideChanges', () =>
				runAppDbBatchWithOrgAudit({
					appDb: input.db,
					audit: input.audit,
					statements: [
						input.db
							.prepare(
								`DELETE FROM org_limit_overrides WHERE org_id = ? AND limit_key = ?`,
							)
							.bind(org.id, change.key),
					],
					event: {
						orgId: org.id,
						action: orgLimitOverrideAuditActions.removed,
						resourceType: 'limit_override',
						resourceId: change.key,
						details: {
							limitKey: change.key,
							previous: auditSnapshot(previous),
							next: null,
							reason,
						},
					},
				}),
			)
			changedKeys.push(change.key)
			continue
		}
		if (
			previous &&
			previous.value === change.value &&
			previous.expiresAt === change.expiresAt &&
			previous.reason === reason
		) {
			continue
		}
		const nowIso = now.toISOString()
		yield* d1('org-limit-overrides.applyAdminOrgLimitOverrideChanges', () =>
			runAppDbBatchWithOrgAudit({
				appDb: input.db,
				audit: input.audit,
				statements: [
					input.db
						.prepare(
							`INSERT INTO org_limit_overrides (
							org_id, limit_key, limit_value, reason, expires_at, set_by_user_id,
							created_at, updated_at
						) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
						ON CONFLICT (org_id, limit_key) DO UPDATE SET
							limit_value = excluded.limit_value,
							reason = excluded.reason,
							expires_at = excluded.expires_at,
							set_by_user_id = excluded.set_by_user_id,
							updated_at = excluded.updated_at`,
						)
						.bind(
							org.id,
							change.key,
							change.value === 'unlimited' ? null : change.value,
							reason,
							change.expiresAt,
							adminUserId,
							nowIso,
							nowIso,
						),
				],
				event: {
					orgId: org.id,
					action: previous
						? orgLimitOverrideAuditActions.changed
						: orgLimitOverrideAuditActions.set,
					resourceType: 'limit_override',
					resourceId: change.key,
					details: {
						limitKey: change.key,
						previous: auditSnapshot(previous),
						next: {
							value: change.value,
							expiresAt: change.expiresAt,
							reason,
							setByUserId: adminUserId,
						},
						reason,
					},
				},
			}),
		)
		changedKeys.push(change.key)
	}
	if (changedKeys.length > 0) invalidateCachedUserEntitlement(input.db, org.id)
	const limits = yield* loadAdminOrgLimits({
		db: input.db,
		target: { orgId: org.id },
		now,
	})
	return { ...limits, changedKeys }
})
