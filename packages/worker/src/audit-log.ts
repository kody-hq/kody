import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Cause from 'effect/Cause'
import { toHex } from '@kody-internal/shared/hex.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'

export const auditEventCategories = [
	'account',
	'admin',
	'auth',
	'oauth',
] as const
export const auditEventResults = ['success', 'failure', 'rate_limited'] as const

export type AuditEventCategory = (typeof auditEventCategories)[number]
export type AuditEventResult = (typeof auditEventResults)[number]

type AuditEvent = {
	db: D1Database | null | undefined
	category: AuditEventCategory
	action: string
	result: AuditEventResult
	email?: string
	ip?: string
	clientId?: string
	path?: string
	reason?: string
}

export type AuditLogEntry = {
	id: number
	category: AuditEventCategory
	action: string
	result: AuditEventResult
	email_hash: string | null
	ip_hash: string | null
	client_id: string | null
	path: string | null
	reason: string | null
	timestamp: string
}

export type AuditLogQuery = {
	action?: string
	category?: AuditEventCategory
	result?: AuditEventResult
	user?: string
	emailHash?: string
	startTime?: string
	endTime?: string
	limit?: number
	page?: number
}

const defaultAuditLogLimit = 50
const maxAuditLogLimit = 100

const hashIdentifier = Effect.fn('auditLog.hashIdentifier')(function* (
	value: string,
) {
	const data = new TextEncoder().encode(value.trim().toLowerCase())
	const digest = yield* outbound(
		'auditLog.hashIdentifier.digest',
		() => crypto.subtle.digest('SHA-256', data),
		{ timeout: Duration.infinity },
	).pipe(Effect.mapError(outboundCause))
	return toHex(new Uint8Array(digest))
})

export function redactEmailRecipient(email: string) {
	const at = email.lastIndexOf('@')
	return at >= 0 ? `***@${email.slice(at + 1)}` : '***'
}

export function getRequestIp(request: Request) {
	const forwarded = request.headers.get('x-forwarded-for')
	const forwardedIp = forwarded?.split(',')[0]?.trim()
	return (
		request.headers.get('CF-Connecting-IP') ??
		(forwardedIp && forwardedIp.length > 0 ? forwardedIp : null)
	)
}

function normalizeOptionalString(value: string | undefined) {
	const trimmed = value?.trim()
	return trimmed && trimmed.length > 0 ? trimmed : undefined
}

const buildAuditPayload = Effect.fn('auditLog.buildAuditPayload')(function* (
	event: AuditEvent,
) {
	const [emailHash, ipHash] = yield* Effect.all(
		[
			event.email ? hashIdentifier(event.email) : Effect.succeed(undefined),
			event.ip ? hashIdentifier(event.ip) : Effect.succeed(undefined),
		],
		{ concurrency: 'unbounded' },
	)
	return {
		category: event.category,
		action: event.action,
		result: event.result,
		emailHash,
		ipHash,
		clientId: event.clientId,
		path: event.path,
		reason: event.reason,
		timestamp: new Date(yield* Clock.currentTimeMillis).toISOString(),
	}
})

