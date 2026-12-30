import { queuedSubscriptionResponse } from '#worker/test-support/queued-subscription.ts'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { checkD1OverloadAndAlert } from './d1-overload-alert.ts'

const dispatch = vi.hoisted(() => vi.fn())
vi.mock('#worker/package-invocations/admin-package-subscriptions.ts', () => ({
	dispatchAdminPackageSubscriptionEvent: dispatch,
}))
const accountTag = 'test-only-account'
const databaseId = '11111111-1111-1111-1111-111111111111'
const now = new Date('2026-12-30T02:25:00Z')
function sample(offset: number, count: number) {
	return {
		count,
		dimensions: {
			datetime: new Date(now.getTime() - 600_000 + offset * 1000).toISOString(),
		},
	}
}
function unavailable(offset: number, requests: number) {
	return { dimensions: sample(offset, 0).dimensions, sum: { requests } }
}
function analytics(groups: Array<unknown>, failures: unknown = []) {
	return {
		errors: null,
		data: {
			viewer: {
				accounts: [
					{
						d1AnalyticsAdaptiveGroups: groups,
						workersInvocationsAdaptive: failures,
					},
				],
			},
		},
	}
}
function fixture() {
	const kv = new Map<string, string>()
	const env = {
		SENTRY_ENVIRONMENT: 'production',
		APP_BASE_URL: 'https://example.com',
		CLOUDFLARE_ACCOUNT_ID: accountTag,
		CLOUDFLARE_API_TOKEN: 'test-only-analytics',
		DR_D1_PACED_SOURCES: JSON.stringify([
			{
				binding: 'AUDIT_DB',
				name: 'audit',
				id: '22222222-2222-2222-2222-222222222222',
			},
			{ binding: 'APP_DB', name: 'app', id: databaseId },
		]),
		BUNDLE_ARTIFACTS_KV: {
			get: async (key: string) => kv.get(key) ?? null,
			put: async (key: string, value: string) => kv.set(key, value),
		},
	} as unknown as Env
	return { env, now }
}
const request = vi.fn<typeof fetch>()
beforeEach(() => {
	vi.stubGlobal('fetch', request.mockReset())
	dispatch.mockReset().mockResolvedValue([{ status: 200, body: { ok: true } }])
	consoleWarn.mockImplementation(() => {})
})
afterEach(() => vi.unstubAllGlobals())

test('without log access a rolling ten-second primary peak can issue only a pressure warning', async () => {
	const input = fixture()
	const samples = [sample(16, 2100), sample(7, 2100), sample(21, 52)]
	request.mockImplementation(async () => Response.json(analytics(samples)))
	await expect(checkD1OverloadAndAlert(input)).resolves.toEqual({
		status: 'notified',
		peakBatches: 4200,
	})
	expect(request).toHaveBeenCalledOnce()
	const [url, init] = request.mock.calls[0]!
	expect(String(url)).toBe('https://api.cloudflare.com/client/v4/graphql')
	const body = JSON.parse(String(init?.body))
	expect(body.variables).toEqual({
		accountTag,
		databaseId,
		start: sample(0, 0).dimensions.datetime,
		end: now.toISOString(),
	})
	expect(body.query).toContain('databaseRole: "primary"')
	expect(body.query).toContain('limit: 600')
	expect(body.query).not.toContain('d1Queries')
	expect(body.query).toContain('workersInvocationsAdaptive')
	expect(body.query).toContain(
		'scriptName: "kody-production", eventType: "fetch", httpResponseStatus: 503',
	)
	expect(dispatch).toHaveBeenCalledOnce()
	const card = dispatch.mock.calls[0]![0].getParams()
	expect(card).toMatchObject({
		alert: 'app_db_primary_pressure',
		card: {
			priority: 2,
			idempotencyKey: 'ops-alert-app_db_primary_pressure-2026-12-30',
		},
		details: {
			peak_primary_batches: 4200,
			window_start: sample(7, 0).dimensions.datetime,
			window_ms: 10000,
		},
	})
	expect(JSON.stringify(card)).not.toMatch(/test-only|11111111|22222222/)
	await expect(checkD1OverloadAndAlert(input)).resolves.toEqual({
		status: 'cooldown',
		peakBatches: 4200,
	})
	expect(dispatch).toHaveBeenCalledOnce()
	expect(consoleWarn).not.toHaveBeenCalled()
})

