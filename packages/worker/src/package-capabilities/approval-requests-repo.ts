import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import {
	sqlSourcesOf,
	parseState,
} from '@kody-internal/shared/state-machine.ts'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import {
	packageApprovalState,
	type PackageApprovalStatus,
} from './package-approval-state.ts'

export type { PackageApprovalStatus } from './package-approval-state.ts'

const resolveGuard = sqlSourcesOf(packageApprovalState, 'APPROVE', ['pending'])

/**
 * The owner approval queue for published packages (`package_approval_requests`).
 * One table and one page serve every reason a publish waits for the owner;
 * each reason owns the shape of its `details`.
 */
export const packageApprovalReasons = [
	'credential_needs_changed',
	'went_public',
] as const

export type PackageApprovalReason = (typeof packageApprovalReasons)[number]

export type PackageApprovalRequest = {
	id: string
	packageId: string
	ownerUserId: string
	reason: PackageApprovalReason
	pendingCommit: string
	baseCommit: string | null
	details: Record<string, unknown>
	status: PackageApprovalStatus
	requestedByUserId: string | null
	resolvedByUserId: string | null
	createdAt: string
	resolvedAt: string | null
}

const columns = `id, package_id, owner_user_id, reason, pending_commit,
	base_commit, details_json, status, requested_by_user_id,
	resolved_by_user_id, created_at, resolved_at`

const decodeJsonUnknown = Schema.decodeUnknownOption(
	Schema.fromJsonString(Schema.Unknown),
)

function readDetails(value: unknown): Record<string, unknown> {
	if (typeof value !== 'string') return {}
	const parsed = decodeJsonUnknown(value)
	if (Option.isNone(parsed)) return {}
	const raw = parsed.value
	return raw && typeof raw === 'object' && !Array.isArray(raw)
		? (raw as Record<string, unknown>)
		: {}
}

function readReason(value: unknown): PackageApprovalReason {
	const reason = packageApprovalReasons.find((known) => known === value)
	if (!reason)
		throw new Error(`Unknown package approval reason: ${String(value)}`)
	return reason
}

function mapRow(row: Record<string, unknown>): PackageApprovalRequest {
	const text = (key: string) => (row[key] == null ? null : String(row[key]))
	return {
		id: String(row['id']),
		packageId: String(row['package_id']),
		ownerUserId: String(row['owner_user_id']),
		reason: readReason(row['reason']),
		pendingCommit: String(row['pending_commit']),
		baseCommit: text('base_commit'),
		details: readDetails(row['details_json']),
		status: parseState(packageApprovalState, row['status']),
		requestedByUserId: text('requested_by_user_id'),
		resolvedByUserId: text('resolved_by_user_id'),
		createdAt: String(row['created_at']),
		resolvedAt: text('resolved_at'),
	}
}

/**
 * Records a pending request, replacing any pending one for the same package
 * and reason. Asking again for the same commit and base returns the existing
 * request unless a new sealed upload replaces its continuation.
 */
