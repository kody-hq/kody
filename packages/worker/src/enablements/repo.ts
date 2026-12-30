import { isState, sqlSourcesOf } from '@kody-internal/shared/state-machine.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { enablementState } from './enablement-state.ts'
import {
	readStoredOrgPermissions,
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
	revision: number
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

// The existing reason wins if a Worker from the previous deployment
// replaces a profile pause without knowing about its separate column.
const pauseReasonSql = 'COALESCE(paused_reason, profile_pause_reason)'
const enablementColumns = `id, org_id, package_id, trigger_kind, trigger_name,
	instance_id, enabler_user_id, enabler_scopes_json,
	enabler_profile_id, state, ${pauseReasonSql} AS paused_reason, paused_permission,
	paused_resource_type, paused_resource_id, paused_credential_id, paused_at,
	origin, sender_kind, sender_value, enabled_at, disabled_at, updated_at, revision`

/** Distinguishes live, turned-off, and never-enabled webhooks. Pending picks do not count. */
export async function getWebhookEnablementPresence(input: {
	db: D1Database
	orgId: string
	endpointId: string
}): Promise<'live' | 'off' | 'never'> {
	const row = await input.db
		.prepare(
			`SELECT COUNT(*) AS total,
				SUM(CASE WHEN state <> 'off' THEN 1 ELSE 0 END) AS live
			 FROM enablements
			 WHERE org_id = ? AND trigger_kind = 'webhook' AND instance_id = ?
			   AND (state <> 'off' OR disabled_at IS NOT NULL)`,
		)
		.bind(input.orgId, input.endpointId)
		.first<{ total: number; live: number | null }>()
	if ((row?.live ?? 0) > 0) return 'live'
	return (row?.total ?? 0) > 0 ? 'off' : 'never'
}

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
		permission:
			readStoredOrgPermissions([row.paused_permission]).at(-1) ?? null,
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
	try {
		const parsed: unknown = JSON.parse(value)
		if (Array.isArray(parsed)) return readStoredOrgPermissions(parsed)
	} catch {}
	return []
}

