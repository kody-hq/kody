/**
 * Per-route budgets for sequential round-trip depth: the longest chain of D1
 * and Durable Object or service binding calls where each one waited for the
 * previous one. Production page time is roughly depth times one round trip,
 * so a new waterfall shows up here before users feel it.
 *
 * Budgets are the measured depth on the seeded large account plus a margin of
 * 1. When a change lowers a route's depth, lower its budget in the same PR.
 * Raising one needs a reason in the PR. Routes without an entry use
 * `defaultRoundTripBudget`. See docs/contributing/app-performance.md.
 */
import { readFile } from 'node:fs/promises'

/** Signed-out pages and routes not listed below. */
const defaultRoundTripBudget = 8

const roundTripBudgets: Record<string, number> = {
	'!/@{org}': 7,
	'/': 6,
	'/community': 10,
	'/@{org}': 14,
	'/@{org}/-/home': 17,
	'/@{org}/-/repositories': 12,
	'/@{org}/-/repositories/builds': 7,
	'/@{org}/-/apps': 13,
	'/@{org}/-/skills': 13,
	'/@{org}/-/jobs': 12,
	'/@{org}/-/workflows': 10,
	'/@{org}/-/execution-contexts': 10,
	'/@{org}/-/credentials': 10,
	'/@{org}/-/secrets': 3,
	'/@{org}/-/integrations': 10,
	'/@{org}/-/mcp-servers': 3,
	'/@{org}/-/webhooks': 9,
	'/@{org}/-/memories': 11,
	'/@{org}/-/activity': 10,
	'/@{org}/-/waiting': 12,
	'/@{org}/-/usage': 15,
	'/@{org}/-/billing': 16,
	'/@{org}/-/members': 12,
	'/@{org}/-/teams': 12,
	'/@{org}/-/grants': 14,
	'/@{org}/-/settings': 15,
	'/@{org}/-/profiles': 12,
	'/account': 12,
	'/account/security': 12,
	'/account/organizations': 9,
	'!/@{package}': 11,
	'/@{package}': 15,
	'/@{package}/settings': 16,
	'/@{package}/credentials': 21,
	'/@{package}/collaborators': 20,
	'/@{package}/triggers': 20,
}

const roundTripTraceHeaderName = 'x-kody-round-trips'

export type RouteLine = { path: string; anonymous: boolean; pattern: string }

/** `routes.txt` lines with `{name}` filled in; lines missing a value are skipped. */
export async function readRoutes(
	file: string,
	values: Record<string, string | undefined>,
) {
	const routes: Array<RouteLine> = []
	for (const raw of (await readFile(file, 'utf8')).split('\n')) {
		const line = raw.trim()
		if (!line || line.startsWith('#')) continue
		let skipped = false
		const filled = line.replace(/\{(\w+)\}/g, (_match, name: string) => {
			const value = values[name]
			if (!value) skipped = true
			return value ?? ''
		})
		if (skipped) continue
		routes.push({
			path: filled.replace(/^!/, ''),
			anonymous: filled.startsWith('!'),
			pattern: line,
		})
	}
	return routes
}

function parseRoundTripTrace(header: string | null) {
	const match = header?.match(/^depth=(\d+); ms=(\d+); chain="(.*)"$/)
	if (!match) return undefined
	return { depth: Number(match[1]), ms: Number(match[2]), chain: match[3]! }
}

/** Routes that answer something other than 200 by design. */
const expectedStatuses: Record<string, number> = {
	'/@{org}/-/secrets': 302,
	'/@{org}/-/mcp-servers': 302,
}

export type RouteDepth = {
	route: string
	status: number
	expectedStatus: number
	/** False when the response had no readable `x-kody-round-trips` trace. */
	traced: boolean
	depth: number
	ms: number
	chain: string
	budget: number
}

/**
 * Request every route twice (the first warms module initialization and lazily
 * created rows) and read the depth trace the dev and preview workers attach.
 */
export async function measureRouteDepths(input: {
	origin: string
	cookie: string
	routes: ReadonlyArray<RouteLine>
}) {
	const results: Array<RouteDepth> = []
	for (const route of input.routes) {
		let response!: Response
		for (let attempt = 0; attempt < 2; attempt++) {
			response = await fetch(input.origin + route.path, {
				headers: route.anonymous ? {} : { cookie: input.cookie },
				redirect: 'manual',
			})
			await response.arrayBuffer()
		}
		const trace = parseRoundTripTrace(
			response.headers.get(roundTripTraceHeaderName),
		)
		results.push({
			route: route.pattern,
			status: response.status,
			expectedStatus: expectedStatuses[route.pattern] ?? 200,
			traced: Boolean(trace),
			...(trace ?? { depth: 0, ms: 0, chain: '' }),
			budget: roundTripBudgets[route.pattern] ?? defaultRoundTripBudget,
		})
	}
	return results
}

/** Routes that answered the wrong status, had no trace, or went over budget. */
export function overBudget(results: ReadonlyArray<RouteDepth>) {
	return results.filter(
		(result) =>
			result.status !== result.expectedStatus ||
			!result.traced ||
			result.depth > result.budget,
	)
}

function describeResult(result: RouteDepth) {
	if (result.status !== result.expectedStatus) {
		return `${result.route}: answered ${result.status}, expected ${result.expectedStatus}, so its depth was not measured.`
	}
	if (!result.traced) {
		return `${result.route}: no x-kody-round-trips header. The trace runs only on dev, preview, and test workers.`
	}
	return `${result.route}: depth ${result.depth} is over its budget of ${result.budget} (tools/app-perf/round-trip-budget.ts).\n  chain: ${result.chain}`
}

export function describeOverBudget(results: ReadonlyArray<RouteDepth>) {
	return results.map(describeResult).join('\n')
}

export function formatDepthTable(results: ReadonlyArray<RouteDepth>) {
	return [
		'| Route | Status | Depth | Budget |',
		'| --- | --- | --- | --- |',
		...results.map(
			(result) =>
				`| \`${result.route}\` | ${result.status} | ${result.depth} | ${result.budget} |`,
		),
	].join('\n')
}
