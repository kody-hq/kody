import { beforeEach, expect, test, vi } from 'vitest'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import {
	d1AccountOverloadedMessage,
	d1DbOverloadedMessage,
	d1DbOverloadedTooManyQueuedMessage,
	d1DbOverloadedResourceWindowMessage,
} from '@kody-internal/shared/d1-retry.ts'
import type * as WorkerObservability from '#mcp/cloudflare/worker-observability.ts'
import { queryWorkerObservability } from '#mcp/cloudflare/worker-observability.ts'
import { checkD1OverloadAndAlert } from './d1-overload-alert.ts'

const dispatch = vi.hoisted(() => vi.fn())
vi.mock('#worker/package-invocations/admin-package-subscriptions.ts', () => ({
	dispatchAdminPackageSubscriptionEvent: dispatch,
}))
vi.mock('#mcp/cloudflare/worker-observability.ts', async (load) => ({
	...(await load<typeof WorkerObservability>()),
	queryWorkerObservability: vi.fn(),
}))

const now = new Date('2026-12-30T02:25:00Z')
const start = Date.parse('2026-12-30T02:22:47.000Z')
function log(
	index: number,
	offset: number,
	overrides: Record<string, unknown> = {},
) {
	return {
		timestamp: start + offset,
		$metadata: {
			service: 'kody-production',
			level: 'error',
			requestId: 'request-private-' + index,
			message: `context-private D1_ERROR: ${d1DbOverloadedResourceWindowMessage}.`,
			...overrides,
		},
	}
}

function fixture() {
	const store = new Map<string, string>()
	const env = {
		SENTRY_ENVIRONMENT: 'production',
		APP_BASE_URL: 'https://example.com',
		BUNDLE_ARTIFACTS_KV: {
			get: async (key: string) => store.get(key) ?? null,
			put: async (key: string, value: string) => store.set(key, value),
		},
	} as unknown as Env
	return { env, now }
}

beforeEach(() => {
	dispatch.mockReset().mockResolvedValue([new Response(null, { status: 200 })])
	vi.mocked(queryWorkerObservability).mockReset()
})

test('a short burst across clock boundaries sends only the observed peak and time, with cooldown', async () => {
	const input = fixture()
	const events = [
		log(5, 9999, { service: 'kody-runtime', level: 'warn' }),
		log(4, 7100),
		log(1, 0),
		log(2, 100),
		log(3, 2900),
		log(1, 100),
		log(0, -20_000),
	]
	vi.mocked(queryWorkerObservability).mockResolvedValue({ kind: 'ok', events })
	await expect(checkD1OverloadAndAlert(input)).resolves.toEqual({
		status: 'notified',
		peak: 5,
	})
	expect(queryWorkerObservability).toHaveBeenCalledWith(
		expect.objectContaining({
			fromMs: now.getTime() - 600_000,
			toMs: now.getTime(),
			limit: 100,
			filters: [
				{
					key: '$metadata.service',
					operation: 'regex',
					type: 'string',
					value: expect.any(String),
				},
				{
					key: '$metadata.level',
					operation: 'regex',
					type: 'string',
					value: '^(warn|error)$',
				},
				{
					key: '$metadata.message',
					operation: 'regex',
					type: 'string',
					value: expect.any(String),
				},
			],
		}),
	)
	const event = dispatch.mock.calls[0]![0].getParams()
	expect(event.card.priority).toBe(1)
	expect(event.details).toEqual({
		sampled_peak_requests: 5,
		window_start: new Date(start).toISOString(),
		window_ms: 10000,
	})
	expect(JSON.stringify(event)).not.toMatch(/private|D1_ERROR|kody-runtime/)
	await expect(checkD1OverloadAndAlert(input)).resolves.toEqual({
		status: 'cooldown',
		peak: 5,
	})
	expect(dispatch).toHaveBeenCalledTimes(1)
})

test('duplicates, stale events, previews, info and mismatched log text cannot turn four requests into a burst', async () => {
	const events = [
		log(1, 0),
		log(2, 1000),
		log(3, 2000),
		log(4, 3000),
		log(5, 10000),
		log(2, 4100),
		log(6, 4000, { service: 'kody-pr-123' }),
		log(7, 5100, { level: 'info' }),
		log(8, 5900, { message: 'D1 DB is overloaded' }),
		log(9, 7100, { requestId: '' }),
		log(10, 5000, {
			message: `context D1_ERROR: ${d1DbOverloadedResourceWindowMessage}s.`,
		}),
		log(11, 5000, { message: `notD1_ERROR: ${d1AccountOverloadedMessage}.` }),
		null,
		...Array.from({ length: 7 }, (_, i) => log(i, -700_000)),
	]
	vi.mocked(queryWorkerObservability).mockResolvedValue({ kind: 'ok', events })
	await expect(checkD1OverloadAndAlert(fixture())).resolves.toEqual({
		status: 'below_threshold',
		peak: 4,
	})
	expect(dispatch).not.toHaveBeenCalled()
})

