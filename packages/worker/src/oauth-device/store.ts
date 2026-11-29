import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import {
	sqlSourcesOf,
	parseState,
} from '@kody-internal/shared/state-machine.ts'
import {
	deviceAuthorizationRetentionSeconds,
	deviceSlowDownIncrementSeconds,
} from './device-grant.ts'

import {
	deviceAuthorizationState,
	type DeviceAuthorizationStatus,
} from './device-authorization-state.ts'
export type { DeviceAuthorizationStatus } from './device-authorization-state.ts'

export type DeviceAuthorizationKind = 'cli' | 'package_app' | 'account'

export type DeviceAuthorizationRow = {
	id: string
	device_code_hash: string
	user_code: string
	client_id: string
	scope: string
	resource: string
	requested_org_slug: string | null
	status: DeviceAuthorizationStatus
	interval_seconds: number
	created_at: number
	expires_at: number
	last_polled_at: number | null
	user_id: string | null
	org_id: string | null
	decided_at: number | null
	consumed_at: number | null
	/**
	 * `package_app` rows are package-app visitor sign-ins and `account` rows
	 * are full Kody account sign-ins (ADR 0094).
	 */
	kind: DeviceAuthorizationKind
	/**
	 * Package-app rows: the rest of the authorize request. Account rows: the
	 * requesting browser and where it lands. JSON either way.
	 */
	request_json: string | null
	/** Package-app rows only: the scopes the approver allowed. */
	approved_scope: string | null
}

const table = 'oauth_device_authorizations'
const decisionGuard = sqlSourcesOf(deviceAuthorizationState, 'APPROVE', [
	'pending',
])
const consumeGuard = sqlSourcesOf(deviceAuthorizationState, 'CONSUME', [
	'approved',
])

export const nowSeconds = Effect.fn('store.nowSeconds')(function* () {
	return Math.floor((yield* Clock.currentTimeMillis) / 1000)
})

export const purgeExpiredDeviceAuthorizations = Effect.fn(
	'store.purgeExpiredDeviceAuthorizations',
)(function* (db: D1Database, nowOverride?: number) {
	const now = nowOverride ?? (yield* nowSeconds())
	yield* d1('store.purgeExpiredDeviceAuthorizations.run', () =>
		db
			.prepare(`DELETE FROM ${table} WHERE expires_at < ?`)
			.bind(now - deviceAuthorizationRetentionSeconds)
			.run(),
	).pipe(Effect.mapError(outboundCause))
})