test('ten seconds apart are different windows, including at the end of the lookback', async () => {
	request.mockResolvedValueOnce(
		Response.json(analytics([sample(599, 4199), sample(589, 4100)])),
	)
	await expect(checkD1OverloadAndAlert(fixture())).resolves.toEqual({
		status: 'below_threshold',
		peakBatches: 4199,
	})
	expect(dispatch).not.toHaveBeenCalled()
})

test('point to concurrent origin 503s and busy primary seconds even when the traffic peak is elsewhere', async () => {
	request.mockResolvedValueOnce(
		Response.json(
			analytics(
				[sample(550, 4199), sample(9, 2000), sample(0, 1000)],
				[unavailable(10, 1), unavailable(9, 3), unavailable(0, 2)],
			),
		),
	)
	await expect(checkD1OverloadAndAlert(fixture())).resolves.toEqual({
		status: 'notified',
		peakBatches: 4199,
	})
	const alert = dispatch.mock.calls[0]![0].getParams()
	expect(alert).toMatchObject({
		alert: 'app_db_primary_pressure',
		card: { priority: 2 },
		details: {
			peak_primary_batches: 4199,
			window_primary_batches: 3000,
			window_origin_503s: 5,
			window_start: sample(0, 0).dimensions.datetime,
		},
	})
	expect(alert.card.title).toContain(
		'3000 APP_DB primary batches and 5 origin 503 responses',
	)
})

test('prefer the busiest error window, breaking ties by primary traffic', async () => {
	request.mockResolvedValueOnce(
		Response.json(
			analytics(
				[
					sample(0, 5000),
					sample(50, 3600),
					sample(80, 3650),
					sample(599, 3900),
				],
				[unavailable(50, 10), unavailable(80, 10), unavailable(599, 8)],
			),
		),
	)
	await checkD1OverloadAndAlert(fixture())
	expect(dispatch.mock.calls[0]![0].getParams().details).toMatchObject({
		peak_primary_batches: 5000,
		window_primary_batches: 3650,
		window_origin_503s: 10,
		window_start: sample(71, 0).dimensions.datetime,
	})
})

test('separate peaks, fewer than five 503s, and low traffic cannot combine into a pressure warning', async () => {
	for (const [batches, failures] of [
		[[sample(9, 4199)], [unavailable(19, 40)]],
		[[sample(0, 4000)], [unavailable(0, 4), unavailable(10, 6)]],
		[[sample(599, 2999)], [unavailable(599, 50)]],
		[[], [unavailable(2, 5)]],
	] as const) {
		request.mockResolvedValueOnce(
			Response.json(analytics([...batches], failures)),
		)
		expect((await checkD1OverloadAndAlert(fixture())).status).toBe(
			'below_threshold',
		)
	}
	expect(dispatch).not.toHaveBeenCalled()
})

test('a missing, failed, malformed or duplicate group never reports a quiet reading', async () => {
	for (const body of [
		{},
		{ ...analytics([]), errors: [{ message: 'private' }] },
		analytics([sample(4, 1), sample(4, 2)]),
		analytics([sample(600, 4)]),
		analytics([sample(1, -1)]),
		analytics([{}]),
		analytics([], null),
		analytics([], [unavailable(44, 1), unavailable(44, 3)]),
		analytics([], [unavailable(43, -1)]),
		analytics([], [unavailable(600, 1)]),
		analytics([
			{
				count: 4200,
				dimensions: {
					datetime: sample(1, 0).dimensions.datetime.replace('.000Z', '.0009Z'),
				},
			},
		]),
		analytics(
			[sample(1, 3000)],
			[
				{
					sum: { requests: 5 },
					dimensions: {
						datetime: sample(1, 0).dimensions.datetime.replace(
							'.000Z',
							'.0001Z',
						),
					},
				},
			],
		),
	]) {
		request.mockResolvedValueOnce(Response.json(body))
		await expect(checkD1OverloadAndAlert(fixture())).resolves.toEqual({
			status: 'skipped',
			reason: 'query_failed',
		})
	}
	request.mockResolvedValueOnce(Response.json(analytics([]), { status: 403 }))
	await expect(checkD1OverloadAndAlert(fixture())).resolves.toEqual({
		status: 'skipped',
		reason: 'query_failed',
	})
	request.mockRejectedValueOnce(new Error('private'))
	await expect(checkD1OverloadAndAlert(fixture())).resolves.toEqual({
		status: 'skipped',
		reason: 'query_failed',
	})
	expect(consoleWarn).toHaveBeenCalledTimes(14)
	expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain('private')
	expect(dispatch).not.toHaveBeenCalled()
})

