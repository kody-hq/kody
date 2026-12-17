import { expect, test, vi } from 'vitest'
import { consoleError } from '#worker/test-support/console-spies.ts'
import {
	deleteArtifactsNamespace,
	ensureArtifactsNamespace,
	ensureD1Database,
	ensureR2Bucket,
	ensureR2BucketLifecycle,
	listWithRetry,
	isWranglerNotFoundOutput,
	parseR2BucketCooldownWaitMs,
	r2BucketCreateCooldownMaxWaitMs,
	type runWrangler,
	wranglerFailureLogLines,
} from './resource-utils.ts'

const creds = { accountId: 'account-1', apiToken: 'token-1', dryRun: false }
const ok = (result: unknown) => Response.json({ success: true, result })
const mockFetch = (...responses: Array<Response>) => {
	const fetcher = vi.fn<typeof fetch>()
	for (const response of responses) fetcher.mockResolvedValueOnce(response)
	return fetcher
}

test('ensureD1Database retries transient creates and reconciles already-existing databases', async () => {
	consoleError.mockImplementation(() => {})
	const list = vi
		.fn<() => Array<{ uuid: string; name: string }>>()
		.mockReturnValueOnce([])
		.mockReturnValueOnce([])
		.mockReturnValueOnce([])
		.mockReturnValueOnce([{ uuid: 'database-uuid', name: 'kody-audit' }])
	const run = vi
		.fn<typeof runWrangler>()
		.mockReturnValueOnce({
			status: 1,
			stdout: '',
			stderr:
				'internal error; reference = e_61GNS0_bc1361e65fb4404f972d6735a9a3e4b4 [code: 7500]',
			errorMessage: '',
		})
		.mockReturnValueOnce({
			status: 1,
			stdout: '',
			stderr: 'A database with that name already exists',
			errorMessage: '',
		})
	const delays: Array<number> = []
	await expect(
		ensureD1Database({
			name: 'kody-audit',
			dryRun: false,
			list,
			run,
			maxAttempts: 3,
			sleep: async (ms) => {
				delays.push(ms)
			},
		}),
	).resolves.toEqual({
		name: 'kody-audit',
		id: 'database-uuid',
		created: false,
	})
	expect(run).toHaveBeenCalledTimes(2)
	expect(list).toHaveBeenCalledTimes(4)
	expect(delays).toEqual([2_000, 1_000, 1_000])
})

test('ensureD1Database never guesses an ID when an existing database is not listed', async () => {
	consoleError.mockImplementation(() => {})
	const list = vi
		.fn<() => Array<{ uuid: string; name: string }>>()
		.mockReturnValue([])
	const run = vi.fn<typeof runWrangler>().mockReturnValue({
		status: 1,
		stdout: '',
		stderr: 'A database with that name already exists',
		errorMessage: '',
	})
	await expect(
		ensureD1Database({
			name: 'kody-audit',
			dryRun: false,
			list,
			run,
			maxAttempts: 1,
			sleep: async () => {},
		}),
	).rejects.toThrow(
		'D1 database "kody-audit" already exists but could not be found via list after 3 attempts',
	)
	expect(list).toHaveBeenCalledTimes(4)
})

const r2Name = 'kody-email-blobs'
const wranglerOnly = { accountId: '', apiToken: '' }
const r2Info = ['r2', 'bucket', 'info', r2Name]
const r2Create = ['r2', 'bucket', 'create', r2Name]
const r2Found = { status: 0, stdout: '', stderr: '', errorMessage: '' }
const r2Missing = {
	...r2Found,
	status: 1,
	stderr: 'The specified bucket does not exist. [code: 10006]',
}
const r2InternalError = {
	...r2Found,
	status: 1,
	stderr:
		'A request to the Cloudflare API (/accounts/acct/r2/buckets) failed. [code: 10001]',
}