test('a preview never queries production and an unavailable feed is not a healthy result', async () => {
	consoleWarn.mockImplementation(() => {})
	const input = fixture()
	await expect(
		checkD1OverloadAndAlert({
			...input,
			env: { ...input.env, SENTRY_ENVIRONMENT: 'preview' },
		}),
	).resolves.toMatchObject({ status: 'skipped' })
	expect(queryWorkerObservability).not.toHaveBeenCalled()
	vi.mocked(queryWorkerObservability).mockResolvedValue({
		kind: 'not_configured',
		error: 'optional',
	})
	await expect(checkD1OverloadAndAlert(input)).resolves.toEqual({
		status: 'skipped',
		reason: 'not_configured',
	})
	expect(consoleWarn).toHaveBeenCalledWith('d1-overload-alert-no-feed')
	expect(dispatch).not.toHaveBeenCalled()
})

test.each([403, 429, 500])(
	'a configured log feed failing with %i warns without exposing its payload',
	async (status) => {
		consoleWarn.mockImplementation(() => {})
		vi.mocked(queryWorkerObservability).mockResolvedValue({
			kind: 'query_failed',
			status,
			body: 'private',
		})
		await expect(checkD1OverloadAndAlert(fixture())).resolves.toEqual({
			status: 'skipped',
			reason: 'query_failed',
		})
		expect(consoleWarn.mock.calls).toEqual([
			['d1-overload-alert-query-failed', { status }],
		])
		expect(dispatch).not.toHaveBeenCalled()
	},
)

test('production filters precede the cap and recognize queue, resource and account throttles', async () => {
	const messages = [
		d1DbOverloadedMessage,
		`Error: ${d1DbOverloadedTooManyQueuedMessage}.`,
		`D1_ERROR: ${d1DbOverloadedResourceWindowMessage}.`,
		d1AccountOverloadedMessage,
		`Error: D1_ERROR: ${d1AccountOverloadedMessage}.`,
	]
	const events = [
		...Array.from({ length: 100 }, (_, i) =>
			log(100 + i, 7000, { service: 'kody-pr-123' }),
		),
		...Array.from({ length: 100 }, (_, i) =>
			log(200 + i, 6000, { level: 'info' }),
		),
		...Array.from({ length: 100 }, (_, i) =>
			log(300 + i, 5500, { message: 'D1 DB is overloaded' }),
		),
		...Array.from({ length: 100 }, (_, i) =>
			log(400 + i, 5000, { message: d1DbOverloadedMessage.replace('.', '!') }),
		),
		...Array.from({ length: 100 }, (_, i) =>
			log(500 + i, 4500, { service: 'kody-package-app-front-canary' }),
		),
		...Array.from({ length: 100 }, (_, i) =>
			log(600 + i, 4100, {
				message: `${d1DbOverloadedResourceWindowMessage}s.`,
			}),
		),
		...messages.map((message, i) =>
			log(i, 1000 * i, { message, service: 'kody-package-app-front' }),
		),
	]
	vi.mocked(queryWorkerObservability).mockImplementation(
		async ({ filters, limit }) => {
			const matches = events.filter((row) =>
				filters.every(({ key, value }) => {
					const field = key.replace(
						'$metadata.',
						'',
					) as keyof typeof row.$metadata
					return new RegExp(value).test(row.$metadata[field])
				}),
			)
			return { kind: 'ok', events: matches.slice(0, limit) }
		},
	)
	await expect(checkD1OverloadAndAlert(fixture())).resolves.toEqual({
		status: 'notified',
		peak: 5,
	})
	expect(dispatch).toHaveBeenCalledTimes(1)
})

test('deduplicate across Worker and metadata IDs before counting distinct requests', async () => {
	const events = Array.from({ length: 4 }, (_, i) => ({
		...log(i, i * 1000, { requestId: undefined }),
		$workers: { requestId: 'request-private-' + i },
	}))
	const feed = vi.mocked(queryWorkerObservability)
	feed.mockResolvedValue({ kind: 'ok', events: [...events, log(0, 100)] })
	await expect(checkD1OverloadAndAlert(fixture())).resolves.toEqual({
		status: 'below_threshold',
		peak: 4,
	})
	feed.mockResolvedValue({
		kind: 'ok',
		events: [
			...events,
			log(0, 100),
			{ ...log(4, 4000, { requestId: '  ' }), requestId: 'request-private-4' },
		],
	})
	await expect(checkD1OverloadAndAlert(fixture())).resolves.toEqual({
		status: 'notified',
		peak: 5,
	})
	expect(dispatch).toHaveBeenCalledOnce()
})

