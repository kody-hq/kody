import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	logOrgAuditEvent,
	type LogOrgAuditEventInput,
} from '#worker/orgs/org-audit.ts'
import { logLakeSchemaVersion, type LogLakeRecord } from './record.ts'
import { sendLogLakeRecords, type LogLakeStream } from './send.ts'
import { logIdForSubject } from './subject-links.ts'

type LogLakeAuditMode = 'off' | 'mirror' | 'primary'

type LogLakeAuditEnv = {
	LOG_LAKE_STREAM?: LogLakeStream
	LOG_LAKE_AUDIT_MODE?: string
}

type AutomaticOrgAuditEvent = Omit<LogOrgAuditEventInput, 'env' | 'db'> & {
	/** Null when AUDIT_DB is not bound, which throws for the caller to report. */
	db: D1Database | null
}

/** Off unless a stream is bound and the mode is one this code knows. */
function logLakeAuditMode(env: LogLakeAuditEnv): LogLakeAuditMode {
	if (!env.LOG_LAKE_STREAM) return 'off'
	const mode = env.LOG_LAKE_AUDIT_MODE?.trim()
	return mode === 'mirror' || mode === 'primary' ? mode : 'off'
}

/**
 * Org audit rows Kody writes by itself as credentials and MCP servers are
 * used: about 96% of AUDIT_DB. Changes people make keep using
 * `logOrgAuditEvent` and the outbox, which commit with the change.
 *
 * - `off`: AUDIT_DB only.
 * - `mirror`: AUDIT_DB decides success. A lake failure is only reported.
 * - `primary`: the lake. If it refuses the row, AUDIT_DB takes it instead, so
 *   a pipeline outage costs database space and not audit history.
 */
export async function logAutomaticOrgAuditEvent(
	env: Env | LogLakeAuditEnv,
	input: AutomaticOrgAuditEvent,
): Promise<void> {
	const lakeEnv = env as LogLakeAuditEnv
	const mode = logLakeAuditMode(lakeEnv)
	const stream = lakeEnv.LOG_LAKE_STREAM
	const { db } = input
	if (mode === 'off' || !stream || !db) return await logOrgAuditEvent(input)

	// Fixed here so both stores, and any retry, hold the same event.
	const event = {
		...input,
		db,
		id: input.id ?? crypto.randomUUID(),
		createdAt: input.createdAt ?? new Date().toISOString(),
	}
	const send = async () =>
		await sendLogLakeRecords(stream, [await orgAuditLogRecord(event)])

	if (mode === 'mirror') {
		const [stored, mirrored] = await Promise.allSettled([
			logOrgAuditEvent(event),
			send(),
		])
		if (mirrored.status === 'rejected') {
			reportHandledError('log-lake-org-audit-mirror', mirrored.reason)
		}
		if (stored.status === 'rejected') throw stored.reason
		return
	}
	try {
		await send()
	} catch (error) {
		reportHandledError('log-lake-org-audit-fallback', error)
		await logOrgAuditEvent(event)
	}
}

/**
 * People and orgs appear only as log ids. An older personal org has its
 * owner's user id as its own id, so org ids need the same treatment. The
 * username and IP hash are left out because neither could be removed later.
 */
async function orgAuditLogRecord(
	event: AutomaticOrgAuditEvent & {
		db: D1Database
		id: string
		createdAt: string
	},
): Promise<LogLakeRecord> {
	const { db } = event
	const subjectIds = [
		...new Set(
			[event.orgId, event.actorUserId, event.targetUserId].filter(
				(id): id is string => Boolean(id),
			),
		),
	]
	const logIds = new Map<string, string>()
	for (const id of subjectIds) logIds.set(id, await logIdForSubject(db, id))
	const logId = (id: string | null | undefined) =>
		id ? logIds.get(id) : undefined
	const withoutSubjects = (text: string | null | undefined) => {
		if (!text) return undefined
		let result = text
		for (const [id, replacement] of logIds) {
			result = result.replaceAll(id, replacement)
		}
		return result
	}
	const details =
		event.detailsJson ??
		(event.details === undefined ? null : JSON.stringify(event.details))
	const record: LogLakeRecord = {
		event_id: event.id,
		occurred_at: event.createdAt,
		schema_version: logLakeSchemaVersion,
		kind: 'org_audit',
		action: event.action,
		result: event.result,
	}
	const optional = {
		org_log_id: logId(event.orgId),
		actor_log_id: logId(event.actorUserId),
		target_log_id: logId(event.targetUserId),
		credential_kind: event.credentialKind ?? undefined,
		credential_id: withoutSubjects(event.credentialId),
		resource_type: event.resourceType ?? undefined,
		resource_id: withoutSubjects(event.resourceId),
		details: withoutSubjects(details),
	}
	for (const [name, value] of Object.entries(optional)) {
		if (value !== undefined) Object.assign(record, { [name]: value })
	}
	return record
}
