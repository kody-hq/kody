import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { toEffectError } from '@kody-internal/shared/effect/failure.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { isState, sqlSourcesOf } from '@kody-internal/shared/state-machine.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { enablementState } from './enablement-state.ts'
import {
	isOrgPermission,
	type OrgPermission,
} from '@kody-internal/shared/org-permissions.ts'
import { chunkArray } from '@kody-internal/shared/chunk.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	canonicalizeEnablementSender,
	isCompleteEnablementSender,
} from './sender-match.ts'
import {
	enablementPausedReasons,
	enablementTriggerKinds,
	enablementSenderKinds,
	type EnablementOrigin,
	type EnablementPause,
	type EnablementPausedReason,
	type EnablementRecord,
	type EnablementSenderKind,
	type EnablementState,
	type EnablementTriggerKind,
} from './types.ts'

type EnablementRow = {
	id: string
	org_id: string
	package_id: string
	trigger_kind: string
	trigger_name: string
	instance_id: string
	enabler_user_id: string
	enabler_scopes_json: string | null
	enabler_profile_id: string | null
	state: string
	paused_reason: string | null
	paused_permission: string | null
	paused_resource_type: string | null
	paused_resource_id: string | null
	paused_credential_id: string | null
	paused_at: string | null
	origin: string
	sender_kind: string | null
	sender_value: string | null
	enabled_at: string
	disabled_at: string | null
	updated_at: string
}

const enablementColumns = `id, org_id, package_id, trigger_kind, trigger_name,
	instance_id, enabler_user_id, enabler_scopes_json,
	enabler_profile_id, state, paused_reason, paused_permission,
	paused_resource_type, paused_resource_id, paused_credential_id, paused_at,
	origin, sender_kind, sender_value, enabled_at, disabled_at, updated_at`

/** 'live': an on or paused row; 'off': only off rows (turned off); 'never': no row (never approved). */
export const getWebhookEnablementPresence = Effect.fn(
	'enablements.getWebhookEnablementPresence',
)(function* (input: {
	db: D1Database
	orgId: string
	endpointId: string
}): Effect.fn.Return<'live' | 'off' | 'never', unknown> {
	const row = yield* d1('enablements.getWebhookEnablementPresenceDb', () =>
		input.db
			.prepare(
				`SELECT COUNT(*) AS total,
				SUM(CASE WHEN state <> 'off' THEN 1 ELSE 0 END) AS live
			 FROM enablements
			 WHERE org_id = ? AND trigger_kind = 'webhook' AND instance_id = ?`,
			)
			.bind(input.orgId, input.endpointId)
			.first<{ total: number; live: number | null }>(),
	).pipe(Effect.mapError(outboundCause))
	if ((row?.live ?? 0) > 0) return 'live'
	return (row?.total ?? 0) > 0 ? 'off' : 'never'
})

function isTriggerKind(value: string): value is EnablementTriggerKind {
	return (enablementTriggerKinds as ReadonlyArray<string>).includes(value)
}

function isPausedReason(value: string): value is EnablementPausedReason {
	return (enablementPausedReasons as ReadonlyArray<string>).includes(value)
}

function toSenderKind(value: string | null): EnablementSenderKind | null {
	if (value === null) return null
	if ((enablementSenderKinds as ReadonlyArray<string>).includes(value)) {
		return value as EnablementSenderKind
	}
	throw new Error(`Unknown enablement sender kind: ${value}`)
}

function toState(value: string): EnablementState {
	if (isState(enablementState, value)) return value
	throw new Error(`Unknown enablement state: ${value}`)
}

function toPause(row: EnablementRow): EnablementPause | null {
	if (row.state !== 'paused' || !row.paused_reason || !row.paused_at) {
		return null
	}
	if (!isPausedReason(row.paused_reason)) {
		throw new Error(`Unknown enablement pause reason: ${row.paused_reason}`)
	}
	return {
		reason: row.paused_reason,
		permission: row.paused_permission,
		resourceType: row.paused_resource_type,
		resourceId: row.paused_resource_id,
		credentialId: row.paused_credential_id,
		pausedAt: row.paused_at,
	}
}

