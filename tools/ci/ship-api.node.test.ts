import { setImmediate } from 'node:timers/promises'
import { afterEach, expect, test, vi } from 'vitest'
import { verifyRelease } from './ship-live.ts'
import * as readiness from './ship-readiness.ts'

const merge = 'a'.repeat(40)
const serving = 'b'.repeat(40)
const later = 'c'.repeat(40)
const tree = 'd'.repeat(40)
const health = 'https://api.kody.codes/health'
const deployment = '602.2'
const apiFile = { filename: 'packages/api-worker/src/index.ts' }
const pull = { number: 42, changed_files: 1, merge_commit_sha: merge }
const input = { pull, apiOnly: true }
const direct = {
	...input,
	verifiedCommit: serving,
	verifiedApiDeployment: deployment,
	evidence: 'https://factory.kody.build/c/test-42',
}

afterEach(() => {
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
})

function fixture() {
	const state = {
		files: [apiFile] as Array<{ filename: string; previous_filename?: string }>,
		checkpoint: later,
		containsMerge: true,
		activity: 'settled',
		deployment,
		run: {
			id: 602,
			run_attempt: 2,
			path: '.github/workflows/deploy.yml',
			head_branch: 'main',
			head_repository: { full_name: readiness.repository },
			head_sha: later,
			event: 'workflow_run',
			display_title: '🚀 Deploy ' + serving,
		},
		job: {
			run_id: 602,
			run_attempt: 2,
			conclusion: 'success',
			steps: [
				{ name: '☁️ Deploy API worker', conclusion: 'success' },
				{ name: '🩺 Healthcheck (API worker)', conclusion: 'success' },
			],
		},
		versions: new Map<string, string>(),
	}
	const fetch = vi.fn<typeof globalThis.fetch>(async (url, options) => {
		expect(options).toMatchObject({ cache: 'no-store', redirect: 'error' })
		if (String(url) === health)
			return Response.json({
				ok: true,
				commit: serving,
				deployment: state.deployment,
			})
		const name =
			/^https:\/\/kody-(jobs|highlight|push-queue)\.kody-a99\.workers\.dev\/health$/.exec(
				String(url),
			)?.[1]
		if (!name) throw new Error('Unexpected health URL: ' + String(url))
		return Response.json({
			ok: true,
			commit: state.versions.get(name) ?? serving,
		})
	})
	vi.stubGlobal('fetch', fetch)
	const frozen = vi.spyOn(readiness, 'frozen').mockResolvedValue(false)
	const activity = vi
		.spyOn(readiness, 'productionActivity')
		.mockImplementation(async () => state.activity)
	const root = '/repos/kody-hq/kody'
	vi.spyOn(readiness, 'github').mockImplementation(async <T>(path: string) => {
		switch (path) {
			case root + '/actions/runs/602/attempts/2':
				return state.run as T
			case root + '/actions/runs/602/attempts/2/jobs?per_page=100':
				return { jobs: [state.job] } as T
			case root + '/pulls/42/files?per_page=100&page=1':
				return state.files.slice(0, 100) as T
			case root + '/pulls/42/files?per_page=100&page=2':
				return state.files.slice(100) as T
			case root + '/contents/deploy-sha?ref=deploy-state%2Fsuccessful-workers':
				return {
					content: Buffer.from(state.checkpoint + '\n').toString('base64'),
				} as T
			case root + '/git/commits/' + merge:
			case root + '/git/commits/' + serving:
			case root + '/git/commits/' + later:
				return { tree: { sha: tree } } as T
			case root + '/compare/' + merge + '...' + serving + '?per_page=1':
				return { status: state.containsMerge ? 'ahead' : 'diverged' } as T
			case root + '/compare/' + merge + '...' + later + '?per_page=1':
			case root + '/compare/' + serving + '...' + later + '?per_page=1':
				return { status: 'ahead' } as T
			case root + '/compare/' + serving + '...' + merge + '?per_page=1':
			case root + '/compare/' + later + '...' + serving + '?per_page=1':
				return { status: 'behind' } as T
			default:
				throw new Error('Unexpected production read: ' + path)
		}
	})
	return { state, fetch, frozen, activity }
}