/** Inserts a pending row; returns false when the user_code collided. */
export const insertDeviceAuthorization = Effect.fn(
	'store.insertDeviceAuthorization',
)(function* (
	db: D1Database,
	row: Pick<
		DeviceAuthorizationRow,
		| 'id'
		| 'device_code_hash'
		| 'user_code'
		| 'client_id'
		| 'scope'
		| 'resource'
		| 'requested_org_slug'
		| 'interval_seconds'
		| 'created_at'
		| 'expires_at'
	> &
		Partial<Pick<DeviceAuthorizationRow, 'kind' | 'request_json'>>,
) {
	const result = yield* d1('store.insertDeviceAuthorization.run', () =>
		db
			.prepare(
				`INSERT INTO ${table} (
				id, device_code_hash, user_code, client_id, scope, resource,
				requested_org_slug, status, interval_seconds, created_at, expires_at,
				kind, request_json
			)
			VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)
			ON CONFLICT (user_code) DO NOTHING`,
			)
			.bind(
				row.id,
				row.device_code_hash,
				row.user_code,
				row.client_id,
				row.scope,
				row.resource,
				row.requested_org_slug,
				row.interval_seconds,
				row.created_at,
				row.expires_at,
				row.kind ?? 'cli',
				row.request_json ?? null,
			)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	return (result.meta.changes ?? 0) > 0
})

export const findDeviceAuthorizationByDeviceCodeHash = Effect.fn(
	'store.findDeviceAuthorizationByDeviceCodeHash',
)(function* (db: D1Database, deviceCodeHash: string) {
	const row = yield* d1(
		'store.findDeviceAuthorizationByDeviceCodeHash.first',
		() =>
			db
				.prepare(`SELECT * FROM ${table} WHERE device_code_hash = ?`)
				.bind(deviceCodeHash)
				.first<DeviceAuthorizationRow>(),
	).pipe(Effect.mapError(outboundCause))
	return row
		? { ...row, status: parseState(deviceAuthorizationState, row.status) }
		: null
})

/** A pending, unexpired request by its normalized user code. */
export const findPendingDeviceAuthorizationByUserCode = Effect.fn(
	'store.findPendingDeviceAuthorizationByUserCode',
)(function* (db: D1Database, userCode: string, nowOverride?: number) {
	const now = nowOverride ?? (yield* nowSeconds())
	const row = yield* d1(
		'store.findPendingDeviceAuthorizationByUserCode.first',
		() =>
			db
				.prepare(
					`SELECT * FROM ${table}
			WHERE user_code = ? AND status = 'pending' AND expires_at > ?`,
				)
				.bind(userCode, now)
				.first<DeviceAuthorizationRow>(),
	).pipe(Effect.mapError(outboundCause))
	return row
		? { ...row, status: parseState(deviceAuthorizationState, row.status) }
		: null
})

/**
 * Records one poll against the row the caller just read. A poll sooner than
 * the stored interval is RFC 8628 `slow_down` and grows the interval by five
 * seconds. The write is conditional on the `last_polled_at` that was read, so
 * when two polls race only one counts as on time.
 */
export const recordDevicePoll = Effect.fn('store.recordDevicePoll')(function* (
	db: D1Database,
	row: Pick<
		DeviceAuthorizationRow,
		'id' | 'last_polled_at' | 'interval_seconds'
	>,
	nowOverride?: number,
): Effect.fn.Return<{ tooFast: boolean; intervalSeconds: number }, unknown> {
	const now = nowOverride ?? (yield* nowSeconds())
	const tooFast =
		row.last_polled_at !== null &&
		now - row.last_polled_at < row.interval_seconds
	const intervalSeconds = tooFast
		? row.interval_seconds + deviceSlowDownIncrementSeconds
		: row.interval_seconds
	const result = yield* d1('store.recordDevicePoll.run', () =>
		db
			.prepare(
				`UPDATE ${table}
			SET interval_seconds = ?, last_polled_at = ?
			WHERE id = ? AND last_polled_at IS ?`,
			)
			.bind(intervalSeconds, now, row.id, row.last_polled_at)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	if ((result.meta.changes ?? 0) === 0) {
		// A concurrent poll won the write; this one was too fast by definition.
		yield* d1('store.recordDevicePoll.run', () =>
			db
				.prepare(
					`UPDATE ${table} SET interval_seconds = interval_seconds + ?
				WHERE id = ?`,
				)
				.bind(deviceSlowDownIncrementSeconds, row.id)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		return {
			tooFast: true,
			intervalSeconds: row.interval_seconds + deviceSlowDownIncrementSeconds,
		}
	}
	return { tooFast, intervalSeconds }
})

export const decideDeviceAuthorization = Effect.fn(
	'store.decideDeviceAuthorization',
)(function* (
	db: D1Database,
	input:
		| { id: string; decision: 'approved'; userId: string; orgId: string }
		| { id: string; decision: 'denied'; userId: string },
	nowOverride?: number,
) {
	const now = nowOverride ?? (yield* nowSeconds())
	const result = yield* d1('store.decideDeviceAuthorization.run', () =>
		db
			.prepare(
				`UPDATE ${table}
			SET status = ?, user_id = ?, org_id = ?, decided_at = ?
			WHERE id = ? AND status IN ${decisionGuard} AND expires_at > ?
				AND kind = 'cli'`,
			)
			.bind(
				input.decision,
				input.userId,
				input.decision === 'approved' ? input.orgId : null,
				now,
				input.id,
				now,
			)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	return (result.meta.changes ?? 0) > 0
})

/**
 * Records the decision on a pending package-app visitor sign-in (ADR 0094).
 * An approval stores the scopes the approver allowed; the limited device
 * turns it into a package-app authorization code when it next checks in.
 */
export const decidePackageAppDeviceAuthorization = Effect.fn(
	'store.decidePackageAppDeviceAuthorization',
)(function* (
	db: D1Database,
	input:
		| {
				id: string
				decision: 'approved'
				userId: string
				approvedScope: string
		  }
		| { id: string; decision: 'denied'; userId: string },
	nowOverride?: number,
) {
	const now = nowOverride ?? (yield* nowSeconds())
	const result = yield* d1(
		'store.decidePackageAppDeviceAuthorization.run',
		() =>
			db
				.prepare(
					`UPDATE ${table}
			SET status = ?, user_id = ?, approved_scope = ?, decided_at = ?
			WHERE id = ? AND status IN ${decisionGuard} AND expires_at > ?
				AND kind = 'package_app'`,
				)
				.bind(
					input.decision,
					input.userId,
					input.decision === 'approved' ? input.approvedScope : null,
					now,
					input.id,
					now,
				)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	return (result.meta.changes ?? 0) > 0
})

/**
 * Records the decision on a pending full-account sign-in (ADR 0094). The
 * requesting browser gets a Kody session for `userId` when it next checks in.
 */
export const decideAccountDeviceAuthorization = Effect.fn(
	'store.decideAccountDeviceAuthorization',
)(function* (
	db: D1Database,
	input: { id: string; decision: 'approved' | 'denied'; userId: string },
	nowOverride?: number,
) {
	const now = nowOverride ?? (yield* nowSeconds())
	const result = yield* d1('store.decideAccountDeviceAuthorization.run', () =>
		db
			.prepare(
				`UPDATE ${table}
			SET status = ?, user_id = ?, decided_at = ?
			WHERE id = ? AND status IN ${decisionGuard} AND expires_at > ?
				AND kind = 'account'`,
			)
			.bind(input.decision, input.userId, now, input.id, now)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	return (result.meta.changes ?? 0) > 0
})

/** Rewrites an unfinished account row's `request_json` (its remember-me). */
export const updateAccountDeviceRequestJson = Effect.fn(
	'store.updateAccountDeviceRequestJson',
)(function* (
	db: D1Database,
	input: { id: string; requestJson: string },
	nowOverride?: number,
) {
	const now = nowOverride ?? (yield* nowSeconds())
	const result = yield* d1('store.updateAccountDeviceRequestJson.run', () =>
		db
			.prepare(
				`UPDATE ${table} SET request_json = ?
			WHERE id = ? AND kind = 'account' AND status IN ('pending', 'approved')
				AND expires_at > ?`,
			)
			.bind(input.requestJson, input.id, now)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	return (result.meta.changes ?? 0) > 0
})

/** Moves an approved row to consumed. Only one caller can win. */
export const consumeApprovedDeviceAuthorization = Effect.fn(
	'store.consumeApprovedDeviceAuthorization',
)(function* (db: D1Database, id: string, nowOverride?: number) {
	const now = nowOverride ?? (yield* nowSeconds())
	const result = yield* d1('store.consumeApprovedDeviceAuthorization.run', () =>
		db
			.prepare(
				`UPDATE ${table} SET status = 'consumed', consumed_at = ?
			WHERE id = ? AND status IN ${consumeGuard} AND expires_at > ?`,
			)
			.bind(now, id, now)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	return (result.meta.changes ?? 0) > 0
})