/** Unreadable scope JSON narrows to nothing rather than widening. */
function parseEnablerScopes(
	value: string | null,
): ReadonlyArray<OrgPermission> | null {
	if (value == null) return null
	const result = Result.try(() => JSON.parse(value) as unknown)
	return Result.isSuccess(result) && Array.isArray(result.success)
		? result.success.filter(isOrgPermission)
		: []
}

function toRecord(row: EnablementRow): EnablementRecord {
	if (!isTriggerKind(row.trigger_kind)) {
		throw new Error(`Unknown enablement trigger kind: ${row.trigger_kind}`)
	}
	return {
		id: row.id,
		orgId: ownerIdFromStored(row.org_id),
		packageId: row.package_id,
		triggerKind: row.trigger_kind,
		triggerName: row.trigger_name,
		instanceId: row.instance_id,
		enablerUserId: personIdFromStored(row.enabler_user_id),
		enablerScopes: parseEnablerScopes(row.enabler_scopes_json),
		enablerProfileId: row.enabler_profile_id?.trim() || null,
		state: toState(row.state),
		pause: toPause(row),
		origin: row.origin === 'migrated' ? 'migrated' : 'enabled',
		senderKind: toSenderKind(row.sender_kind),
		senderValue: row.sender_value,
		enabledAt: row.enabled_at,
		disabledAt: row.disabled_at,
		updatedAt: row.updated_at,
	}
}

export type NewEnablement = {
	id?: string
	orgId: string
	packageId: string
	triggerKind: EnablementTriggerKind
	triggerName: string
	instanceId: string
	enablerUserId: string
	/** The enabling credential's scopes; null or omitted does not narrow. */
	enablerScopes?: ReadonlyArray<OrgPermission> | null
	/** The enabling credential's profile (ADR 0092). */
	enablerProfileId?: string | null
	origin: EnablementOrigin
	/** Inbound-email sender rule. Omit for triggers that are not email. */
	senderKind?: EnablementSenderKind | null
	senderValue?: string | null
}

function enablerScopesJson(enablement: Pick<NewEnablement, 'enablerScopes'>) {
	return enablement.enablerScopes == null
		? null
		: JSON.stringify([...enablement.enablerScopes])
}

export function buildInsertEnablementStatement(input: {
	db: D1Database
	enablement: NewEnablement
	now: string
}): { id: string; statement: D1PreparedStatement } {
	const id = input.enablement.id ?? crypto.randomUUID()
	const requestedKind = input.enablement.senderKind ?? null
	const sender = canonicalizeEnablementSender({
		senderKind: requestedKind,
		senderValue: input.enablement.senderValue,
	})
	if (requestedKind && !isCompleteEnablementSender(sender)) {
		throw new Error(
			'Inbound email enablement needs a usable sender_kind and sender_value.',
		)
	}
	const statement = input.db
		.prepare(
			`INSERT INTO enablements (
				id, org_id, package_id, trigger_kind, trigger_name, instance_id,
				enabler_user_id, enabler_scopes_json,
				enabler_profile_id, state, origin, enabled_at, updated_at,
				sender_kind, sender_value
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'on', ?, ?, ?, ?, ?)`,
		)
		.bind(
			id,
			input.enablement.orgId,
			input.enablement.packageId,
			input.enablement.triggerKind,
			input.enablement.triggerName,
			input.enablement.instanceId,
			input.enablement.enablerUserId,
			enablerScopesJson(input.enablement),
			input.enablement.enablerProfileId?.trim() || null,
			input.enablement.origin,
			input.now,
			input.now,
			sender.senderKind,
			sender.senderValue,
		)
	return { id, statement }
}

/**
 * The webhook variant of the insert: writes nothing (0 changes) when the
 * instance already has a non-off enablement, so one URL runs as one enabler
 * even when two approvals race. The `enablements_webhook_one_live` index
 * backs it up at the database level.
 */
