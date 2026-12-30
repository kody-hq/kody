import { isolateCollection } from '@kody-internal/shared/isolate-state.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'
import { sha256Hex } from '#worker/dr/sha256.ts'

/** Stands for anyone whose account was deleted, in events that arrive late. */
const deletedLogId = 'log_deleted'

/** Marks a deleted person without keeping their id. */
async function deletedMarker(subjectId: string) {
	return `deleted:${await sha256Hex(subjectId)}`
}

/**
 * Per-isolate copy of links. A link changes only when its person is
 * deleted. A stale entry then still writes a log id that nothing maps back to
 * them.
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
	// then read the winner. Nothing is inserted for a deleted person.
	const marker = await deletedMarker(subjectId)
	await runD1WithRetry(() =>
		auditDb
			.prepare(
				`INSERT OR IGNORE INTO log_subject_links (subject_id, log_id, created_at)
				 SELECT ?, ?, ?
				 WHERE NOT EXISTS (
					SELECT 1 FROM log_subject_links WHERE subject_id = ?
				 )`,
			)
			.bind(
				subjectId,
				`log_${crypto.randomUUID()}`,
				new Date().toISOString(),
				marker,
			)
			.run(),
	)
	const logId = (await readLogId(auditDb, subjectId)) ?? deletedLogId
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

/**
 * After this, nothing connects the person's log lake rows to them, and an
 * event still in flight cannot add a new link.
 */
export async function forgetLogSubject(auditDb: D1Database, subjectId: string) {
	cachedLogIds.delete(subjectId)
	const marker = await deletedMarker(subjectId)
	// Marker first: once it exists no link can be added, so the delete is final.
	await runD1WithRetry(() =>
		auditDb
			.prepare(
				`INSERT OR IGNORE INTO log_subject_links (subject_id, log_id, created_at)
				 VALUES (?, NULL, ?)`,
			)
			.bind(marker, new Date().toISOString())
			.run(),
	)
	await runD1WithRetry(() =>
		auditDb
			.prepare(`DELETE FROM log_subject_links WHERE subject_id = ?`)
			.bind(subjectId)
			.run(),
	)
}
