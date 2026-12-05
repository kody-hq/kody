import { expect, test, vi } from 'vitest'
import {
	ArtifactsGitUnavailableError,
	classifyArtifactsGitExhaustedFailure,
	getArtifactsGitHttpStatus,
	isArtifactsGitPackfileCorruptionSentryMessage,
	isArtifactsGitTransientErrorMessage,
	isArtifactsGitTransientHttpErrorMessage,
	isArtifactsGitTransientRemapError,
	isIsomorphicGitPackfileCorruptionError,
	isArtifactsGitTimeoutError,
	isTransientArtifactsGitError,
	isTransientArtifactsGitHttpError,
	isTransientArtifactsGitHttpStatus,
	runArtifactsGitWithRetry,
	toArtifactsGitUnavailableError,
	wrapArtifactsGitHttpError,
} from './artifacts-git-retry.ts'

function httpError(
	statusCode: number,
	statusMessage = 'Internal Server Error',
) {
	const error = new Error(
		`HTTP Error: ${statusCode} ${statusMessage}`,
	) as Error & {
		code: string
		name: string
		data: { statusCode: number; statusMessage: string; response: string }
	}
	error.code = 'HttpError'
	error.name = 'HttpError'
	error.data = { statusCode, statusMessage, response: '' }
	return error
}

function packfileCorruptionError() {
	const error = new Error(
		`An internal error caused this command to fail.\n\nIf you're using an application that depends on isomorphic-git, please report this error to that application's developers.\n\nIf you're a developer and you believe this is a bug in isomorphic-git, please file an issue at https://github.com/isomorphic-git/isomorphic-git/issues with a minimal reproduction, version and environment details, and this error message: Packfile payload corrupted: calculated abc but expected def. The packfile may have been tampered with.`,
	) as Error & { code: string; name: string }
	error.code = 'InternalError'
	error.name = 'InternalError'
	return error
}

test('Artifacts git HTTP helpers classify transient statuses, wrap messages, and retry then succeed', async () => {
	expect(isTransientArtifactsGitHttpStatus(429)).toBe(true)
	expect(isTransientArtifactsGitHttpStatus(500)).toBe(true)
	expect(isTransientArtifactsGitHttpStatus(503)).toBe(true)
	expect(isTransientArtifactsGitHttpStatus(400)).toBe(false)
	expect(isTransientArtifactsGitHttpStatus(401)).toBe(false)

	const fiveHundred = httpError(500)
	expect(getArtifactsGitHttpStatus(fiveHundred)).toBe(500)
	expect(isTransientArtifactsGitHttpError(fiveHundred)).toBe(true)
	expect(isTransientArtifactsGitHttpError(httpError(401, 'Unauthorized'))).toBe(
		false,
	)

	const wrapped = wrapArtifactsGitHttpError({
		operation: 'listServerRefs',
		remote:
			'https://x:secret@acct.artifacts.cloudflare.net/git/production/repo-1.git',
		error: fiveHundred,
	})
	expect(wrapped.message).toMatch(/^Artifacts listServerRefs failed for /)
	expect(wrapped.message).toContain('HTTP Error: 500')
	expect(wrapped.message).not.toContain('secret')
	expect(wrapped.cause).toBe(fiveHundred)
	expect(isArtifactsGitTransientHttpErrorMessage(wrapped.message)).toBe(true)
	expect(
		isArtifactsGitTransientHttpErrorMessage(
			'Artifacts listServerRefs failed for https://example.test: HTTP Error: 401 Unauthorized',
		),
	).toBe(false)
	expect(
		isArtifactsGitTransientHttpErrorMessage(
			'HTTP Error: 500 Internal Server Error',
		),
	).toBe(false)

	const wrappedWithQuery = wrapArtifactsGitHttpError({
		operation: 'git fetch',
		remote:
			'https://x:secret@acct.artifacts.cloudflare.net/git/production/repo-1.git?token=should-not-leak#frag',
		error: fiveHundred,
	})
	expect(wrappedWithQuery.message).toContain(
		'https://acct.artifacts.cloudflare.net/git/production/repo-1.git',
	)
	expect(wrappedWithQuery.message).not.toContain('token=')
	expect(wrappedWithQuery.message).not.toContain('secret')

	const operation = vi
		.fn()
		.mockRejectedValueOnce(httpError(500))
		.mockRejectedValueOnce(httpError(503))
		.mockResolvedValueOnce([{ ref: 'refs/heads/main', oid: 'abc' }])

	await expect(runArtifactsGitWithRetry(operation, [0, 0])).resolves.toEqual([
		{ ref: 'refs/heads/main', oid: 'abc' },
	])
	expect(operation).toHaveBeenCalledTimes(3)

	const authFailure = vi.fn().mockRejectedValue(httpError(401, 'Unauthorized'))
	await expect(runArtifactsGitWithRetry(authFailure, [0, 0])).rejects.toThrow(
		/HTTP Error: 401/,
	)
	expect(authFailure).toHaveBeenCalledTimes(1)

	const persistent = vi.fn().mockRejectedValue(httpError(500))
	await expect(runArtifactsGitWithRetry(persistent, [0, 0])).rejects.toThrow(
		/HTTP Error: 500/,
	)
	expect(persistent).toHaveBeenCalledTimes(3)

	const timeout = new Error('Artifacts git request timed out after 8000ms.')
	timeout.name = 'ArtifactsGitTimeoutError'
	expect(isArtifactsGitTimeoutError(timeout)).toBe(true)
	expect(isTransientArtifactsGitError(timeout)).toBe(true)
	expect(isArtifactsGitTimeoutError(new Error('unrelated timeout'))).toBe(false)
	expect(
		isArtifactsGitTransientErrorMessage(
			'packageGetGitRemote timed out reading the Artifacts git remote. Artifacts listServerRefs failed for https://example.test/repo.git: Artifacts git request timed out after 8000ms.',
		),
	).toBe(true)
	expect(
		isArtifactsGitTransientErrorMessage('request timed out after 8000ms'),
	).toBe(false)
	const timedOutThenOk = vi
		.fn()
		.mockRejectedValueOnce(timeout)
		.mockResolvedValueOnce([{ ref: 'refs/heads/main', oid: 'after-timeout' }])
	await expect(
		runArtifactsGitWithRetry(timedOutThenOk, [0, 0]),
	).resolves.toEqual([{ ref: 'refs/heads/main', oid: 'after-timeout' }])
	expect(timedOutThenOk).toHaveBeenCalledTimes(2)
})