const persistAuditEvent = Effect.fn('auditLog.persistAuditEvent')(function* (
	db: D1Database | undefined,
	payload: Effect.Success<ReturnType<typeof buildAuditPayload>>,
) {
	if (!db) return
	yield* legacy('runD1WithRetry', () =>
		runD1WithRetry(() =>
			db
				.prepare(
					`INSERT INTO audit_events (
				category,
				action,
				result,
				email_hash,
				ip_hash,
				client_id,
				path,
				reason,
				timestamp
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.bind(
					payload.category,
					payload.action,
					payload.result,
					payload.emailHash ?? null,
					payload.ipHash ?? null,
					payload.clientId ?? null,
					payload.path ?? null,
					payload.reason ?? null,
					payload.timestamp,
				)
				.run(),
		),
	)
})

export function auditDatabaseFromEnv(runtimeEnv: {
	AUDIT_DB?: D1Database
	SENTRY_ENVIRONMENT?: string
}) {
	// Generic Workers tests opt into the real audit sink explicitly so they do
	// not all need to migrate a second database unrelated to their behavior.
	return runtimeEnv.SENTRY_ENVIRONMENT === 'test'
		? undefined
		: (runtimeEnv.AUDIT_DB ?? null)
}

export const logAuditEvent = Effect.fn('auditLog.logAuditEvent')(function* (
	event: AuditEvent,
) {
	return yield* Effect.gen(function* () {
		const payload = yield* buildAuditPayload(event)
		console.info('audit-event', JSON.stringify(payload))
		if (event.db === undefined) {
			return { persisted: false, failedSinks: [] }
		}
		if (event.db === null) {
			const error = new Error('Missing required AUDIT_DB binding.')
			console.warn('audit-event-write-failed', {
				failedSinks: ['AUDIT_DB'],
				errors: [error],
			})
			return { persisted: false, failedSinks: ['AUDIT_DB'] }
		}
		return yield* persistAuditEvent(event.db, payload).pipe(
			Effect.match({
				onSuccess: () => ({
					persisted: true,
					failedSinks: [] as Array<string>,
				}),
				onFailure: (error) => {
					console.warn('audit-event-write-failed', {
						failedSinks: ['AUDIT_DB'],
						errors: [error],
					})
					return { persisted: false, failedSinks: ['AUDIT_DB'] }
				},
			}),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(() => {
				console.warn('audit-event-failed', Cause.squash(cause))
				return { persisted: false, failedSinks: ['event'] }
			}),
		),
	)
})

export const queryAuditLog = Effect.fn('auditLog.queryAuditLog')(function* (
	db: D1Database,
	query: AuditLogQuery,
) {
	const limit = Math.max(
		1,
		Math.min(Math.floor(query.limit ?? defaultAuditLogLimit), maxAuditLogLimit),
	)
	const page = Math.max(1, Math.floor(query.page ?? 1))
	const offset = (page - 1) * limit
	const where: Array<string> = []
	const bindings: Array<string | number> = []

	const action = normalizeOptionalString(query.action)
	if (action) {
		where.push('action = ?')
		bindings.push(action)
	}
	if (query.category) {
		where.push('category = ?')
		bindings.push(query.category)
	}
	if (query.result) {
		where.push('result = ?')
		bindings.push(query.result)
	}
	const emailHash = normalizeOptionalString(query.emailHash)
	const user = normalizeOptionalString(query.user)
	const resolvedEmailHash =
		emailHash ?? (user ? yield* hashIdentifier(user) : null)
	if (resolvedEmailHash) {
		where.push('email_hash = ?')
		bindings.push(resolvedEmailHash)
	}
	const startTime = normalizeOptionalString(query.startTime)
	if (startTime) {
		where.push('timestamp >= ?')
		bindings.push(startTime)
	}
	const endTime = normalizeOptionalString(query.endTime)
	if (endTime) {
		where.push('timestamp <= ?')
		bindings.push(endTime)
	}

	const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''
	const countStatement = db.prepare(
		`SELECT COUNT(*) AS total FROM audit_events ${whereSql}`,
	)
	const countQuery =
		bindings.length > 0 ? countStatement.bind(...bindings) : countStatement
	const [totalRow, rows] = yield* Effect.all(
		[
			outbound(
				'auditLog.countEvents',
				() => countQuery.first<{ total: number }>(),
				{ timeout: Duration.infinity },
			).pipe(Effect.mapError(outboundCause)),
			outbound(
				'auditLog.queryEvents',
				() =>
					db
						.prepare(
							`SELECT
					id,
					category,
					action,
					result,
					email_hash,
					ip_hash,
					client_id,
					path,
					reason,
					timestamp
				 FROM audit_events
				 ${whereSql}
				 ORDER BY timestamp DESC, id DESC
				 LIMIT ? OFFSET ?`,
						)
						.bind(...bindings, limit, offset)
						.all<AuditLogEntry>(),
				{ timeout: Duration.infinity },
			).pipe(Effect.mapError(outboundCause)),
		],
		{ concurrency: 'unbounded' },
	)

	return {
		total: totalRow?.total ?? 0,
		page,
		limit,
		events: rows.results ?? [],
	}
})
