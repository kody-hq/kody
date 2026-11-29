// effect-edge: Cloudflare waitUntil takes a Promise
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	d1,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import { isResourceChangeAuditAction } from '#worker/resource-events/projection.ts'

/**
 * What caused a change: the package whose run made it, and how many resource
 * change events led to that run. Kept in the outbox payload only, so resource
 * change events never reach the package that caused them and chains stop.
 */
export type OrgAuditCause = {
	packageId: string | null
	resourceEventDepth: number
}

export type OrgAuditWriter = {
	appDb: D1Database
	db: D1Database
	actorUserId: string | null
	actorUsername: string | null
	credentialKind: string | null
	credentialId: string | null
	/** The profile the actor ran as (ADR 0092), for its creator grant. */
	actorProfileId?: string | null
	/** That profile's chain when the change was made: ids, root first. */
	actorProfileChain?: ReadonlyArray<string> | null
	/** Set when a package run made the change. */
	cause?: OrgAuditCause | null
	/**
	 * The full worker env, when the writer has it: a newly inserted audit row
	 * then emits its resource change event. Writers without it emit nothing.
	 */
	env?: Env
}

export type OrgAuditOutboxPayload = {
	id: string
	orgId: string
	action: string
	result: 'success' | 'failure' | 'denied'
	actorUserId: string | null
	actorUsername: string | null
	credentialKind: string | null
	credentialId: string | null
	resourceType: string | null
	resourceId: string | null
	targetUserId: string | null
	detailsJson: string | null
	ipHash: string | null
	createdAt: string
	/** Outbox only; never written to AUDIT_DB. */
	cause?: OrgAuditCause | null
}

export type OrgAuditOutboxPlan = {
	outboxId: string
	payload: OrgAuditOutboxPayload
}

export type OrgAuditOutboxEvent = {
	orgId: string
	action: string
	resourceType?: string | null
	resourceId?: string | null
	targetUserId?: string | null
	details?: Record<string, unknown>
}

function serializeDetails(
	event: OrgAuditOutboxEvent,
	writer?: Pick<OrgAuditWriter, 'actorProfileId' | 'actorProfileChain'>,
): string | null {
	const profileId = writer?.actorProfileId?.trim() || null
	if (!profileId) {
		return event.details === undefined ? null : JSON.stringify(event.details)
	}
	const chain = writer?.actorProfileChain?.length
		? [...writer.actorProfileChain]
		: [profileId]
	return JSON.stringify({
		...event.details,
		actingProfile: { id: profileId, chain },
	})
}

export const buildOrgAuditOutboxPayload = Effect.fn(
	'orgs/org-audit-outbox.buildOrgAuditOutboxPayload',
)(function* (
	writer: OrgAuditWriter,
	event: OrgAuditOutboxEvent,
): Effect.fn.Return<OrgAuditOutboxPayload, unknown> {
	const createdAt = new Date(yield* Clock.currentTimeMillis).toISOString()
	return {
		id: crypto.randomUUID(),
		orgId: event.orgId,
		action: event.action,
		result: 'success',
		actorUserId: writer.actorUserId,
		actorUsername: writer.actorUsername,
		credentialKind: writer.credentialKind,
		credentialId: writer.credentialId,
		resourceType: event.resourceType ?? null,
		resourceId: event.resourceId ?? null,
		targetUserId: event.targetUserId ?? null,
		detailsJson: serializeDetails(event, writer),
		ipHash: null,
		createdAt,
		...(writer.cause ? { cause: writer.cause } : {}),
	}
})

export const planOrgAuditOutbox = Effect.fn(
	'orgs/org-audit-outbox.planOrgAuditOutbox',
)(function* (
	writer: OrgAuditWriter,
	event: OrgAuditOutboxEvent,
): Effect.fn.Return<OrgAuditOutboxPlan, unknown> {
	const payload = yield* buildOrgAuditOutboxPayload(writer, event)
	return { outboxId: payload.id, payload }
})

/**
 * With `onlyIfChanged`, the row is written only when the statement run just
 * before it in the same batch changed a row (SQLite `changes()`).
 */