test('Artifacts git packfile corruption is transient, wrapped for git clone, and retried', async () => {
	const corruption = packfileCorruptionError()
	expect(isIsomorphicGitPackfileCorruptionError(corruption)).toBe(true)
	expect(isTransientArtifactsGitError(corruption)).toBe(true)
	expect(
		isTransientArtifactsGitError(new Error('unrelated InternalError')),
	).toBe(false)

	const wrapped = wrapArtifactsGitHttpError({
		operation: 'git clone',
		remote:
			'https://x:secret@acct.artifacts.cloudflare.net/git/production/repo-1.git',
		error: corruption,
	})
	expect(wrapped.message).toMatch(/^Artifacts git clone failed for /)
	expect(wrapped.message).toContain('Packfile payload corrupted')
	expect(wrapped.message).not.toContain('secret')
	expect(isArtifactsGitTransientErrorMessage(wrapped.message)).toBe(true)
	expect(
		isArtifactsGitPackfileCorruptionSentryMessage(corruption.message),
	).toBe(true)
	expect(
		isArtifactsGitTransientHttpErrorMessage(
			'Artifacts git clone failed for https://example.test: HTTP Error: 500',
		),
	).toBe(true)

	const operation = vi
		.fn()
		.mockRejectedValueOnce(corruption)
		.mockResolvedValueOnce({ cloned: true })
	await expect(runArtifactsGitWithRetry(operation, [0, 0])).resolves.toEqual({
		cloned: true,
	})
	expect(operation).toHaveBeenCalledTimes(2)

	const persistent = vi.fn().mockRejectedValue(corruption)
	await expect(runArtifactsGitWithRetry(persistent, [0, 0])).rejects.toThrow(
		/Packfile payload corrupted/,
	)
	expect(persistent).toHaveBeenCalledTimes(3)
})