test('when only one feed fails, prefer a confirmed burst over a pressure estimate', async () => {
	const input = fixture()
	input.env.CLOUDFLARE_OBSERVABILITY_READ_TOKEN = 'test-only-logs'
	const events = Array.from({ length: 5 }, (_, i) => ({
		timestamp: now.getTime() - 2000 + i,
		$metadata: {
			level: 'warn',
			service: 'kody-package-app-front',
			requestId: 'private-' + i,
		},
		source: { event: 'runtime_storage_unavailable', errorClass: 'overloaded' },
	}))
	request.mockImplementation(async (_url, init) => {
		const body = JSON.parse(String(init?.body))
		if (body.parameters.filters.some((f: { key: string }) => f.key === 'event'))
			return Response.json({ success: true, result: { events: { events } } })
		throw new Error('private')
	})
	await expect(checkD1OverloadAndAlert(input)).resolves.toEqual({
		status: 'notified',
		peak: 5,
	})
	expect(request).toHaveBeenCalledTimes(2)
	expect(dispatch.mock.calls[0]![0].getParams().alert).toBe('d1_overload')
	expect(consoleWarn).toHaveBeenCalledOnce()
	expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain('private')
})

test('an empty log result with provider errors falls back to pressure monitoring', async () => {
	const input = fixture()
	input.env.CLOUDFLARE_OBSERVABILITY_READ_TOKEN = 'test-only-logs'
	request.mockImplementation(async (_url, init) => {
		const body = JSON.parse(String(init?.body))
		if (body.query) return Response.json(analytics([sample(10, 4200)]))
		return Response.json({
			errors: [{ message: 'private' }],
			result: { events: { events: [] } },
		})
	})
	await expect(checkD1OverloadAndAlert(input)).resolves.toEqual({
		status: 'notified',
		peakBatches: 4200,
	})
	expect(dispatch.mock.calls[0]![0].getParams().alert).toBe(
		'app_db_primary_pressure',
	)
	expect(request).toHaveBeenCalledTimes(3)
	expect(consoleWarn).toHaveBeenCalledWith('d1-overload-alert-query-failed', {
		status: 200,
	})
	expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain('private')
})

test('two checks covering the same burst just after midnight use one daily card even without a cooldown', async () => {
	const input = fixture()
	dispatch.mockResolvedValue([queuedSubscriptionResponse()])
	const dimensions = { datetime: '2026-12-30T00:00:01.0000Z' }
	request.mockImplementation(async () =>
		Response.json(
			analytics(
				[{ dimensions, count: 3000 }],
				[{ dimensions, sum: { requests: 5 } }],
			),
		),
	)
	for (const time of ['00:05', '00:10']) {
		const response = await checkD1OverloadAndAlert({
			...input,
			now: new Date(`2026-12-30T${time}:00Z`),
		})
		expect(response.status).toBe('notify_failed')
	}
	const alerts = dispatch.mock.calls.map((call) => call[0].getParams())
	expect(alerts.map((event) => event.card.idempotencyKey)).toEqual(
		Array(2).fill('ops-alert-app_db_primary_pressure-2026-12-30'),
	)
	expect(alerts.map((event) => event.details.window_start)).toEqual([
		'2026-12-29T23:59:52.000Z',
		'2026-12-30T00:00:00.000Z',
	])
})
