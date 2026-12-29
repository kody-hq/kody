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
import type { OrgAccessClaim } from '#worker/orgs/oauth-grant.ts'

type DeviceAuthorizationKind = 'cli' | 'package_app' | 'account'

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
	org_access_json: string | null
	profile_id: string | null
	decided_at: number | null
	consumed_at: number | null
	/**
	 * `package_app` rows are package-app visitor sign-ins and `account` rows
	 * are full Kody account sign-ins (ADR 0094).
	 */
	kind: DeviceAuthorizationKind
	/** Short-lived grouping for sign-out only. Never a sign-in credential. */
	account_browser_id: string | null
	/**
	 * Package-app rows: the rest of the authorize request. Account rows: the
	 * requesting browser, its opening account or list, where it lands, and
	 * the ID to revoke once a sign-in has been issued. JSON either way.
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
const cancelGuard = sqlSourcesOf(deviceAuthorizationState, 'CANCEL', [
	'pending',
	'approved',
])

export function nowSeconds() {
	return Math.floor(Date.now() / 1000)
}

export async function purgeExpiredDeviceAuthorizations(
	db: D1Database,
	now = nowSeconds(),
) {
	await db.batch([
		db
			.prepare(`DELETE FROM ${table} WHERE expires_at < ?`)
			.bind(now - deviceAuthorizationRetentionSeconds),
		db
			.prepare('DELETE FROM account_device_session_links WHERE expires_at < ?')
			.bind(now),
		db
			.prepare('DELETE FROM account_device_sign_out_links WHERE expires_at < ?')
			.bind(now),
		db
			.prepare(
				'DELETE FROM revoked_account_device_browsers WHERE expires_at < ?',
			)
			.bind(now),
	])
}

/** Publish all links in one write. If sign-out committed since the page read
 * its reservations, discard the marker and start again on a fresh page. */
