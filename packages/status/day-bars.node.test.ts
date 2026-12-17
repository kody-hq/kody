import { expect, test } from 'vitest'
import {
	dayBarKind,
	incidentMinutesForDay,
	type IncidentSpan,
} from './day-bars.ts'
import type { ComponentDayStat } from './status-types.ts'

function day(overrides: Partial<ComponentDayStat> = {}): ComponentDayStat {
	return {
		day: '2026-08-19',
		total: 1440,
		failed: 0,
		incidentMinutes: 0,
		...overrides,
	}
}

test('day bars follow opened incidents and keep isolated probe failures green', () => {
	expect(dayBarKind(day({ total: 0 }))).toBe('empty')
	expect(dayBarKind(day())).toBe('ok')
	expect(dayBarKind(day({ failed: 2 }))).toBe('ok')
	expect(dayBarKind(day({ failed: 6, incidentMinutes: 6 }))).toBe('partial')
	expect(dayBarKind(day({ failed: 90, incidentMinutes: 90 }))).toBe('bad')
	expect(dayBarKind(day({ failed: 80, incidentMinutes: 20 }))).toBe('bad')

	const midnight = Date.parse('2026-08-12T00:00:00.000Z')
	const now = Date.parse('2026-08-12T12:00:00.000Z')
	const crossing: IncidentSpan = {
		startedAt: Date.parse('2026-08-11T23:58:00.000Z'),
		resolvedAt: Date.parse('2026-08-12T00:03:00.000Z'),
	}
	expect(incidentMinutesForDay('2026-08-11', [crossing], now)).toBe(2)
	expect(incidentMinutesForDay('2026-08-12', [crossing], now)).toBe(3)
	expect(incidentMinutesForDay('2026-08-13', [crossing], now)).toBe(0)
	expect(
		incidentMinutesForDay(
			'2026-08-12',
			[{ startedAt: midnight, resolvedAt: null }],
			now,
		),
	).toBe(720)
	expect(incidentMinutesForDay('not-a-day', [crossing], now)).toBe(0)

	const underHour = incidentMinutesForDay(
		'2026-08-12',
		[
			{
				startedAt: midnight,
				resolvedAt: midnight + 59 * 60_000 + 30_000,
			},
		],
		now,
	)
	expect(underHour).toBe(59)
	expect(dayBarKind(day({ failed: 59, incidentMinutes: underHour }))).toBe(
		'partial',
	)
})

test('overlapping, nested and open incidents contribute their union within a UTC day', () => {
	const day = '2026-08-12'
	const minute = (n: number) => Date.parse(day + 'T00:00:00Z') + n * 60_000
	const spans = [
		{ startedAt: minute(6), resolvedAt: null },
		{ startedAt: minute(-3), resolvedAt: minute(8) },
		{ startedAt: minute(2), resolvedAt: minute(4) },
		{ startedAt: minute(2), resolvedAt: minute(4) },
		{ startedAt: minute(15), resolvedAt: minute(15) },
	]
	expect(incidentMinutesForDay(day, spans, minute(15))).toBe(15)
	expect(incidentMinutesForDay('2026-08-11', spans, minute(15))).toBe(3)
	expect(incidentMinutesForDay(day, spans, minute(1500))).toBe(1440)
	expect(spans[0]?.resolvedAt).toBeNull()
})