test('ensureR2Bucket does not create a bucket that already exists', async () => {
	consoleError.mockImplementation(() => {})
	const run = vi.fn<typeof runWrangler>().mockReturnValue(r2Found)
	await expect(
		ensureR2Bucket({ ...wranglerOnly, name: r2Name, dryRun: false, run }),
	).resolves.toEqual({ name: r2Name, created: false })
	expect(run.mock.calls.map(([args]) => args)).toEqual([r2Info])
})

test('ensureR2Bucket accepts an existing bucket after a 10001 create error without retrying', async () => {
	consoleError.mockImplementation(() => {})
	const fetcher = mockFetch(
		Response.json(
			{
				success: false,
				errors: [
					{ code: 10006, message: 'The specified bucket does not exist.' },
				],
			},
			{ status: 404 },
		),
		ok({ name: r2Name }),
	)
	const run = vi.fn<typeof runWrangler>().mockReturnValue(r2InternalError)
	const sleep = vi.fn<() => Promise<void>>()
	await expect(
		ensureR2Bucket({ ...creds, name: r2Name, fetcher, run, sleep }),
	).resolves.toEqual({ name: r2Name, created: false })
	expect(run.mock.calls.map(([args]) => args)).toEqual([r2Create])
	const url = `https://api.cloudflare.com/client/v4/accounts/${creds.accountId}/r2/buckets/${r2Name}`
	expect(
		fetcher.mock.calls.map(([url, options]) => [url, options?.method]),
	).toEqual([
		[url, 'GET'],
		[url, 'GET'],
	])
	expect(fetcher.mock.invocationCallOrder[0]).toBeLessThan(
		run.mock.invocationCallOrder[0]!,
	)
	expect(run.mock.invocationCallOrder[0]).toBeLessThan(
		fetcher.mock.invocationCallOrder[1]!,
	)
	expect(sleep).not.toHaveBeenCalled()
})

test('ensureR2Bucket fails after retrying a genuine create error while the bucket is missing', async () => {
	consoleError.mockImplementation(() => {})
	using exit = vi.spyOn(process, 'exit').mockImplementation(() => {
		throw new Error('process exited')
	})
	const run = vi
		.fn<typeof runWrangler>()
		.mockImplementation((args) =>
			args[2] === 'info' ? r2Missing : r2InternalError,
		)
	const sleep = vi.fn<(ms: number) => Promise<void>>()
	await expect(
		ensureR2Bucket({
			...wranglerOnly,
			name: r2Name,
			dryRun: false,
			run,
			sleep,
			maxAttempts: 3,
		}),
	).rejects.toThrow('process exited')
	expect(exit).toHaveBeenCalledWith(1)
	expect(consoleError).toHaveBeenCalledWith(
		`Failed to create R2 bucket: ${r2Name}`,
	)
	expect(run.mock.calls.map(([args]) => args)).toEqual([
		r2Info,
		r2Create,
		r2Info,
		r2Create,
		r2Info,
		r2Create,
		r2Info,
	])
	expect(sleep.mock.calls).toEqual([[2_000], [4_000]])
})

test('ensureR2Bucket creates a missing bucket and records that it was created', async () => {
	consoleError.mockImplementation(() => {})
	const run = vi
		.fn<typeof runWrangler>()
		.mockReturnValueOnce(r2Missing)
		.mockReturnValueOnce(r2Found)
	await expect(
		ensureR2Bucket({ ...wranglerOnly, name: r2Name, dryRun: false, run }),
	).resolves.toEqual({ name: r2Name, created: true })
	expect(run.mock.calls.map(([args]) => args)).toEqual([r2Info, r2Create])
})

test('ensureR2Bucket dry run never probes or creates a bucket', async () => {
	consoleError.mockImplementation(() => {})
	const run = vi.fn<typeof runWrangler>()
	await expect(
		ensureR2Bucket({ name: r2Name, dryRun: true, run }),
	).resolves.toEqual({ name: r2Name, created: false })
	expect(run).not.toHaveBeenCalled()
})