test('an independent API deployment can go live without the product ledger or a page', async () => {
	const { state, fetch, activity } = fixture()
	state.checkpoint = serving
	await expect(verifyRelease(input)).resolves.toMatchObject({
		state: 'Version verified',
		commit: serving,
		apiDeployment: deployment,
		url: health,
	})
	// A later successful deploy did not change the API.
	state.checkpoint = later
	await expect(verifyRelease(direct)).resolves.toMatchObject({
		state: 'Live',
		commit: serving,
		url: health,
		tree,
		evidence: direct.evidence,
	})
	expect(fetch).toHaveBeenCalledTimes(4)
	expect(activity).not.toHaveBeenCalled()
})

test('a manual API redeploy must pass its own health and OpenAPI checks even at the same commit', async () => {
	const { state } = fixture()
	state.checkpoint = serving
	Object.assign(state.run, {
		event: 'workflow_dispatch',
		head_sha: serving,
		display_title: '🚀 Deploy ' + serving + ' (production)',
	})
	await expect(verifyRelease(direct)).resolves.toMatchObject({
		state: 'Live',
		apiDeployment: deployment,
	})
	await expect(
		verifyRelease({ ...direct, verifiedApiDeployment: '602.1' }),
	).rejects.toThrow('no longer live')
	await expect(
		verifyRelease({ ...direct, verifiedApiDeployment: undefined }),
	).rejects.toThrow('--verified-api-deployment')
	for (const result of ['failure', 'skipped', 'cancelled']) {
		state.job.steps[1]!.conclusion = result
		await expect(verifyRelease(direct)).rejects.toThrow('API deployment')
	}
	state.job.steps[1]!.conclusion = 'success'
	state.job.conclusion = 'failure'
	await expect(verifyRelease(input)).rejects.toThrow('API deployment')
})

test('the serving API must identify a successful production job for its exact run, attempt and commit', async () => {
	const { state } = fixture()
	for (const mismatch of [
		{ path: '.github/workflows/validate.yml' },
		{ head_branch: 'feature' },
		{ head_repository: { full_name: 'another/repo' } },
		{ display_title: '🚀 Deploy ' + later },
		{
			event: 'workflow_dispatch',
			display_title: '🚀 Deploy ' + later + ' (rehearsal)',
		},
		{ id: 603 },
		{ run_attempt: 1 },
	]) {
		const previous = state.run
		state.run = { ...previous, ...mismatch }
		await expect(verifyRelease(input)).rejects.toThrow('API deployment')
		state.run = previous
	}
	for (const mismatch of [
		{ run_id: 601 },
		{ run_attempt: 1 },
		{ conclusion: 'in_progress' },
		{ steps: state.job.steps.slice(1) },
		{ steps: state.job.steps.slice(0, 1) },
	]) {
		const previous = state.job
		state.job = { ...previous, ...mismatch }
		await expect(verifyRelease(input)).rejects.toThrow('API deployment')
		state.job = previous
	}
	for (const bad of ['', '602', '602.0', '602.1/other']) {
		state.deployment = bad
		await expect(verifyRelease(input)).rejects.toThrow('API health')
	}
})

test('the same API commit on a different attempt interrupts a direct check', async () => {
	const { fetch } = fixture()
	fetch
		.mockResolvedValueOnce(
			Response.json({ ok: true, commit: serving, deployment }),
		)
		.mockResolvedValueOnce(
			Response.json({ ok: true, commit: serving, deployment: '602.3' }),
		)
	await expect(verifyRelease(direct)).rejects.toThrow(
		'interrupted verification',
	)
})

