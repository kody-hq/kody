import * as Effect from 'effect/Effect'
import { recoverThrown } from '#worker/admin/recover-thrown.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import type {
	SetGlobalFeatureFlagInput,
	SetFeatureFlagOverrideInput,
	ClearFeatureFlagOverrideInput,
	SetFeatureFlagOrgOverrideInput,
	ClearFeatureFlagOrgOverrideInput,
} from '#universal/admin-setting-mutations.ts'
import {
	adminOperationFailure,
	adminOperationResult,
} from './operation-result.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import { requireUserWithRole } from '#app/permissions-server.ts'
import { isFeatureFlagKey } from '#universal/feature-flags/registry.ts'
import {
	clearFeatureFlagOrgOverride,
	clearFeatureFlagUserOverride,
	setFeatureFlagOrgOverride,
	setFeatureFlagGlobalState,
	setFeatureFlagUserOverride,
} from '#worker/feature-flags/service.ts'
import { deleteStaleFeatureFlagWithAudit } from '#worker/feature-flags/delete-stale.ts'
import { parsePersonId } from '@kody-internal/shared/owner-person-ids.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export const setAdminGlobalFeatureFlag = Effect.fn(
	'feature-flags-operations.setAdminGlobalFeatureFlag',
)(function* (input: {
	env: Env
	request: Request
	fields: SetGlobalFeatureFlagInput
}) {
	const actor = yield* legacy('requireUserWithRole', () =>
		requireUserWithRole(input.request, input.env, 'admin'),
	)
	const key = input.fields.key.trim()
	if (!key || !isFeatureFlagKey(key)) {
		return yield* adminOperationFailure(
			{ ok: false, error: 'Unknown or invalid feature flag key.' },
			400,
		)
	}

	const enabled = input.fields.enabled
	if (typeof enabled !== 'boolean') {
		return yield* adminOperationFailure(
			{ ok: false, error: 'enabled must be a boolean.' },
			400,
		)
	}

	const rolloutPercent = input.fields.rolloutPercent ?? null
	if (
		rolloutPercent !== null &&
		(!Number.isInteger(rolloutPercent) ||
			rolloutPercent < 0 ||
			rolloutPercent > 100)
	) {
		return yield* adminOperationFailure(
			{
				ok: false,
				error: 'rolloutPercent must be an integer between 0 and 100, or null.',
			},
			400,
		)
	}

	const fields = input.fields

	const tried = yield* Effect.gen(function* () {
		yield* legacy('setFeatureFlagGlobalState', () =>
			setFeatureFlagGlobalState(input.env.APP_DB, {
				key,
				enabled,
				rolloutPercent,
				...(Object.hasOwn(fields, 'note') ? { note: fields.note } : {}),
				...(Object.hasOwn(fields, 'audience')
					? { audience: fields.audience }
					: {}),
				updatedBy: actor.userId,
			}),
		)
		return { done: false as const }
	}).pipe(
		recoverThrown((error) =>
			Effect.gen(function* () {
				return {
					done: true as const,
					value: yield* adminOperationFailure(
						{
							ok: false,
							error:
								error instanceof Error
									? error.message
									: 'Unable to update feature flag.',
						},
						400,
					),
				}
			}),
		),
	)
	if (tried.done) return tried.value

	const requestIp = getRequestIp(input.request) ?? undefined
	yield* Effect.forkDetach(
		legacy('logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(input.env),
				category: 'admin',
				action: 'feature_flag_set_global',
				result: 'success',
				email: actor.email,
				ip: requestIp,
				path: '/admin/feature-flags',
				reason: [
					`key=${key}`,
					`enabled=${enabled}`,
					`rollout_percent=${rolloutPercent === null ? 'null' : String(rolloutPercent)}`,
					Object.hasOwn(fields, 'audience')
						? `audience=${String(fields.audience)}`
						: null,
				]
					.filter((part) => part !== null)
					.join(';'),
			}),
		),
		{ startImmediately: true },
	)

	return adminOperationResult({ ok: true as const })
})

