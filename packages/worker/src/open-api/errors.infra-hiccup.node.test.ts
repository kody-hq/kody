import { beforeEach, expect, test, vi } from 'vitest'
import { consoleError } from '#worker/test-support/console-spies.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { EntitlementLimitError } from '#worker/entitlements/errors.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'
import { wrapArtifactsGitHttpError } from '#worker/repo/artifacts-git-retry.ts'

const mocks = vi.hoisted(() => ({
	captureInfraHiccup: vi.fn((_report: unknown) => undefined),
}))

vi.mock('#worker/infra-hiccup-sentry.ts', () => ({
	captureInfraHiccup: mocks.captureInfraHiccup,
}))

const { toApiError } = await import('./errors.ts')

beforeEach(() => {
	mocks.captureInfraHiccup.mockClear()
})

test('the retryable D1 "briefly unavailable" remap reports an infra hiccup', async () => {
	const exportLock = new Error(
		'D1_ERROR: Currently processing a long-running export',
	)
	const thrown = await runD1WithRetry(
		async () => {
			throw exportLock
		},
		{ maxAttempts: 2, baseDelayMs: 0 },
	).catch((error: unknown) => error)

	const apiError = toApiError(
		new McpCallerError('Package preparation failed.', { cause: thrown }),
		{ operation: 'capability:kody.packageStorageSet' },
	)

	expect(apiError.status).toBe(503)
	expect(mocks.captureInfraHiccup).toHaveBeenCalledExactlyOnceWith({
		kind: 'd1_transient',
		operation: 'capability:kody.packageStorageSet',
		attempts: 2,
		errorClass: 'export',
	})
})

test('caller errors, bad SQL, and limits are not reported as infra hiccups', () => {
	const notReported = [
		new McpCallerError('Job "SQLITE_BUSY" was not found.'),
		new Error('D1_ERROR: no such table: missing: SQLITE_ERROR'),
		new Error('D1_ERROR: near "SELEC": syntax error at offset 0'),
		new McpCallerError('storageSql failed', {
			cause: new Error('SQLITE_CONSTRAINT: UNIQUE constraint failed'),
		}),
		new EntitlementLimitError({
			resource: 'storage_bytes',
			plan: 'free',
			limit: 100,
			current: 200,
			upgradeHint: 'Delete storage you no longer need.',
		}),
	]
	for (const error of notReported) {
		expect(toApiError(error).status).not.toBe(503)
	}
	expect(mocks.captureInfraHiccup).not.toHaveBeenCalled()
})

test('an Artifacts git fetch that lost its connection is an Artifacts failure, not a D1 hiccup (KODY-DW)', () => {
	consoleError.mockImplementation(() => {})
	const apiError = toApiError(
		wrapArtifactsGitHttpError({
			operation: 'git fetch',
			remote: 'https://example.test/repo.git',
			error: new Error('Network connection lost.'),
		}),
		{ operation: 'packagePublishExternalPush' },
	)

	expect(apiError.status).toBe(503)
	expect(apiError.message).toMatch(
		/package source could not be read after retries \(network connection lost\)/,
	)
	expect(consoleError).toHaveBeenCalledOnce()
	expect(mocks.captureInfraHiccup).not.toHaveBeenCalled()

	// The same bare sentence from a D1 binding is still a D1 hiccup.
	toApiError(new Error('D1_ERROR: Network connection lost.'), {
		operation: 'packagePublishExternalPush',
	})
	expect(mocks.captureInfraHiccup).toHaveBeenCalledWith(
		expect.objectContaining({ kind: 'd1_transient' }),
	)
})