test.each(['jobs', 'highlight', 'push-queue'])(
	'verifies %s and the API without requiring a site deploy',
	async (worker) => {
		const { state, fetch } = fixture()
		state.files.push({ filename: `packages/${worker}-worker/src/index.ts` })
		const mixed = { ...pull, changed_files: 2 }
		const workerVersions = worker + '=' + serving
		const change = {
			...direct,
			pull: mixed,
			verifiedWorkerCheckpoint: later,
			verifiedWorkerVersions: workerVersions,
		}
		await expect(verifyRelease({ pull: mixed })).resolves.toMatchObject({
			state: 'Version verified',
			target: 'api',
			commit: serving,
			workerCheckpoint: later,
			workerVersions,
		})
		for (const verifiedWorkerCheckpoint of [undefined, 'invalid'])
			await expect(
				verifyRelease({ ...change, verifiedWorkerCheckpoint }),
			).rejects.toThrow('--verified-worker-checkpoint')
		await expect(
			verifyRelease({ ...change, verifiedWorkerCheckpoint: serving }),
		).rejects.toThrow('no longer live')
		for (const apiOnly of [true, false]) {
			await expect(
				verifyRelease({ ...change, apiOnly }),
			).resolves.toMatchObject({
				state: 'Live',
				target: 'api',
				commit: serving,
				workerCheckpoint: later,
				url: health,
			})
		}
		// Three successful checks read API health before, during and after
		// Worker verification. The stale proof stops after the first read.
		expect(
			fetch.mock.calls.filter(([url]) => String(url) === health),
		).toHaveLength(10)
		expect(fetch).toHaveBeenCalledWith(
			new URL('https://kody-' + worker + '.kody-a99.workers.dev/health'),
			expect.objectContaining({ cache: 'no-store', redirect: 'error' }),
		)
		state.checkpoint = merge
		await expect(verifyRelease(change)).rejects.toThrow('checkpoint')
	},
)

test.each([
	{ probe: 2, covered: false },
	{ probe: 2, covered: true },
	{ probe: 3, covered: false },
])(
	'rejects an API change during Jobs probe $probe (checkpoint covers new commit=$covered)',
	async ({ probe, covered }) => {
		const { state, fetch } = fixture()
		state.files.push({ filename: 'packages/jobs-worker/src/index.ts' })
		state.checkpoint = covered ? later : serving
		let api = serving
		let probes = 0
		fetch.mockImplementation(async (url) => {
			if (String(url) === health)
				return Response.json({ ok: true, commit: api, deployment })
			if (++probes === probe) {
				await setImmediate()
				api = later
			}
			return Response.json({ ok: true, commit: serving })
		})
		await expect(
			verifyRelease({
				...direct,
				pull: { ...pull, changed_files: 2 },
				verifiedWorkerCheckpoint: state.checkpoint,
				verifiedWorkerVersions: 'jobs=' + serving,
			}),
		).rejects.toThrow(
			probe === 2 && !covered
				? 'does not cover the API version'
				: 'interrupted verification',
		)
		expect(probes).toBe(probe)
	},
)

test('an API rerun on the same commit during the post-checkpoint Jobs probe interrupts verification', async () => {
	const { state, fetch } = fixture()
	state.files.push({ filename: 'packages/jobs-worker/src/index.ts' })
	let probes = 0
	fetch.mockImplementation(async (url) => {
		if (String(url) === health)
			return Response.json({
				ok: true,
				commit: serving,
				deployment: state.deployment,
			})
		if (++probes === 3) {
			await setImmediate()
			state.deployment = '602.3'
		}
		return Response.json({ ok: true, commit: serving })
	})
	await expect(
		verifyRelease({
			...direct,
			pull: { ...pull, changed_files: 2 },
			verifiedWorkerCheckpoint: state.checkpoint,
			verifiedWorkerVersions: 'jobs=' + serving,
		}),
	).rejects.toThrow('interrupted verification')
	expect(probes).toBe(3)
})