export const setAdminFeatureFlagOverride = Effect.fn(
	'feature-flags-operations.setAdminFeatureFlagOverride',
)(function* (input: {
	env: Env
	request: Request
	fields: SetFeatureFlagOverrideInput
}) {
	const actor = yield* legacy('requireUserWithRole', () =>
		requireUserWithRole(input.request, input.env, 'admin'),
	)
	const key = input.fields.key.trim()
	if (!key || !isFeatureFlagKey(key)) {
		return yield* adminOperationFailure(
			{ ok: false, error: 'Unknown or invalid feature flag key.' },
			400,
		)
	}

	const enabled = input.fields.enabled
	if (typeof enabled !== 'boolean') {
		return yield* adminOperationFailure(
			{ ok: false, error: 'enabled must be a boolean.' },
			400,
		)
	}

	const resolvedUserId = yield* resolveOverrideUserId(
		input.env.APP_DB,
		input.fields,
	)
	if (resolvedUserId.status === 'invalid') {
		return yield* adminOperationFailure(
			{ ok: false, error: resolvedUserId.error },
			400,
		)
	}
	if (resolvedUserId.status === 'not_found') {
		return yield* adminOperationFailure(
			{ ok: false, error: 'User not found.' },
			404,
		)
	}
	const targetUserId = resolvedUserId.dbUserId
	const targetStableUserId = resolvedUserId.stableUserId

	yield* legacy('setFeatureFlagUserOverride', () =>
		setFeatureFlagUserOverride(input.env.APP_DB, {
			key,
			userId: targetUserId,
			enabled,
			updatedBy: actor.userId,
		}),
	)

	const requestIp = getRequestIp(input.request) ?? undefined
	yield* Effect.forkDetach(
		legacy('logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(input.env),
				category: 'admin',
				action: 'feature_flag_set_user_override',
				result: 'success',
				email: actor.email,
				ip: requestIp,
				path: '/admin/feature-flags',
				reason: [
					`key=${key}`,
					`target_stable_user_id=${targetStableUserId}`,
					`enabled=${enabled}`,
				].join(';'),
			}),
		),
		{ startImmediately: true },
	)

	return adminOperationResult({ ok: true as const })
})

export const clearAdminFeatureFlagOverride = Effect.fn(
	'feature-flags-operations.clearAdminFeatureFlagOverride',
)(function* (input: {
	env: Env
	request: Request
	fields: ClearFeatureFlagOverrideInput
}) {
	const actor = yield* legacy('requireUserWithRole', () =>
		requireUserWithRole(input.request, input.env, 'admin'),
	)
	const key = input.fields.key.trim()
	if (!key || !isFeatureFlagKey(key)) {
		return yield* adminOperationFailure(
			{ ok: false, error: 'Unknown or invalid feature flag key.' },
			400,
		)
	}

	const resolvedUserId = yield* resolveOverrideUserId(
		input.env.APP_DB,
		input.fields,
	)
	if (resolvedUserId.status === 'invalid') {
		return yield* adminOperationFailure(
			{ ok: false, error: resolvedUserId.error },
			400,
		)
	}
	if (resolvedUserId.status === 'not_found') {
		return yield* adminOperationFailure(
			{ ok: false, error: 'User not found.' },
			404,
		)
	}

	const cleared = yield* legacy('clearFeatureFlagUserOverride', () =>
		clearFeatureFlagUserOverride(input.env.APP_DB, {
			key,
			userId: resolvedUserId.dbUserId,
		}),
	)
	if (!cleared) {
		return yield* adminOperationFailure(
			{ ok: false, error: 'User override not found.' },
			404,
		)
	}

	const requestIp = getRequestIp(input.request) ?? undefined
	yield* Effect.forkDetach(
		legacy('logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(input.env),
				category: 'admin',
				action: 'feature_flag_clear_user_override',
				result: 'success',
				email: actor.email,
				ip: requestIp,
				path: '/admin/feature-flags',
				reason: [
					`key=${key}`,
					`target_stable_user_id=${resolvedUserId.stableUserId}`,
				].join(';'),
			}),
		),
		{ startImmediately: true },
	)

	return adminOperationResult({ ok: true as const })
})

