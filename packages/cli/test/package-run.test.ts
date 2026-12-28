import assert from 'node:assert/strict'
import { test } from 'node:test'
import { OpenApiError } from '../src/open-api-client.js'
import {
	followPackageRun,
	PackageRunCancelledError,
	PackageRunFailedError,
	reconcilePublishRunFailure,
	runDurablePackageCheck,
	type PackageRunProgress,
} from '../src/package-run.js'

type Call = { method: string; path: string; body: unknown }

test('a generated asset manifest travels only on the durable check upload', async () => {
	const api = createApi([{ status: 'complete' }], { ok: true, checks: [] })
	const externalAssets = {
		directory: 'kody/public',
		immutable: ['images'],
		files: [{ path: 'images/a.png', bytes: 12, sha256: 'b'.repeat(64) }],
	}
	const files = { 'package.json': '{}' }
	await runDurablePackageCheck({
		...api.client,
		tree: { files, binaryFiles: {}, binaryContents: {}, externalAssets },
	})
	assert.deepEqual(api.calls[0]?.body, {
		files,
		binary_contents: {},
		external_assets: externalAssets,
	})
	assert.deepEqual(api.calls[1]?.body, { upload_id: 'pcu_1' })
})

/**
 * A fake API for a token with package scopes only: `packageRunResult` answers
 * with each queued run in turn (and the result once the run is terminal),
 * and `workflowRunList` is forbidden.
 */
function createApi(
	runs: Array<Record<string, unknown>>,
	result: unknown,
	options: { canCancel?: boolean } = {},
) {
	const calls: Array<Call> = []
	let poll = 0
	const fetchFn = (async (
		input: Parameters<typeof fetch>[0],
		init?: RequestInit,
	) => {
		const url = new URL(String(input))
		const method = (init?.method ?? 'GET').toUpperCase()
		const json = (payload: unknown, status = 200) =>
			new Response(JSON.stringify(payload), {
				status,
				headers: { 'content-type': 'application/json' },
			})
		if (url.pathname === '/openapi.json') {
			return json({
				paths: {
					'/v1/packages/check': { post: { operationId: 'packageCheck' } },
					'/v1/workflow-runs': { get: { operationId: 'workflowRunList' } },
					'/v1/workflow-runs/{id}/cancel': {
						post: { operationId: 'workflowRunCancel' },
					},
					'/v1/packages/runs/{workflow_id}': {
						get: { operationId: 'packageRunResult' },
					},
				},
			})
		}
		calls.push({
			method,
			path: url.pathname,
			body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
		})
		if (url.pathname === '/v1/packages/check-uploads') {
			return json({ upload_id: 'pcu_1' }, 201)
		}
		if (url.pathname === '/v1/packages/check') {
			return json({ status: 'dispatched', workflow_id: 'wf-1' })
		}
		if (url.pathname === '/v1/workflow-runs') {
			return json({ error: { code: 'forbidden', message: 'job:read' } }, 403)
		}
		if (url.pathname === '/v1/workflow-runs/wf-1/cancel') {
			return options.canCancel === false
				? json({ error: { code: 'forbidden', message: 'job:execute' } }, 403)
				: json({ ok: true })
		}
		const run: Record<string, unknown> = {
			progress: null,
			last_error: null,
			...runs[Math.min(poll, runs.length - 1)],
		}
		poll += 1
		const stored = run.status !== 'running' && run.status !== 'queued'
		return json(
			stored && result !== null
				? { available: true, kind: 'packageCheck', result, ...run }
				: { available: false, kind: null, result: null, ...run },
		)
	}) as typeof fetch
	return { calls, client: { token: 'kody_at_test', fetchFn, pollMs: 1 } }
}

const checkResult = {
	ok: true,
	package_name: '@acme/poll',
	checks: [{ kind: 'manifest', ok: true, message: 'Validated package.json.' }],
	notices: [],
}