export function buildInsertWebhookEnablementStatement(input: {
	db: D1Database
	enablement: NewEnablement
	now: string
}): { id: string; statement: D1PreparedStatement } {
	if (input.enablement.triggerKind !== 'webhook') {
		throw new Error('Only a webhook enablement uses the one-live insert.')
	}
	const id = input.enablement.id ?? crypto.randomUUID()
	const sender = canonicalizeEnablementSender({
		senderKind: input.enablement.senderKind,
		senderValue: input.enablement.senderValue,
	})
	const statement = input.db
		.prepare(
			`INSERT INTO enablements (
				id, org_id, package_id, trigger_kind, trigger_name, instance_id,
				enabler_user_id, enabler_scopes_json,
				enabler_profile_id, state, origin, enabled_at, updated_at,
				sender_kind, sender_value
			)
			SELECT ?, ?, ?, 'webhook', ?, ?, ?, ?, ?, 'on', ?, ?, ?, ?, ?
			WHERE NOT EXISTS (
				SELECT 1 FROM enablements
				WHERE org_id = ? AND trigger_kind = 'webhook'
				  AND instance_id = ? AND state <> 'off'
			)`,
		)
		.bind(
			id,
			input.enablement.orgId,
			input.enablement.packageId,
			input.enablement.triggerName,
			input.enablement.instanceId,
			input.enablement.enablerUserId,
			enablerScopesJson(input.enablement),
			input.enablement.enablerProfileId?.trim() || null,
			input.enablement.origin,
			input.now,
			input.now,
			sender.senderKind,
			sender.senderValue,
			input.enablement.orgId,
			input.enablement.instanceId,
		)
	return { id, statement }
}

/**
 * A batch statement that fails (malformed JSON, so the whole batch rolls back)
 * unless enablement `id` exists. Follows a webhook's one-live insert, which
 * writes nothing when another enabler got there first.
 */
export function buildEnablementInsertedGuardStatement(input: {
	db: D1Database
	id: string
}): D1PreparedStatement {
	return input.db
		.prepare(
			`SELECT CASE WHEN EXISTS (SELECT 1 FROM enablements WHERE id = ?)
			THEN 1 ELSE json(?) END AS inserted`,
		)
		.bind(input.id, 'webhook enablement was not inserted')
}

/** True for the unique-index error of a second live webhook enablement. */
export function isWebhookOneLiveConflict(error: unknown) {
	let current = error
	while (current instanceof Error) {
		if (
			/enablements_webhook_one_live|unique constraint failed: enablements\.org_id, enablements\.instance_id(?!,)/i.test(
				current.message,
			)
		) {
			return true
		}
		current = current.cause
	}
	return false
}

/** True for the unique-index error of a second live inbound-email sender rule. */
export function isEmailSenderOneLiveConflict(error: unknown) {
	let current = error
	while (current instanceof Error) {
		if (/enablements_email_sender_one_live/i.test(current.message)) return true
		current = current.cause
	}
	return false
}

export const emailSenderEnablementConflictMessage =
	'This sender already has a live email enablement for another person. Only one live rule runs for a sender.'

/** Another person already holds the live rule for this sender. */
export class EmailSenderEnablementConflict extends Error {
	constructor(message = emailSenderEnablementConflictMessage) {
		super(message)
		this.name = 'EmailSenderEnablementConflict'
	}
}

/** The live inbound-email enablement for one sender, if one exists. */
export const findLiveEmailSenderEnablement = Effect.fn(
	'enablements.findLiveEmailSenderEnablement',
)(function* (input: {
	db: D1Database
	orgId: string
	instanceId: string
	triggerName: string
	senderKind: EnablementSenderKind
	senderValue: string | null
}): Effect.fn.Return<EnablementRecord | null, unknown> {
	const sender = canonicalizeEnablementSender({
		senderKind: input.senderKind,
		senderValue: input.senderValue,
	})
	if (!sender.senderKind) return null
	const row = yield* d1('enablements.findLiveEmailSenderEnablementDb', () =>
		input.db
			.prepare(
				`SELECT ${enablementColumns} FROM enablements
			 WHERE org_id = ? AND instance_id = ? AND trigger_kind = 'subscription'
			   AND trigger_name = ? AND sender_kind = ?
			   AND IFNULL(sender_value, '') = IFNULL(?, '')
			   AND state <> 'off'
			 LIMIT 1`,
			)
			.bind(
				input.orgId,
				input.instanceId,
				input.triggerName,
				sender.senderKind,
				sender.senderValue,
			)
			.first<EnablementRow>(),
	).pipe(Effect.mapError(outboundCause))
	return row ? toRecord(row) : null
})