const resolveOrgBySlug = Effect.fn('feature-flags-operations.resolveOrgBySlug')(
	function* (
		db: D1Database,
		rawSlug: string,
	): Effect.fn.Return<{ orgId: string; slug: string } | null, unknown> {
		const slug = rawSlug.trim().replace(/^@/, '').toLowerCase()
		if (!slug) return null
		const row = yield* d1('feature-flags-operations.resolveOrgBySlug', () =>
			db
				.prepare(
					`SELECT id, slug FROM orgs WHERE slug = ?${andLiveDeletedAtSql()}`,
				)
				.bind(slug)
				.first<{ id: string; slug: string }>(),
		)
		return row ? { orgId: row.id, slug: row.slug } : null
	},
)

export const setAdminFeatureFlagOrgOverride = Effect.fn(
	'feature-flags-operations.setAdminFeatureFlagOrgOverride',
)(function* (input: {
	env: Env
	request: Request
	fields: SetFeatureFlagOrgOverrideInput
}) {
	const actor = yield* legacy('requireUserWithRole', () =>
		requireUserWithRole(input.request, input.env, 'admin'),
	)
	const key = input.fields.key.trim()
	if (!key || !isFeatureFlagKey(key)) {
		return yield* adminOperationFailure(
			{ ok: false, error: 'Unknown or invalid feature flag key.' },
			400,
		)
	}
	const enabled = input.fields.enabled
	if (typeof enabled !== 'boolean') {
		return yield* adminOperationFailure(
			{ ok: false, error: 'enabled must be a boolean.' },
			400,
		)
	}
	const org = yield* resolveOrgBySlug(input.env.APP_DB, input.fields.orgSlug)
	if (!org) {
		return yield* adminOperationFailure(
			{ ok: false, error: 'Organization not found.' },
			404,
		)
	}

	yield* legacy('setFeatureFlagOrgOverride', () =>
		setFeatureFlagOrgOverride(input.env.APP_DB, {
			key,
			orgId: org.orgId,
			enabled,
			note: input.fields.note ?? undefined,
			updatedByStableUserId: actor.mcpUser.userId,
		}),
	)

	const requestIp = getRequestIp(input.request) ?? undefined
	yield* Effect.forkDetach(
		legacy('logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(input.env),
				category: 'admin',
				action: 'feature_flag_set_org_override',
				result: 'success',
				email: actor.email,
				ip: requestIp,
				path: '/admin/feature-flags',
				reason: [
					`key=${key}`,
					`target_org_id=${org.orgId}`,
					`enabled=${enabled}`,
				].join(';'),
			}),
		),
		{ startImmediately: true },
	)

	return adminOperationResult({ ok: true as const })
})

export const clearAdminFeatureFlagOrgOverride = Effect.fn(
	'feature-flags-operations.clearAdminFeatureFlagOrgOverride',
)(function* (input: {
	env: Env
	request: Request
	fields: ClearFeatureFlagOrgOverrideInput
}) {
	const actor = yield* legacy('requireUserWithRole', () =>
		requireUserWithRole(input.request, input.env, 'admin'),
	)
	const key = input.fields.key.trim()
	if (!key || !isFeatureFlagKey(key)) {
		return yield* adminOperationFailure(
			{ ok: false, error: 'Unknown or invalid feature flag key.' },
			400,
		)
	}
	const org = yield* resolveOrgBySlug(input.env.APP_DB, input.fields.orgSlug)
	if (!org) {
		return yield* adminOperationFailure(
			{ ok: false, error: 'Organization not found.' },
			404,
		)
	}

	const cleared = yield* legacy('clearFeatureFlagOrgOverride', () =>
		clearFeatureFlagOrgOverride(input.env.APP_DB, {
			key,
			orgId: org.orgId,
		}),
	)
	if (!cleared) {
		return yield* adminOperationFailure(
			{ ok: false, error: 'Organization override not found.' },
			404,
		)
	}

	const requestIp = getRequestIp(input.request) ?? undefined
	yield* Effect.forkDetach(
		legacy('logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(input.env),
				category: 'admin',
				action: 'feature_flag_clear_org_override',
				result: 'success',
				email: actor.email,
				ip: requestIp,
				path: '/admin/feature-flags',
				reason: [`key=${key}`, `target_org_id=${org.orgId}`].join(';'),
			}),
		),
		{ startImmediately: true },
	)

	return adminOperationResult({ ok: true as const })
})

