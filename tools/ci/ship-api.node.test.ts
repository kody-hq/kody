import { setImmediate } from 'node:timers/promises'
import { afterEach, expect, test, vi } from 'vitest'
import { verifyRelease } from './ship-live.ts'
import * as readiness from './ship-readiness.ts'

const merge = 'a'.repeat(40)
const serving = 'b'.repeat(40)
const later = 'c'.repeat(40)
const tree = 'd'.repeat(40)
const health = 'https://api.kody.codes/health'
const apiFile = { filename: 'packages/api-worker/src/index.ts' }
const pull = { number: 42, changed_files: 1, merge_commit_sha: merge }
const input = { pull, apiOnly: true }
const direct = {
	...input,
	verifiedCommit: serving,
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
		versions: new Map<string, string>(),
	}
	const fetch = vi.fn<typeof globalThis.fetch>(async (url, options) => {
		expect(options).toMatchObject({ cache: 'no-store', redirect: 'error' })
		if (String(url) === health)
			return Response.json({ ok: true, commit: serving })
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
	const root = '/repos/kody-hq/kody'
	vi.spyOn(readiness, 'github').mockImplementation(async <T>(path: string) => {
		switch (path) {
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
	return { state, fetch, frozen }
}

test('an independent API deployment can go live without the product ledger or a page', async () => {
	const { state, fetch } = fixture()
	state.checkpoint = serving
	await expect(verifyRelease(input)).resolves.toMatchObject({
		state: 'Version verified',
		commit: serving,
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
				return Response.json({ ok: true, commit: api })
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
		{ ok: true, commit: 'bad' },
	]) {
		fetch.mockResolvedValueOnce(Response.json(body))
		await expect(verifyRelease(direct)).rejects.toThrow('health')
	}
	fetch
		.mockResolvedValueOnce(Response.json({ ok: true, commit: serving }))
		.mockResolvedValueOnce(Response.json({ ok: true, commit: later }))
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