function sameEnablerAndSender(
	existing: EnablementRecord,
	enablement: NewEnablement,
) {
	const sender = canonicalizeEnablementSender({
		senderKind: enablement.senderKind,
		senderValue: enablement.senderValue,
	})
	return (
		String(existing.enablerUserId) === String(enablement.enablerUserId) &&
		existing.senderKind === sender.senderKind &&
		(existing.senderValue ?? '') === (sender.senderValue ?? '')
	)
}

export const insertEnablement = Effect.fn('enablements.insertEnablement')(
	function* (input: {
		db: D1Database
		enablement: NewEnablement
		now?: string
	}): Effect.fn.Return<EnablementRecord, unknown> {
		const now =
			input.now ?? new Date(yield* Clock.currentTimeMillis).toISOString()
		const { id, statement } = yield* Effect.try({
			try: () =>
				buildInsertEnablementStatement({
					db: input.db,
					enablement: input.enablement,
					now,
				}),
			catch: toEffectError,
		})
		const inserted = yield* Effect.result(
			d1('enablements.insertEnablementDb', () => statement.run()).pipe(
				Effect.mapError(outboundCause),
			),
		)
		if (Result.isFailure(inserted)) {
			const error = inserted.failure
			if (
				!isEmailSenderOneLiveConflict(error) ||
				!input.enablement.senderKind
			) {
				return yield* Effect.fail(error)
			}
			const existing = yield* findLiveEmailSenderEnablement({
				db: input.db,
				orgId: input.enablement.orgId,
				instanceId: input.enablement.instanceId,
				triggerName: input.enablement.triggerName,
				senderKind: input.enablement.senderKind,
				senderValue: input.enablement.senderValue ?? null,
			})
			if (existing && sameEnablerAndSender(existing, input.enablement)) {
				return existing
			}
			if (existing)
				return yield* Effect.fail(new EmailSenderEnablementConflict())
			// Unique failed but the winner is not readable yet — surface the DB error.
			return yield* Effect.fail(error)
		}
		const record = yield* getEnablementById({
			db: input.db,
			orgId: input.enablement.orgId,
			id,
		})
		if (!record)
			return yield* Effect.fail(new Error('Unable to read the new enablement.'))
		return record
	},
)

export const getEnablementById = Effect.fn('enablements.getEnablementById')(
	function* (input: {
		db: D1Database
		orgId: string
		id: string
	}): Effect.fn.Return<EnablementRecord | null, unknown> {
		const row = yield* d1('enablements.getEnablementByIdDb', () =>
			input.db
				.prepare(
					`SELECT ${enablementColumns} FROM enablements
			 WHERE id = ? AND org_id = ?`,
				)
				.bind(input.id, input.orgId)
				.first<EnablementRow>(),
		).pipe(Effect.mapError(outboundCause))
		return row ? toRecord(row) : null
	},
)

/**
 * Enablements of one trigger instance that are not off. Subscriptions pass
 * the topic as `triggerName`, since one package may subscribe to several.
 */
export const listEnablementsForInstance = Effect.fn(
	'enablements.listEnablementsForInstance',
)(function* (input: {
	db: D1Database
	orgId: string
	triggerKind: EnablementTriggerKind
	instanceId: string
	triggerName?: string
}): Effect.fn.Return<Array<EnablementRecord>, unknown> {
	const byName = input.triggerName !== undefined
	const result = yield* d1('enablements.listEnablementsForInstanceDb', () =>
		input.db
			.prepare(
				`SELECT ${enablementColumns} FROM enablements
			 WHERE org_id = ? AND trigger_kind = ? AND instance_id = ?
			   AND state <> 'off'${byName ? ' AND trigger_name = ?' : ''}
			 ORDER BY enabled_at, id`,
			)
			.bind(
				input.orgId,
				input.triggerKind,
				input.instanceId,
				...(byName ? [input.triggerName] : []),
			)
			.all<EnablementRow>(),
	).pipe(Effect.mapError(outboundCause))
	return (result.results ?? []).map(toRecord)
})

/**
 * Orgs and packages, in any org, with a live subscription enablement of
 * `topic` turned on by one of `enablerUserIds`. Admin events find their
 * targets this way: by who turned the subscription on, not by which org owns
 * the package. The run gate still checks each enabler's access per event.
 */