export const deleteAdminStaleFeatureFlag = Effect.fn(
	'feature-flags-operations.deleteAdminStaleFeatureFlag',
)(function* (input: { env: Env; request: Request; fields: { key: string } }) {
	const actor = yield* legacy('requireUserWithRole', () =>
		requireUserWithRole(input.request, input.env, 'admin'),
	)
	const key = input.fields.key.trim()
	if (!key) {
		return yield* adminOperationFailure(
			{ ok: false, error: 'Feature flag key is required.' },
			400,
		)
	}

	const tried2 = yield* Effect.gen(function* () {
		const deleted = yield* legacy('deleteStaleFeatureFlagWithAudit', () =>
			deleteStaleFeatureFlagWithAudit({
				env: input.env,
				key,
				actorEmail: actor.email,
				ip: getRequestIp(input.request) ?? undefined,
				path: '/admin/feature-flags',
			}),
		)
		if (!deleted) {
			return {
				done: true as const,
				value: yield* adminOperationFailure(
					{ ok: false, error: 'Stale feature flag not found.' },
					404,
				),
			}
		}
		return { done: false as const }
	}).pipe(
		recoverThrown((error) =>
			Effect.gen(function* () {
				return {
					done: true as const,
					value: yield* adminOperationFailure(
						{
							ok: false,
							error:
								error instanceof Error
									? error.message
									: 'Unable to delete feature flag.',
						},
						400,
					),
				}
			}),
		),
	)
	if (tried2.done) return tried2.value

	return adminOperationResult({ ok: true as const })
})

type ResolveOverrideUserIdResult =
	| { status: 'ok'; dbUserId: number; stableUserId: string }
	| { status: 'invalid'; error: string }
	| { status: 'not_found' }

const resolveOverrideUserId = Effect.fn(
	'feature-flags-operations.resolveOverrideUserId',
)(function* (
	db: D1Database,
	fields: ClearFeatureFlagOverrideInput,
): Effect.fn.Return<ResolveOverrideUserIdResult, unknown> {
	const record = fields
	const stableUserId = parsePersonId(fields.stableUserId)
	const hasStableUserId =
		Object.hasOwn(record, 'stableUserId') && record.stableUserId != null
	const username = fields.username?.trim() || null
	const hasUsername = username !== null

	if (!hasStableUserId && !hasUsername) {
		return {
			status: 'invalid',
			error: 'Provide either stableUserId or username.',
		}
	}
	if (hasStableUserId && hasUsername) {
		return {
			status: 'invalid',
			error: 'Provide either stableUserId or username, not both.',
		}
	}

	if (hasStableUserId) {
		if (stableUserId === null) {
			return {
				status: 'invalid',
				error: 'stableUserId must be a valid stable user id.',
			}
		}
		const row = yield* d1(
			'feature-flags-operations.resolveOverrideUserId',
			() =>
				db
					.prepare(
						`SELECT id, stable_user_id FROM users WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
					)
					.bind(stableUserId)
					.first<{ id: number; stable_user_id: string }>(),
		)
		if (!row) {
			return { status: 'not_found' }
		}
		return {
			status: 'ok',
			dbUserId: row.id,
			stableUserId: row.stable_user_id,
		}
	}

	if (!username) {
		return {
			status: 'invalid',
			error: 'Provide either stableUserId or username.',
		}
	}
	const row = yield* d1('feature-flags-operations.resolveOverrideUserId', () =>
		db
			.prepare(
				`SELECT id, stable_user_id FROM users WHERE username = ?${andLiveDeletedAtSql()}`,
			)
			.bind(username)
			.first<{ id: number; stable_user_id: string }>(),
	)
	if (!row) {
		return { status: 'not_found' }
	}
	return {
		status: 'ok',
		dbUserId: row.id,
		stableUserId: row.stable_user_id,
	}
})