export function orgAuditOutboxInsertStatement(
	appDb: D1Database,
	plan: OrgAuditOutboxPlan,
	options: { onlyIfChanged?: boolean } = {},
) {
	return appDb
		.prepare(
			options.onlyIfChanged
				? `INSERT INTO org_audit_outbox (id, org_id, payload_json, created_at)
			 SELECT ?, ?, ?, ? WHERE changes() > 0`
				: `INSERT INTO org_audit_outbox (id, org_id, payload_json, created_at)
			 VALUES (?, ?, ?, ?)`,
		)
		.bind(
			plan.payload.id,
			plan.payload.orgId,
			JSON.stringify(plan.payload),
			plan.payload.createdAt,
		)
}

export const parseOrgAuditOutboxPayload = Effect.fn(
	'orgs/org-audit-outbox.parseOrgAuditOutboxPayload',
)(function* (
	raw: string,
): Effect.fn.Return<OrgAuditOutboxPayload | null, unknown> {
	return yield* Effect.gen(function* () {
		const parsed = JSON.parse(raw) as OrgAuditOutboxPayload
		if (
			typeof parsed.id !== 'string' ||
			typeof parsed.orgId !== 'string' ||
			typeof parsed.action !== 'string' ||
			typeof parsed.result !== 'string' ||
			typeof parsed.createdAt !== 'string'
		) {
			return null
		}
		return parsed
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				void cause

				return null
			}),
		),
	)
})

export type OrgAuditOutboxDeliveryResult = 'inserted' | 'already_exists'

