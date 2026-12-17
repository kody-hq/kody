import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { statusComponentIds } from '../packages/status/status-types.ts'
import { uptimeWindowDates } from '../packages/status/day-bars.ts'
import { isExecutedDirectly } from './node-runtime.ts'

const date = z.iso.date()
const count = z.int().nonnegative()
const daily = z
	.object({
		day: date,
		total: count.nullish(),
		failed: count.nullish(),
		incidentMinutes: count.nullish(),
		declaredOutageMinutes: count.max(1440).optional(),
	})
	.refine(
		(row) =>
			(row.failed == null || row.total == null || row.failed <= row.total) &&
			[row.failed, row.total, row.incidentMinutes].every(
				(n) => n == null || (row.declaredOutageMinutes ?? 0) <= n,
			),
	)
const surface = z.enum(['scheduled', 'package', 'publish', 'interactive'])
const percentile = z
	.number()
	.nonnegative()
	.nullish()
	.transform((value) => value ?? null)
const latency = z
	.strictObject({
		samples: count,
		p50: percentile,
		p95: percentile,
		p99: percentile,
	})
	.refine((row) => {
		const measured = [row.p50, row.p95, row.p99].filter(
			(value) => value !== null,
		)
		return (
			measured.length === 0 ||
			(row.samples > 0 && measured.every((n, i) => !i || measured[i - 1]! <= n))
		)
	})
	.transform((row) => (row.samples ? row : null))
const workload = z
	.strictObject({
		day: date,
		surface,
		attempts: count,
		failures: count.nullish(),
		retries: count.nullish(),
		limited: count.nullish(),
		latencyMs: latency.nullish(),
	})
	.refine((row) =>
		[row.failures, row.retries, row.limited, row.latencyMs?.samples].every(
			(n) => (n ?? 0) <= row.attempts,
		),
	)
const incident = z
	.object({
		id: count,
		component: z.enum(statusComponentIds),
		startedAt: z.iso.datetime(),
		resolvedAt: z.iso.datetime().nullable(),
		excludedReason: z.string().optional(),
		retrospective: z.object({}).nullable().optional(),
	})
	.refine(
		(i) => !i.resolvedAt || Date.parse(i.resolvedAt) >= Date.parse(i.startedAt),
	)
const snapshot = z.object({
	generatedAt: z.iso.datetime(),
	components: z.array(
		z.object({ id: z.enum(statusComponentIds), days: z.array(daily) }),
	),
	openIncidents: z.array(incident).optional(),
	recentIncidents: z.array(incident).optional(),
})
const supplement = z.strictObject({
	workloads: z.array(workload).default([]),
	deploys: z.array(z.strictObject({ day: date, count })).default([]),
})

function unique<T>(items: Array<T>, key: (item: T) => string) {
	const map = new Map(items.map((item) => [key(item), item]))
	if (map.size !== items.length) throw new Error('Duplicate aggregate')
	return map
}

