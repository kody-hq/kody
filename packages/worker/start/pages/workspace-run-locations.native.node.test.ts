import { jsx } from 'react/jsx-runtime'
import { expect, test } from 'vitest'
import {
	buildRunLocations,
	splitRunLocationContexts,
	type RegisteredRunContext,
	type RunLocationCount,
} from '#universal/run-locations.ts'
import { renderStartPage } from '../test-support/render-start-page.ts'
import {
	RunLocationsPanel,
	WorkspaceRunLocations,
	runLocationsCaption,
	runLocationsCountsTooltip,
} from './workspace-run-locations.tsx'

const count = (
	ranOn: string,
	value: number,
	extra: Partial<RunLocationCount> = {},
): RunLocationCount => ({
	ranOn,
	status: 'success',
	fallbackFrom: '',
	fallbackReason: '',
	name: '',
	count: value,
	...extra,
})

function contexts(length: number): Array<RegisteredRunContext> {
	return Array.from({ length }, (_, i) => ({
		id: `ctx-${i}`,
		name: `machine-${i}`,
		offline: false,
	}))
}

async function render(
	input: Parameters<typeof buildRunLocations>[0],
	desktop = false,
) {
	const locations = buildRunLocations(input)
	const html = await renderStartPage(
		jsx(RunLocationsPanel, { locations, orgSlug: 'acme', desktop }),
		'/@acme/-/overview',
	)
	return { html, locations }
}

test('collapsed: top 5 contexts, Show N more, then local and cloud last', async () => {
	const { html, locations } = await render({
		contexts: contexts(12),
		counts: [
			...contexts(12)
				.reverse()
				.map((context, i) => count(`context:${context.id}`, i + 1)),
			count('local', 3),
			count('cloud', 100),
		],
	})
	expect(
		splitRunLocationContexts(locations.contexts, true).visible,
	).toHaveLength(12)
	expect(locations).toMatchObject({
		totalRuns: 181,
		maxRuns: 100,
		local: { runs: 3 },
		cloud: { runs: 100 },
	})
	expect(html).toContain('Last 7 days · UTC')
	expect(html).toContain(runLocationsCountsTooltip)
	expect(html).toContain('Show 7 more')
	expect(html).toContain('aria-expanded="false"')
	expect(html).toContain('machine-4')
	expect(html).not.toContain('machine-5<')
	const order = [
		'machine-0',
		'machine-4',
		'Show 7 more',
		'data-run-location="local"',
		'data-run-location="cloud"',
	]
	const positions = order.map((text) => html.indexOf(text))
	expect(positions).toEqual([...positions].sort((a, b) => a - b))
	expect(html).toContain('href="/@acme/-/execution-contexts/ctx-0"')
	expect(html).toContain('ranOn=local')
	expect(html).toContain('ranOn=cloud')
	expect(html).not.toContain('Add an execution context.')
})

test('a short list with no local runs scales bars to the busiest row and links local setup', async () => {
	const { html } = await render({
		contexts: contexts(2),
		counts: [
			count('context:ctx-0', 5),
			count('context:ctx-1', 2),
			count('cloud', 10),
		],
	})
	expect(html).not.toContain('more</')
	expect(html).not.toContain('Show less')
	expect(html).toContain('width:50%')
	expect(html).toContain('width:100%')
	expect(html).toContain('href="/docs/local-execute"')
	expect(html).not.toContain('ranOn=local')
})

test('an empty context list links to the download on web and machine setup on desktop', async () => {
	const { html: web } = await render({
		contexts: [],
		counts: [count('cloud', 4)],
	})
	expect(web).toContain('href="/download"')
	expect(web).toContain('href="/docs/execution-contexts"')
	expect(web).not.toContain('Set up this machine')

	const { html: desktop } = await render(
		{ contexts: [], counts: [count('cloud', 4), count('local', 2)] },
		true,
	)
	expect(desktop).toContain('href="/@acme/-/execution-contexts"')
	expect(desktop).toContain('href="/docs/execution-contexts"')
	expect(desktop).not.toContain('href="/download"')
	expect(desktop).toContain('data-run-location="local"')
	expect(desktop).toContain('Set up this machine')
	expect(desktop.indexOf('Set up this machine')).toBeLessThan(
		desktop.indexOf('data-run-location="local"'),
	)
})

