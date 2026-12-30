import { isolateCollection } from '@kody-internal/shared/isolate-state.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'

/**
 * Per-isolate copy of links. A link never changes once written, so a stale
 * entry can only be one whose row was deleted. Using it then still writes a
 * log id that nothing maps back to a person.
 */
const cachedLogIds = isolateCollection(new Map<string, string>())
const maxCachedLogIds = 5_000

function remember(subjectId: string, logId: string) {
	if (cachedLogIds.size >= maxCachedLogIds) {
		const oldest = cachedLogIds.keys().next().value
		if (oldest !== undefined) cachedLogIds.delete(oldest)
	}
	cachedLogIds.set(subjectId, logId)
}

/** The random id that stands for a person or org in the log lake. */
export async function logIdForSubject(
	auditDb: D1Database,
	subjectId: string,
): Promise<string> {
	const cached = cachedLogIds.get(subjectId)
	if (cached) return cached
	const existing = await readLogId(auditDb, subjectId)
	if (existing) {
		remember(subjectId, existing)
		return existing
	}
	// Two isolates can race on a first event. The first insert wins, and both
	// then read the winner.
	await runD1WithRetry(() =>
		auditDb
			.prepare(
				`INSERT OR IGNORE INTO log_subject_links (subject_id, log_id, created_at)
				 VALUES (?, ?, ?)`,
			)
			.bind(subjectId, `log_${crypto.randomUUID()}`, new Date().toISOString())
			.run(),
	)
	const logId = await readLogId(auditDb, subjectId)
	if (!logId) throw new Error('log_subject_link_missing_after_insert')
	remember(subjectId, logId)
	return logId
}

async function readLogId(auditDb: D1Database, subjectId: string) {
	const row = await runD1WithRetry(() =>
		auditDb
			.prepare(`SELECT log_id FROM log_subject_links WHERE subject_id = ?`)
			.bind(subjectId)
			.first<{ log_id: string }>(),
	)
	return row?.log_id ?? null
}

/** After this, nothing connects the person's log lake rows to them. */
export async function forgetLogSubject(auditDb: D1Database, subjectId: string) {
	cachedLogIds.delete(subjectId)
	await runD1WithRetry(() =>
		auditDb
			.prepare(`DELETE FROM log_subject_links WHERE subject_id = ?`)
			.bind(subjectId)
			.run(),
	)
}
