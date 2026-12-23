/**
 * Current-calendar-year raw activity archive for the recap rollups.
 *
 * Analytics Engine keeps usage events for about 90 days; a yearly recap
 * needs the whole year so a rollup can be corrected or a field added before
 * that year's recap is built. The `recap_rollups` lane copies each finished
 * UTC day from Analytics Engine into the `RECAP_ARCHIVE` R2 bucket as hourly
 * counts, one NDJSON object per subject per day:
 *
 * - `recap-raw/v1/{year}/user/{stableUserId}/{day}.ndjson`: what the person
 *   did, with the org it happened in.
 * - `recap-raw/v1/{year}/org/{orgId}/{day}.ndjson`: what happened in the org,
 *   with an interactive flag instead of the actor id, so deleting a person
 *   never needs to rewrite an org's objects.
 *
 * Lines hold ids, closed event types, and counts only (no content). A year
 * is dropped by {@link pruneRecapArchive} once that year's recap is built
 * (`recapWrappedBuiltYears`) and in any case once eligible on March 1 of the next
 * year, so raw activity is never kept forever. Account deletion removes a subject's
 * prefixes for every year ({@link deleteRecapArchiveForSubject}).
 */

import { retryR2PlatformErrors } from '@kody-internal/shared/r2-retry.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import type {
	RecapActivityRow,
	RecapSubjectKind,
} from './recap-rollups-build.ts'
import {
	filterLiveRecapSubjects,
	queryRecapActivity,
	recapSubjectKey,
	toAnalyticsDateTime,
	type RecapRollupsEnv,
} from './recap-rollups.ts'

const recapRawPrefix = 'recap-raw/v1/'
export const recapStatePrefix = 'recap-state/v2/'

/** State from the first deploy, when package runs were archived without package ids. */
const retiredRecapStatePrefixes = ['recap-state/v1/']

/** First year the archive holds. */
const recapArchiveFirstYear = 2026

/**
 * Years whose recap has been built. Adding a year here lets the prune lane
 * drop that year's raw archive before the March 1 backstop.
 */
const recapWrappedBuiltYears: ReadonlyArray<number> = []

/** R2 puts one lane run may spend on archive objects. */
const recapArchivePutBudget = 500

/** Days back from now Analytics Engine still holds a complete day. */
const recapArchiveLookbackDays = 85

export type RecapArchiveBucket = Pick<
	R2Bucket,
	'get' | 'put' | 'list' | 'delete'
>

type RecapArchiveSubjectKind = 'user' | 'org'

function recapArchiveObjectKey(input: {
	kind: RecapArchiveSubjectKind
	subjectId: string
	day: string
}) {
	return `${recapRawPrefix}${input.day.slice(0, 4)}/${input.kind}/${input.subjectId}/${input.day}.ndjson`
}

function dayDoneKey(day: string) {
	return `${recapStatePrefix}archive/${day.slice(0, 4)}/${day}.json`
}

function dayProgressKey(day: string) {
	return `${recapStatePrefix}archive-progress/${day.slice(0, 4)}/${day}.json`
}

/** User-file line: the org it happened in, no actor (the file is the actor). */
type RecapUserArchiveLine = {
	h: string
	t: RecapActivityRow['eventType']
	o: string
	p?: string
	e?: string
	n: number
}

/** Org-file line: interactive flag instead of the actor id. */
type RecapOrgArchiveLine = {
	h: string
	t: RecapActivityRow['eventType']
	i: 0 | 1
	p?: string
	e?: string
	n: number
}

type ArchiveObject = { key: string; lines: Array<string> }

/** Group one day of hourly rows into per-subject archive objects. */
export function buildRecapArchiveObjects(
	day: string,
	rows: ReadonlyArray<RecapActivityRow>,
): Array<ArchiveObject> {
	const objects = new Map<string, Array<string>>()
	const push = (key: string, line: object) => {
		const lines = objects.get(key) ?? []
		lines.push(JSON.stringify(line))
		objects.set(key, lines)
	}
	for (const row of rows) {
		if (!row.hour.startsWith(day) || !row.orgId) continue
		const hour = row.hour.slice(11, 13)
		const extra = {
			...(row.packageId ? { p: row.packageId } : {}),
			...(row.entityId ? { e: row.entityId } : {}),
		}
		push(recapArchiveObjectKey({ kind: 'org', subjectId: row.orgId, day }), {
			h: hour,
			t: row.eventType,
			i: row.actorUserId ? 1 : 0,
			...extra,
			n: row.count,
		} satisfies RecapOrgArchiveLine)
		if (row.actorUserId) {
			push(
				recapArchiveObjectKey({
					kind: 'user',
					subjectId: row.actorUserId,
					day,
				}),
				{
					h: hour,
					t: row.eventType,
					o: row.orgId,
					...extra,
					n: row.count,
				} satisfies RecapUserArchiveLine,
			)
		}
	}
	return [...objects]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([key, lines]) => ({ key, lines }))
}