test('ensureR2Bucket retries Cloudflare API flakes and accepts an already-created bucket', async () => {
	consoleError.mockImplementation(() => {})
	const run = vi
		.fn<typeof runWrangler>()
		.mockReturnValueOnce({
			status: 1,
			stdout: '',
			stderr:
				'A request to the Cloudflare API (/accounts/acct/r2/buckets) failed. [code: 10001]',
			errorMessage: '',
		})
		.mockReturnValueOnce({
			status: 1,
			stdout: '',
			stderr: 'The bucket you tried to create already exists, and you own it.',
			errorMessage: '',
		})
	const delays: Array<number> = []
	await expect(
		ensureR2Bucket({
			...wranglerOnly,
			name: 'kody-email-blobs',
			dryRun: false,
			run: (args, options) =>
				args[2] === 'info' ? r2Missing : run(args, options),
			sleep: async (ms) => {
				delays.push(ms)
			},
			maxAttempts: 3,
		}),
	).resolves.toEqual({ name: 'kody-email-blobs', created: false })
	expect(run).toHaveBeenCalledTimes(2)
	expect(delays).toEqual([2_000])
})

test('ensureR2Bucket waits reported cooldown (capped at 90s) and retries once on error code 10073', async () => {
	consoleError.mockImplementation(() => {})
	const cooldownOutput = (seconds: number) => ({
		status: 1,
		stdout: '',
		stderr: `A request to the Cloudflare API (/accounts/acct/r2/buckets) failed.\n\n  Cannot create bucket '${r2Name}' because a bucket with that name was recently deleted. Please wait ${String(seconds)} seconds before trying again. [code: 10073]`,
		errorMessage: '',
	})

	expect(parseR2BucketCooldownWaitMs(cooldownOutput(45).stderr)).toBe(45_000)
	expect(parseR2BucketCooldownWaitMs(cooldownOutput(180).stderr)).toBe(
		r2BucketCreateCooldownMaxWaitMs,
	)
	expect(parseR2BucketCooldownWaitMs(r2InternalError.stderr)).toBeNull()

	const runOnceSuccess = vi
		.fn<typeof runWrangler>()
		.mockReturnValueOnce(cooldownOutput(35))
		.mockReturnValueOnce(r2Found)
	const delays1: Array<number> = []
	await expect(
		ensureR2Bucket({
			...wranglerOnly,
			name: r2Name,
			dryRun: false,
			run: (args, options) =>
				args[2] === 'info' ? r2Missing : runOnceSuccess(args, options),
			sleep: async (ms) => {
				delays1.push(ms)
			},
		}),
	).resolves.toEqual({ name: r2Name, created: true })
	expect(runOnceSuccess).toHaveBeenCalledTimes(2)
	expect(delays1).toEqual([35_000])

	const runCappedSuccess = vi
		.fn<typeof runWrangler>()
		.mockReturnValueOnce(cooldownOutput(180))
		.mockReturnValueOnce(r2Found)
	const delays2: Array<number> = []
	await expect(
		ensureR2Bucket({
			...wranglerOnly,
			name: r2Name,
			dryRun: false,
			run: (args, options) =>
				args[2] === 'info' ? r2Missing : runCappedSuccess(args, options),
			sleep: async (ms) => {
				delays2.push(ms)
			},
		}),
	).resolves.toEqual({ name: r2Name, created: true })
	expect(delays2).toEqual([90_000])

	using exit = vi.spyOn(process, 'exit').mockImplementation(() => {
		throw new Error('process exited')
	})
	const runPersistentCooldown = vi
		.fn<typeof runWrangler>()
		.mockReturnValue(cooldownOutput(30))
	const delays3: Array<number> = []
	await expect(
		ensureR2Bucket({
			...wranglerOnly,
			name: r2Name,
			dryRun: false,
			run: (args, options) =>
				args[2] === 'info' ? r2Missing : runPersistentCooldown(args, options),
			sleep: async (ms) => {
				delays3.push(ms)
			},
		}),
	).rejects.toThrow('process exited')
	expect(exit).toHaveBeenCalledWith(1)
	expect(runPersistentCooldown).toHaveBeenCalledTimes(2)
	expect(delays3).toEqual([30_000])
})