test('a deployment during the last Worker response invalidates the earlier API result', async () => {
	const { state, fetch } = fixture()
	state.files.push({ filename: 'packages/jobs-worker/src/index.ts' })
	const serve = fetch.getMockImplementation()!
	let jobsReads = 0
	fetch.mockImplementation(async (url, options) => {
		const response = await serve(url, options)
		if (String(url) !== health && ++jobsReads === 4) {
			state.deployment = '602.3'
			state.activity = 'API rerun'
		}
		return response
	})
	await expect(
		verifyRelease({
			...direct,
			pull: { ...pull, changed_files: 2 },
			verifiedWorkerCheckpoint: state.checkpoint,
			verifiedWorkerVersions: 'jobs=' + serving,
		}),
	).rejects.toThrow('production deployment interrupted verification')
})

test.each(['jobs changed', 'deploy failed'])(
	'rejects activity during the last API response even if the checkpoint stays put (%s)',
	async (event) => {
		const { state, fetch, activity } = fixture()
		state.files.push({ filename: 'packages/jobs-worker/src/index.ts' })
		let apiReads = 0
		const serve = fetch.getMockImplementation()!
		fetch.mockImplementation(async (url, options) => {
			if (String(url) === health && ++apiReads === 3) {
				await setImmediate()
				if (event === 'jobs changed') state.versions.set('jobs', later)
				else state.activity = 'new failed deployment'
			}
			return serve(url, options)
		})
		await expect(
			verifyRelease({
				...direct,
				pull: { ...pull, changed_files: 2 },
				verifiedWorkerCheckpoint: state.checkpoint,
				verifiedWorkerVersions: 'jobs=' + serving,
			}),
		).rejects.toThrow('interrupted verification')
		expect(apiReads).toBe(3)
		if (event === 'deploy failed') expect(activity).toHaveBeenCalledTimes(2)
	},
)

test('a change during timing recovery invalidates direct evidence before publication', async () => {
	const { state, activity } = fixture()
	state.files.push({ filename: 'packages/jobs-worker/src/index.ts' })
	const loadDeployTimings = vi.fn(async () => {
		await setImmediate()
		state.versions.set('jobs', later)
	})
	const mixed = { ...pull, changed_files: 2 }
	const first = await verifyRelease({ pull: mixed, loadDeployTimings })
	expect(loadDeployTimings).not.toHaveBeenCalled()
	expect(Date.parse(first.observedAt)).toBeLessThanOrEqual(
		Date.parse(first.verifiedAt),
	)
	expect(activity).toHaveBeenCalledTimes(2)
	await expect(
		verifyRelease({
			...direct,
			pull: mixed,
			verifiedWorkerCheckpoint: first.workerCheckpoint,
			verifiedWorkerVersions: first.workerVersions,
			loadDeployTimings,
		}),
	).rejects.toThrow('interrupted verification')
	expect(loadDeployTimings).toHaveBeenCalledWith([serving, later])
})

test('a busy production environment prevents Worker verification even with a matching checkpoint', async () => {
	const { state, activity, fetch } = fixture()
	state.files = [{ filename: 'packages/jobs-worker/src/index.ts' }]
	activity.mockRejectedValueOnce(
		new Error('A production deployment is still pending.'),
	)
	await expect(verifyRelease({ pull })).rejects.toThrow('still pending')
	expect(fetch).not.toHaveBeenCalled()
	activity.mockResolvedValueOnce('settled').mockResolvedValueOnce('changed')
	await expect(verifyRelease({ pull })).rejects.toThrow(
		'interrupted verification',
	)
})

test('a checkpoint change during verification invalidates only evidence that depends on it', async () => {
	const { state } = fixture()
	let reads = 0
	Object.defineProperty(state, 'checkpoint', {
		get: () => (reads++ % 2 === 0 ? serving : later),
	})
	const proof = { ...direct, verifiedWorkerCheckpoint: serving }
	await expect(verifyRelease(proof)).rejects.toThrow(
		'--verified-worker-checkpoint',
	)
	await expect(verifyRelease(direct)).resolves.toMatchObject({ state: 'Live' })
	state.files.push({ filename: 'packages/jobs-worker/src/index.ts' })
	await expect(
		verifyRelease({
			...proof,
			verifiedWorkerVersions: 'jobs=' + serving,
			pull: { ...pull, changed_files: 2 },
		}),
	).rejects.toThrow('interrupted verification')
	expect(reads).toBe(4)
})