test('Artifacts git remap helper requires Artifacts markers and skips source-recovery outer wraps', () => {
	const wrappedHttp = wrapArtifactsGitHttpError({
		operation: 'git clone',
		remote: 'https://example.test/repo.git',
		error: httpError(500),
	})
	expect(isArtifactsGitTransientRemapError(wrappedHttp)).toBe(true)
	expect(
		isArtifactsGitTransientRemapError(
			new Error(
				'The package source could not be read after retries (HTTP 5xx). Report id: report-1.',
				{
					cause: wrappedHttp,
				},
			),
		),
	).toBe(true)

	const bareTimeout = new Error('The operation timed out.')
	bareTimeout.name = 'TimeoutError'
	expect(isArtifactsGitTransientRemapError(bareTimeout)).toBe(false)
	expect(isTransientArtifactsGitError(bareTimeout)).toBe(true)
	expect(
		isArtifactsGitTransientRemapError(
			new Error('oauth refresh stalled', { cause: bareTimeout }),
		),
	).toBe(false)

	const artifactsTimeout = new Error(
		'Artifacts git request timed out after 8000ms.',
	)
	artifactsTimeout.name = 'ArtifactsGitTimeoutError'
	expect(isArtifactsGitTransientRemapError(artifactsTimeout)).toBe(true)

	expect(
		isArtifactsGitTransientRemapError(
			new Error(
				'packageGetGitRemote stopped by the production package source safety policy. Stop and report this source recovery problem instead of rebuilding or overwriting the package in place.',
				{ cause: wrappedHttp },
			),
		),
	).toBe(false)

	expect(
		isArtifactsGitTransientRemapError(
			new Error('Internal error. Retry later or report it if it persists.', {
				cause: new Error(
					'packageGetGitRemote stopped by the production package source safety policy. Stop and report this source recovery problem instead of rebuilding or overwriting the package in place.',
					{ cause: wrappedHttp },
				),
			}),
		),
	).toBe(false)
})

test('Artifacts git network loss is transient, retried, and classified as network', async () => {
	const lost = new Error('Network connection lost.')
	expect(isTransientArtifactsGitError(lost)).toBe(true)
	// Bare, it could be D1; only the Artifacts wrapper makes it an Artifacts failure.
	expect(isArtifactsGitTransientRemapError(lost)).toBe(false)
	const wrapped = wrapArtifactsGitHttpError({
		operation: 'git fetch',
		remote: 'https://example.test/repo.git',
		error: lost,
	})
	expect(isArtifactsGitTransientRemapError(wrapped)).toBe(true)
	expect(classifyArtifactsGitExhaustedFailure(wrapped).statusClass).toBe(
		'network',
	)

	let attempts = 0
	await expect(
		runArtifactsGitWithRetry(async () => {
			attempts += 1
			if (attempts === 1) throw new Error('Network connection lost.')
			return 'fetched'
		}, [0]),
	).resolves.toBe('fetched')
	expect(attempts).toBe(2)
})

test('ArtifactsGitUnavailableError classifies exhausted failures with a report id', () => {
	const wrappedHttp = wrapArtifactsGitHttpError({
		operation: 'git clone',
		remote: 'https://example.test/repo.git',
		error: httpError(500),
	})
	const unavailable = new ArtifactsGitUnavailableError(wrappedHttp, 'report-1')
	expect(unavailable.message).toBe(
		'The package source could not be read after retries (HTTP 5xx). Report id: report-1.',
	)
	expect(unavailable.toApiDetails()).toEqual({
		report_id: 'report-1',
		upstream_status_class: 'http_5xx',
		upstream_status: 500,
	})

	const corruption = new ArtifactsGitUnavailableError(
		packfileCorruptionError(),
		'report-2',
	)
	expect(corruption.statusClass).toBe('packfile_corruption')
	expect(corruption.message).toContain('corrupt pack')

	const missing = new ArtifactsGitUnavailableError(
		wrapArtifactsGitHttpError({
			operation: 'git fetch',
			remote: 'https://example.test/repo.git',
			error: new Error(
				'Could not find c48d4ab947e943e8681e5f992e945b8e0d97a9d8.',
			),
		}),
		'report-3',
	)
	expect(missing.statusClass).toBe('missing_object')
	expect(missing.message).toContain('missing object or ref')
})

test('toArtifactsGitUnavailableError logs the minted report id once', () => {
	const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
	try {
		const wrappedHttp = wrapArtifactsGitHttpError({
			operation: 'git clone',
			remote: 'https://example.test/repo.git',
			error: httpError(500),
		})
		const first = toArtifactsGitUnavailableError(wrappedHttp)
		expect(errorSpy).toHaveBeenCalledWith(
			expect.stringContaining(`"reportId":"${first.reportId}"`),
		)
		errorSpy.mockClear()
		expect(toArtifactsGitUnavailableError(first)).toBe(first)
		expect(errorSpy).not.toHaveBeenCalled()
	} finally {
		errorSpy.mockRestore()
	}
})