function namespaceNotFound() {
	return Response.json(
		{
			success: false,
			result: null,
			errors: [{ code: 1000, message: 'namespace not found' }],
		},
		{ status: 404 },
	)
}

function activationInProgress() {
	return Response.json(
		{
			success: false,
			errors: [
				{
					code: 1000,
					message: 'Namespace activation is already in progress',
				},
			],
		},
		{ status: 409 },
	)
}

test('ensureArtifactsNamespace waits for an activating namespace to become visible', async () => {
	consoleError.mockImplementation(() => {})
	const fetcher = mockFetch(
		namespaceNotFound(),
		activationInProgress(),
		namespaceNotFound(),
		ok({ namespace: 'kody-pr-42' }),
	)
	let now = 0
	const delays: Array<number> = []
	await expect(
		ensureArtifactsNamespace({
			...creds,
			namespace: 'kody-pr-42',
			fetcher,
			activationWaitDeadlineMs: 10_000,
			activationPollIntervalMs: 5_000,
			now: () => now,
			sleep: async (ms) => {
				delays.push(ms)
				now += ms
			},
		}),
	).resolves.toEqual({ namespace: 'kody-pr-42', created: true })
	expect(fetcher).toHaveBeenCalledTimes(4)
	expect(delays).toEqual([5_000])
})

test('ensureArtifactsNamespace fails clearly when activation never completes', async () => {
	const fetcher = mockFetch(
		namespaceNotFound(),
		activationInProgress(),
		namespaceNotFound(),
		namespaceNotFound(),
		namespaceNotFound(),
	)
	let now = 0
	await expect(
		ensureArtifactsNamespace({
			...creds,
			namespace: 'kody-pr-42',
			fetcher,
			activationWaitDeadlineMs: 10,
			activationPollIntervalMs: 5,
			now: () => now,
			sleep: async (ms) => {
				now += ms
			},
		}),
	).rejects.toThrow(
		'Artifacts namespace kody-pr-42 is still activating after 1s.',
	)
	expect(fetcher).toHaveBeenCalledTimes(5)
})

function deletionInProgress() {
	return Response.json(
		{
			success: false,
			errors: [
				{
					code: 1000,
					message: 'Namespace deletion is already in progress',
				},
			],
		},
		{ status: 409 },
	)
}

test('deleteArtifactsNamespace treats deletion-in-progress as already gone', async () => {
	consoleError.mockImplementation(() => {})
	const fetcher = mockFetch(deletionInProgress())
	await expect(
		deleteArtifactsNamespace({
			...creds,
			namespace: 'kody-pr-42',
			fetcher,
		}),
	).resolves.toBeUndefined()
	expect(fetcher).toHaveBeenCalledTimes(1)
})

test('deleteArtifactsNamespace treats deletion-in-progress on namespace DELETE as already gone', async () => {
	consoleError.mockImplementation(() => {})
	const fetcher = mockFetch(ok([]), deletionInProgress())
	await expect(
		deleteArtifactsNamespace({
			...creds,
			namespace: 'kody-pr-42',
			fetcher,
		}),
	).resolves.toBeUndefined()
	expect(fetcher).toHaveBeenCalledTimes(2)
})

test('deleteArtifactsNamespace skips delete while activation is in progress', async () => {
	consoleError.mockImplementation(() => {})
	const fetcher = mockFetch(activationInProgress())
	await expect(
		deleteArtifactsNamespace({
			...creds,
			namespace: 'kody-pr-42',
			fetcher,
		}),
	).resolves.toBeUndefined()
	expect(fetcher).toHaveBeenCalledTimes(1)
})

test('deleteArtifactsNamespace skips namespace DELETE while activation is in progress', async () => {
	consoleError.mockImplementation(() => {})
	const fetcher = mockFetch(ok([]), activationInProgress())
	await expect(
		deleteArtifactsNamespace({
			...creds,
			namespace: 'kody-pr-42',
			fetcher,
		}),
	).resolves.toBeUndefined()
	expect(fetcher).toHaveBeenCalledTimes(2)
})

