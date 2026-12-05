export const backfillFlagDeadlineMs = 850

export const backfillCompletionSql =
	'SELECT 1 AS complete FROM data_backfill_progress WHERE id = ? AND completed_at IS NOT NULL'

export const requiredDataBackfills: ReadonlyArray<string> = []
