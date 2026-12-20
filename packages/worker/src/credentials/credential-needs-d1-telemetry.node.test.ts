import * as Sentry from '@sentry/cloudflare'
import { beforeEach, expect, test, vi } from 'vitest'
import { runD1WithRetry } from '#worker/d1-retry.ts'
import { captureInfraHiccup } from '#worker/infra-hiccup-sentry.ts'
import {
	observeCredentialNeedsD1,
	reportCredentialNeedsD1Failure,
} from './credential-needs-d1-telemetry.ts'

vi.mock('@sentry/cloudflare', () => ({
	isInitialized: () => true,
	captureException: vi.fn(),
}))

vi.mock('#worker/infra-hiccup-sentry.ts', () => ({
	captureInfraHiccup: vi.fn(),
}))

beforeEach(() => vi.clearAllMocks())

test.each(['revision-read', 'writer-complete'] as const)(
	'tags %s failures, preserving the cause and original rejection',
	async (kind) => {
		const error = new Error('sensitive D1 failure details')
		await expect(
			observeCredentialNeedsD1(kind, async () => {
				throw error
			}),
		).rejects.toBe(error)
		expect(Sentry.captureException).toHaveBeenLastCalledWith(
			new Error(`Credential-needs D1 failure: ${kind}`),
			{
				tags: { 'kody.path': 'credential-needs-d1', 'kody.failure_kind': kind },
			},
		)
		expect(
			vi.mocked(Sentry.captureException).mock.lastCall?.[0],
		).toHaveProperty('cause', error)
		expect(captureInfraHiccup).not.toHaveBeenCalled()
	},
)

test('reports exhausted D1 overload as warning telemetry without an exception', async () => {
	const error = new Error(
		'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.',
	)
	await expect(
		observeCredentialNeedsD1('admission-projection', () =>
			runD1WithRetry(
				async () => {
					throw error
				},
				{ maxAttempts: 2, baseDelayMs: 0 },
			),
		),
	).rejects.toBe(error)
	expect(captureInfraHiccup).toHaveBeenCalledExactlyOnceWith({
		kind: 'd1_transient',
		operation: 'credential-needs-d1:admission-projection',
		attempts: 2,
		errorClass: 'overloaded',
	})
	expect(Sentry.captureException).not.toHaveBeenCalled()
})

test('reports a failure without a cause as an exception', () => {
	reportCredentialNeedsD1Failure('revision-unavailable')
	expect(Sentry.captureException).toHaveBeenCalledExactlyOnceWith(
		new Error('Credential-needs D1 failure: revision-unavailable'),
		{
			tags: {
				'kody.path': 'credential-needs-d1',
				'kody.failure_kind': 'revision-unavailable',
			},
		},
	)
	expect(
		vi.mocked(Sentry.captureException).mock.lastCall?.[0],
	).not.toHaveProperty('cause')
	expect(captureInfraHiccup).not.toHaveBeenCalled()
})