export const listLiveSubscriptionTargetsForEnablers = Effect.fn(
	'enablements.listLiveSubscriptionTargetsForEnablers',
)(function* (input: {
	db: D1Database
	topic: string
	enablerUserIds: ReadonlyArray<string>
}): Effect.fn.Return<Array<{ orgId: OwnerId; packageId: string }>, unknown> {
	const enablerUserIds = [...new Set(input.enablerUserIds)]
	const targets = new Map<string, { orgId: OwnerId; packageId: string }>()
	for (const idChunk of chunkArray(enablerUserIds, 90)) {
		const placeholders = idChunk.map(() => '?').join(', ')
		const result = yield* d1(
			'enablements.listLiveSubscriptionTargetsForEnablersDb',
			() =>
				input.db
					.prepare(
						`SELECT DISTINCT org_id, package_id FROM enablements
				 WHERE trigger_kind = 'subscription' AND trigger_name = ?
				   AND state <> 'off' AND enabler_user_id IN (${placeholders})`,
					)
					.bind(input.topic, ...idChunk)
					.all<{ org_id: string; package_id: string }>(),
		).pipe(Effect.mapError(outboundCause))
		for (const row of result.results ?? []) {
			targets.set(`${row.org_id}\u0000${row.package_id}`, {
				orgId: ownerIdFromStored(row.org_id),
				packageId: row.package_id,
			})
		}
	}
	return [...targets.values()]
})

/** Every enablement in an org, including off ones, for listing and backfill. */
export const listEnablementsForOrg = Effect.fn(
	'enablements.listEnablementsForOrg',
)(function* (input: {
	db: D1Database
	orgId: string
	enablerUserId?: string
	includeOff?: boolean
}): Effect.fn.Return<Array<EnablementRecord>, unknown> {
	const clauses = ['org_id = ?']
	const binds: Array<string> = [input.orgId]
	if (input.enablerUserId) {
		clauses.push('enabler_user_id = ?')
		binds.push(input.enablerUserId)
	}
	if (!input.includeOff) clauses.push(`state <> 'off'`)
	const result = yield* d1('enablements.listEnablementsForOrgDb', () =>
		input.db
			.prepare(
				`SELECT ${enablementColumns} FROM enablements
			 WHERE ${clauses.join(' AND ')}
			 ORDER BY trigger_kind, trigger_name, enabled_at, id`,
			)
			.bind(...binds)
			.all<EnablementRow>(),
	).pipe(Effect.mapError(outboundCause))
	return (result.results ?? []).map(toRecord)
})

const resumeEnablementGuard = sqlSourcesOf(enablementState, 'RESUME', [
	'paused',
])
const pauseEnablementGuard = sqlSourcesOf(enablementState, 'PAUSE', ['on'])
const rewritePauseGuard = sqlSourcesOf(enablementState, 'PAUSE', [
	'on',
	'paused',
])

export type EnablementPauseInput = {
	reason: EnablementPausedReason
	permission?: string | null
	resourceType?: string | null
	resourceId?: string | null
	credentialId?: string | null
}

/**
 * Pause an `on` enablement, or with `replace` also rewrite a paused one's
 * cause. Returns false when nothing was written.
 */
