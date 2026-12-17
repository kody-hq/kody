import { ZodError } from 'zod'
import { expect, test } from 'vitest'
import { reviewWindow } from './status-window.ts'
const today = '2026-12-17'
const day = '2026-12-16'
const sample = {
	day,
	total: 17,
	failed: 8,
	incidentMinutes: 7,
	declaredOutageMinutes: 7,
}
const snapshot = {
	generatedAt: today + 'T12:00:00Z',
	components: [
		{
			id: 'package_execution',
			days: [
				sample,
				{ ...sample, day: today },
				{ day: '2026-12-15', total: 0, failed: 0, incidentMinutes: 0 },
				{
					day: '2026-12-14',
					total: 2,
					failed: 2,
					incidentMinutes: 2,
					declaredOutageMinutes: 2,
				},
			],
		},
	],
}

test('the completed UTC window distinguishes observations, declared minutes and absent telemetry', () => {
	const result = reviewWindow(snapshot)
	expect(result).toMatchObject({
		from: '2026-09-18',
		through: day,
		days: 90,
		deployDaysMeasured: 0,
		listedIncidents: null,
	})
	const execution = result.observations.find(
		(row) => row.id === 'package_execution',
	)!
	expect(execution).toMatchObject({
		observedDays: 1,
		belowCadenceDays: 1,
		samples: 10,
		incidentFailures: 1,
		incidents: [
			{ minutes: 2, deploys: null },
			{ minutes: 7, deploys: null },
		],
	})
	expect(execution.missing).toHaveLength(89)
	expect(result.observations.find((row) => row.id === 'jobs')).toMatchObject({
		observedDays: 0,
		samples: 0,
		incidentFailures: null,
	})
	expect(result.traffic.every((row) => !row.observedDays)).toBe(true)
	expect(
		reviewWindow(snapshot, {}, '2026-12-18').observations.find(
			(row) => row.id === 'package_execution',
		)?.observedDays,
	).toBe(1)
	expect(reviewWindow(snapshot, {}, '2024-03-01').through).toBe('2024-02-29')
})

test('retains probes and other dates when legacy minutes double count an overlap', () => {
	const historical = {
		day: '2026-12-15',
		total: 1500,
		failed: 1460,
		incidentMinutes: 1460,
		declaredOutageMinutes: 60,
	}
	const result = reviewWindow({
		...snapshot,
		components: [{ id: 'jobs', days: [historical, sample] }],
	})
	expect(result.observations.find((r) => r.id === 'jobs')).toMatchObject({
		observedDays: 2,
		samples: 1450,
		failureSamples: 1450,
		incidentFailures: 1401,
		incidentDaysMeasured: 1,
		incidents: [
			{ day: historical.day, minutes: null, declared: 60, deploys: null },
			{ day, minutes: 7, declared: 7, deploys: null },
		],
	})
})

test('keeps daily request percentiles and deploy context local to measured surfaces', () => {
	const latencyMs = { samples: 4, p50: 1, p95: 7, p99: 12 }
	const publish = {
		surface: 'publish',
		day,
		attempts: 5,
		retries: 1,
		failures: 2,
		latencyMs,
	}
	const result = reviewWindow(snapshot, {
		workloads: [publish, { surface: 'scheduled', day, attempts: 0 }],
		deploys: [{ day, count: 2 }],
	})
	expect(result.traffic.find((r) => r.surface === 'publish')).toMatchObject({
		observedDays: 1,
		daily: [
			{
				attempts: 5,
				retries: 1,
				failures: 2,
				limited: null,
				deploys: 2,
				latencyMs,
			},
		],
	})
	expect(
		result.traffic.find((r) => r.surface === 'scheduled')?.observedDays,
	).toBe(0)
	expect(
		result.observations
			.find((r) => r.id === 'package_execution')
			?.incidents.at(-1)?.deploys,
	).toBe(2)
	expect(() =>
		reviewWindow(snapshot, { workloads: [publish, publish] }),
	).toThrow('Duplicate')
	expect(() =>
		reviewWindow(snapshot, { workloads: [{ ...publish, attempts: 2 }] }),
	).toThrow(/Invalid/)
	expect(() =>
		reviewWindow(snapshot, {
			workloads: [{ ...publish, latencyMs: { ...latencyMs, p95: 20 } }],
		}),
	).toThrow(/Invalid/)
	expect(() =>
		reviewWindow({
			...snapshot,
			components: [{ id: 'jobs', days: [{ ...sample, failed: 99 }] }],
		}),
	).toThrow(/Invalid/)
})