test.each(['jobs', 'highlight', 'push-queue'])(
	'checks an independent %s change against the successful checkpoint and direct evidence',
	async (worker) => {
		const { state, fetch, frozen } = fixture()
		state.files = [{ filename: `packages/${worker}-worker/src/index.ts` }]
		state.checkpoint = serving
		const workerVersions = worker + '=' + serving
		const change = {
			...direct,
			apiOnly: false,
			verifiedApiDeployment: undefined,
			verifiedWorkerVersions: workerVersions,
		}
		await expect(verifyRelease({ pull })).resolves.toMatchObject({
			state: 'Version verified',
			target: 'workers',
			commit: serving,
			workerVersions,
		})
		await expect(
			verifyRelease({ pull, expected: 'unrelated' }),
		).rejects.toThrow('direct evidence')
		await expect(verifyRelease(direct)).rejects.toThrow('independent API')
		await expect(verifyRelease(change)).resolves.toMatchObject({
			state: 'Live',
			commit: serving,
			evidence: change.evidence,
		})
		frozen.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
		await expect(verifyRelease(change)).rejects.toThrow('rollback')
		state.containsMerge = false
		await expect(verifyRelease(change)).rejects.toThrow('contain the merge')
		state.checkpoint = 'invalid'
		await expect(verifyRelease(change)).rejects.toThrow('production commit')
		expect(
			fetch.mock.calls.every(
				([url]) =>
					String(url) ===
					'https://kody-' + worker + '.kody-a99.workers.dev/health',
			),
		).toBe(true)
	},
)

test.each([false, true])(
	'a new Jobs deploy cannot use the previous checkpoint (API=%s)',
	async (api) => {
		const { state, frozen } = fixture()
		state.files = [
			{ filename: 'packages/jobs-worker/src/index.ts' },
			...(api ? [apiFile] : []),
		]
		state.checkpoint = serving
		const change = {
			...direct,
			apiOnly: api,
			verifiedApiDeployment: api ? deployment : undefined,
			pull: { ...pull, changed_files: state.files.length },
			verifiedWorkerCheckpoint: api ? serving : undefined,
			verifiedWorkerVersions: 'jobs=' + serving,
		}
		await expect(verifyRelease(change)).resolves.toMatchObject({
			state: 'Live',
		})
		// Jobs switches while the final production metadata is in flight.
		// The API and the last successful checkpoint still match the card.
		frozen.mockResolvedValueOnce(false).mockImplementationOnce(async () => {
			await setImmediate()
			state.versions.set('jobs', later)
			return false
		})
		await expect(verifyRelease(change)).rejects.toThrow(
			'Worker release or rollback interrupted verification',
		)
		// Later checks must also reject the already running, unrecorded version.
		await expect(verifyRelease(change)).rejects.toThrow(/jobs.*checkpoint/i)
		await expect(verifyRelease({ pull: change.pull })).rejects.toThrow(
			/jobs.*checkpoint/i,
		)
	},
)

test('binds evidence to every affected Worker even when the checkpoint is unchanged', async () => {
	const { state } = fixture()
	state.files = ['push-queue', 'jobs', 'highlight'].map((worker) => ({
		filename: 'packages/' + worker + '-worker/src/index.ts',
	}))
	state.versions.set('highlight', later)
	const change = { pull: { ...pull, changed_files: 3 } }
	const workerVersions =
		'jobs=' + serving + ',highlight=' + later + ',push-queue=' + serving
	await expect(verifyRelease(change)).resolves.toMatchObject({ workerVersions })
	const proof = { ...change, verifiedCommit: later, evidence: direct.evidence }
	await expect(verifyRelease(proof)).rejects.toThrow(
		'--verified-worker-versions',
	)
	const tested = { ...proof, verifiedWorkerVersions: workerVersions }
	await expect(verifyRelease(tested)).resolves.toMatchObject({
		state: 'Live',
		workerVersions,
	})
	state.versions.set('push-queue', later)
	await expect(verifyRelease(tested)).rejects.toThrow('no longer live')
})