test('structured runtime 503s match without a metadata message, once across both feeds', async () => {
	const events = Array.from({ length: 5 }, (_, i) => ({
		...log(i, i * 1000, {
			service: 'kody-runtime',
			level: 'warn',
			message: undefined,
		}),
		source: {
			event: 'runtime_storage_unavailable',
			errorClass: 'overloaded',
			route: 'private',
		},
	}))
	const feed = vi.mocked(queryWorkerObservability)
	feed
		.mockResolvedValueOnce({ kind: 'ok', events: [log(0, 0)] })
		.mockResolvedValueOnce({
			kind: 'ok',
			events: [
				...events,
				{
					...log(6, 3000),
					source: {
						event: 'runtime_storage_unavailable',
						errorClass: 'network',
					},
				},
				{
					...log(7, 3000, { message: undefined }),
					source: { event: 'another', errorClass: 'overloaded' },
				},
			],
		})
	await expect(checkD1OverloadAndAlert(fixture())).resolves.toEqual({
		status: 'notified',
		peak: 5,
	})
	expect(feed).toHaveBeenCalledWith(
		expect.objectContaining({
			filters: expect.arrayContaining([
				{
					key: 'event',
					type: 'string',
					operation: 'regex',
					value:
						'^(runtime_storage_unavailable|open-api-operation-failed|open-api-request-failed)$',
				},
				{
					key: 'errorClass',
					type: 'string',
					operation: 'eq',
					value: 'overloaded',
				},
			]),
		}),
	)
	expect(JSON.stringify(dispatch.mock.calls[0]![0].getParams())).not.toContain(
		'private',
	)
})

test('classified Open API 503s count across both handlers without treating every storage error as overload', async () => {
	const event = (i: number, fields: Record<string, unknown> = {}) => ({
		...log(i, i * 500, { message: undefined }),
		source: {
			event: i % 2 ? 'open-api-operation-failed' : 'open-api-request-failed',
			status: 503,
			errorClass: 'overloaded',
			errorMessage: 'private',
			...fields,
		},
	})
	const feed = vi.mocked(queryWorkerObservability)
	feed
		.mockResolvedValueOnce({ kind: 'ok', events: [log(0, 0)] })
		.mockResolvedValueOnce({
			kind: 'ok',
			events: [
				...Array.from({ length: 5 }, (_, i) => event(i)),
				event(5, { errorClass: undefined }),
				event(6, { errorClass: 'locked' }),
				event(7, { status: 500 }),
				event(8, { event: 'other-open-api-operation-failed' }),
			],
		})
	await expect(checkD1OverloadAndAlert(fixture())).resolves.toEqual({
		status: 'notified',
		peak: 5,
	})
	const predicate = feed.mock.calls[1]?.[0]?.filters?.find(
		(f) => f.key === 'event',
	)
	expect(predicate?.operation).toBe('regex')
	const match = new RegExp(String(predicate?.value))
	for (const name of [
		'runtime_storage_unavailable',
		'open-api-operation-failed',
		'open-api-request-failed',
	])
		expect(name).toMatch(match)
	expect('other-open-api-operation-failed').not.toMatch(match)
	expect(JSON.stringify(dispatch.mock.calls[0]![0].getParams())).not.toContain(
		'private',
	)
})

test.each(['open-api-operation-failed', 'open-api-request-failed'])(
	'%s requires a classified 503 even if the metadata quotes an overload',
	async (event) => {
		const input = fixture()
		const feed = vi.mocked(queryWorkerObservability)
		const events = Array.from({ length: 4 }, (_, i) => ({
			...log(i, 500 * i, { message: undefined }),
			source: { event, status: 503, errorClass: 'overloaded' },
		}))
		feed.mockResolvedValue({
			kind: 'ok',
			events: [
				...events,
				{ ...log(4, 2000), source: { event, status: 503 } },
				{ ...log(5, 2500), source: { event, status: 500 } },
				{
					...log(6, 3000),
					source: { event, status: 500, errorClass: 'overloaded' },
				},
			],
		})
		await expect(checkD1OverloadAndAlert(input)).resolves.toEqual({
			status: 'below_threshold',
			peak: 4,
		})
		expect(dispatch).not.toHaveBeenCalled()
		feed.mockResolvedValue({ kind: 'ok', events: [...events, log(7, 3500)] })
		await expect(checkD1OverloadAndAlert(input)).resolves.toEqual({
			status: 'notified',
			peak: 5,
		})
		expect(dispatch).toHaveBeenCalledOnce()
	},
)