export const deliverOrgAuditOutboxPayload = Effect.fn(
	'orgs/org-audit-outbox.deliverOrgAuditOutboxPayload',
)(function* (
	auditDb: D1Database,
	payload: OrgAuditOutboxPayload,
): Effect.fn.Return<OrgAuditOutboxDeliveryResult, unknown> {
	const insert = yield* d1(
		'orgs/org-audit-outbox.deliverOrgAuditOutboxPayload.run',
		() =>
			auditDb
				.prepare(
					`INSERT OR IGNORE INTO org_audit_events (
					id, org_id, actor_user_id, actor_username, credential_kind,
					credential_id, action, resource_type, resource_id, target_user_id,
					result, details_json, ip_hash, created_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.bind(
					payload.id,
					payload.orgId,
					payload.actorUserId,
					payload.actorUsername,
					payload.credentialKind,
					payload.credentialId,
					payload.action,
					payload.resourceType,
					payload.resourceId,
					payload.targetUserId,
					payload.result,
					payload.detailsJson,
					payload.ipHash,
					payload.createdAt,
				)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	if ((insert.meta?.changes ?? 0) > 0) return 'inserted'
	const existing = yield* d1(
		'orgs/org-audit-outbox.deliverOrgAuditOutboxPayload.first',
		() =>
			auditDb
				.prepare(`SELECT 1 AS ok FROM org_audit_events WHERE id = ?`)
				.bind(payload.id)
				.first<{ ok: number }>(),
	).pipe(Effect.mapError(outboundCause))
	if (existing?.ok) return 'already_exists'
	return yield* Effect.fail(
		new Error(`org_audit_outbox_delivery_failed:${payload.id}`),
	)
})

const deleteOrgAuditOutboxRow = Effect.fn(
	'orgs/org-audit-outbox.deleteOrgAuditOutboxRow',
)(function* (appDb: D1Database, outboxId: string) {
	yield* d1('orgs/org-audit-outbox.deleteOrgAuditOutboxRow.run', () =>
		appDb
			.prepare(`DELETE FROM org_audit_outbox WHERE id = ?`)
			.bind(outboxId)
			.run(),
	).pipe(Effect.mapError(outboundCause))
})

/**
 * Inserts into AUDIT_DB and removes the outbox row. Returns false when AUDIT_DB
 * is unavailable so a scheduled drain can retry. Re-reads the outbox payload
 * before insert so a concurrent user-purge redaction is not lost.
 */
export const tryDeliverOrgAuditOutboxPlan = Effect.fn(
	'orgs/org-audit-outbox.tryDeliverOrgAuditOutboxPlan',
)(function* (
	writer: OrgAuditWriter,
	plan: OrgAuditOutboxPlan,
): Effect.fn.Return<boolean, unknown> {
	return yield* Effect.gen(function* () {
		const live = yield* d1(
			'orgs/org-audit-outbox.tryDeliverOrgAuditOutboxPlan.first',
			() =>
				writer.appDb
					.prepare(`SELECT payload_json FROM org_audit_outbox WHERE id = ?`)
					.bind(plan.outboxId)
					.first<{ payload_json: string }>(),
		).pipe(Effect.mapError(outboundCause))
		if (!live) return true
		const payload =
			(yield* parseOrgAuditOutboxPayload(live.payload_json)) ?? plan.payload
		const delivery = yield* deliverOrgAuditOutboxPayload(writer.db, payload)
		if (delivery === 'inserted' || delivery === 'already_exists') {
			// Only the delivery that inserted the row emits, so a retried or
			// concurrent drain never emits the same change twice. It emits
			// before the outbox delete: a retry after a failed delete sees
			// `already_exists` and would never emit.
			if (delivery === 'inserted') {
				yield* scheduleResourceChangeEvent(writer.env, payload)
			}
			yield* deleteOrgAuditOutboxRow(writer.appDb, plan.outboxId)
			return true
		}
		return false
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				void cause

				return false
			}),
		),
	)
})

/**
 * Emit the resource change event for a newly inserted, successful audit row
 * after the response. Best-effort: delivery failures are logged in
 * `resource-events/dispatch.ts` and never fail the change.
 */
const scheduleResourceChangeEvent = Effect.fn(
	'orgs/org-audit-outbox.scheduleResourceChangeEvent',
)(function* (env: Env | undefined, payload: OrgAuditOutboxPayload) {
	if (!env || payload.result !== 'success') return undefined
	if (!isResourceChangeAuditAction(payload.action)) return undefined
	const logFailure = (error: unknown) => {
		console.error('resource-change-event-failed', {
			action: payload.action,
			auditId: payload.id,
			error,
		})
	}
	yield* Effect.gen(function* () {
		// Loaded lazily so plain Node tools that import the audit outbox (the
		// CLI OpenAPI generator) do not need the Workers runtime.
		const { waitUntil } = yield* outbound(
			'orgs/org-audit-outbox.scheduleResourceChangeEvent.import',
			() => import('cloudflare:workers'),
			{ timeout: outboundTimeoutMs.http },
		).pipe(Effect.mapError(outboundCause))
		waitUntil(
			runEdge(
				Effect.gen(function* () {
					const { dispatchResourceChangeEvent } = yield* outbound(
						'orgs/org-audit-outbox.scheduleResourceChangeEvent.importDispatch',
						() => import('#worker/resource-events/dispatch.ts'),
						{ timeout: outboundTimeoutMs.http },
					).pipe(Effect.mapError(outboundCause))
					yield* legacy(
						'orgs/org-audit-outbox.dispatchResourceChangeEvent',
						() => dispatchResourceChangeEvent({ env, payload }),
					)
				}).pipe(Effect.catch((error) => Effect.sync(() => logFailure(error)))),
			),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				logFailure(error)
			}),
		),
	)
})

export const redactOrgAuditOutboxActorIdsForDeletedUser = Effect.fn(
	'orgs/org-audit-outbox.redactOrgAuditOutboxActorIdsForDeletedUser',
)(function* (input: { appDb: D1Database; userId: string }) {
	yield* d1(
		'orgs/org-audit-outbox.redactOrgAuditOutboxActorIdsForDeletedUser.run',
		() =>
			input.appDb
				.prepare(
					`UPDATE org_audit_outbox
				 SET payload_json = json_set(payload_json, '$.actorUserId', 'deleted-user')
				 WHERE json_extract(payload_json, '$.actorUserId') = ?`,
				)
				.bind(input.userId)
				.run(),
	).pipe(Effect.mapError(outboundCause))
})

export const enqueueOrgAuditOutbox = Effect.fn(
	'orgs/org-audit-outbox.enqueueOrgAuditOutbox',
)(function* (
	writer: OrgAuditWriter,
	event: OrgAuditOutboxEvent,
): Effect.fn.Return<OrgAuditOutboxPlan, unknown> {
	const plan = yield* planOrgAuditOutbox(writer, event)
	yield* d1('orgs/org-audit-outbox.enqueueOrgAuditOutbox.run', () =>
		orgAuditOutboxInsertStatement(writer.appDb, plan).run(),
	).pipe(Effect.mapError(outboundCause))
	return plan
})

export const commitOrgAuditOutbox = Effect.fn(
	'orgs/org-audit-outbox.commitOrgAuditOutbox',
)(function* (writer: OrgAuditWriter, plan: OrgAuditOutboxPlan) {
	yield* tryDeliverOrgAuditOutboxPlan(writer, plan)
})

const drainBatchSize = 50
const drainTimeBudgetMs = 10_000

export const drainOrgAuditOutbox = Effect.fn(
	'orgs/org-audit-outbox.drainOrgAuditOutbox',
)(function* (input: {
	env: Pick<Env, 'APP_DB' | 'AUDIT_DB'> & Partial<Env>
	now?: Date
	clock?: () => number
	limit?: number
}) {
	const auditDb = input.env.AUDIT_DB
	if (!auditDb) {
		return {
			status: 'skipped' as const,
			reason: 'audit_db_unconfigured',
			delivered: 0,
			remaining: 0,
			errors: 0,
		}
	}
	const writer: OrgAuditWriter = {
		appDb: input.env.APP_DB,
		db: auditDb,
		actorUserId: null,
		actorUsername: null,
		credentialKind: null,
		credentialId: null,
		// A row the drain delivers still emits its resource change event.
		env: input.env as Env,
	}
	const startedAt = (input.clock ?? Date.now)()
	const deadline = startedAt + drainTimeBudgetMs
	const batchLimit = input.limit ?? drainBatchSize
	let delivered = 0
	let errors = 0
	// Advance past rows already attempted in this drain so a batch of
	// malformed or temporarily failed rows cannot starve later ones.
	let cursor: { createdAt: string; id: string } | null = null
	type OutboxDrainRow = {
		id: string
		payload_json: string
		created_at: string
	}

	while ((input.clock ?? Date.now)() < deadline) {
		const rows: { results: Array<OutboxDrainRow> } = cursor
			? yield* d1('orgs/org-audit-outbox.drainOrgAuditOutbox.all', () =>
					input.env.APP_DB.prepare(
						`SELECT id, payload_json, created_at
					 FROM org_audit_outbox
					 WHERE (created_at > ? OR (created_at = ? AND id > ?))
					 ORDER BY created_at ASC, id ASC
					 LIMIT ?`,
					)
						.bind(cursor!.createdAt, cursor!.createdAt, cursor!.id, batchLimit)
						.all<OutboxDrainRow>(),
				).pipe(Effect.mapError(outboundCause))
			: yield* d1('orgs/org-audit-outbox.drainOrgAuditOutbox.all', () =>
					input.env.APP_DB.prepare(
						`SELECT id, payload_json, created_at
					 FROM org_audit_outbox
					 ORDER BY created_at ASC, id ASC
					 LIMIT ?`,
					)
						.bind(batchLimit)
						.all<OutboxDrainRow>(),
				).pipe(Effect.mapError(outboundCause))
		if (rows.results.length === 0) break
		for (const row of rows.results) {
			if ((input.clock ?? Date.now)() >= deadline) break
			cursor = { createdAt: row.created_at, id: row.id }
			const payload = yield* parseOrgAuditOutboxPayload(row.payload_json)
			if (!payload) {
				errors += 1
				console.error('org_audit_outbox_invalid_payload', { id: row.id })
				continue
			}
			const ok = yield* tryDeliverOrgAuditOutboxPlan(writer, {
				outboxId: row.id,
				payload,
			})
			if (ok) {
				delivered += 1
			} else {
				errors += 1
			}
		}
		if (rows.results.length < batchLimit) break
	}

	const remaining = yield* d1(
		'orgs/org-audit-outbox.drainOrgAuditOutbox.first',
		() =>
			input.env.APP_DB.prepare(
				`SELECT COUNT(*) AS count FROM org_audit_outbox`,
			).first<{ count: number }>(),
	).pipe(Effect.mapError(outboundCause))
	return {
		status: 'ok' as const,
		delivered,
		remaining: remaining?.count ?? 0,
		errors,
	}
})
