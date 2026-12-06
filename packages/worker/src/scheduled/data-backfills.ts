import {
	backfillCompletionSql,
	backfillFlagDeadlineMs,
} from '@kody-internal/shared/data-backfill-gate.ts'

type Phase = 'apply' | 'verify'
type Progress = { phase: Phase | 'complete'; cursor: string | null }

export type DataBackfill = {
	id: string
	// Apply must tolerate replay after an interrupted tick or an expired lease.
	apply: (db: D1Database, cursor: string | null) => Promise<string | null>
	listVerification: (
		db: D1Database,
		cursor: string | null,
	) => Promise<{ keys: ReadonlyArray<string>; nextCursor: string | null }>
	verify: (db: D1Database, key: string) => Promise<boolean>
}

export const dataBackfills: ReadonlyArray<DataBackfill> = []
const verifyConcurrency = 4

export async function isDataBackfillComplete(db: D1Database, id: string) {
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		return await Promise.race([
			db
				.withSession('first-primary')
				.prepare(backfillCompletionSql)
				.bind(id)
				.first()
				.then((row) => row !== null),
			new Promise<false>((resolve) => {
				timer = setTimeout(() => resolve(false), backfillFlagDeadlineMs)
			}),
		])
	} finally {
		clearTimeout(timer)
	}
}

export async function runDataBackfillPage(db: D1Database, job: DataBackfill) {
	const progress = await db
		.withSession('first-primary')
		.prepare('SELECT phase, cursor FROM data_backfill_progress WHERE id = ?')
		.bind(job.id)
		.first<Progress>()
	if (progress?.phase === 'complete') return

	const phase = progress?.phase ?? 'apply'
	const cursor = progress?.cursor ?? null
	let nextCursor: string | null
	if (phase === 'apply') {
		nextCursor = await job.apply(db, cursor)
	} else {
		const page = await job.listVerification(db, cursor)
		for (
			let offset = 0;
			offset < page.keys.length;
			offset += verifyConcurrency
		) {
			const reports = await Promise.allSettled(
				page.keys
					.slice(offset, offset + verifyConcurrency)
					.map((key) => job.verify(db, key)),
			)
			if (
				reports.some((result) => result.status === 'rejected' || !result.value)
			) {
				throw new Error(`Backfill verification failed: ${job.id}`)
			}
		}
		nextCursor = page.nextCursor
	}
	if (nextCursor !== null && nextCursor === cursor) {
		throw new Error(`Backfill did not advance: ${job.id}`)
	}
	const nextPhase =
		nextCursor !== null ? phase : phase === 'apply' ? 'verify' : 'complete'
	await db
		.prepare(
			`INSERT INTO data_backfill_progress (id, phase, cursor, completed_at)
			VALUES (?, ?, ?, CASE WHEN ? = 'complete' THEN CURRENT_TIMESTAMP END)
			ON CONFLICT(id) DO UPDATE SET
				phase = excluded.phase, cursor = excluded.cursor, completed_at = excluded.completed_at
			WHERE data_backfill_progress.phase = ? AND data_backfill_progress.cursor IS ?`,
		)
		.bind(job.id, nextPhase, nextCursor, nextPhase, phase, cursor)
		.run()
}

export async function runDataBackfillTick(db: D1Database) {
	for (const job of dataBackfills) {
		if (!(await isDataBackfillComplete(db, job.id))) {
			await runDataBackfillPage(db, job)
		}
	}
}