export async function linkAccountDeviceReservations(
	db: D1Database,
	reservations: Array<string>,
	browserId: string,
	expiresAt: number,
) {
	const others = reservations.filter((id) => id !== browserId)
	if (!others.length) return true
	const result = await db
		.prepare(
			`INSERT INTO account_device_sign_out_links (reservation_id, browser_id, expires_at)
			 SELECT value, ?, ? FROM json_each(?)
			 WHERE NOT EXISTS (
			   SELECT 1 FROM revoked_account_device_browsers
			   WHERE browser_id IN (SELECT value FROM json_each(?))
			 )
			 ON CONFLICT(reservation_id, browser_id) DO UPDATE SET
			   expires_at = MAX(expires_at, excluded.expires_at)`,
		)
		.bind(
			browserId,
			expiresAt,
			JSON.stringify(others),
			JSON.stringify([browserId, ...others]),
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

/** Only extend a link that still exists. Full sign-out revokes its session
 * and deletes the link in one transaction, so a later renewal cannot undo it. */
export async function extendAccountDeviceSessionLink(
	db: D1Database,
	personId: string,
	sessionId: string,
	expiresAt: number,
) {
	return db
		.prepare(
			`UPDATE account_device_session_links SET expires_at = MAX(expires_at, ?)
			 WHERE session_id = ? AND person_id = ? RETURNING browser_id`,
		)
		.bind(expiresAt, sessionId, personId)
		.first<string>('browser_id')
}

export async function retiredAccountDeviceBrowsers(
	db: D1Database,
	browserIds: Array<string>,
) {
	if (!browserIds.length) return new Set<string>()
	const { results } = await db
		.prepare(
			`SELECT browser_id FROM revoked_account_device_browsers
			 WHERE browser_id IN (SELECT value FROM json_each(?))`,
		)
		.bind(JSON.stringify(browserIds))
		.all<{ browser_id: string }>()
	return new Set(results.map((row) => row.browser_id))
}

export async function isAccountDeviceBrowserRetired(
	db: D1Database,
	browserId: string,
) {
	return (await retiredAccountDeviceBrowsers(db, [browserId])).has(browserId)
}

/** A code may collide. An account start may also have lost to sign-out
 * while the browser was waiting. Check that in the insert itself. */
export async function insertDeviceAuthorization(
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
		Partial<
			Pick<
				DeviceAuthorizationRow,
				'kind' | 'request_json' | 'account_browser_id'
			>
		>,
) {
	const browserId = row.kind === 'account' ? row.account_browser_id : null
	if (row.kind === 'account' && !browserId)
		throw new Error('Missing device browser')
	const activeBrowser = browserId
		? `WHERE ? > unixepoch() AND NOT EXISTS (
			SELECT 1 FROM revoked_account_device_browsers WHERE browser_id = ?
		)`
		: ''
	const result = await db
		.prepare(
			`INSERT INTO ${table} (
				id, device_code_hash, user_code, client_id, scope, resource,
				requested_org_slug, status, interval_seconds, created_at, expires_at,
				kind, request_json, account_browser_id
			)
			SELECT ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?
			${activeBrowser}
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
			browserId ?? null,
			...(browserId ? [row.expires_at, browserId] : []),
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

export async function findDeviceAuthorizationByDeviceCodeHash(
	db: D1Database,
	deviceCodeHash: string,
) {
	const row = await db
		.prepare(`SELECT * FROM ${table} WHERE device_code_hash = ?`)
		.bind(deviceCodeHash)
		.first<DeviceAuthorizationRow>()
	return row
		? { ...row, status: parseState(deviceAuthorizationState, row.status) }
		: null
}

/** A pending, unexpired request by its normalized user code. */
export async function findPendingDeviceAuthorizationByUserCode(
	db: D1Database,
	userCode: string,
	now = nowSeconds(),
) {
	const row = await db
		.prepare(
			`SELECT * FROM ${table}
			WHERE user_code = ? AND status = 'pending' AND expires_at > ?`,
		)
		.bind(userCode, now)
		.first<DeviceAuthorizationRow>()
	return row
		? { ...row, status: parseState(deviceAuthorizationState, row.status) }
		: null
}

/**
 * Records one poll against the row the caller just read. A poll sooner than
 * the stored interval is RFC 8628 `slow_down` and grows the interval by five
 * seconds. The write is conditional on the `last_polled_at` that was read, so
 * when two polls race only one counts as on time.
 */
export async function recordDevicePoll(
	db: D1Database,
	row: Pick<
		DeviceAuthorizationRow,
		'id' | 'last_polled_at' | 'interval_seconds'
	>,
	now = nowSeconds(),
): Promise<{ tooFast: boolean; intervalSeconds: number }> {
	const tooFast =
		row.last_polled_at !== null &&
		now - row.last_polled_at < row.interval_seconds
	const intervalSeconds = tooFast
		? row.interval_seconds + deviceSlowDownIncrementSeconds
		: row.interval_seconds
	const result = await db
		.prepare(
			`UPDATE ${table}
			SET interval_seconds = ?, last_polled_at = ?
			WHERE id = ? AND last_polled_at IS ?`,
		)
		.bind(intervalSeconds, now, row.id, row.last_polled_at)
		.run()
	if ((result.meta.changes ?? 0) === 0) {
		// A concurrent poll won the write; this one was too fast by definition.
		await db
			.prepare(
				`UPDATE ${table} SET interval_seconds = interval_seconds + ?
				WHERE id = ?`,
			)
			.bind(deviceSlowDownIncrementSeconds, row.id)
			.run()
		return {
			tooFast: true,
			intervalSeconds: row.interval_seconds + deviceSlowDownIncrementSeconds,
		}
	}
	return { tooFast, intervalSeconds }
}

export async function decideDeviceAuthorization(
	db: D1Database,
	input:
		| {
				id: string
				decision: 'approved'
				userId: string
				orgId: string
				orgAccess?: Exclude<OrgAccessClaim, { mode: 'selected' }>
				profileId?: string | null
		  }
		| { id: string; decision: 'denied'; userId: string },
	now = nowSeconds(),
) {
	const result = await db
		.prepare(
			`UPDATE ${table}
			SET status = ?, user_id = ?, org_id = ?, org_access_json = ?, profile_id = ?, decided_at = ?
			WHERE id = ? AND status IN ${decisionGuard} AND expires_at > ?
				AND kind = 'cli'`,
		)
		.bind(
			input.decision,
			input.userId,
			input.decision === 'approved' ? input.orgId : null,
			input.decision === 'approved'
				? JSON.stringify(
						input.orgAccess ?? { mode: 'single', orgId: input.orgId },
					)
				: null,
			input.decision === 'approved' ? (input.profileId ?? null) : null,
			now,
			input.id,
			now,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

/**
 * Records the decision on a pending package-app visitor sign-in (ADR 0094).
 * An approval stores the scopes the approver allowed; the limited device
 * turns it into a package-app authorization code when it next checks in.
 */
export async function decidePackageAppDeviceAuthorization(
	db: D1Database,
	input:
		| {
				id: string
				decision: 'approved'
				userId: string
				approvedScope: string
		  }
		| { id: string; decision: 'denied'; userId: string },
	now = nowSeconds(),
) {
	const result = await db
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
		.run()
	return (result.meta.changes ?? 0) > 0
}

/**
 * Records the decision on a pending full-account sign-in (ADR 0094). The
 * requesting browser gets a Kody session for `userId` when it next checks in.
 */
export async function decideAccountDeviceAuthorization(
	db: D1Database,
	input: { id: string; decision: 'approved' | 'denied'; userId: string },
	now = nowSeconds(),
) {
	const result = await db
		.prepare(
			`UPDATE ${table}
			SET status = ?, user_id = ?, decided_at = ?
			WHERE id = ? AND status IN ${decisionGuard} AND expires_at > ?
				AND kind = 'account'`,
		)
		.bind(input.decision, input.userId, now, input.id, now)
		.run()
	return (result.meta.changes ?? 0) > 0
}

/** Rewrites an unfinished account row's `request_json` (its remember-me). */
export async function updateAccountDeviceRequestJson(
	db: D1Database,
	input: { id: string; requestJson: string },
	now = nowSeconds(),
) {
	const result = await db
		.prepare(
			`UPDATE ${table} SET request_json = ?
			WHERE id = ? AND kind = 'account' AND status IN ('pending', 'approved')
				AND expires_at > ?`,
		)
		.bind(input.requestJson, input.id, now)
		.run()
	return (result.meta.changes ?? 0) > 0
}

/**
 * With an existing browser account, guard its replacement and the following
 * consume with the same approval and timestamp. In a D1 batch, changes() is
 * the number of rows written by the immediately preceding claim.
 */
export function prepareAccountDeviceApproval(
	db: D1Database,
	id: string,
	personId: string,
	sessionId: string,
	source: string | null,
	sessionExpiresAt: number,
) {
	const now = nowSeconds()
	// The source cookie may have gone away while the code was being approved.
	// A request that began with a saved list must still present that list.
	const eligible = `id = ? AND kind = 'account' AND user_id = ?
		AND status IN ${consumeGuard} AND expires_at > ?
		AND NOT EXISTS (
			SELECT 1 FROM revoked_account_device_browsers
			WHERE browser_id = COALESCE(${table}.account_browser_id, ${table}.id)
		)
		AND (json_extract(request_json, '$.openingSource') IS NULL
			OR json_extract(request_json, '$.openingSource') = ?)`
	const bindings = [id, personId, now, source] as const
	return {
		condition: `EXISTS (SELECT 1 FROM ${table} WHERE ${eligible})`,
		bindings,
		// A browser may sign out before it receives the new session cookie.
		// Retain the revocation ID with the request until the row is purged.
		consume: db
			.prepare(
				`UPDATE ${table} SET status = 'consumed', consumed_at = ?,
			   request_json = json_set(request_json, '$.issuedSessionId', ?)
			 WHERE ${eligible}${source ? ' AND changes() > 0' : ''}`,
			)
			.bind(now, sessionId, ...bindings),
		// A held response can outlast both the five-minute code and the
		// one-day request history. Copy only its revocation keys, and only
		// when the immediately preceding consume succeeded.
		link: db
			.prepare(
				`INSERT INTO account_device_session_links (browser_id, person_id, session_id, expires_at)
			 SELECT COALESCE(account_browser_id, id), user_id, ?, ? FROM ${table}
			 WHERE id = ? AND changes() = 1 AND kind = 'account' AND status = 'consumed'`,
			)
			.bind(sessionId, sessionExpiresAt, id),
	}
}

/** A cancellation has no denying user. A decision on the other device does. */
function cancelAccountDeviceRequests(
	db: D1Database,
	condition: string,
	bindings: ReadonlyArray<string | null>,
) {
	return db
		.prepare(
			`UPDATE ${table} SET status = 'denied', user_id = NULL, decided_at = ?
			 WHERE kind = 'account' AND ${condition} AND status IN ${cancelGuard}`,
		)
		.bind(nowSeconds(), ...bindings)
}

export function prepareAccountDeviceCancellation(
	db: D1Database,
	deviceCodeHash: string,
) {
	return cancelAccountDeviceRequests(db, 'device_code_hash = ?', [
		deviceCodeHash,
	])
}

export type AccountDeviceSignOut = {
	browserIds: Array<string>
	deviceCodeHash: string | null
	retainUntil: number
}

/** Retire the groups and cancel unconsumed codes before revoking the issued
 * sessions. Drop their links last, all in one batch. */
export function prepareAccountDeviceSignOut(
	db: D1Database,
	{ browserIds, deviceCodeHash, retainUntil }: AccountDeviceSignOut,
) {
	// The browser marker survives code replacement and completion. Also
	// follow the signed code itself for older browsers and in-flight replies.
	const groups = `SELECT value FROM json_each(?) UNION
		SELECT browser_id FROM account_device_sign_out_links
		WHERE reservation_id IN (SELECT value FROM json_each(?)) UNION
		SELECT COALESCE(account_browser_id, id) FROM ${table}
		WHERE kind = 'account' AND device_code_hash = ?`
	const match = `COALESCE(account_browser_id, id) IN (${groups})`
	const ids = JSON.stringify(browserIds)
	const bindings = [ids, ids, deviceCodeHash]
	return {
		retire: db
			.prepare(
				`INSERT INTO revoked_account_device_browsers (browser_id, expires_at)
			 SELECT value, ? FROM (${groups}) WHERE value IS NOT NULL
			 ON CONFLICT(browser_id) DO UPDATE SET
			   expires_at = MAX(expires_at, excluded.expires_at)`,
			)
			.bind(retainUntil, ...bindings),
		cancel: cancelAccountDeviceRequests(db, match, bindings),
		issued: `WITH browsers(id) AS MATERIALIZED (${groups})
		         SELECT person_id, session_id FROM account_device_session_links
		         WHERE browser_id IN (SELECT id FROM browsers)
		         UNION
		         SELECT user_id, json_extract(request_json, '$.issuedSessionId')
		         FROM ${table} WHERE kind = 'account' AND status = 'consumed'
		         AND COALESCE(account_browser_id, id) IN (SELECT id FROM browsers)
		         AND json_extract(request_json, '$.issuedSessionId') IS NOT NULL`,
		clear: db
			.prepare(
				`DELETE FROM account_device_session_links WHERE browser_id IN (${groups})`,
			)
			.bind(...bindings),
		bindings,
	}
}

/** Moves an approved row to consumed. Only one caller can win. */
export async function consumeApprovedDeviceAuthorization(
	db: D1Database,
	id: string,
	now = nowSeconds(),
) {
	const result = await db
		.prepare(
			`UPDATE ${table} SET status = 'consumed', consumed_at = ?
			WHERE id = ? AND status IN ${consumeGuard} AND expires_at > ?`,
		)
		.bind(now, id, now)
		.run()
	return (result.meta.changes ?? 0) > 0
}