function utcDay(date: Date) {
	return date.toISOString().slice(0, 10)
}

export function isRecapArchiveYearPrunable(year: number, now: Date) {
	if (year >= now.getUTCFullYear()) return false
	return (
		recapWrappedBuiltYears.includes(year) ||
		now.getTime() >= Date.UTC(year + 1, 2, 1)
	)
}

/** Finished UTC days Analytics Engine still holds, oldest first. */
export function recapArchiveCandidateDays(now: Date) {
	const days: Array<string> = []
	const today = Date.UTC(
		now.getUTCFullYear(),
		now.getUTCMonth(),
		now.getUTCDate(),
	)
	for (let back = recapArchiveLookbackDays; back >= 1; back--) {
		const day = utcDay(new Date(today - back * 86_400_000))
		const year = Number(day.slice(0, 4))
		if (year < recapArchiveFirstYear) continue
		if (isRecapArchiveYearPrunable(year, now)) continue
		days.push(day)
	}
	return days
}

async function listAllKeys(bucket: RecapArchiveBucket, prefix: string) {
	const keys: Array<string> = []
	let cursor: string | undefined
	do {
		const page = await withDeadline(
			{ label: 'bucket.list', timeoutMs: outboundTimeoutMs.r2 },
			() => bucket.list({ prefix, cursor }),
		)
		for (const object of page.objects) keys.push(object.key)
		cursor = page.truncated ? page.cursor : undefined
	} while (cursor)
	return keys
}

export type RecapArchiveRunResult = {
	daysCompleted: Array<string>
	objectsWritten: number
	pendingDay: string | null
}

function archiveObjectSubjectKey(key: string) {
	const [kind, id] = key.slice(recapRawPrefix.length).split('/').slice(1, 3)
	return recapSubjectKey(kind as RecapSubjectKind, id ?? '')
}

async function liveArchiveSubjectKeys(db: D1Database, keys: Array<string>) {
	return filterLiveRecapSubjects(
		db,
		keys.map((key) => {
			const [kind, id] = key.slice(recapRawPrefix.length).split('/').slice(1, 3)
			return { kind: kind as RecapSubjectKind, id: id ?? '' }
		}),
	)
}

/**
 * Archive finished days, oldest first, within the put budget. Objects are
 * written in key order and a day that does not fit resumes after its last
 * written key, so subjects deleted between runs never shift the remaining
 * work. Rewriting an object writes the same bytes, so a retried day is
 * idempotent. Analytics Engine still holds events for deleted accounts, so
 * only live subjects are written, and each batch is rechecked after its puts
 * so a deletion that lands mid-run removes what this run just wrote.
 */
export async function archiveRecapDays(input: {
	env: RecapRollupsEnv
	bucket: RecapArchiveBucket
	now: Date
	putBudget?: number
}): Promise<RecapArchiveRunResult | null> {
	const candidates = recapArchiveCandidateDays(input.now)
	const years = [...new Set(candidates.map((day) => day.slice(0, 4)))]
	const done = new Set<string>()
	for (const year of years) {
		for (const key of await listAllKeys(
			input.bucket,
			`${recapStatePrefix}archive/${year}/`,
		)) {
			done.add(key.slice(key.lastIndexOf('/') + 1, -'.json'.length))
		}
	}
	let budget = input.putBudget ?? recapArchivePutBudget
	const result: RecapArchiveRunResult = {
		daysCompleted: [],
		objectsWritten: 0,
		pendingDay: null,
	}
	for (const day of candidates) {
		if (done.has(day)) continue
		if (budget <= 0) {
			result.pendingDay = day
			break
		}
		const start = new Date(`${day}T00:00:00Z`)
		const rows = await queryRecapActivity(input.env, {
			start: toAnalyticsDateTime(start),
			end: toAnalyticsDateTime(new Date(start.getTime() + 86_400_000)),
			grain: 'hour',
		})
		if (!rows) return null
		const built = buildRecapArchiveObjects(day, rows).sort((left, right) =>
			left.key < right.key ? -1 : left.key > right.key ? 1 : 0,
		)
		const progress = await withDeadline(
			{ label: 'bucket.get', timeoutMs: outboundTimeoutMs.r2 },
			() => input.bucket.get(dayProgressKey(day)),
		)
		const afterKey = progress
			? String(
					((await progress.json()) as { afterKey?: unknown }).afterKey ?? '',
				)
			: ''
		const remaining = built.filter((object) => object.key > afterKey)
		const live = await liveArchiveSubjectKeys(
			input.env.APP_DB,
			remaining.map((object) => object.key),
		)
		const writable = remaining.filter((object) =>
			live.has(archiveObjectSubjectKey(object.key)),
		)
		const slice = writable.slice(0, budget)
		const written: Array<string> = []
		let orphaned: Array<string> = []
		try {
			for (const object of slice) {
				written.push(object.key)
				await putArchiveObject(
					input.bucket,
					object.key,
					`${object.lines.join('\n')}\n`,
					{
						httpMetadata: { contentType: 'application/x-ndjson' },
					},
				)
			}
		} finally {
			const stillLive = await liveArchiveSubjectKeys(input.env.APP_DB, written)
			orphaned = written.filter(
				(key) => !stillLive.has(archiveObjectSubjectKey(key)),
			)
			if (orphaned.length > 0) {
				await withDeadline(
					{ label: 'bucket.delete', timeoutMs: outboundTimeoutMs.r2 },
					() => input.bucket.delete(orphaned),
				)
			}
		}
		budget -= slice.length
		result.objectsWritten += slice.length - orphaned.length
		const lastKey = slice.at(-1)?.key
		if (lastKey && slice.length < writable.length) {
			await putArchiveObject(
				input.bucket,
				dayProgressKey(day),
				JSON.stringify({ afterKey: lastKey }),
			)
			result.pendingDay = day
			break
		}
		await putArchiveObject(
			input.bucket,
			dayDoneKey(day),
			JSON.stringify({ objects: built.length, rows: rows.length }),
		)
		if (progress) {
			await withDeadline(
				{ label: 'bucket.delete', timeoutMs: outboundTimeoutMs.r2 },
				() => input.bucket.delete(dayProgressKey(day)),
			)
		}
		result.daysCompleted.push(day)
	}
	return result
}