test('fallback notes, Offline badge, and danger only at 10% or more', async () => {
	const { html } = await render({
		contexts: [
			{ id: 'ctx-0', name: 'laptop', offline: true },
			{ id: 'ctx-1', name: 'build-box', offline: false },
		],
		counts: [
			count('context:ctx-0', 9),
			count('context:ctx-0', 1, { status: 'error' }),
			count('context:ctx-1', 100),
			count('context:ctx-1', 11, { status: 'error' }),
			count('cloud', 20),
			count('cloud', 3, { fallbackFrom: 'ctx-0', fallbackReason: 'offline' }),
		],
	})
	expect(html).toContain('Offline')
	expect(html).toContain(
		'3 more finished on Kody cloud after this machine was offline',
	)
	expect(html).toContain('Includes 3 that fell back after laptop was offline')
	// laptop is exactly 10%: danger. build-box is 9.9%: muted.
	expect(html).toMatch(/data-error-rate="danger"[^>]*>10% errors/)
	expect(html).toMatch(/data-error-rate="muted"[^>]*>9% errors/)
})

test('multiple fallback sources show per-machine reasons and a combined cloud total', async () => {
	const { html, locations } = await render({
		contexts: contexts(3),
		counts: [
			count('cloud', 2, { fallbackFrom: 'ctx-0', fallbackReason: 'offline' }),
			count('cloud', 1, {
				fallbackFrom: 'ctx-0',
				fallbackReason: 'busy',
				status: 'error',
			}),
			count('cloud', 1, { fallbackFrom: 'ctx-1', fallbackReason: 'rejected' }),
			count('cloud', 1, { fallbackFrom: 'ctx-1', fallbackReason: 'paused' }),
			count('cloud', 4, { fallbackFrom: 'ctx-2', fallbackReason: 'timeout' }),
		],
	})
	expect(locations.cloud).toMatchObject({
		runs: 9,
		errors: 1,
		fallbackFromName: null,
		fallbackReason: null,
	})
	expect(html).toContain('Includes 9 that fell back from 3 contexts')
	expect(html).toContain(
		'3 more finished on Kody cloud after this machine was unavailable',
	)
	expect(html).toContain(
		'2 more finished on Kody cloud after this machine declined',
	)
	expect(html).toContain(
		'4 more finished on Kody cloud after this machine was unavailable',
	)
})

test('unreadable location counts show an unavailable state, not zero totals', async () => {
	const html = await renderStartPage(
		jsx(WorkspaceRunLocations, { locations: null, orgSlug: 'acme' }),
		'/@acme/-/overview',
	)
	expect(html).toContain('data-run-locations-unavailable')
	expect(html).not.toContain('Kody cloud is always last')
	expect(html).not.toContain('data-run-locations-callout')
})

test('an unreadable context list hides the setup call-out and advice', async () => {
	const { html } = await render({ contexts: null, counts: [count('cloud', 2)] })
	expect(html).not.toContain('data-run-locations-callout')
	expect(html).toContain('2 top-level runs on Kody cloud.')
	expect(html).not.toContain('Add an execution context')
})

test('cloud fallbacks still identify a retired context when the fallback arrives first', async () => {
	const { html, locations } = await render({
		contexts: [],
		counts: [
			count('cloud', 3, { fallbackFrom: 'ctx-gone', fallbackReason: 'busy' }),
			count('context:ctx-gone', 2, { name: 'retired' }),
		],
	})
	expect(html).toContain('Includes 3 that fell back after retired was busy')
	expect(html).toContain(
		'3 more finished on Kody cloud after this machine was busy',
	)
	expect(runLocationsCaption(locations)).toBe(
		'5 top-level runs. Contexts are listed by how many ran there. Kody cloud is always last.',
	)
})