// A snapshot's trailing slot is a partial day. Never promote it to complete
// when reviewing an older snapshot at a later date.
export function reviewWindow(
	value: unknown,
	aggregates: unknown = {},
	asOf?: string,
) {
	const data = snapshot.parse(value)
	const { workloads, deploys } = supplement.parse(aggregates)
	const generated = data.generatedAt.slice(0, 10)
	const end = date.parse(asOf ?? generated)
	const days = uptimeWindowDates(Date.parse(end) - 1)
	const deployment = unique(deploys, (d) => d.day)
	const deployCount = (day: string) => deployment.get(day)?.count ?? null
	const components = unique(data.components, (c) => c.id)
	const observations = statusComponentIds.map((id) => {
		const rows = unique(components.get(id)?.days ?? [], (d) => d.day)
		let samples = 0
		let failures = 0
		let failureSamples = 0
		let observedDays = 0
		let belowCadenceDays = 0
		let aboveCadenceDays = 0
		let incidentDaysMeasured = 0
		const incidents = []
		const missing: Array<string> = []
		for (const day of days) {
			const row = day < generated ? rows.get(day) : undefined
			const declared = row?.declaredOutageMinutes ?? 0
			const probes = row?.total == null ? 0 : row.total - declared
			// Older snapshots added overlapping declared and probe intervals.
			// Keep independent probe counts but never clamp an impossible duration.
			const minutes =
				row?.incidentMinutes != null && row.incidentMinutes <= 1440
					? row.incidentMinutes
					: null
			if (minutes !== null && (probes > 0 || minutes > 0))
				incidentDaysMeasured++
			if (row && ((row.incidentMinutes ?? 0) > 0 || declared > 0))
				incidents.push({
					day,
					minutes,
					declared,
					deploys: deployCount(day),
				})
			if (!row || !probes) {
				missing.push(day)
				continue
			}
			observedDays++
			if (probes < 1440) belowCadenceDays++
			if (probes > 1440) aboveCadenceDays++
			samples += probes
			if (row.failed != null) {
				failureSamples += probes
				failures += row.failed - declared
			}
		}
		return {
			id,
			observedDays,
			belowCadenceDays,
			aboveCadenceDays,
			missing,
			samples,
			failureSamples,
			incidentFailures: failureSamples ? failures : null,
			incidentDaysMeasured,
			incidents,
		}
	})
	const byWorkload = unique(workloads, (w) => w.surface + '/' + w.day)
	const traffic = surface.options.map((name) => {
		const daily = days.flatMap((day) => {
			const row = byWorkload.get(name + '/' + day)
			if (!row?.attempts) return []
			return [
				{
					day,
					attempts: row.attempts,
					failures: row.failures ?? null,
					retries: row.retries ?? null,
					limited: row.limited ?? null,
					latencyMs: row.latencyMs ?? null,
					deploys: deployCount(day),
				},
			]
		})
		function metric(field: 'failures' | 'retries' | 'limited') {
			const reported = daily.filter((row) => row[field] !== null)
			return {
				days: reported.length,
				attempts: reported.reduce((sum, row) => sum + row.attempts, 0),
				count: reported.length
					? reported.reduce((sum, row) => sum + row[field]!, 0)
					: null,
			}
		}
		return {
			surface: name,
			observedDays: daily.length,
			attempts: daily.length
				? daily.reduce((sum, row) => sum + row.attempts, 0)
				: null,
			failures: metric('failures'),
			retries: metric('retries'),
			limited: metric('limited'),
			latencyDays: daily.filter(
				(row) =>
					row.latencyMs &&
					[row.latencyMs.p50, row.latencyMs.p95, row.latencyMs.p99].some(
						(value) => value !== null,
					),
			).length,
			daily,
		}
	})
	// The public lists are bounded and may overlap. Count only listed starts.
	const entries = new Map<number, z.infer<typeof incident>>()
	for (const entry of [
		...(data.openIncidents ?? []),
		...(data.recentIncidents ?? []),
	]) {
		const known = entries.get(entry.id)
		if (known && JSON.stringify(known) !== JSON.stringify(entry))
			throw new Error('Inconsistent incident')
		entries.set(entry.id, entry)
	}
	const listed =
		data.openIncidents && data.recentIncidents
			? [...entries.values()].filter(
					(i) =>
						!i.excludedReason &&
						days.includes(i.startedAt.slice(0, 10)) &&
						i.startedAt.slice(0, 10) < generated,
				)
			: null
	return {
		from: days[0],
		through: days.at(-1),
		days: days.length,
		observations,
		traffic,
		deployDaysMeasured: days.filter((day) => deployment.has(day)).length,
		deployments: days.map((day) => ({ day, count: deployCount(day) })),
		listedIncidents: listed
			? {
					started: listed.length,
					resolvedByEnd: listed.filter(
						(i) => i.resolvedAt && i.resolvedAt.slice(0, 10) < end,
					).length,
					withRetrospective: listed.every((i) => i.retrospective !== undefined)
						? listed.filter((i) => i.retrospective).length
						: null,
				}
			: null,
	}
}

if (isExecutedDirectly(import.meta.url)) {
	try {
		const [asOf, path] = process.argv.slice(2)
		if (asOf && Date.parse(asOf) > Date.now())
			throw new Error('Unfinished UTC boundary')
		const result = reviewWindow(
			JSON.parse(readFileSync(0, 'utf8')),
			path ? JSON.parse(readFileSync(path, 'utf8')) : {},
			asOf,
		)
		console.log(JSON.stringify(result, null, 2))
	} catch {
		console.error(
			'Invalid status snapshot, UTC date, or daily aggregates. Check counts, dates, duplicates and percentiles.',
		)
		process.exitCode = 1
	}
}
