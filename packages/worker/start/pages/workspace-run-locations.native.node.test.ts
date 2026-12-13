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
	expect(html).toContain('Where runs happened')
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
	expect(html).not.toContain('\u2014')
})

test('few contexts: no expander, bars scale to the largest row', async () => {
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
	expect(html).toContain(
		'17 top-level runs. Contexts are listed by how many ran there. Kody cloud is always last.',
	)
})

test('no --local runs shows the compact local call-out in the footer slot', async () => {
	const { html } = await render({
		contexts: contexts(1),
		counts: [count('context:ctx-0', 1), count('cloud', 1)],
	})
	expect(html).toContain('data-run-locations-local-callout')
	expect(html).toContain(
		'runs code on your machine, without registering an execution context.',
	)
	expect(html).toContain('href="/docs/local-execute"')
	expect(html).toContain('Read the local execute guide')
	expect(html).not.toContain('ranOn=local')
})

test('no contexts on the web: Download Kody and CLI setup, never Set up this machine', async () => {
	const { html } = await render({ contexts: [], counts: [count('cloud', 4)] })
	expect(html).toContain('data-run-locations-callout="web"')
	expect(html).toContain(
		'Run execute on a machine of yours, like a laptop or build server, instead of only on Kody cloud.',
	)
	expect(html).toContain('Download Kody')
	expect(html).toContain('href="/download"')
	expect(html).toContain('Set up with the CLI')
	expect(html).toContain('href="/docs/execution-contexts"')
	expect(html).not.toContain('Set up this machine')
	expect(html).toContain(
		'4 top-level runs on Kody cloud. Add an execution context to run on a machine of yours.',
	)
})

test('no contexts in the desktop app: Set up this machine and the guide', async () => {
	const { html } = await render(
		{ contexts: [], counts: [count('cloud', 4), count('local', 2)] },
		true,
	)
	expect(html).toContain('data-run-locations-callout="desktop"')
	expect(html).toContain('Set up this machine')
	expect(html).toContain('href="/@acme/-/execution-contexts"')
	expect(html).toContain('Read the guide')
	expect(html).not.toContain('Download Kody')
	// The execution-context call-out still leads when --local has runs.
	expect(html.indexOf('Set up this machine')).toBeLessThan(
		html.indexOf('data-run-location="local"'),
	)
	expect(html).toContain(
		'6 top-level runs on Kody cloud and CLI --local. Add an execution context to run on a machine of yours.',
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
	expect(html).toContain('Where runs happened')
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