function toRecord(row: EnablementRow): EnablementRecord {
	if (!isTriggerKind(row.trigger_kind)) {
		throw new Error(`Unknown enablement trigger kind: ${row.trigger_kind}`)
	}
	return {
		id: row.id,
		revision: row.revision,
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

type CallerTrigger = Pick<
	NewEnablement,
	'orgId' | 'triggerKind' | 'triggerName' | 'instanceId' | 'enablerUserId'
>

function callerTrigger(input: CallerTrigger, includeCronName = false) {
	const byName = includeCronName || input.triggerKind === 'subscription'
	return {
		sql: `org_id = ? AND trigger_kind = ? AND instance_id = ? AND enabler_user_id = ?
			${byName ? 'AND trigger_name = ?' : ''}`,
		values: [
			input.orgId,
			input.triggerKind,
			input.instanceId,
			input.enablerUserId,
			...(byName ? [input.triggerName] : []),
		],
	}
}

/**
 * An ordinary enable adopts the oldest live instance. When none is live,
 * remember how many off rows were visible in this same read. Even a
 * concurrent winner already turned off must supersede an older request.
 */
export async function readCallerTrigger(db: D1Database, input: CallerTrigger) {
	const match = callerTrigger(input)
	const row = await db
		.prepare(
			`SELECT ${enablementColumns}, COUNT(*) OVER () AS row_count
		 FROM enablements WHERE ${match.sql}
		 ORDER BY state = 'off', enabled_at, id LIMIT 1`,
		)
		.bind(...match.values)
		.first<EnablementRow & { row_count: number }>()
	return {
		current: row && row.state !== 'off' ? toRecord(row) : null,
		count: row?.row_count ?? 0,
	}
}

export function buildInsertEnablementStatement(input: {
	db: D1Database
	enablement: NewEnablement
	now: string
	/** Cron repair always expects zero previous rows, even those turned off. */
	expectedOffRows?: number
	matchCronName?: boolean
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
	const match = callerTrigger(input.enablement, input.matchCronName)
	const guard =
		input.expectedOffRows !== undefined
			? `WHERE (SELECT COUNT(*) = ? AND COUNT(*) = COUNT(CASE WHEN state = 'off' THEN 1 END)
			  FROM enablements WHERE ${match.sql})`
			: ''
	const statement = input.db
		.prepare(
			`INSERT INTO enablements (
				id, org_id, package_id, trigger_kind, trigger_name, instance_id,
				enabler_user_id, enabler_scopes_json,
				enabler_profile_id, state, origin, enabled_at, updated_at,
				sender_kind, sender_value
			) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'on', ?, ?, ?, ?, ? ${guard}`,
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
			...(input.expectedOffRows !== undefined
				? [input.expectedOffRows, ...match.values]
				: []),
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
	pendingId?: string
}): { id: string; statement: D1PreparedStatement } {
	if (input.enablement.triggerKind !== 'webhook') {
		throw new Error('Only a webhook enablement uses the one-live insert.')
	}
	const id = input.pendingId ?? input.enablement.id ?? crypto.randomUUID()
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
			)${
				input.pendingId
					? `
			ON CONFLICT(id) DO UPDATE SET
				state = 'on', enabler_scopes_json = excluded.enabler_scopes_json,
				enabler_profile_id = excluded.enabler_profile_id,
				enabled_at = excluded.enabled_at, updated_at = excluded.updated_at
			WHERE enablements.state = 'off' AND enablements.disabled_at IS NULL
				AND enablements.approval_json IS NULL
				AND enablements.enabler_user_id = excluded.enabler_user_id
				AND enablements.instance_id = excluded.instance_id
				AND enablements.org_id = excluded.org_id
				AND enablements.package_id = excluded.package_id`
					: ''
			}`,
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
 * unless the preceding insert activated `id`. Two approvals of the same
 * pending webhook share an id, so existence alone cannot identify the winner.
 */
export function buildEnablementInsertedGuardStatement(input: {
	db: D1Database
	id: string
}): D1PreparedStatement {
	return input.db
		.prepare(
			`SELECT CASE WHEN changes() = 1 AND EXISTS (SELECT 1 FROM enablements WHERE id = ? AND state = 'on')
			THEN 1 ELSE json(?) END AS inserted`,
		)
		.bind(input.id, 'enablement was not inserted')
}

/** Keep a mapping write on the live or paused activation the caller saw. */
export function buildEnablementUnchangedGuard(input: {
	db: D1Database
	enablement: Pick<EnablementRecord, 'orgId' | 'id' | 'revision'>
}) {
	const { orgId, id, revision } = input.enablement
	return input.db
		.prepare(
			`SELECT CASE WHEN EXISTS (
				SELECT 1 FROM enablements WHERE org_id = ? AND id = ? AND revision = ? AND state <> 'off'
			) THEN 1 ELSE json(?) END AS unchanged`,
		)
		.bind(orgId, id, revision, 'enablement changed during mapping')
}

export function buildPendingWebhookEnablementStatement(input: {
	db: D1Database
	id: string
	orgId: string
	packageId: string
	name: string
	endpointId: string
	actorId: string
	now: string
}) {
	return input.db
		.prepare(
			`INSERT INTO enablements
				(id, org_id, package_id, trigger_kind, trigger_name, instance_id,
				 enabler_user_id, state, origin, enabled_at, updated_at)
			 SELECT ?, ?, ?, 'webhook', ?, ?, ?, 'off', 'enabled', ?, ?
			 WHERE EXISTS (SELECT 1 FROM webhook_endpoints WHERE id = ? AND user_id = ? AND package_id = ?${andLiveDeletedAtSql()})
			   AND NOT EXISTS (SELECT 1 FROM enablements WHERE org_id = ? AND trigger_kind = 'webhook'
			     AND instance_id = ? AND (state <> 'off' OR (disabled_at IS NULL AND approval_json IS NULL AND enabler_user_id = ?)))`,
		)
		.bind(
			input.id,
			input.orgId,
			input.packageId,
			input.name,
			input.endpointId,
			input.actorId,
			input.now,
			input.now,
			input.endpointId,
			input.orgId,
			input.packageId,
			input.orgId,
			input.endpointId,
			input.actorId,
		)
}

export function buildPendingWebhookMappingGuard(input: {
	db: D1Database
	id: string
}) {
	return input.db
		.prepare(
			`SELECT CASE WHEN EXISTS (
			SELECT 1 FROM enablements AS pending WHERE pending.id = ?
			 AND pending.state = 'off' AND pending.disabled_at IS NULL AND pending.approval_json IS NULL
				 AND EXISTS (SELECT 1 FROM webhook_endpoints WHERE id = pending.instance_id${andLiveDeletedAtSql()})
			 AND NOT EXISTS (SELECT 1 FROM enablements AS live WHERE live.org_id = pending.org_id
			   AND live.trigger_kind = 'webhook' AND live.instance_id = pending.instance_id AND live.state <> 'off')
		) THEN 1 ELSE json(?) END AS pending`,
		)
		.bind(input.id, 'webhook is no longer pending')
}

export async function listPendingWebhookEnablementIds(input: {
	db: D1Database
	orgId: string
	packageId: string
	actorId: string
}) {
	const { results } = await input.db
		.prepare(
			`SELECT instance_id, id FROM enablements WHERE org_id = ? AND package_id = ?
		 AND enabler_user_id = ? AND trigger_kind = 'webhook' AND state = 'off'
		 AND disabled_at IS NULL AND approval_json IS NULL`,
		)
		.bind(input.orgId, input.packageId, input.actorId)
		.all<{ instance_id: string; id: string }>()
	return new Map(results.map((row) => [row.instance_id, row.id]))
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
export async function findLiveEmailSenderEnablement(input: {
	db: D1Database
	orgId: string
	instanceId: string
	triggerName: string
	senderKind: EnablementSenderKind
	senderValue: string | null
}): Promise<EnablementRecord | null> {
	const sender = canonicalizeEnablementSender({
		senderKind: input.senderKind,
		senderValue: input.senderValue,
	})
	if (!sender.senderKind) return null
	const row = await input.db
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
		.first<EnablementRow>()
	return row ? toRecord(row) : null
}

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

export async function insertEnablement(input: {
	db: D1Database
	enablement: NewEnablement
	now?: string
}): Promise<EnablementRecord> {
	const now = input.now ?? new Date().toISOString()
	const { id, statement } = buildInsertEnablementStatement({
		db: input.db,
		enablement: input.enablement,
		now,
	})
	try {
		await statement.run()
	} catch (error) {
		if (!isEmailSenderOneLiveConflict(error) || !input.enablement.senderKind) {
			throw error
		}
		const existing = await findLiveEmailSenderEnablement({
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
		if (existing) throw new EmailSenderEnablementConflict()
		// Unique failed but the winner is not readable yet — surface the DB error.
		throw error
	}
	const record = await getEnablementById({
		db: input.db,
		orgId: input.enablement.orgId,
		id,
	})
	if (!record) throw new Error('Unable to read the new enablement.')
	return record
}

export async function getEnablementById(input: {
	db: D1Database
	orgId: string
	id: string
}): Promise<EnablementRecord | null> {
	const row = await input.db
		.prepare(
			`SELECT ${enablementColumns} FROM enablements
			 WHERE id = ? AND org_id = ?`,
		)
		.bind(input.id, input.orgId)
		.first<EnablementRow>()
	return row ? toRecord(row) : null
}

/** Check the revision a dispatch or job activation was prepared against. */
export async function isCurrentEnablement(input: {
	db: D1Database
	orgId: string
	id: string
	revision: number
}): Promise<boolean> {
	const row = await input.db
		.prepare(
			`SELECT 1 FROM enablements WHERE org_id = ? AND id = ? AND state = 'on' AND revision = ?`,
		)
		.bind(input.orgId, input.id, input.revision)
		.first()
	return row !== null
}

export async function listEnablementsForInstances(input: {
	db: D1Database
	orgId: string
	triggerKind: EnablementTriggerKind
	instanceIds: Array<string>
}) {
	const result = await input.db
		.prepare(
			`SELECT ${enablementColumns} FROM enablements
			 WHERE org_id = ? AND trigger_kind = ? AND state <> 'off'
			 AND instance_id IN (SELECT value FROM json_each(?))
			 ORDER BY enabled_at, id`,
		)
		.bind(
			input.orgId,
			input.triggerKind,
			JSON.stringify([...new Set(input.instanceIds)]),
		)
		.all<EnablementRow>()
	return result.results.map(toRecord)
}

/**
 * Enablements of one trigger instance that are not off. Subscriptions pass
 * the topic as `triggerName`, since one package may subscribe to several.
 */
export async function listEnablementsForInstance(input: {
	db: D1Database
	orgId: string
	triggerKind: EnablementTriggerKind
	instanceId: string
	triggerName?: string
}): Promise<Array<EnablementRecord>> {
	const byName = input.triggerName !== undefined
	const result = await input.db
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
		.all<EnablementRow>()
	return (result.results ?? []).map(toRecord)
}

/**
 * Which of `instanceIds` have an enablement that is not off: what
 * {@link listEnablementsForInstance} answers non-empty for, in one read
 * whatever the number of instances. The ids travel as one JSON parameter, so
 * D1's bound parameter cap does not apply.
 */
export async function listInstanceIdsWithLiveEnablement(input: {
	db: D1Database
	orgId: string
	triggerKind: EnablementTriggerKind
	instanceIds: ReadonlyArray<string>
}): Promise<Set<string>> {
	const instanceIds = [...new Set(input.instanceIds)]
	if (instanceIds.length === 0) return new Set()
	const result = await input.db
		.prepare(
			`SELECT DISTINCT instance_id FROM enablements
			 WHERE org_id = ? AND trigger_kind = ? AND state <> 'off'
			   AND instance_id IN (SELECT value FROM json_each(?))`,
		)
		.bind(input.orgId, input.triggerKind, JSON.stringify(instanceIds))
		.all<{ instance_id: string }>()
	return new Set((result.results ?? []).map((row) => row.instance_id))
}

export async function areCronEnablementsOff(input: {
	db: D1Database
	orgId: string
	jobId: string
}): Promise<boolean> {
	const row = await input.db
		.prepare(
			`SELECT 1 FROM enablements
			 WHERE org_id = ? AND trigger_kind = 'cron' AND instance_id = ?
			 GROUP BY instance_id
			 HAVING COUNT(*) = SUM(state = 'off')`,
		)
		.bind(input.orgId, input.jobId)
		.first()
	return row !== null
}

/**
 * Orgs and packages, in any org, with a live subscription enablement of
 * `topic` turned on by one of `enablerUserIds`. Admin events find their
 * targets this way: by who turned the subscription on, not by which org owns
 * the package. The run gate still checks each enabler's access per event.
 */
export async function listLiveSubscriptionTargetsForEnablers(input: {
	db: D1Database
	topic: string
	enablerUserIds: ReadonlyArray<string>
}): Promise<Array<{ orgId: OwnerId; packageId: string }>> {
	const enablerUserIds = [...new Set(input.enablerUserIds)]
	const targets = new Map<string, { orgId: OwnerId; packageId: string }>()
	for (const idChunk of chunkArray(enablerUserIds, 90)) {
		const placeholders = idChunk.map(() => '?').join(', ')
		const result = await input.db
			.prepare(
				`SELECT DISTINCT org_id, package_id FROM enablements
				 WHERE trigger_kind = 'subscription' AND trigger_name = ?
				   AND state <> 'off' AND enabler_user_id IN (${placeholders})`,
			)
			.bind(input.topic, ...idChunk)
			.all<{ org_id: string; package_id: string }>()
		for (const row of result.results ?? []) {
			targets.set(`${row.org_id}\u0000${row.package_id}`, {
				orgId: ownerIdFromStored(row.org_id),
				packageId: row.package_id,
			})
		}
	}
	return [...targets.values()]
}

/** Every enablement in an org, including off ones, for listing and backfill. */
export async function listEnablementsForOrg(input: {
	db: D1Database
	orgId: string
	enablerUserId?: string
	includeOff?: boolean
}): Promise<Array<EnablementRecord>> {
	const clauses = ['org_id = ?']
	const binds: Array<string> = [input.orgId]
	if (input.enablerUserId) {
		clauses.push('enabler_user_id = ?')
		binds.push(input.enablerUserId)
	}
	if (!input.includeOff) clauses.push(`state <> 'off'`)
	const result = await input.db
		.prepare(
			`SELECT ${enablementColumns} FROM enablements
			 WHERE ${clauses.join(' AND ')}
			 ORDER BY trigger_kind, trigger_name, enabled_at, id`,
		)
		.bind(...binds)
		.all<EnablementRow>()
	return (result.results ?? []).map(toRecord)
}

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
export async function pauseEnablement(input: {
	db: D1Database
	orgId: string
	id: string
	expectedRevision?: number
	pause: EnablementPauseInput
	replace?: boolean
	now?: string
}): Promise<boolean> {
	const now = input.now ?? new Date().toISOString()
	const result = await input.db
		.prepare(
			`UPDATE enablements
			 SET state = 'paused', paused_reason = ?, profile_pause_reason = ?, paused_permission = ?,
			     paused_resource_type = ?, paused_resource_id = ?,
			     paused_credential_id = ?, paused_at = ?, updated_at = ?
			 WHERE id = ? AND org_id = ? AND state IN ${input.replace ? rewritePauseGuard : pauseEnablementGuard}
			   AND revision = COALESCE(?, revision)`,
		)
		.bind(
			input.pause.reason === 'profile_inactive' ? null : input.pause.reason,
			input.pause.reason === 'profile_inactive' ? input.pause.reason : null,
			input.pause.permission ?? null,
			input.pause.resourceType ?? null,
			input.pause.resourceId ?? null,
			input.pause.credentialId ?? null,
			now,
			now,
			input.id,
			input.orgId,
			input.expectedRevision ?? null,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

/**
 * Re-record what the enabler's credential can do on their own cron rows for a
 * job, when they turn that job on again.
 */
export async function updateCronEnablerNarrowing(input: {
	db: D1Database
	orgId: string
	jobId: string
	jobName: string
	enablerUserId: string
	enablerScopes: ReadonlyArray<OrgPermission> | null
	enablerProfileId: string | null
	now?: string
}): Promise<void> {
	await input.db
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
			input.now ?? new Date().toISOString(),
			input.orgId,
			input.jobId,
			input.jobName,
			input.enablerUserId,
		)
		.run()
}

/**
 * Turn a profile-paused enablement on again for a fresh credential: its runs
 * now act as that credential's scopes and profile. Returns false when the
 * row was not paused for an inactive profile.
 */
export async function rebindProfilePausedEnablement(input: {
	db: D1Database
	orgId: string
	id: string
	expectedRevision: number
	enablerScopes: ReadonlyArray<OrgPermission> | null
	enablerProfileId: string | null
	now?: string
}): Promise<boolean> {
	const now = input.now ?? new Date().toISOString()
	const result = await input.db
		.prepare(
			`UPDATE enablements
			 SET state = 'on', enabler_scopes_json = ?,
			     enabler_profile_id = ?, paused_reason = NULL, profile_pause_reason = NULL,
			     paused_permission = NULL, paused_resource_type = NULL,
			     paused_resource_id = NULL, paused_credential_id = NULL,
			     paused_at = NULL, updated_at = ?
			 WHERE id = ? AND org_id = ? AND state IN ${resumeEnablementGuard}
			   AND ${pauseReasonSql} = 'profile_inactive' AND revision = ?`,
		)
		.bind(
			enablerScopesJson(input),
			input.enablerProfileId?.trim() || null,
			now,
			input.id,
			input.orgId,
			input.expectedRevision,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

/** Resume a paused enablement. Returns false when it was not paused. */
export async function resumeEnablement(input: {
	db: D1Database
	orgId: string
	id: string
	expectedRevision?: number
	now?: string
}): Promise<boolean> {
	const now = input.now ?? new Date().toISOString()
	const result = await input.db
		.prepare(
			`UPDATE enablements
			 SET state = 'on', paused_reason = NULL, profile_pause_reason = NULL, paused_permission = NULL,
			     paused_resource_type = NULL, paused_resource_id = NULL,
			     paused_credential_id = NULL, paused_at = NULL, updated_at = ?
			 WHERE id = ? AND org_id = ? AND state IN ${resumeEnablementGuard}
			   AND revision = COALESCE(?, revision)`,
		)
		.bind(now, input.id, input.orgId, input.expectedRevision ?? null)
		.run()
	return (result.meta.changes ?? 0) > 0
}

/** The turn-off statement; changes no row when the enablement is already off. */
export function buildDisableEnablementStatement(input: {
	db: D1Database
	orgId: string
	id: string
	expectedRevision?: number
	now?: string
}) {
	const now = input.now ?? new Date().toISOString()
	return input.db
		.prepare(
			`UPDATE enablements
			 SET state = 'off', disabled_at = ?, updated_at = ?
			 WHERE id = ? AND org_id = ? AND state <> 'off'
			   AND revision = COALESCE(?, revision)`,
		)
		.bind(now, now, input.id, input.orgId, input.expectedRevision ?? null)
}

/**
 * Limits a carried-over `any_authenticated` email rule (ADR 0074) to one
 * sender. The rule becomes the person's own choice, so `origin` moves to
 * `enabled`. Returns false when the row is no longer that live catch-all.
 * Throws the one-live unique error when the sender already has a rule.
 */
export async function narrowMigratedEmailCatchAll(input: {
	db: D1Database
	orgId: string
	id: string
	senderKind: Exclude<EnablementSenderKind, 'any_authenticated'>
	senderValue: string
	now?: string
}): Promise<boolean> {
	const now = input.now ?? new Date().toISOString()
	const result = await input.db
		.prepare(
			`UPDATE enablements
			 SET sender_kind = ?, sender_value = ?, origin = 'enabled', updated_at = ?
			 WHERE id = ? AND org_id = ? AND state <> 'off'
			   AND origin = 'migrated' AND sender_kind = 'any_authenticated'`,
		)
		.bind(input.senderKind, input.senderValue, now, input.id, input.orgId)
		.run()
	return (result.meta.changes ?? 0) > 0
}

/** The approval snapshot stored on an enablement; null when none is on record. */
export async function readEnablementApprovalJson(input: {
	db: D1Database
	orgId: string
	id: string
}): Promise<string | null> {
	const row = await input.db
		.prepare(
			`SELECT approval_json FROM enablements WHERE id = ? AND org_id = ?`,
		)
		.bind(input.id, input.orgId)
		.first<{ approval_json: string | null }>()
	return row?.approval_json ?? null
}

export function buildSetEnablementApprovalStatement(input: {
	db: D1Database
	orgId: string
	id: string
	expectedRevision: number
	approvalJson: string | null
}) {
	return input.db
		.prepare(
			`UPDATE enablements SET approval_json = ? WHERE id = ? AND org_id = ? AND revision = ?`,
		)
		.bind(input.approvalJson, input.id, input.orgId, input.expectedRevision)
}

/**
 * One enabler's off enablements of a trigger instance, most recently turned
 * off first, with their approval snapshot (null when none is on record).
 */
export async function listOffEnablementsForEnabler(input: {
	db: D1Database
	orgId: string
	triggerKind: EnablementTriggerKind
	instanceId: string
	triggerName: string
	enablerUserId: string
}): Promise<
	Array<{ enablement: EnablementRecord; approvalJson: string | null }>
> {
	const result = await input.db
		.prepare(
			`SELECT ${enablementColumns}, approval_json FROM enablements
			 WHERE org_id = ? AND trigger_kind = ? AND instance_id = ?
			   AND trigger_name = ? AND enabler_user_id = ? AND state = 'off'
			 ORDER BY disabled_at DESC, updated_at DESC, id`,
		)
		.bind(
			input.orgId,
			input.triggerKind,
			input.instanceId,
			input.triggerName,
			input.enablerUserId,
		)
		.all<EnablementRow & { approval_json: string | null }>()
	return (result.results ?? []).map((row) => ({
		enablement: toRecord(row),
		approvalJson: row.approval_json,
	}))
}

/**
 * Turn an off enablement back on as it was (same id, enabler, scopes, and
 * sender). Changes no row unless it is off and its package still belongs to
 * the same org. Throws the one-live unique error when another live row holds
 * the webhook URL or email sender.
 */
export function buildReenableEnablementStatement(input: {
	db: D1Database
	orgId: string
	id: string
	expectedRevision: number
	now?: string
}) {
	const now = input.now ?? new Date().toISOString()
	return input.db
		.prepare(
			`UPDATE enablements
			 SET state = 'on', disabled_at = NULL, enabled_at = ?, updated_at = ?,
			     paused_reason = NULL, profile_pause_reason = NULL, paused_permission = NULL,
			     paused_resource_type = NULL, paused_resource_id = NULL,
			     paused_credential_id = NULL, paused_at = NULL
			 WHERE id = ? AND org_id = ? AND state = 'off' AND revision = ?
			   AND EXISTS (
				SELECT 1 FROM saved_packages p
				WHERE p.id = enablements.package_id AND p.user_id = enablements.org_id${andLiveDeletedAtSql('p')}
			   )`,
		)
		.bind(now, now, input.id, input.orgId, input.expectedRevision)
}

/** Turn an enablement off for good. Returns false when it was already off. */
export async function disableEnablement(input: {
	db: D1Database
	orgId: string
	id: string
	now?: string
}): Promise<boolean> {
	const result = await buildDisableEnablementStatement(input).run()
	return (result.meta.changes ?? 0) > 0
}

/**
 * The org's earliest current Owner with a live account: the enabler when an
 * item has no live creator. There is no system owner.
 */
export async function loadEarliestLiveOwnerId(db: D1Database, orgId: string) {
	const row = await db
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
		.first<{ user_id: string }>()
	return row?.user_id ?? null
}

/**
 * The carried-over `any_authenticated` email rules one person still has live
 * on a topic, with the package each belongs to.
 */
export async function listNarrowableEmailCatchAlls(input: {
	db: D1Database
	orgId: string
	enablerUserId: string
	topic: string
}): Promise<Array<{ kody_id: string; enablement_id: string }>> {
	const rows = await input.db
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
		.all<{ enablement_id: string; kody_id: string }>()
	return (rows.results ?? []).map((row) => ({
		kody_id: row.kody_id,
		enablement_id: row.enablement_id,
	}))
}