test('quiet wrangler failures skip the log when the caller expects the output', () => {
	const base = {
		command: 'wrangler delete gone --force',
		output: 'Worker "gone" not found',
		timeoutMessage: '',
		quiet: true,
	}
	expect(
		wranglerFailureLogLines({
			...base,
			expectedFailure: isWranglerNotFoundOutput,
		}),
	).toEqual([])
	expect(wranglerFailureLogLines(base)).toEqual([
		'wrangler (failed): wrangler delete gone --force',
		'Worker "gone" not found',
	])
	expect(
		wranglerFailureLogLines({
			...base,
			output: 'Authentication error [code: 10000]',
			expectedFailure: isWranglerNotFoundOutput,
		}),
	).toEqual([
		'wrangler (failed): wrangler delete gone --force',
		'Authentication error [code: 10000]',
	])
})

test('ensureR2BucketLifecycle retries an R2 internal error (10500)', async () => {
	consoleError.mockImplementation(() => {})
	const run = vi
		.fn<typeof runWrangler>()
		.mockReturnValueOnce({
			status: 1,
			stdout: '',
			stderr:
				'A request to the Cloudflare API (/accounts/acct/r2/buckets/kody-pr-1-repo-session-blobs/lifecycle) failed. We encountered an internal error. Please try again. [code: 10500]',
			errorMessage: '',
		})
		.mockReturnValueOnce({
			status: 0,
			stdout: '',
			stderr: '',
			errorMessage: '',
		})
	const policy = {
		rules: [{ id: 'expire', enabled: true, conditions: { prefix: 'v1/' } }],
	}
	await expect(
		ensureR2BucketLifecycle({
			name: 'kody-pr-1-repo-session-blobs',
			policy,
			dryRun: false,
			run,
			sleep: async () => {},
		}),
	).resolves.toEqual({ name: 'kody-pr-1-repo-session-blobs', policy })
	expect(run).toHaveBeenCalledTimes(2)
	for (const [, options] of run.mock.calls) {
		expect(options?.timeoutMs).toBeUndefined()
	}
})

test('listWithRetry retries a failed read-only list, then gives up', async () => {
	consoleError.mockImplementation(() => {})
	const delays: Array<number> = []
	const wait = async (ms: number) => {
		delays.push(ms)
	}
	const flaky = vi
		.fn<() => Array<string>>()
		.mockImplementationOnce(() => {
			throw new Error('Failed to list D1 databases (wrangler d1 list --json).')
		})
		.mockReturnValueOnce(['kody-audit'])
	await expect(listWithRetry(flaky, wait)).resolves.toEqual(['kody-audit'])
	expect(delays).toEqual([2_000])
	const broken = vi.fn<() => Array<string>>(() => {
		throw new Error('still down')
	})
	await expect(listWithRetry(broken, wait, 3)).rejects.toThrow('still down')
	expect(broken).toHaveBeenCalledTimes(3)
})

test('ensureD1Database retries the verification list after a successful create', async () => {
	consoleError.mockImplementation(() => {})
	const list = vi
		.fn<() => Array<{ name: string; uuid: string }>>()
		.mockReturnValueOnce([])
		.mockImplementationOnce(() => {
			throw new Error('Failed to list D1 databases (wrangler d1 list --json).')
		})
		.mockReturnValueOnce([{ name: 'kody-pr-1-db', uuid: 'db-1' }])
	const run = vi.fn<typeof runWrangler>(() => ({
		status: 0,
		stdout: '',
		stderr: '',
		errorMessage: '',
	}))
	await expect(
		ensureD1Database({
			name: 'kody-pr-1-db',
			dryRun: false,
			list,
			run,
			sleep: async () => {},
		}),
	).resolves.toEqual({ name: 'kody-pr-1-db', id: 'db-1', created: true })
	expect(list).toHaveBeenCalledTimes(3)
})
