import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import * as Sentry from '@sentry/cloudflare'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { auditDatabaseFromEnv } from '#worker/audit-log.ts'
import {
	commitOrgAuditOutbox,
	enqueueOrgAuditOutbox,
	orgAuditOutboxInsertStatement,
	planOrgAuditOutbox,
	redactOrgAuditOutboxActorIdsForDeletedUser,
	type OrgAuditCause,
	type OrgAuditOutboxEvent,
	type OrgAuditWriter,
} from './org-audit-outbox.ts'

export const orgAuditEventResults = ['success', 'failure', 'denied'] as const

export type OrgAuditEventResult = (typeof orgAuditEventResults)[number]

export type LogOrgAuditEventInput = {
	env?: Env
	db?: D1Database | null | undefined
	id?: string
	orgId: string
	action: string
	result: OrgAuditEventResult
	actorUserId?: string | null
	actorUsername?: string | null
	credentialKind?: string | null
	credentialId?: string | null
	resourceType?: string | null
	resourceId?: string | null
	targetUserId?: string | null
	details?: Record<string, unknown>
	detailsJson?: string | null
	ipHash?: string | null
	createdAt?: string
}

function resolveAuditDb(input: LogOrgAuditEventInput): D1Database {
	if (input.db) return input.db
	if (input.env?.AUDIT_DB) return input.env.AUDIT_DB
	if (input.env) {
		const fromEnv = auditDatabaseFromEnv(input.env)
		if (fromEnv) return fromEnv
	}
	throw new Error('AUDIT_DB binding is not configured.')
}

function serializeDetails(input: LogOrgAuditEventInput): string | null {
	if (input.detailsJson !== undefined) return input.detailsJson
	if (input.details !== undefined) return JSON.stringify(input.details)
	return null
}

export function auditDatabaseFromEnvOrThrow(env: Env): D1Database {
	return resolveAuditDb({ env, orgId: '', action: '', result: 'success' })
}