test('a check uploads the tree, starts the run, and follows it with packageRunResult alone, printing each new phase or chunk count once', async () => {
	const building = (done: number) => ({
		status: 'running',
		progress: {
			phase: 'artifact_build',
			message: `Built ${done} of 3 artifact chunks.`,
			done,
			total: 3,
		},
	})
	const api = createApi(
		[
			{ status: 'queued', progress: null },
			building(1),
			building(1),
			building(2),
			{ status: 'complete', progress: building(3).progress },
		],
		checkResult,
	)
	const progress: Array<PackageRunProgress> = []
	const result = await runDurablePackageCheck({
		...api.client,
		tree: {
			files: { 'package.json': '{}' },
			binaryFiles: { 'icon.png': 3 },
			binaryContents: { 'icon.png': 'AAAA' },
		},
		onProgress: (value) => progress.push(value),
	})
	assert.deepEqual(result, checkResult)
	assert.deepEqual(api.calls[0], {
		method: 'POST',
		path: '/v1/packages/check-uploads',
		body: {
			files: { 'package.json': '{}' },
			binary_contents: { 'icon.png': 'AAAA' },
		},
	})
	assert.deepEqual(api.calls[1], {
		method: 'POST',
		path: '/v1/packages/check',
		body: { upload_id: 'pcu_1' },
	})
	assert.deepEqual(
		progress.map((entry) => entry.message),
		[
			'Built 1 of 3 artifact chunks.',
			'Built 2 of 3 artifact chunks.',
			'Built 3 of 3 artifact chunks.',
		],
	)
})

test('interrupting cancels the run on the server', async () => {
	const api = createApi([{ status: 'running', progress: null }], null)
	const controller = new AbortController()
	const following = followPackageRun({
		...api.client,
		workflowId: 'wf-1',
		signal: controller.signal,
		onProgress: () => {},
	})
	controller.abort()
	await assert.rejects(following, PackageRunCancelledError)
	assert.deepEqual(api.calls.at(-1), {
		method: 'POST',
		path: '/v1/workflow-runs/wf-1/cancel',
		body: {},
	})
})

test('a run Kody failed rejects with its last error; a stored refusal is returned', async () => {
	const failed = createApi(
		[{ status: 'errored', last_error: 'Durable Object reset.' }],
		null,
	)
	await assert.rejects(
		followPackageRun({ ...failed.client, workflowId: 'wf-1' }),
		(error: unknown) =>
			error instanceof PackageRunFailedError &&
			error.message === 'Durable Object reset.' &&
			error.runStatus === 'errored',
	)

	const refusal = { status: 'checks_failed', failed_checks: [] }
	const refused = createApi(
		[{ status: 'errored', last_error: 'returned checks_failed' }],
		refusal,
	)
	assert.deepEqual(
		await followPackageRun({ ...refused.client, workflowId: 'wf-1' }),
		refusal,
	)
})

test('a failed run reports its retry hint, and a run with no recorded reason still says what to do', async () => {
	const network = createApi(
		[
			{
				status: 'errored',
				last_error:
					'The package source could not be read after retries (network connection lost). Report id: r-1.',
				retry_hint: 'Safe to retry: run the same publish again.',
			},
		],
		null,
	)
	await assert.rejects(
		followPackageRun({ ...network.client, workflowId: 'wf-1' }),
		(error: unknown) =>
			error instanceof PackageRunFailedError &&
			error.retryHint === 'Safe to retry: run the same publish again.' &&
			error.message ===
				'The package source could not be read after retries (network connection lost). Report id: r-1. Safe to retry: run the same publish again.',
	)

	const unexplained = createApi(
		[{ status: 'errored', last_error: null, retry_hint: null }],
		null,
	)
	await assert.rejects(
		followPackageRun({ ...unexplained.client, workflowId: 'wf-2' }),
		(error: unknown) =>
			error instanceof PackageRunFailedError &&
			error.retryHint === null &&
			/before Kody recorded why\. Retry; if it fails the same way, report run wf-2\./.test(
				error.message,
			),
	)
})

test('a token that cannot cancel says the run keeps going', async () => {
	const api = createApi([{ status: 'running' }], null, { canCancel: false })
	const controller = new AbortController()
	const following = followPackageRun({
		...api.client,
		workflowId: 'wf-1',
		signal: controller.signal,
	})
	controller.abort()
	await assert.rejects(
		following,
		(error: unknown) =>
			error instanceof PackageRunCancelledError &&
			/could not cancel it/.test(error.message),
	)
})