async function putArchiveObject(
	bucket: RecapArchiveBucket,
	key: string,
	body: string,
	options?: R2PutOptions,
) {
	await withDeadline(
		{ label: 'bucket.put', timeoutMs: outboundTimeoutMs.r2 },
		(signal) =>
			retryR2PlatformErrors(() => bucket.put(key, body, options), { signal }),
	)
}

async function deleteKeys(bucket: RecapArchiveBucket, keys: Array<string>) {
	for (let index = 0; index < keys.length; index += 1000) {
		const batch = keys.slice(index, index + 1000)
		await withDeadline(
			{ label: 'bucket.delete', timeoutMs: outboundTimeoutMs.r2 },
			() => bucket.delete(batch),
		)
	}
	return keys.length
}

/**
 * Account deletion: remove every archived object for this id, as a person
 * and as an org, in every year still on disk.
 */
export async function deleteRecapArchiveForSubject(input: {
	bucket: RecapArchiveBucket
	subjectId: string
	now?: Date
}) {
	if (!input.subjectId || input.subjectId.includes('/')) return 0
	const lastYear = (input.now ?? new Date()).getUTCFullYear()
	let deleted = 0
	for (let year = recapArchiveFirstYear; year <= lastYear; year++) {
		for (const kind of ['user', 'org'] as const) {
			// List everything before deleting: deleting while paging can skip keys.
			const keys = await listAllKeys(
				input.bucket,
				`${recapRawPrefix}${year}/${kind}/${input.subjectId}/`,
			)
			deleted += await deleteKeys(input.bucket, keys)
		}
	}
	return deleted
}

export type RecapArchivePruneResult = {
	prunedYears: Array<number>
	deletedObjects: number
}

/**
 * Drop raw years that are done: built into a recap, or past the March 1
 * backstop. Deletes at most `maxDeletes` objects per run and resumes next
 * run, so a large year never blows a lane's time budget.
 */
export async function pruneRecapArchive(input: {
	bucket: RecapArchiveBucket
	now: Date
	maxDeletes?: number
}): Promise<RecapArchivePruneResult> {
	const result: RecapArchivePruneResult = { prunedYears: [], deletedObjects: 0 }
	let remaining = input.maxDeletes ?? 5000
	for (const prefix of retiredRecapStatePrefixes) {
		const page = await withDeadline(
			{ label: 'bucket.list', timeoutMs: outboundTimeoutMs.r2 },
			() => input.bucket.list({ prefix, limit: Math.min(1000, remaining) }),
		)
		const keys = page.objects.map((object) => object.key)
		if (keys.length === 0) continue
		result.deletedObjects += await deleteKeys(input.bucket, keys)
		remaining -= keys.length
	}
	for (
		let year = recapArchiveFirstYear;
		year < input.now.getUTCFullYear() && remaining > 0;
		year++
	) {
		if (!isRecapArchiveYearPrunable(year, input.now)) continue
		for (const prefix of [
			`${recapRawPrefix}${year}/`,
			`${recapStatePrefix}archive/${year}/`,
			`${recapStatePrefix}archive-progress/${year}/`,
		]) {
			while (remaining > 0) {
				const page = await withDeadline(
					{ label: 'bucket.list', timeoutMs: outboundTimeoutMs.r2 },
					() => input.bucket.list({ prefix, limit: Math.min(1000, remaining) }),
				)
				const keys = page.objects.map((object) => object.key)
				if (keys.length === 0) break
				result.deletedObjects += await deleteKeys(input.bucket, keys)
				remaining -= keys.length
				if (!page.truncated) break
			}
		}
		if (remaining > 0) result.prunedYears.push(year)
	}
	return result
}