export const enqueuePackageApprovalRequest = Effect.fn(
	'package-capabilities.approval-requests-repo.enqueuePackageApprovalRequest',
)(function* (
	db: D1Database,
	input: {
		packageId: string
		ownerUserId: string
		reason: PackageApprovalReason
		pendingCommit: string
		baseCommit: string | null
		details: Record<string, unknown>
		requestedByUserId: string | null
		replaceSameCommitDetails?: boolean
		now?: string
	},
) {
	const existing = yield* getPendingPackageApprovalRequest(db, input)
	if (
		existing &&
		existing.pendingCommit === input.pendingCommit &&
		existing.baseCommit === input.baseCommit
	) {
		if (input.replaceSameCommitDetails) {
			const update = yield* d1('package-approval-requests.update-details', () =>
				db
					.prepare(
						`UPDATE package_approval_requests SET details_json = ?
					WHERE id = ? AND status = 'pending' AND details_json <> ?`,
					)
					.bind(
						JSON.stringify(input.details),
						existing.id,
						JSON.stringify(input.details),
					)
					.run(),
			)
			if (update.meta.changes) return { ...existing, details: input.details }
		}
		return existing
	}
	const now = input.now ?? DateTime.formatIso(yield* DateTime.now)
	const id = crypto.randomUUID()
	const [, inserted] = yield* d1('package-approval-requests.enqueue', () =>
		db.batch([
			db
				.prepare(
					`UPDATE package_approval_requests
				SET status = 'superseded', resolved_at = ?
				WHERE package_id = ? AND owner_user_id = ? AND reason = ?
					AND status IN ${resolveGuard}`,
				)
				.bind(now, input.packageId, input.ownerUserId, input.reason),
			db
				.prepare(
					`INSERT OR IGNORE INTO package_approval_requests (
					id, package_id, owner_user_id, reason, pending_commit, base_commit,
					details_json, status, requested_by_user_id, created_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
				)
				.bind(
					id,
					input.packageId,
					input.ownerUserId,
					input.reason,
					input.pendingCommit,
					input.baseCommit,
					JSON.stringify(input.details),
					input.requestedByUserId,
					now,
				),
		]),
	)
	// A concurrent publish won the one pending slot; its request stands.
	if ((inserted?.meta.changes ?? 0) === 0) {
		const winner = yield* getPendingPackageApprovalRequest(db, input)
		if (winner) return winner
		return yield* Effect.fail(
			new Error('Could not record the package approval request.'),
		)
	}
	return {
		id,
		packageId: input.packageId,
		ownerUserId: input.ownerUserId,
		reason: input.reason,
		pendingCommit: input.pendingCommit,
		baseCommit: input.baseCommit,
		details: input.details,
		status: 'pending' as const,
		requestedByUserId: input.requestedByUserId,
		resolvedByUserId: null,
		createdAt: now,
		resolvedAt: null,
	} satisfies PackageApprovalRequest
})

/**
 * Sets or clears one boolean detail flag on a request that is still pending.
 * False when the request was no longer pending.
 */
export const setPendingPackageApprovalRequestFlag = Effect.fn(
	'package-capabilities.approval-requests-repo.setPendingPackageApprovalRequestFlag',
)(function* (
	db: D1Database,
	input: { id: string; key: string; value: boolean },
) {
	const path = `$.${input.key}`
	const statement = input.value
		? db
				.prepare(
					`UPDATE package_approval_requests
					SET details_json = json_set(coalesce(details_json, '{}'), ?, json('true'))
					WHERE id = ? AND status = 'pending'`,
				)
				.bind(path, input.id)
		: db
				.prepare(
					`UPDATE package_approval_requests
					SET details_json = json_remove(coalesce(details_json, '{}'), ?)
					WHERE id = ? AND status = 'pending'`,
				)
				.bind(path, input.id)
	const result = yield* d1('package-approval-requests.set-flag', () =>
		statement.run(),
	)
	return (result.meta.changes ?? 0) > 0
})

export const getPendingPackageApprovalRequest = Effect.fn(
	'package-capabilities.approval-requests-repo.getPendingPackageApprovalRequest',
)(function* (
	db: D1Database,
	input: {
		packageId: string
		ownerUserId: string
		reason: PackageApprovalReason
	},
) {
	const row = yield* d1('package-approval-requests.get-pending', () =>
		db
			.prepare(
				`SELECT ${columns} FROM package_approval_requests
			WHERE package_id = ? AND owner_user_id = ? AND reason = ?
				AND status = 'pending'
			LIMIT 1`,
			)
			.bind(input.packageId, input.ownerUserId, input.reason)
			.first<Record<string, unknown>>(),
	)
	return row ? mapRow(row) : null
})

/** The most recently approved request for one package and reason. */
export const getLatestApprovedPackageApprovalRequest = Effect.fn(
	'package-capabilities.approval-requests-repo.getLatestApprovedPackageApprovalRequest',
)(function* (
	db: D1Database,
	input: {
		packageId: string
		ownerUserId: string
		reason: PackageApprovalReason
	},
) {
	const row = yield* d1('package-approval-requests.get-latest-approved', () =>
		db
			.prepare(
				`SELECT ${columns} FROM package_approval_requests
			WHERE package_id = ? AND owner_user_id = ? AND reason = ?
				AND status = 'approved'
			ORDER BY resolved_at DESC, created_at DESC
			LIMIT 1`,
			)
			.bind(input.packageId, input.ownerUserId, input.reason)
			.first<Record<string, unknown>>(),
	)
	return row ? mapRow(row) : null
})

export const listPendingPackageApprovalRequests = Effect.fn(
	'package-capabilities.approval-requests-repo.listPendingPackageApprovalRequests',
)(function* (
	db: D1Database,
	input: { packageId: string; ownerUserId: string },
) {
	const { results } = yield* d1('package-approval-requests.list-pending', () =>
		db
			.prepare(
				`SELECT ${columns} FROM package_approval_requests
			WHERE package_id = ? AND owner_user_id = ? AND status = 'pending'
			ORDER BY created_at, id`,
			)
			.bind(input.packageId, input.ownerUserId)
			.all<Record<string, unknown>>(),
	)
	return results.map(mapRow)
})

/** Every pending request addressed to one owner, oldest first. */
export const listPendingPackageApprovalRequestsForOwner = Effect.fn(
	'package-capabilities.approval-requests-repo.listPendingPackageApprovalRequestsForOwner',
)(function* (db: D1Database, input: { ownerUserId: string }) {
	const { results } = yield* d1(
		'package-approval-requests.list-pending-for-owner',
		() =>
			db
				.prepare(
					`SELECT ${columns} FROM package_approval_requests
			WHERE owner_user_id = ? AND status = 'pending'
			ORDER BY created_at, id`,
				)
				.bind(input.ownerUserId)
				.all<Record<string, unknown>>(),
	)
	return results.map(mapRow)
})

/** One request addressed to an owner, whatever package it is for. */
export const getPackageApprovalRequestForOwner = Effect.fn(
	'package-capabilities.approval-requests-repo.getPackageApprovalRequestForOwner',
)(function* (db: D1Database, input: { id: string; ownerUserId: string }) {
	const row = yield* d1('package-approval-requests.get-for-owner', () =>
		db
			.prepare(
				`SELECT ${columns} FROM package_approval_requests
			WHERE id = ? AND owner_user_id = ?
			LIMIT 1`,
			)
			.bind(input.id, input.ownerUserId)
			.first<Record<string, unknown>>(),
	)
	return row ? mapRow(row) : null
})

export const getPackageApprovalRequest = Effect.fn(
	'package-capabilities.approval-requests-repo.getPackageApprovalRequest',
)(function* (
	db: D1Database,
	input: { id: string; packageId: string; ownerUserId: string },
) {
	const row = yield* d1('package-approval-requests.get', () =>
		db
			.prepare(
				`SELECT ${columns} FROM package_approval_requests
			WHERE id = ? AND package_id = ? AND owner_user_id = ?
			LIMIT 1`,
			)
			.bind(input.id, input.packageId, input.ownerUserId)
			.first<Record<string, unknown>>(),
	)
	return row ? mapRow(row) : null
})

/** Resolves a pending request; false when it was no longer pending. */
export const resolvePackageApprovalRequest = Effect.fn(
	'package-capabilities.approval-requests-repo.resolvePackageApprovalRequest',
)(function* (
	db: D1Database,
	input: {
		id: string
		status: Exclude<PackageApprovalStatus, 'pending'>
		resolvedByUserId: string | null
		now?: string
	},
) {
	const resolvedAt = input.now ?? DateTime.formatIso(yield* DateTime.now)
	const result = yield* d1('package-approval-requests.resolve', () =>
		db
			.prepare(
				`UPDATE package_approval_requests
			SET status = ?, resolved_by_user_id = ?, resolved_at = ?
			WHERE id = ? AND status IN ${resolveGuard}`,
			)
			.bind(input.status, input.resolvedByUserId, resolvedAt, input.id)
			.run(),
	)
	return (result.meta.changes ?? 0) > 0
})
