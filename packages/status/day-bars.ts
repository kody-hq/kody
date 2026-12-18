/**
 * 90-day status bars follow opened incidents, not raw probe failures.
 * Isolated ticks below the consecutive-failure threshold stay green.
 */

import type { AttachedStatusIncident } from '@kody-internal/shared/status-manual-incident.ts'
import type { ComponentDayStat, ComponentSnapshot } from './status-types.ts'

export type IncidentSpan = {
	startedAt: number
	resolvedAt: number | null
}

export type DayBarKind = 'empty' | 'ok' | 'partial' | 'bad'

export type DailyStatusRecord = {
	date: string
	day: ComponentDayStat | null
	kind: DayBarKind
	outcome: string
	probeTotal: number
	probeFailed: number
	incidents: ReadonlyArray<AttachedStatusIncident>
	incidentHref: string | null
}

export const uptimeWindowDays = 90

const dayMs = 24 * 60 * 60 * 1000
const minuteMs = 60_000
const majorIncidentMinutes = 60
const majorFailedRatio = 0.05

export function uptimeWindowDates(now: number): Array<string> {
	return Array.from({ length: uptimeWindowDays }, (_, index) =>
		new Date(now - (uptimeWindowDays - 1 - index) * dayMs)
			.toISOString()
			.slice(0, 10),
	)
}

function utcDayStartMs(day: string): number {
	return Date.parse(`${day}T00:00:00.000Z`)
}

export function incidentMinutesForDay(
	day: string,
	spans: ReadonlyArray<IncidentSpan>,
	now: number,
): number {
	const dayStart = utcDayStartMs(day)
	if (!Number.isFinite(dayStart)) return 0
	const dayEnd = dayStart + dayMs
	// Clip before ordering so a long history only sorts the intervals that
	// can contribute to this day. Count the union once for this component.
	const intervals = spans
		.filter(
			(span) => span.startedAt < dayEnd && (span.resolvedAt ?? now) > dayStart,
		)
		.sort((a, b) => a.startedAt - b.startedAt)
	let overlapMs = 0
	let through = dayStart
	for (const span of intervals) {
		const end = Math.min(span.resolvedAt ?? now, dayEnd)
		overlapMs += Math.max(0, end - Math.max(through, span.startedAt))
		through = Math.max(through, end)
	}
	if (overlapMs <= 0) return 0
	return Math.max(1, Math.floor(overlapMs / minuteMs))
}

export function dayBarKind(day: ComponentDayStat): DayBarKind {
	if (day.declaredOutageMinutes) return 'bad'
	if (day.total === 0) return 'empty'
	if (day.incidentMinutes === 0) return 'ok'
	const failedRatio = day.failed / day.total
	if (
		failedRatio >= majorFailedRatio ||
		day.incidentMinutes >= majorIncidentMinutes
	) {
		return 'bad'
	}
	return 'partial'
}

export function dayBarClassName(kind: DayBarKind): string {
	switch (kind) {
		case 'ok':
			return 'bar'
		case 'empty':
			return 'bar empty'
		case 'partial':
			return 'bar partial'
		case 'bad':
			return 'bar bad'
		default: {
			kind satisfies never
			throw new Error(`Unknown day bar kind: ${String(kind)}`)
		}
	}
}

function dailyOutcome(day: ComponentDayStat, kind: DayBarKind): string {
	if (day.declaredOutageMinutes) {
		return `${day.declaredOutageMinutes} min declared outage`
	}
	switch (kind) {
		case 'empty':
			return 'no data'
		case 'ok': {
			if (day.failed === 0) return '100% up'
			const noun = day.failed === 1 ? 'failure' : 'failures'
			return `${day.failed} isolated probe ${noun}, no incident`
		}
		case 'partial':
		case 'bad': {
			const pct = (((day.total - day.failed) / day.total) * 100).toFixed(2)
			return `${day.incidentMinutes} min incident · ${pct}% up`
		}
		default: {
			kind satisfies never
			throw new Error(`Unknown day bar kind: ${String(kind)}`)
		}
	}
}

export function dailyStatusRecords(
	component: ComponentSnapshot,
	windowDates: ReadonlyArray<string>,
	attachments: ReadonlyArray<AttachedStatusIncident>,
): Array<DailyStatusRecord> {
	const daysByDate = new Map(component.days.map((day) => [day.day, day]))
	return windowDates.map((date) => {
		const day = daysByDate.get(date) ?? null
		const kind = day ? dayBarKind(day) : 'empty'
		const declared = day?.declaredOutageMinutes ?? 0
		const start = utcDayStartMs(date)
		const end = start + dayMs
		const incidents = declared
			? attachments.filter((entry) =>
					entry.windows.some(
						(window) =>
							Date.parse(window.startedAt) < end &&
							Date.parse(window.resolvedAt) > start,
					),
				)
			: []
		const first = incidents[0]
		return {
			date,
			day,
			kind,
			outcome: day ? dailyOutcome(day, kind) : 'no data',
			probeTotal: (day?.total ?? 0) - declared,
			probeFailed: (day?.failed ?? 0) - declared,
			incidents,
			incidentHref: first
				? incidents.length === 1
					? `#manual-incident-${first.incident.id}`
					: `#incident-history-${component.id}`
				: null,
		}
	})
}