test('rejects unhealthy, stale or changing running Workers before recording Live', async () => {
	const { state, fetch } = fixture()
	state.files = [{ filename: 'packages/jobs-worker/src/index.ts' }]
	const change = {
		...direct,
		verifiedCommit: later,
		apiOnly: false,
		verifiedApiDeployment: undefined,
		verifiedWorkerVersions: 'jobs=' + serving,
	}
	for (const body of [
		{ ok: false, commit: serving },
		{ ok: true, commit: null },
	]) {
		fetch.mockResolvedValueOnce(Response.json(body))
		await expect(verifyRelease(change)).rejects.toThrow(/health/i)
	}
	fetch
		.mockResolvedValueOnce(Response.json({ ok: true, commit: serving }))
		.mockResolvedValueOnce(Response.json({ ok: true, commit: later }))
	await expect(verifyRelease(change)).rejects.toThrow(
		'interrupted verification',
	)
	state.containsMerge = false
	await expect(verifyRelease(change)).rejects.toThrow(/jobs.*merge/i)
})

test('the API must include the merge and be covered by a successful deployment', async () => {
	const { state } = fixture()
	state.containsMerge = false
	await expect(verifyRelease(direct)).rejects.toThrow('contain the merge')
	state.containsMerge = true
	for (const checkpoint of [merge, 'invalid']) {
		state.checkpoint = checkpoint
		await expect(verifyRelease(direct)).rejects.toThrow('checkpoint')
	}
})

test('API evidence must match the tested version through the final health and freeze check', async () => {
	const { fetch, frozen } = fixture()
	await expect(
		verifyRelease({ ...direct, verifiedCommit: merge }),
	).rejects.toThrow('no longer live')
	for (const body of [
		{ ok: false, commit: serving },
		{ ok: true, commitSha: serving },
		{ ok: true, commit: serving },
		{ ok: true, commit: serving, deployment: 602.2 },
		{ ok: true, commit: 'bad' },
	]) {
		fetch.mockResolvedValueOnce(Response.json(body))
		await expect(verifyRelease(direct)).rejects.toThrow('health')
	}
	fetch
		.mockResolvedValueOnce(
			Response.json({ ok: true, commit: serving, deployment }),
		)
		.mockResolvedValueOnce(
			Response.json({ ok: true, commit: later, deployment }),
		)
	await expect(verifyRelease(direct)).rejects.toThrow('rollback')
	frozen.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
	await expect(verifyRelease(direct)).rejects.toThrow('rollback')
})

test('an API check cannot substitute for a page check or skip product files on a rename or later page', async () => {
	const { state, fetch } = fixture()
	for (const extra of [{ path: '/' }, { expected: 'API' }])
		await expect(verifyRelease({ ...input, ...extra })).rejects.toThrow(
			'direct evidence',
		)
	const product = 'packages/worker/src/index.ts'
	state.files = [{ ...apiFile, previous_filename: product }]
	await expect(verifyRelease(direct)).rejects.toThrow('independent')
	await expect(verifyRelease({ ...direct, apiOnly: false })).rejects.toThrow(
		'--verified-api-commit',
	)
	state.files = [{ filename: 'docs/contributing/index.md' }]
	await expect(verifyRelease(direct)).rejects.toThrow('independent')
	const large = { ...direct, pull: { ...pull, changed_files: 101 } }
	state.files = Array.from({ length: 100 }, (_, i) => ({
		filename: 'packages/api-worker/' + i,
	}))
	await expect(verifyRelease(large)).rejects.toThrow('all changed files')
	state.files.push({ filename: product })
	await expect(verifyRelease(large)).rejects.toThrow('independent')
	await expect(verifyRelease({ ...large, apiOnly: false })).rejects.toThrow(
		'--verified-api-commit',
	)
	expect(fetch).not.toHaveBeenCalled()
})