test('counts only consistent listed starts once, independently of per-component minutes', () => {
	const incident = {
		id: 3,
		component: 'app',
		startedAt: day + 'T12:00:00Z',
		resolvedAt: null,
		retrospective: null,
	}
	const input = {
		...snapshot,
		components: [...snapshot.components, { id: 'app', days: [sample] }],
		openIncidents: [incident],
		recentIncidents: [
			incident,
			{
				...incident,
				id: 4,
				component: 'package_execution',
				resolvedAt: today + 'T00:02:00Z',
				retrospective: {},
			},
			{ ...incident, id: 5, excludedReason: 'excluded' },
			{ ...incident, id: 6, resolvedAt: day + 'T13:00:00Z' },
			{ ...incident, id: 7, startedAt: today + 'T00:00:00Z' },
		],
	}
	const report = reviewWindow(input)
	expect(report.listedIncidents).toEqual({
		started: 3,
		resolvedByEnd: 1,
		withRetrospective: 1,
	})
	expect(report.observations.find((d) => d.id === 'app')?.incidents).toEqual([
		{ day, minutes: 7, declared: 7, deploys: null },
	])
	expect(() =>
		reviewWindow({
			...input,
			openIncidents: [{ ...incident, component: 'jobs' }],
		}),
	).toThrow('Inconsistent')
	expect(() =>
		reviewWindow({
			...snapshot,
			components: [{ id: 'app', days: [sample, sample] }],
		}),
	).toThrow('Duplicate')
})
test('a missing metric does not borrow another day’s denominator', () => {
	const busy = {
		day,
		surface: 'package',
		attempts: 100,
		failures: 1,
		limited: 0,
	}
	const quiet = {
		day: '2026-12-15',
		surface: 'package',
		attempts: 5,
		retries: 2,
	}
	const report = reviewWindow(snapshot, { workloads: [busy, quiet] })
	expect(report.traffic.find((row) => row.surface === 'package')).toMatchObject(
		{
			observedDays: 2,
			attempts: 105,
			failures: { days: 1, attempts: 100, count: 1 },
			retries: { days: 1, attempts: 5, count: 2 },
			limited: { days: 1, attempts: 100, count: 0 },
			latencyDays: 0,
		},
	)
	expect(() =>
		reviewWindow(snapshot, {
			workloads: [{ ...busy, requestId: 'unexpected' }],
		}),
	).toThrow(ZodError)
	expect(() =>
		reviewWindow(snapshot, { workloads: [{ ...busy, attempts: 0 }] }),
	).toThrow(ZodError)
	expect(() =>
		reviewWindow({
			...snapshot,
			components: [
				{ id: 'jobs', days: [{ ...sample, declaredOutageMinutes: 8 }] },
			],
		}),
	).toThrow(ZodError)
})

test('missing component counters remain unknown even when samples exist', () => {
	const days = [
		{ day, total: 100 },
		{ day: '2026-12-15', total: 0 },
		{ day: '2026-12-14', incidentMinutes: 2 },
	]
	const report = reviewWindow({
		...snapshot,
		components: [{ id: 'jobs', days }],
	})
	expect(report.observations.find((row) => row.id === 'jobs')).toMatchObject({
		observedDays: 1,
		samples: 100,
		failureSamples: 0,
		incidentFailures: null,
		incidentDaysMeasured: 1,
		incidents: [{ minutes: 2 }],
	})
})

test('partial latency aggregates keep the measured percentile and zero samples remain unknown', () => {
	const run = {
		day,
		surface: 'interactive',
		attempts: 23,
		latencyMs: { samples: 20, p95: 12 },
	}
	const report = reviewWindow(snapshot, {
		workloads: [run, { ...run, day: '2026-12-15', latencyMs: { samples: 0 } }],
	})
	expect(
		report.traffic.find((row) => row.surface === 'interactive'),
	).toMatchObject({
		latencyDays: 1,
		daily: [
			{ latencyMs: null },
			{ latencyMs: { samples: 20, p50: null, p95: 12, p99: null } },
		],
	})
	expect(() =>
		reviewWindow(snapshot, {
			workloads: [{ ...run, latencyMs: { samples: 0, p50: 1 } }],
		}),
	).toThrow(ZodError)
})

test('rejects aggregate rows without their measurement counts', () => {
	const workload = { day, surface: 'interactive' }
	for (const aggregate of [
		{ workloads: [{ ...workload, failures: 1 }] },
		{ workloads: [{ ...workload, attempts: 7, latencyMs: { p95: 42 } }] },
		{ deploys: [{ day }] },
	]) {
		expect(() => reviewWindow(snapshot, aggregate)).toThrow(ZodError)
	}
})