export const logOrgAuditEvent = Effect.fn('orgs/org-audit.logOrgAuditEvent')(
	function* (input: LogOrgAuditEventInput) {
		const db = resolveAuditDb(input)
		const createdAt =
			input.createdAt ?? new Date(yield* Clock.currentTimeMillis).toISOString()
		yield* d1('orgs/org-audit.logOrgAuditEvent.run', () =>
			db
				.prepare(
					`INSERT INTO org_audit_events (
					id, org_id, actor_user_id, actor_username, credential_kind,
					credential_id, action, resource_type, resource_id, target_user_id,
					result, details_json, ip_hash, created_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.bind(
					input.id ?? crypto.randomUUID(),
					input.orgId,
					input.actorUserId ?? null,
					input.actorUsername ?? null,
					input.credentialKind ?? null,
					input.credentialId ?? null,
					input.action,
					input.resourceType ?? null,
					input.resourceId ?? null,
					input.targetUserId ?? null,
					input.result,
					serializeDetails(input),
					input.ipHash ?? null,
					createdAt,
				)
				.run(),
		).pipe(Effect.mapError(outboundCause))
	},
)

const redactOrgAuditEventsActorIds = Effect.fn(
	'orgs/org-audit.redactOrgAuditEventsActorIds',
)(function* (auditDb: D1Database, userId: string) {
	yield* d1('orgs/org-audit.redactOrgAuditEventsActorIds.run', () =>
		auditDb
			.prepare(
				`UPDATE org_audit_events
				SET actor_user_id = 'deleted-user'
				WHERE actor_user_id = ?`,
			)
			.bind(userId)
			.run(),
	).pipe(Effect.mapError(outboundCause))
})

export const redactOrgAuditActorIdsForDeletedUser = Effect.fn(
	'orgs/org-audit.redactOrgAuditActorIdsForDeletedUser',
)(function* (input: { env: Env; userId: string }) {
	const db = auditDatabaseFromEnvOrThrow(input.env)
	// Outbox first so a concurrent drain re-read picks up deleted-user.
	yield* redactOrgAuditOutboxActorIdsForDeletedUser({
		appDb: input.env.APP_DB,
		userId: input.userId,
	})
	yield* redactOrgAuditEventsActorIds(db, input.userId)
	// Catch a drain that delivered a pre-redaction payload mid-purge.
	yield* redactOrgAuditEventsActorIds(db, input.userId)
})

export type { OrgAuditCause, OrgAuditWriter } from './org-audit-outbox.ts'

export function orgAuditWriterFromRequest(
	env: Env,
	request: RequestContext,
): OrgAuditWriter {
	return {
		appDb: env.APP_DB,
		db: auditDatabaseFromEnvOrThrow(env),
		actorUserId: request.actor?.userId ?? null,
		actorUsername: request.actor?.username ?? null,
		credentialKind: request.credential.kind,
		credentialId: request.credential.id,
		...(request.credential.profileId
			? {
					actorProfileId: request.credential.profileId,
					actorProfileChain: request.credential.profileChain ?? null,
				}
			: {}),
		env,
	}
}

/**
 * What caused a capability call's change: the package whose run made the
 * call (its storage context) and the resource event depth that started that
 * run. Null for a call outside a package run.
 */
export function orgAuditCauseFromCaller(
	callerContext: Partial<
		Pick<McpCallerContext, 'storageContext' | 'resourceEventDepth'>
	>,
): OrgAuditCause | null {
	const packageId = callerContext.storageContext?.packageId?.trim() || null
	const resourceEventDepth = callerContext.resourceEventDepth ?? 0
	if (!packageId && resourceEventDepth === 0) return null
	return { packageId, resourceEventDepth }
}

/**
 * The audit writer for a capability call: the caller's request context.
 * Throws when the call has no signed-in request (it could not write).
 */
export function orgAuditWriterFromCaller(
	env: Env,
	callerContext: Pick<McpCallerContext, 'request'> &
		Partial<Pick<McpCallerContext, 'storageContext' | 'resourceEventDepth'>>,
): OrgAuditWriter {
	if (!callerContext.request) {
		throw new Error('Credential writes require a signed-in request.')
	}
	return {
		...orgAuditWriterFromRequest(env, callerContext.request),
		cause: orgAuditCauseFromCaller(callerContext),
	}
}

/**
 * The writer for a change that already committed and must not fail on its
 * audit row (packages, jobs, memories). Null when no audit database is
 * configured.
 */
export function optionalOrgAuditWriter(
	env: Pick<Env, 'APP_DB' | 'AUDIT_DB' | 'SENTRY_ENVIRONMENT'>,
	actor:
		| RequestContext
		| { userId: string | null; username?: string | null }
		| null,
	cause: OrgAuditCause | null = null,
): OrgAuditWriter | null {
	const db = env.AUDIT_DB ?? auditDatabaseFromEnv(env)
	if (!db) return null
	// Callers pass the full worker env; the narrow type only names what the
	// audit row itself needs.
	const fullEnv = env as Env
	if (actor && 'credential' in actor) {
		return {
			appDb: env.APP_DB,
			db,
			actorUserId: actor.actor?.userId ?? null,
			actorUsername: actor.actor?.username ?? null,
			actorProfileId: actor.credential.profileId ?? null,
			credentialKind: actor.credential.kind,
			credentialId: actor.credential.id,
			cause,
			env: fullEnv,
		}
	}
	return {
		appDb: env.APP_DB,
		db,
		actorUserId: actor?.userId ?? null,
		actorUsername: actor?.username ?? null,
		credentialKind: null,
		credentialId: null,
		cause,
		env: fullEnv,
	}
}

/**
 * {@link recordOrgAuditEvent} for a change that already committed: a failed
 * audit write is logged and reported, never thrown. No writer records nothing.
 */
export const recordCommittedOrgAuditEvent = Effect.fn(
	'orgs/org-audit.recordCommittedOrgAuditEvent',
)(function* (
	writer: OrgAuditWriter | null,
	event: OrgAuditOutboxEvent,
): Effect.fn.Return<boolean, unknown> {
	if (!writer) return false
	return yield* Effect.gen(function* () {
		yield* recordOrgAuditEvent(writer, event)
		return true
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				void cause

				// recordOrgAuditEvent already logged and reported the failure.
				return false
			}),
		),
	)
})

export function orgAuditWriterForPerson(
	env: Env,
	actor: { userId: string | null; username?: string | null },
): OrgAuditWriter {
	return {
		appDb: env.APP_DB,
		db: auditDatabaseFromEnvOrThrow(env),
		actorUserId: actor.userId,
		actorUsername: actor.username ?? null,
		credentialKind: null,
		credentialId: null,
		env,
	}
}

/**
 * Commits an APP_DB mutation and its org audit outbox row in one batch, then
 * delivers to AUDIT_DB inline (scheduled drain is backup).
 *
 * With `onlyIfChanged`, the audit row is written only when the last statement
 * changed a row, decided inside the batch so concurrent no-op writes never
 * audit. Returns whether the last statement changed a row.
 */
export const runAppDbBatchWithOrgAudit = Effect.fn(
	'orgs/org-audit.runAppDbBatchWithOrgAudit',
)(function* (input: {
	appDb: D1Database
	audit: OrgAuditWriter
	statements: Array<{ run(): Promise<unknown> }>
	event: OrgAuditOutboxEvent
	onlyIfChanged?: boolean
}): Effect.fn.Return<{ changed: boolean }, unknown> {
	const plan = yield* planOrgAuditOutbox(input.audit, input.event)
	const outbox = orgAuditOutboxInsertStatement(input.appDb, plan, {
		onlyIfChanged: input.onlyIfChanged,
	})
	let results: Array<unknown>
	if (typeof input.appDb.batch === 'function') {
		results = yield* d1('orgs/org-audit.runAppDbBatchWithOrgAudit.batch', () =>
			input.appDb.batch([
				...input.statements,
				outbox,
			] as Array<D1PreparedStatement>),
		).pipe(Effect.mapError(outboundCause))
	} else {
		results = []
		for (const statement of [...input.statements, outbox]) {
			results.push(
				yield* legacy('orgs/org-audit.runAppDbBatchWithOrgAudit.run', () =>
					statement.run(),
				),
			)
		}
	}
	const last = results[input.statements.length - 1] as
		| { meta?: { changes?: number } }
		| undefined
	const changed = (last?.meta?.changes ?? 0) > 0
	if (input.onlyIfChanged && !changed) return { changed }
	// Deliver against the same APP_DB the outbox row was written to.
	yield* commitOrgAuditOutbox({ ...input.audit, appDb: input.appDb }, plan)
	return { changed }
})

/**
 * Transitional: records audit after APP_DB already committed (member
 * offboarding, invite acceptance, MCP server OAuth). Prefer
 * `runAppDbBatchWithOrgAudit` for new access writes. Enqueue failures fail the
 * request so audit is not silently lost.
 */
export type {
	OrgAuditOutboxEvent,
	OrgAuditOutboxPlan,
} from './org-audit-outbox.ts'
export {
	orgAuditOutboxInsertStatement,
	planOrgAuditOutbox,
	commitOrgAuditOutbox,
} from './org-audit-outbox.ts'

export const recordOrgAuditEvent = Effect.fn(
	'orgs/org-audit.recordOrgAuditEvent',
)(function* (writer: OrgAuditWriter, event: OrgAuditOutboxEvent) {
	yield* Effect.gen(function* () {
		const plan = yield* enqueueOrgAuditOutbox(writer, event)
		yield* commitOrgAuditOutbox(writer, plan)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				console.error('Failed to enqueue org audit outbox row:', {
					orgId: event.orgId,
					action: event.action,
					resourceType: event.resourceType ?? null,
					resourceId: event.resourceId ?? null,
					error,
				})
				Sentry.withScope((scope) => {
					scope.setTag('org_audit.action', event.action)
					scope.setContext('org_audit', {
						orgId: event.orgId,
						action: event.action,
						resourceType: event.resourceType ?? null,
						resourceId: event.resourceId ?? null,
					})
					Sentry.captureException(error)
				})
				return yield* Effect.fail(error)
			}),
		),
	)
})
