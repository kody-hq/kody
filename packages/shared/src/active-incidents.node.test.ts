import { afterEach, expect, test, vi } from 'vitest'
import { resetIsolateState } from './isolate-state-test-support.ts'
import {
	annotateExecuteFailure,
	parseActiveIncidents,
	readActiveIncidents,
	withIncidentNote,
} from './active-incidents.ts'

const startedAt = '2026-12-29T22:32:00.000Z'
const probe = {
	component: 'package_execution',
	startedAt,
	resolvedAt: null,
	detail: 'Package execution check failed: HTTP 500.',
}
const manual = {
	components: ['jobs', 'app'],
	startedAt,
	resolvedAt: null,
	title: 'Delayed runs',
	bodyMarkdown: 'Long description',
}
const snapshot = { openIncidents: [probe], manualIncidents: [manual] }

afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllGlobals()
	resetIsolateState()
})

test('only open public incidents with known components contribute copy', () => {
	expect(
		parseActiveIncidents({
			openIncidents: [probe, { ...probe, component: 'invalid' }, null],
			manualIncidents: [
				manual,
				{ ...manual, resolvedAt: startedAt },
				{ ...manual, resolvedAt: undefined },
				{ ...manual, startedAt: 'invalid' },
			],
			recentIncidents: [probe],
		}),
	).toEqual([
		{ components: ['Package execution'], startedAt, detail: probe.detail },
		{ components: ['Jobs', 'App & API'], startedAt, detail: manual.title },
	])
})

test('execute keeps metadata, retry guidance and codes through a server and CLI pass', async () => {
	const fetch = vi.fn(async () => Response.json(snapshot))
	vi.stubGlobal('fetch', fetch)
	const error = 'Internal error'
	const expected =
		error +
		' Kody has an active incident affecting Package execution, Jobs, App & API. See https://status.kody.build.'
	const result = {
		content: [
			{ type: 'text', text: 'conversationId: example' },
			{ type: 'text', text: error },
		],
		structuredContent: {
			error,
			errorCode: 'internal_error',
			executionFailure: { safe_to_retry: false },
		},
	}
	await annotateExecuteFailure(result)
	await annotateExecuteFailure(result)
	expect(result.content.map((item) => item.text)).toEqual([
		'conversationId: example',
		expected,
	])
	expect(result.structuredContent).toEqual({
		error: expected,
		errorCode: 'internal_error',
		executionFailure: { safe_to_retry: false },
	})
	expect(await withIncidentNote(expected)).toBe(expected)
	expect(fetch).toHaveBeenCalledTimes(1)
})

test('a stuck body times out, caches the failure and recovers, then clears on resolution', async () => {
	vi.useFakeTimers()
	const fetch = vi
		.fn()
		.mockResolvedValueOnce({ ok: true, json: () => new Promise(() => {}) })
		.mockResolvedValueOnce(Response.json(snapshot))
		.mockResolvedValueOnce(Response.json({ openIncidents: [] }))
	vi.stubGlobal('fetch', fetch)
	const pending = withIncidentNote('original')
	await vi.advanceTimersByTimeAsync(350)
	expect(await pending).toBe('original')
	expect(await readActiveIncidents()).toEqual([])
	expect(fetch).toHaveBeenCalledTimes(1)
	vi.advanceTimersByTime(30_000)
	expect(await readActiveIncidents()).toHaveLength(2)
	vi.advanceTimersByTime(30_000)
	expect(await readActiveIncidents()).toEqual([])
})

test.each([
	new Response('bad json'),
	Response.json({ error: 'offline' }, { status: 503 }),
])('invalid status leaves errors intact', async (response) => {
	vi.stubGlobal('fetch', async () => response)
	expect(await withIncidentNote('original')).toBe('original')
})
