import * as Sentry from '@sentry/cloudflare'
import { expect, test, vi } from 'vitest'
import { observeCredentialNeedsD1 } from './credential-needs-d1-telemetry.ts'

vi.mock('@sentry/cloudflare', () => ({
	isInitialized: () => true,
	captureException: vi.fn(),
}))

test.each(['revision-read', 'writer-complete'] as const)(
	'tags %s failures without including D1 error details or altering the rejection',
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
	},
)
