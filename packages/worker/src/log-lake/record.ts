/**
 * The one shape every log lake record has.
 *
 * A stream's schema cannot change after it is created, and the pipeline drops
 * records that do not match it without telling the sender. New kinds of log
 * therefore reuse these columns and put the rest in `details`, and
 * `logLakeRecordProblem` checks a record before it is sent.
 */
export const logLakeSchemaVersion = 1

export const logLakeSchema = {
	fields: [
		{ name: 'event_id', type: 'string', required: true },
		{ name: 'occurred_at', type: 'timestamp', required: true },
		{ name: 'schema_version', type: 'int32', required: true },
		{ name: 'kind', type: 'string', required: true },
		{ name: 'action', type: 'string', required: true },
		{ name: 'result', type: 'string', required: true },
		{ name: 'org_log_id', type: 'string', required: false },
		{ name: 'actor_log_id', type: 'string', required: false },
		{ name: 'target_log_id', type: 'string', required: false },
		{ name: 'credential_kind', type: 'string', required: false },
		{ name: 'credential_id', type: 'string', required: false },
		{ name: 'resource_type', type: 'string', required: false },
		{ name: 'resource_id', type: 'string', required: false },
		{ name: 'details', type: 'string', required: false },
	],
} as const

/** Each kind is routed to its own table by its own pipeline. */
export type LogLakeKind = 'org_audit'

export type LogLakeRecord = {
	event_id: string
	occurred_at: string
	schema_version: number
	kind: LogLakeKind
	action: string
	result: string
	org_log_id?: string
	actor_log_id?: string
	target_log_id?: string
	credential_kind?: string
	credential_id?: string
	resource_type?: string
	resource_id?: string
	details?: string
}

/** Well under the 5 MB request limit, and far above any real audit row. */
const maxRecordBytes = 256 * 1024
const rfc3339Utc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/

/** Why the pipeline would drop this record, or null when it would keep it. */
export function logLakeRecordProblem(record: LogLakeRecord): string | null {
	const values = record as Record<string, unknown>
	const known = new Set<string>()
	for (const { name, type, required } of logLakeSchema.fields) {
		known.add(name)
		const value = values[name]
		if (value === undefined) {
			if (required) return `missing:${name}`
			continue
		}
		if (type === 'int32') {
			if (!Number.isInteger(value)) return `invalid:${name}`
			continue
		}
		if (typeof value !== 'string') return `invalid:${name}`
		if (required && value === '') return `missing:${name}`
		if (
			type === 'timestamp' &&
			(!rfc3339Utc.test(value) || Number.isNaN(Date.parse(value)))
		) {
			return `invalid:${name}`
		}
	}
	for (const name of Object.keys(values)) {
		if (!known.has(name)) return `unknown:${name}`
	}
	const bytes = new TextEncoder().encode(JSON.stringify(record)).byteLength
	return bytes > maxRecordBytes ? 'too_large' : null
}
