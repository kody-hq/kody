/**
 * Pure fold from hourly activity rows to `recap_monthly_rollups` rows.
 *
 * The same row shape comes from Analytics Engine (the daily lane) and from
 * the raw-year R2 archive, so a month can be rebuilt from either source.
 */

import type { RecapEventType } from '#universal/recap-event-types.ts'
import type { UsageEventType } from '#universal/usage-event-types.ts'

/** Usage event types the recap counts. Everything else stays billing-only. */
export const recapUsageEventTypes = [
	'execute',
	'package_export',
	'job_run',
	'workflow_run',
	'git_push',
	'email_send',
] as const satisfies ReadonlyArray<UsageEventType>

export type RecapActivityType =
	| (typeof recapUsageEventTypes)[number]
	| RecapEventType

/** One hour of one kind of activity for one (org, actor, entity). */
export type RecapActivityRow = {
	orgId: string
	/** Person who acted; empty for Automation runs. */
	actorUserId: string
	eventType: RecapActivityType
	/** UTC hour, `YYYY-MM-DDTHH`. */
	hour: string
	/** Saved package id (package runs, publishes, app opens) or ''. */
	packageId: string
	/** Integration app slug for `credential_connect`, else ''. */
	entityId: string
	count: number
}

export const recapCountColumns = [
	'executes',
	'package_runs',
	'job_runs',
	'workflow_runs',
	'searches',
	'publishes',
	'app_opens',
	'credentials_connected',
	'git_pushes',
	'emails_sent',
] as const

export type RecapCountColumn = (typeof recapCountColumns)[number]

const countColumnByType: Record<RecapActivityType, RecapCountColumn> = {
	execute: 'executes',
	package_export: 'package_runs',
	job_run: 'job_runs',
	workflow_run: 'workflow_runs',
	search: 'searches',
	package_publish: 'publishes',
	app_open: 'app_opens',
	credential_connect: 'credentials_connected',
	git_push: 'git_pushes',
	email_send: 'emails_sent',
}

export type RecapSubjectKind = 'user' | 'org'

export type RecapTopEntry = { name: string; count: number }

export type RecapTop = {
	packages: Array<RecapTopEntry>
	integrations: Array<RecapTopEntry>
}

export type RecapMonthlyRollup = {
	subjectKind: RecapSubjectKind
	subjectId: string
	month: string
	counts: Record<RecapCountColumn, number | null>
	activeDays: number | null
	busiestDay: string | null
	busiestDayEvents: number | null
	longestStreakDays: number | null
	top: RecapTop | null
}

export const recapTopLimit = 5

type SubjectAccumulator = {
	subjectKind: RecapSubjectKind
	subjectId: string
	counts: Record<RecapCountColumn, number>
	interactiveByDay: Map<string, number>
	/** `orgId\npackageId` -> runs, for name resolution against the owner. */
	packageRuns: Map<string, number>
	integrations: Map<string, number>
}

function emptyCounts(): Record<RecapCountColumn, number> {
	return Object.fromEntries(
		recapCountColumns.map((column) => [column, 0]),
	) as Record<RecapCountColumn, number>
}

export function recapSubjectKey(kind: RecapSubjectKind, id: string) {
	return `${kind}\n${id}`
}

export function recapPackageKey(orgId: string, packageId: string) {
	return `${orgId}\n${packageId}`
}

function addDays(day: string, days: number) {
	const date = new Date(`${day}T00:00:00Z`)
	date.setUTCDate(date.getUTCDate() + days)
	return date.toISOString().slice(0, 10)
}

/** Longest run of consecutive UTC days in `days`. */
export function longestStreak(days: Iterable<string>) {
	const sorted = [...new Set(days)].sort()
	let best = 0
	let current = 0
	let previous: string | null = null
	for (const day of sorted) {
		current = previous && addDays(previous, 1) === day ? current + 1 : 1
		if (current > best) best = current
		previous = day
	}
	return best
}

function topEntries(entries: Iterable<[string, number]>): Array<RecapTopEntry> {
	return [...entries]
		.filter(([name, count]) => name && count > 0)
		.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
		.slice(0, recapTopLimit)
		.map(([name, count]) => ({ name, count }))
}

/**
 * Fold one month of activity rows into one rollup per org and per person.
 *
 * - Org rows count everything billed to the org, Automation runs included.
 * - Person rows count only what that person triggered, in any org.
 * - Active days, busiest day, and streaks count interactive activity only
 *   (UTC days), so an always-on Automation does not make every day active.
 * - Top packages name only packages the event's own org owns
 *   (`ownPackageNames`, keyed by {@link recapPackageKey}); anything else is
 *   left out rather than named.
 */
export function buildRecapMonthlyRollups(input: {
	month: string
	rows: ReadonlyArray<RecapActivityRow>
	ownPackageNames: ReadonlyMap<string, string>
}): Array<RecapMonthlyRollup> {
	const subjects = new Map<string, SubjectAccumulator>()
	const subjectFor = (kind: RecapSubjectKind, id: string) => {
		const key = recapSubjectKey(kind, id)
		let subject = subjects.get(key)
		if (!subject) {
			subject = {
				subjectKind: kind,
				subjectId: id,
				counts: emptyCounts(),
				interactiveByDay: new Map(),
				packageRuns: new Map(),
				integrations: new Map(),
			}
			subjects.set(key, subject)
		}
		return subject
	}
	for (const row of input.rows) {
		if (!row.orgId || !row.hour.startsWith(input.month)) continue
		const count = Math.max(0, Math.round(row.count))
		if (count === 0) continue
		const column = countColumnByType[row.eventType]
		if (!column) continue
		const day = row.hour.slice(0, 10)
		const targets = [subjectFor('org', row.orgId)]
		if (row.actorUserId) targets.push(subjectFor('user', row.actorUserId))
		for (const subject of targets) {
			subject.counts[column] += count
			if (row.actorUserId) {
				subject.interactiveByDay.set(
					day,
					(subject.interactiveByDay.get(day) ?? 0) + count,
				)
			}
			if (row.eventType === 'package_export' && row.packageId) {
				const key = recapPackageKey(row.orgId, row.packageId)
				subject.packageRuns.set(
					key,
					(subject.packageRuns.get(key) ?? 0) + count,
				)
			}
			if (row.eventType === 'credential_connect' && row.entityId) {
				subject.integrations.set(
					row.entityId,
					(subject.integrations.get(row.entityId) ?? 0) + count,
				)
			}
		}
	}
	return [...subjects.values()].map((subject) => {
		let busiestDay: string | null = null
		let busiestDayEvents = 0
		for (const [day, events] of [...subject.interactiveByDay].sort()) {
			if (events > busiestDayEvents) {
				busiestDay = day
				busiestDayEvents = events
			}
		}
		const packageNames = new Map<string, number>()
		for (const [key, runs] of subject.packageRuns) {
			const name = input.ownPackageNames.get(key)
			if (name) packageNames.set(name, (packageNames.get(name) ?? 0) + runs)
		}
		const top: RecapTop = {
			packages: topEntries(packageNames),
			integrations: topEntries(subject.integrations),
		}
		return {
			subjectKind: subject.subjectKind,
			subjectId: subject.subjectId,
			month: input.month,
			counts: subject.counts,
			activeDays: subject.interactiveByDay.size,
			busiestDay,
			busiestDayEvents: busiestDay ? busiestDayEvents : null,
			longestStreakDays: longestStreak(subject.interactiveByDay.keys()),
			top: top.packages.length > 0 || top.integrations.length > 0 ? top : null,
		}
	})
}
