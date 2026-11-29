import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'

export const softDeleteRetentionDays = 30

export const softDeletePurgeCutoffIso = Effect.fn(
	'soft-delete.softDeletePurgeCutoffIso',
)(function* (now?: Date) {
	const cutoff = new Date(now?.getTime() ?? (yield* Clock.currentTimeMillis))
	cutoff.setUTCDate(cutoff.getUTCDate() - softDeleteRetentionDays)
	return cutoff.toISOString()
})

/** When a row soft-deleted at `deletedAt` stops being restorable. */
export function softDeleteRestoreDeadlineIso(deletedAt: string) {
	const deadline = new Date(deletedAt)
	if (Number.isNaN(deadline.getTime())) return null
	deadline.setUTCDate(deadline.getUTCDate() + softDeleteRetentionDays)
	return deadline.toISOString()
}

export const isWithinSoftDeleteRestoreWindow = Effect.fn(
	'soft-delete.isWithinSoftDeleteRestoreWindow',
)(function* (deletedAt: string, now?: Date) {
	const deletedMs = Date.parse(deletedAt)
	if (Number.isNaN(deletedMs)) return false
	const cutoffMs = Date.parse(yield* softDeletePurgeCutoffIso(now))
	return deletedMs >= cutoffMs
})