test('a run id the account does not have rejects', async () => {
	const api = createApi([{ status: null }], null)
	await assert.rejects(
		followPackageRun({ ...api.client, workflowId: 'wf-1' }),
		(error: unknown) =>
			error instanceof PackageRunFailedError && /not found/.test(error.message),
	)
})

test('followPackageRun retries transient HTTP 503 storage errors and returns the published result', async () => {
	let pollAttempt = 0
	const progress: Array<PackageRunProgress> = []
	const fetchFn: typeof fetch = async (input) => {
		const url = new URL(String(input))
		if (url.pathname === '/openapi.json') {
			return new Response(
				JSON.stringify({
					paths: {
						'/v1/packages/runs/{workflow_id}': {
							get: { operationId: 'packageRunResult' },
						},
					},
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			)
		}
		pollAttempt += 1
		if (pollAttempt === 1) {
			return new Response(
				JSON.stringify({
					available: false,
					kind: null,
					result: null,
					status: 'running',
					progress: {
						phase: 'rebuild',
						message: 'Rebuilding published artifacts and indexing dependents.',
					},
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			)
		}
		if (pollAttempt === 2) {
			return new Response(
				JSON.stringify({
					error: {
						code: 'internal_error',
						message:
							'Kody storage was briefly unavailable. Retry in a few seconds.',
					},
				}),
				{
					status: 503,
					headers: {
						'content-type': 'application/json',
						'retry-after': '5',
						'x-request-id': 'a70cce41190f55b5',
					},
				},
			)
		}
		return new Response(
			JSON.stringify({
				available: true,
				kind: 'packagePublishExternalPush',
				result: { status: 'published', published_commit: 'abc123' },
				status: 'complete',
				progress: null,
			}),
			{ status: 200, headers: { 'content-type': 'application/json' } },
		)
	}

	const result = await followPackageRun({
		token: 'kody_at_test',
		apiUrl: 'https://api.kody.codes',
		fetchFn,
		workflowId: 'wf-503',
		pollMs: 1,
		onProgress: (entry) => progress.push(entry),
	})
	assert.deepEqual(result, { status: 'published', published_commit: 'abc123' })
	assert.equal(pollAttempt, 3)
	assert.ok(
		progress.some(
			(entry) =>
				entry.phase === 'poll_retry' &&
				entry.message.includes('HTTP 503') &&
				entry.message.includes('a70cce41190f55b5'),
		),
	)
})

test('followPackageRun throws after exhausting transient 503 retries and does not retry 401', async () => {
	let attempts503 = 0
	const fetch503: typeof fetch = async (input) => {
		const url = new URL(String(input))
		if (url.pathname === '/openapi.json') {
			return new Response(
				JSON.stringify({
					paths: {
						'/v1/packages/runs/{workflow_id}': {
							get: { operationId: 'packageRunResult' },
						},
					},
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			)
		}
		attempts503 += 1
		return new Response(
			JSON.stringify({
				error: {
					code: 'internal_error',
					message:
						'Kody storage was briefly unavailable. Retry in a few seconds.',
				},
			}),
			{ status: 503, headers: { 'content-type': 'application/json' } },
		)
	}
	await assert.rejects(
		followPackageRun({
			token: 'kody_at_test',
			apiUrl: 'https://api.kody.codes',
			fetchFn: fetch503,
			workflowId: 'wf-exhausted',
			pollMs: 1,
		}),
		(error: unknown) => error instanceof OpenApiError && error.status === 503,
	)
	assert.equal(attempts503, 7)

	let attempts401 = 0
	const fetch401: typeof fetch = async (input) => {
		const url = new URL(String(input))
		if (url.pathname === '/openapi.json') {
			return new Response(
				JSON.stringify({
					paths: {
						'/v1/packages/runs/{workflow_id}': {
							get: { operationId: 'packageRunResult' },
						},
					},
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			)
		}
		attempts401 += 1
		return new Response(
			JSON.stringify({
				error: { code: 'unauthorized', message: 'Expired token.' },
			}),
			{ status: 401, headers: { 'content-type': 'application/json' } },
		)
	}
	await assert.rejects(
		followPackageRun({
			token: 'kody_at_test',
			apiUrl: 'https://api.kody.codes',
			fetchFn: fetch401,
			workflowId: 'wf-401',
			pollMs: 1,
		}),
		(error: unknown) => error instanceof OpenApiError && error.status === 401,
	)
	assert.equal(attempts401, 1)
})

test('reconcilePublishRunFailure distinguishes confirmed live commits from uncertain or failed publishes', async () => {
	const intended = 'a'.repeat(40)
	const previous = 'b'.repeat(40)
	const err503 = new OpenApiError(
		'Kody storage was briefly unavailable. Retry in a few seconds. (request id a70cce41190f55b5)',
		{
			status: 503,
			code: 'internal_error',
			requestId: 'a70cce41190f55b5',
		},
	)

	// 503 after promotion with intended commit live -> non-failure partial state.
	const liveAfter503 = await reconcilePublishRunFailure({
		error: err503,
		workflowId: 'wf-live',
		packageId: 'pkg-1',
		intendedCommit: intended,
		readPackageState: async () => ({
			published_commit: intended,
			serving_commit: intended,
		}),
	})
	assert.equal(liveAfter503?.status, 'published')
	assert.equal(liveAfter503?.partial_follow_up, true)
	assert.equal(liveAfter503?.published_commit, intended)
	assert.equal(liveAfter503?.serving_commit, intended)
	assert.match(String(liveAfter503?.message), /published and serving/)
	assert.match(String(liveAfter503?.message), /No retry is needed/)

	// 503 when intended commit is NOT live yet -> uncertain with read-only check advice.
	const uncertain = await reconcilePublishRunFailure({
		error: err503,
		workflowId: 'wf-uncertain',
		packageId: 'pkg-1',
		intendedCommit: intended,
		readPackageState: async () => ({
			published_commit: previous,
			serving_commit: previous,
		}),
	})
	assert.equal(uncertain?.status, 'uncertain')
	assert.equal(uncertain?.published_commit, previous)
	assert.equal(uncertain?.serving_commit, previous)
	assert.match(String(uncertain?.message), /packageRunResult/)
	assert.match(String(uncertain?.message), /packageGet/)

	// Failed workflow before promotion -> real failure.
	const failedBeforePromotion = await reconcilePublishRunFailure({
		error: new PackageRunFailedError({
			workflowId: 'wf-fail',
			status: 'errored',
			reason: 'Kody storage was briefly unavailable.',
		}),
		workflowId: 'wf-fail',
		packageId: 'pkg-1',
		intendedCommit: intended,
		readPackageState: async () => ({
			published_commit: previous,
			serving_commit: previous,
		}),
	})
	assert.equal(failedBeforePromotion?.status, 'failed')

	// Asset-only publish keeps the same commit while switching asset digests -> cannot confirm by commit alone.
	const assetUncertain = await reconcilePublishRunFailure({
		error: err503,
		workflowId: 'wf-asset',
		packageId: 'pkg-1',
		intendedCommit: intended,
		hasAssetChanges: true,
		readPackageState: async () => ({
			published_commit: intended,
			serving_commit: intended,
		}),
	})
	assert.equal(assetUncertain?.status, 'uncertain')

	// Dropped response body (TypeError from fetch body read) is treated as transient and reconciled.
	const droppedBodyLive = await reconcilePublishRunFailure({
		error: new TypeError('terminated'),
		workflowId: 'wf-drop',
		packageId: 'pkg-1',
		intendedCommit: intended,
		readPackageState: async () => ({
			published_commit: intended,
			serving_commit: intended,
		}),
	})
	assert.equal(droppedBodyLive?.status, 'published')
	assert.equal(droppedBodyLive?.partial_follow_up, true)

	// Non-transient error -> null (rethrow).
	const cancelled = await reconcilePublishRunFailure({
		error: new PackageRunCancelledError('wf-cancel'),
		workflowId: 'wf-cancel',
		packageId: 'pkg-1',
		intendedCommit: intended,
		readPackageState: async () => ({
			published_commit: intended,
			serving_commit: intended,
		}),
	})
	assert.equal(cancelled, null)
})