export const pauseEnablement = Effect.fn('enablements.pauseEnablement')(
	function* (input: {
		db: D1Database
		orgId: string
		id: string
		pause: EnablementPauseInput
		replace?: boolean
		now?: string
	}): Effect.fn.Return<boolean, unknown> {
		const now =
			input.now ?? new Date(yield* Clock.currentTimeMillis).toISOString()
		const result = yield* d1('enablements.pauseEnablementDb', () =>
			input.db
				.prepare(
					`UPDATE enablements
			 SET state = 'paused', paused_reason = ?, paused_permission = ?,
			     paused_resource_type = ?, paused_resource_id = ?,
			     paused_credential_id = ?, paused_at = ?, updated_at = ?
			 WHERE id = ? AND org_id = ? AND state IN ${input.replace ? rewritePauseGuard : pauseEnablementGuard}`,
				)
				.bind(
					input.pause.reason,
					input.pause.permission ?? null,
					input.pause.resourceType ?? null,
					input.pause.resourceId ?? null,
					input.pause.credentialId ?? null,
					now,
					now,
					input.id,
					input.orgId,
				)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		return (result.meta.changes ?? 0) > 0
	},
)

/**
 * Re-record what the enabler's credential can do on their own cron rows for a
 * job, when they turn that job on again.
 */
export const updateCronEnablerNarrowing = Effect.fn(
	'enablements.updateCronEnablerNarrowing',
)(function* (input: {
	db: D1Database
	orgId: string
	jobId: string
	jobName: string
	enablerUserId: string
	enablerScopes: ReadonlyArray<OrgPermission> | null
	enablerProfileId: string | null
	now?: string
}): Effect.fn.Return<void, unknown> {
	const now =
		input.now ?? new Date(yield* Clock.currentTimeMillis).toISOString()
	yield* d1('enablements.updateCronEnablerNarrowingDb', () =>
		input.db
			.prepare(
				`UPDATE enablements
			 SET enabler_scopes_json = ?,
			   enabler_profile_id = ?, updated_at = ?
			 WHERE org_id = ? AND trigger_kind = 'cron' AND instance_id = ?
			   AND trigger_name = ? AND enabler_user_id = ?`,
			)
			.bind(
				enablerScopesJson(input),
				input.enablerProfileId?.trim() || null,
				now,
				input.orgId,
				input.jobId,
				input.jobName,
				input.enablerUserId,
			)
			.run(),
	).pipe(Effect.mapError(outboundCause))
})

/**
 * Turn a profile-paused enablement on again for a fresh credential: its runs
 * now act as that credential's scopes and profile. Returns false when the
 * row was not paused for an inactive profile.
 */
export const rebindProfilePausedEnablement = Effect.fn(
	'enablements.rebindProfilePausedEnablement',
)(function* (input: {
	db: D1Database
	orgId: string
	id: string
	enablerScopes: ReadonlyArray<OrgPermission> | null
	enablerProfileId: string | null
	now?: string
}): Effect.fn.Return<boolean, unknown> {
	const now =
		input.now ?? new Date(yield* Clock.currentTimeMillis).toISOString()
	const result = yield* d1('enablements.rebindProfilePausedEnablementDb', () =>
		input.db
			.prepare(
				`UPDATE enablements
			 SET state = 'on', enabler_scopes_json = ?,
			     enabler_profile_id = ?, paused_reason = NULL,
			     paused_permission = NULL, paused_resource_type = NULL,
			     paused_resource_id = NULL, paused_credential_id = NULL,
			     paused_at = NULL, updated_at = ?
			 WHERE id = ? AND org_id = ? AND state IN ${resumeEnablementGuard}
			   AND paused_reason = 'profile_inactive'`,
			)
			.bind(
				enablerScopesJson(input),
				input.enablerProfileId?.trim() || null,
				now,
				input.id,
				input.orgId,
			)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	return (result.meta.changes ?? 0) > 0
})

/** Resume a paused enablement. Returns false when it was not paused. */
export const resumeEnablement = Effect.fn('enablements.resumeEnablement')(
	function* (input: {
		db: D1Database
		orgId: string
		id: string
		now?: string
	}): Effect.fn.Return<boolean, unknown> {
		const now =
			input.now ?? new Date(yield* Clock.currentTimeMillis).toISOString()
		const result = yield* d1('enablements.resumeEnablementDb', () =>
			input.db
				.prepare(
					`UPDATE enablements
			 SET state = 'on', paused_reason = NULL, paused_permission = NULL,
			     paused_resource_type = NULL, paused_resource_id = NULL,
			     paused_credential_id = NULL, paused_at = NULL, updated_at = ?
			 WHERE id = ? AND org_id = ? AND state IN ${resumeEnablementGuard}`,
				)
				.bind(now, input.id, input.orgId)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		return (result.meta.changes ?? 0) > 0
	},
)

/** Turn an enablement off for good. Returns false when it was already off. */
/** The turn-off statement; changes no row when the enablement is already off. */
export function buildDisableEnablementStatement(input: {
	db: D1Database
	orgId: string
	id: string
	now: string
}) {
	const now = input.now
	return input.db
		.prepare(
			`UPDATE enablements
			 SET state = 'off', disabled_at = ?, updated_at = ?
			 WHERE id = ? AND org_id = ? AND state <> 'off'`,
		)
		.bind(now, now, input.id, input.orgId)
}

/**
 * Limits a carried-over `any_authenticated` email rule (ADR 0074) to one
 * sender. The rule becomes the person's own choice, so `origin` moves to
 * `enabled`. Returns false when the row is no longer that live catch-all.
 * Throws the one-live unique error when the sender already has a rule.
 */
export const narrowMigratedEmailCatchAll = Effect.fn(
	'enablements.narrowMigratedEmailCatchAll',
)(function* (input: {
	db: D1Database
	orgId: string
	id: string
	senderKind: Exclude<EnablementSenderKind, 'any_authenticated'>
	senderValue: string
	now?: string
}): Effect.fn.Return<boolean, unknown> {
	const now =
		input.now ?? new Date(yield* Clock.currentTimeMillis).toISOString()
	const result = yield* d1('enablements.narrowMigratedEmailCatchAllDb', () =>
		input.db
			.prepare(
				`UPDATE enablements
			 SET sender_kind = ?, sender_value = ?, origin = 'enabled', updated_at = ?
			 WHERE id = ? AND org_id = ? AND state <> 'off'
			   AND origin = 'migrated' AND sender_kind = 'any_authenticated'`,
			)
			.bind(input.senderKind, input.senderValue, now, input.id, input.orgId)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	return (result.meta.changes ?? 0) > 0
})

export const disableEnablement = Effect.fn('enablements.disableEnablement')(
	function* (input: {
		db: D1Database
		orgId: string
		id: string
		now?: string
	}): Effect.fn.Return<boolean, unknown> {
		const now =
			input.now ?? new Date(yield* Clock.currentTimeMillis).toISOString()
		const result = yield* d1('enablements.disableEnablementDb', () =>
			buildDisableEnablementStatement({ ...input, now }).run(),
		).pipe(Effect.mapError(outboundCause))
		return (result.meta.changes ?? 0) > 0
	},
)

/**
 * The org's earliest current Owner with a live account: the enabler when an
 * item has no live creator. There is no system owner.
 */
export const loadEarliestLiveOwnerId = Effect.fn(
	'enablements.loadEarliestLiveOwnerId',
)(function* (db: D1Database, orgId: string) {
	const row = yield* d1('enablements.loadEarliestLiveOwnerIdDb', () =>
		db
			.prepare(
				`SELECT m.user_id AS user_id
			 FROM org_memberships m
			 INNER JOIN users u ON u.stable_user_id = m.user_id
			 WHERE m.org_id = ? AND m.role = 'owner' AND m.deleted_at IS NULL
			   AND u.deleted_at IS NULL AND u.deleting_at IS NULL
			   AND u.suspended_at IS NULL
			 ORDER BY m.created_at, m.user_id
			 LIMIT 1`,
			)
			.bind(orgId)
			.first<{ user_id: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return row?.user_id ?? null
})

/**
 * The carried-over `any_authenticated` email rules one person still has live
 * on a topic, with the package each belongs to.
 */
export const listNarrowableEmailCatchAlls = Effect.fn(
	'enablements.listNarrowableEmailCatchAlls',
)(function* (input: {
	db: D1Database
	orgId: string
	enablerUserId: string
	topic: string
}): Effect.fn.Return<
	Array<{ kody_id: string; enablement_id: string }>,
	unknown
> {
	const rows = yield* d1('enablements.listNarrowableEmailCatchAllsDb', () =>
		input.db
			.prepare(
				`SELECT e.id AS enablement_id, p.kody_id AS kody_id
			 FROM enablements e
			 JOIN saved_packages p ON p.id = e.package_id AND p.user_id = e.org_id
			 WHERE e.org_id = ? AND e.enabler_user_id = ?
			   AND e.trigger_kind = 'subscription' AND e.trigger_name = ?
			   AND e.origin = 'migrated' AND e.sender_kind = 'any_authenticated'
			   AND e.state <> 'off'${andLiveDeletedAtSql('p')}
			 ORDER BY p.kody_id, e.id`,
			)
			.bind(input.orgId, input.enablerUserId, input.topic)
			.all<{ enablement_id: string; kody_id: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return (rows.results ?? []).map((row) => ({
		kody_id: row.kody_id,
		enablement_id: row.enablement_id,
	}))
})
