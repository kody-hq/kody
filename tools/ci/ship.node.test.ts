import {
	releaseMain,
	reserveMain,
	eventsFor,
	requestIds,
} from './ship-store.ts'
import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { publicPage, verifyRelease } from './ship-live.ts'
import {
	backgroundCapacity,
	productionActivity,
	repository,
	reviewState,
} from './ship-readiness.ts'
import {
	collectDeployEvents,
	collectEvents,
	jobTiming,
	summarizeTrip,
} from './ship-timeline.ts'

const head = 'c'.repeat(40),
	base = 'a'.repeat(40),
	merge = 'b'.repeat(40),
	tree = 'e'.repeat(40)
const release = { commit: merge, tree, runId: '4' }
const current = { health: merge, release, frozen: false }
const check = {
	productionActivity: async () => 'settled',
	deployTargets: async () => ({ product: true, api: false, workers: [] }),
	publicVersion: async (target: string) => ({
		commit: merge,
		apiDeployment: target === 'api' ? '602.2' : undefined,
	}),
	production: async () => current,
	contains: async () => true,
	readPage: async () => ({ tree, visible: true }),
}
const pull = { number: 42, changed_files: 1, merge_commit_sha: merge }
const input = { pull, path: '/files', expected: 'Preview asset' }

test('only a visible behavior on the recorded tree of a healthy serving release counts as live', async () => {
	expect((await verifyRelease(input, check)).state).toBe('Live')
	expect((await verifyRelease({ ...input, expected: '' }, check)).state).toBe(
		'Version verified',
	)
	const hidden = { ...check, readPage: async () => ({ tree, visible: false }) }
	expect((await verifyRelease(input, hidden)).state).toBe('Version verified')
	const newer = {
		...current,
		health: head,
		release: { ...release, commit: head },
	}
	expect(
		(await verifyRelease(input, { ...check, production: async () => newer }))
			.superseded,
	).toBe(true)
	await expect(
		verifyRelease(input, { ...check, contains: async () => false }),
	).rejects.toThrow('contain')
	await expect(
		verifyRelease(input, {
			...check,
			readPage: async () => ({ tree: head, visible: true }),
		}),
	).rejects.toThrow('different build')
	await expect(
		verifyRelease(input, {
			...check,
			production: async () => ({ ...current, frozen: true }),
		}),
	).rejects.toThrow('frozen')
	let count = 0
	await expect(
		verifyRelease(input, {
			...check,
			production: async () => (count++ === 0 ? current : newer),
		}),
	).rejects.toThrow('rollback')
	for (const path of [
		'https://other.test',
		'//other.test',
		'/files?token=secret',
		'https://id@kody.codes',
	])
		expect(() => publicPage(path)).toThrow('public')
})

test('direct checks need evidence for the same healthy release that is still serving', async () => {
	const evidence = 'https://factory.kody.build/c/ship-42'
	const direct = { pull, path: '/', verifiedCommit: merge, evidence }
	const checks = { ...check, readPage: async () => ({ tree, visible: false }) }
	const verified = await verifyRelease(direct, checks)
	expect(verified).toMatchObject({ state: 'Live', commit: merge, evidence })
	for (const invalid of [
		{ verifiedCommit: undefined },
		{ verifiedCommit: merge.slice(0, 8) },
		{ evidence: undefined },
		{ evidence: 'https://other.test/c/ship-42' },
		{ evidence: evidence + '?secret=redacted' },
	])
		await expect(
			verifyRelease({ ...direct, ...invalid }, checks),
		).rejects.toThrow('--evidence')
	await expect(
		verifyRelease({ ...direct, verifiedCommit: head }, checks),
	).rejects.toThrow('no longer live')
	await expect(
		verifyRelease({ ...direct, expected: 'unrelated' }, checks),
	).rejects.toThrow('either --expect')
	await expect(
		verifyRelease(direct, { ...checks, contains: async () => false }),
	).rejects.toThrow('contain')
	let count = 0
	await expect(
		verifyRelease(direct, {
			...checks,
			production: async () =>
				count++ ? { ...current, frozen: true } : current,
		}),
	).rejects.toThrow('rollback')
})

test('a working page cannot hide a pending, failed or changing API deployment', async () => {
	const api = {
		health: head,
		release: { commit: head, tree: base, apiDeployment: '602.2' },
		frozen: false,
	}
	const checks = {
		...check,
		deployTargets: async () => ({ product: true, api: true, workers: [] }),
		production: async (target: 'product' | 'api' | 'workers') =>
			target === 'api' ? api : current,
	}
	await expect(
		verifyRelease(input, {
			...checks,
			contains: async (_merge, commit) => commit === merge,
		}),
	).rejects.toThrow('API release does not contain')
	await expect(
		verifyRelease(input, {
			...checks,
			production: async (target) => {
				if (target === 'api') throw new Error('Missing checkpoint')
				return current
			},
		}),
	).rejects.toThrow('checkpoint')
	let apiReads = 0
	await expect(
		verifyRelease(input, {
			...checks,
			production: async (target) =>
				target === 'api' && apiReads++ === 0 ? api : current,
		}),
	).rejects.toThrow('rollback')
	expect(apiReads).toBe(2)
	const both = {
		state: 'Live',
		commit: merge,
		tree,
		apiCommit: head,
		apiTree: base,
		apiDeployment: '602.2',
		superseded: true,
	}
	await expect(verifyRelease(input, checks)).resolves.toMatchObject(both)
	const direct = {
		pull,
		verifiedCommit: merge,
		verifiedApiDeployment: '602.2',
		evidence: 'https://factory.kody.build/c/mixed',
	}
	await expect(verifyRelease(direct, checks)).rejects.toThrow(
		'--verified-api-commit',
	)
	await expect(
		verifyRelease({ ...direct, verifiedApiCommit: merge }, checks),
	).rejects.toThrow('no longer live')
	await expect(
		verifyRelease({ ...direct, verifiedApiCommit: head }, checks),
	).resolves.toMatchObject(both)
})

test.each([true, false])(
	'site changes with background Workers bind the checkpoint too (API=$0)',
	async (api) => {
		let checkpoint = head
		const checks = {
			...check,
			deployTargets: async () => ({
				product: true,
				api,
				workers: ['jobs' as const],
			}),
			production: async (target: 'product' | 'api' | 'workers') => {
				if (target === 'product') return current
				if (target === 'api')
					return {
						...current,
						release: {
							...release,
							apiDeployment: '602.2',
							workerCheckpoint: checkpoint,
						},
					}
				return { frozen: false, release: { commit: checkpoint, tree } }
			},
		}
		const direct = {
			pull,
			verifiedCommit: merge,
			verifiedApiCommit: api ? merge : undefined,
			verifiedApiDeployment: api ? '602.2' : undefined,
			evidence: 'https://factory.kody.build/c/check-workers',
		}
		await expect(verifyRelease(input, checks)).rejects.toThrow(
			'direct evidence',
		)
		await expect(verifyRelease({ pull }, checks)).resolves.toMatchObject({
			state: 'Version verified',
			commit: merge,
			workerCheckpoint: head,
		})
		await expect(verifyRelease(direct, checks)).rejects.toThrow(
			'--verified-worker-checkpoint',
		)
		const proof = {
			...direct,
			verifiedWorkerCheckpoint: head,
			verifiedWorkerVersions: 'jobs=' + merge,
		}
		await expect(verifyRelease(proof, checks)).resolves.toMatchObject({
			state: 'Live',
			commit: merge,
			workerCheckpoint: head,
			superseded: true,
		})
		let probes = 0
		await expect(
			verifyRelease(proof, {
				...checks,
				publicVersion: async (target) => {
					if (target === 'jobs') probes++
					return check.publicVersion(target)
				},
				production: async (target) =>
					target === 'product' && probes === 2
						? { ...current, health: head }
						: checks.production(target),
			}),
		).rejects.toThrow('interrupted verification')
		for (const changed of api ? ['product', 'api'] : ['product']) {
			await expect(
				verifyRelease(proof, {
					...checks,
					publicVersion: async (target) =>
						target === changed ? { commit: head } : check.publicVersion(target),
				}),
			).rejects.toThrow('interrupted verification')
		}
		await expect(
			verifyRelease(proof, {
				...checks,
				readPage: async () => {
					checkpoint = tree
					return { tree, visible: true }
				},
			}),
		).rejects.toThrow('interrupted verification')
		await expect(verifyRelease(proof, checks)).rejects.toThrow('no longer live')
	},
)

test('production activity distinguishes completed attempts and rejects incomplete or pending histories', async () => {
	const status = (id: string, state: string) => ({ id, state })
	const newest = { id: 'new', latestStatus: status('ok', 'SUCCESS') }
	const read = (
		latestStatus: typeof newest.latestStatus | null,
		totalCount = 2,
	) =>
		productionActivity(async () => ({
			totalCount,
			nodes: [newest, { id: 'old', latestStatus }],
		}))
	const baseline = await read(status('one', 'INACTIVE'))
	await expect(
		productionActivity(async () => ({
			totalCount: 2,
			nodes: [{ id: 'old', latestStatus: status('one', 'INACTIVE') }, newest],
		})),
	).resolves.toBe(baseline)
	await expect(
		productionActivity(async () => ({
			totalCount: 2,
			nodes: [newest, newest],
		})),
	).rejects.toThrow('deployment history')
	await expect(read(status('one', 'INACTIVE'))).resolves.toBe(baseline)
	await expect(read(status('two', 'INACTIVE'))).resolves.not.toBe(baseline)
	await expect(read(status('three', 'FAILURE'))).resolves.not.toBe(baseline)
	for (const state of [
		'QUEUED',
		'IN_PROGRESS',
		'PENDING',
		'WAITING',
		'UNKNOWN',
	])
		await expect(read(status('two', state))).rejects.toThrow('pending')
	await expect(read(null)).rejects.toThrow('deployment status')
	await expect(read(status('one', 'SUCCESS'), 3)).rejects.toThrow(
		'deployment history',
	)
	await expect(
		productionActivity(async () => ({ totalCount: 0, nodes: [] })),
	).rejects.toThrow('deployment history')
})

function approvedPull() {
	return {
		state: 'OPEN',
		isDraft: false,
		isCrossRepository: false,
		baseRefName: 'main',
		headRefOid: head,
		// A stale PR snapshot can coexist with a refreshed test merge.
		baseRefOid: merge,
		mainSha: base,
		mergeStateStatus: 'CLEAN',
		reviewDecision: 'APPROVED',
		reviews: [
			{
				author: { login: 'kentcdodds' },
				state: 'APPROVED',
				commit: { oid: head },
			},
		],
		statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }],
	}
}

test('readiness uses the live main ref and requires approval on the exact PR head', () => {
	const pr = approvedPull()
	expect(reviewState(pr, { head, base }, true)).toBeNull()
	expect(reviewState({ ...pr, reviews: [] }, { head, base }, false)).toBeNull()
	expect(reviewState({ ...pr, reviews: [] }, { head, base }, true)).toContain(
		'Kent',
	)
	for (const override of [
		{ headRefOid: base },
		{ mainSha: merge, baseRefOid: base },
		{ mergeStateStatus: 'DIRTY' },
		{ isDraft: true },
		{ isCrossRepository: true },
		{ reviewDecision: 'CHANGES_REQUESTED' },
		{ statusCheckRollup: [{ state: 'FAILURE' }] },
	])
		expect(
			reviewState({ ...pr, ...override }, { head, base }, false),
		).toBeTruthy()
})

test.each(['kentcdodds', 'TannerLinsley'])(
	'one founder can approve the current head: %s',
	(login) => {
		const pr = { ...approvedPull(), reviews: [], reviewDecision: '' }
		const approve = {
			author: { login },
			state: 'APPROVED',
			commit: { oid: head },
		}
		const check = (reviews: Array<typeof approve>) =>
			reviewState({ ...pr, reviews }, { head, base }, true)
		expect(check([approve])).toBeNull()
		expect(check([approve, { ...approve, state: 'DISMISSED' }])).toBeTruthy()
		expect(check([{ ...approve, commit: { oid: base } }])).toBeTruthy()
		expect(check([{ ...approve, author: { login: 'other' } }])).toBeTruthy()
		const direct = (
			approval: { login: string; head: string },
			reviewDecision = '',
		) =>
			reviewState(
				{ ...pr, reviewDecision },
				{ head, base },
				true,
				undefined,
				approval,
			)
		expect(direct({ login, head })).toBeNull()
		expect(direct({ login, head: base })).toBeTruthy()
		expect(direct({ login: 'other', head })).toBeTruthy()
		expect(direct({ login, head }, 'REVIEW_REQUIRED')).toBeTruthy()
		expect(direct({ login, head }, 'CHANGES_REQUESTED')).toBeTruthy()
	},
)

test.each(['CHANGES_REQUESTED', 'DISMISSED'])(
	'%s on this head overrides direct approval even without a review decision',
	(state) => {
		const pr = { ...approvedPull(), reviewDecision: '' }
		const approval = pr.reviews[0]!
		const withdrawn = { ...approval, state }
		const check = (reviews: typeof pr.reviews) =>
			reviewState({ ...pr, reviews }, { head, base }, true, undefined, {
				login: approval.author.login,
				head,
			})
		expect(check([withdrawn])).toContain('approve')
		expect(check([withdrawn, { ...approval, state: 'COMMENTED' }])).toBeTruthy()
		expect(check([withdrawn, approval])).toBeNull()
		expect(check([{ ...withdrawn, commit: { oid: base } }])).toBeNull()
		expect(
			check([withdrawn, { ...approval, author: { login: 'tannerlinsley' } }]),
		).toBeNull()
	},
)

test('only a successful Mac fallback and gate on the stamped run cover an abandoned job', () => {
	const run = `https://github.com/${repository}/actions/runs/42`
	const job = (name: string, id: number, conclusion = 'SUCCESS') => ({
		workflowName: '✅ Validate',
		name,
		detailsUrl: `${run}/job/${id}`,
		status: 'COMPLETED',
		conclusion,
	})
	const primary = job('🖥️ Host commands (macOS)', 1, 'CANCELLED')
	const fallback = job('🖥️ Host commands (macOS fallback)', 2)
	const gate = job('✅ Validate', 3)
	const pr = {
		...approvedPull(),
		mergeStateStatus: 'UNSTABLE',
		mergeable: 'MERGEABLE',
		statusCheckRollup: [primary, fallback, gate],
	}
	const expected = { head, base }
	expect(reviewState(pr, expected, true, run)).toBeNull()
	expect(
		reviewState({ ...pr, mergeStateStatus: 'CLEAN' }, expected, true, run),
	).toBeNull()
	expect(reviewState(pr, expected, true)).toBeTruthy()
	expect(reviewState(pr, expected, true, run + '1')).toBeTruthy()
	for (const override of [
		{ reviews: [] },
		{ mergeable: 'UNKNOWN' },
		{ mergeStateStatus: 'BLOCKED' },
		{ mergeStateStatus: 'DIRTY' },
		{ statusCheckRollup: [primary, gate] },
		{ statusCheckRollup: [primary, fallback] },
		{ statusCheckRollup: [fallback, gate] },
		{ statusCheckRollup: [...pr.statusCheckRollup, { state: 'FAILURE' }] },
		{ statusCheckRollup: [...pr.statusCheckRollup, { status: 'QUEUED' }] },
		{ statusCheckRollup: [...pr.statusCheckRollup, primary] },
	]) {
		expect(
			reviewState({ ...pr, ...override }, expected, true, run),
		).toBeTruthy()
	}
	for (const check of pr.statusCheckRollup) {
		for (const change of [
			{ detailsUrl: `${run}1/job/4` },
			{ detailsUrl: `${run}/job/4/logs` },
			{ workflowName: 'Desktop binaries' },
			{ conclusion: 'FAILURE' },
			{ conclusion: 'SKIPPED' },
			{ status: 'IN_PROGRESS' },
			{ name: 'mac arm64' },
		]) {
			const statusCheckRollup = pr.statusCheckRollup.map((entry) =>
				entry === check ? { ...entry, ...change } : entry,
			)
			expect(
				reviewState({ ...pr, statusCheckRollup }, expected, true, run),
			).toBeTruthy()
		}
	}
})

const iso = (seconds: number) => new Date(seconds * 1000).toISOString()

test.each([54, 170])(
	'a manual redeploy of the same commit cannot replace a site release verified at %i',
	(verifiedAt) => {
		const first = [
			{ kind: 'merged', commit: merge, at: iso(2) },
			{ kind: 'deploy-started', commit: merge, run: 1, at: iso(20) },
			{ kind: 'released', commit: merge, run: 1, at: iso(50) },
		]
		const redeploy = [
			{ kind: 'deploy-started', commit: merge, run: 2, at: iso(120) },
			{ kind: 'released', commit: merge, run: 2, at: iso(150) },
			{ kind: 'api-released', commit: merge, run: 2, at: iso(158) },
		]
		const live = {
			kind: 'live',
			target: 'product' as const,
			commit: merge,
			at: iso(verifiedAt),
		}
		expect(summarizeTrip([...first, ...redeploy]).productionMs).toBe(30_000)
		const events = [...first, ...redeploy, live].sort(
			(a, b) => Date.parse(a.at) - Date.parse(b.at),
		)
		expect(summarizeTrip(events)).toMatchObject({
			productionMs: 30_000,
			pageCheckMs: (verifiedAt - 50) * 1000,
		})
	},
)

test('an independent API release counts before a later combined deploy of the same commit', () => {
	const events = [
		{ kind: 'merged', commit: merge, at: iso(2) },
		{ kind: 'deploy-started', commit: merge, run: 1, at: iso(20) },
		{ kind: 'released', commit: merge, apiCommit: merge, run: 1, at: iso(50) },
		{ kind: 'released', commit: merge, run: 2, at: iso(150) },
		{ kind: 'api-released', commit: merge, run: 2, at: iso(158) },
	]
	const live = {
		kind: 'live',
		target: 'api' as const,
		commit: merge,
		at: iso(160),
	}
	expect(summarizeTrip([...events, live])).toMatchObject({
		productionMs: 30_000,
		pageCheckMs: 110_000,
	})
	const mixed = { ...live, target: 'product' as const, apiCommit: merge }
	expect(summarizeTrip([...events, mixed])).toMatchObject({
		productionMs: 138_000,
		pageCheckMs: 2000,
	})
})

test('a later Worker checkpoint dates the evidence without changing the first API deploy time', () => {
	const events = [
		{ kind: 'merged', commit: merge, at: iso(2) },
		{ kind: 'deploy-started', commit: merge, at: iso(20) },
		{
			kind: 'released',
			commit: merge,
			apiCommit: merge,
			workerCheckpoint: merge,
			at: iso(50),
		},
	]
	const live = {
		kind: 'live',
		target: 'api' as const,
		commit: merge,
		workerCheckpoint: head,
		at: iso(100),
	}
	expect(summarizeTrip([...events, live])).toMatchObject({
		productionMs: 30_000,
		pageCheckMs: null,
	})
	const newer = {
		kind: 'released',
		commit: head,
		workerCheckpoint: head,
		at: iso(94),
	}
	expect(summarizeTrip([...events, newer, live])).toMatchObject({
		productionMs: 30_000,
		pageCheckMs: 6000,
	})
})

test.each([true, false])(
	'checking newer builds days later preserves the original deploy duration (synced=$0)',
	(synced) => {
		const events = [
			...(synced ? [{ kind: 'merged', commit: merge, at: iso(2) }] : []),
			{ kind: 'deploy-started', commit: merge, at: iso(20) },
			{ kind: 'released', commit: merge, at: iso(50) },
			{ kind: 'api-released', commit: merge, at: iso(58) },
		]
		expect(summarizeTrip(events).productionMs).toBe(38_000)
		const later = [
			{ kind: 'api-released', commit: base, at: iso(86_400) },
			{ kind: 'released', commit: head, at: iso(172_800) },
			{
				kind: 'live',
				mergeCommit: merge,
				commit: head,
				apiCommit: base,
				at: iso(172_804),
			},
		]
		expect(summarizeTrip([...events, ...later])).toMatchObject({
			productionMs: 38_000,
			pageCheckMs: 4000,
		})
		// A site tuple alone cannot complete a mixed release.
		expect(summarizeTrip([...events.slice(0, -1), ...later])).toMatchObject({
			productionMs: (172_800 - 20) * 1000,
			pageCheckMs: 4000,
		})
	},
)

test.each([
	{ site: head, api: head, siteAt: 50, end: 66 },
	{ site: head, api: base, siteAt: 50, end: 66 },
	{ site: base, api: head, siteAt: 72, end: 72 },
])(
	'recovers the serving releases across restarts when the site finishes at $siteAt and the API at 66',
	async ({ site, api, siteAt, end }) => {
		using tmp = mkdtempDisposableSync(join(tmpdir(), 'ship-superseded-'))
		const journal = () => eventsFor(tmp.path, 'superseded')
		const details = { ...pull, merged_at: iso(10) }
		journal().record({ kind: 'api-released', commit: tree, at: iso(15) })
		const run = (id: number, sha: string) => ({
			id,
			event: 'workflow_run',
			head_sha: tree,
			display_title: '🚀 Deploy ' + sha,
			created_at: iso(19),
			status: 'completed',
			conclusion: 'success',
			updated_at: iso(80),
		})
		let checkpoint = 'failure'
		const read = async <T>(path: string) => {
			if (path.includes('/deploy.yml/')) {
				if (!path.includes('&page=2'))
					return {
						workflow_runs: Array.from({ length: 100 }, (_, i) =>
							run(i + 10, tree),
						),
					} as T
				return {
					workflow_runs:
						site === api ? [run(1, site)] : [run(1, site), run(2, api)],
				} as T
			}
			expect(path).toMatch(/\/runs\/[12]\/attempts\/1\/jobs/)
			const product = path.includes('/runs/1/')
			const apiRan = !product || site === api
			return {
				jobs: [
					{
						started_at: iso(20),
						steps: [
							{
								name: 'Record successful production Worker tuple',
								conclusion: product ? 'success' : 'skipped',
								completed_at: iso(siteAt),
							},
							{
								name: '🩺 Healthcheck (API worker)',
								conclusion: apiRan ? 'success' : 'skipped',
								completed_at: iso(60),
							},
							{
								name: 'Advance checkpoint',
								conclusion: checkpoint,
								completed_at: iso(66),
							},
						],
					},
				],
			} as T
		}
		// During verification there is no Live entry yet. A later sync must
		// recover the same commits from the journal after an interruption.
		await collectDeployEvents(
			{ ...details, servingCommits: [site, api] },
			journal().record,
			journal().events(),
			read,
		)
		const recorded = journal().events()
		expect(recorded.some((event) => event.kind === 'live')).toBe(false)
		expect(
			new Set(
				recorded
					.filter((event) => event.kind === 'deploy-created')
					.map((event) => event.commit),
			),
		).toEqual(new Set([site, api]))
		journal().record({
			kind: 'live',
			mergeCommit: merge,
			commit: site,
			apiCommit: api,
			at: iso(90),
		})
		const sync = async () => {
			await collectDeployEvents(
				details,
				journal().record,
				journal().events(),
				read,
			)
			return summarizeTrip(journal().events())
		}
		expect((await sync()).pageCheckMs).toBeNull()
		checkpoint = 'success'
		const report = await sync()
		expect(report).toMatchObject({
			productionMs: (end - 20) * 1000,
			pageCheckMs: (90 - end) * 1000,
		})
		expect((await sync()).events).toEqual(report.events)
	},
)

test('the journal keeps distinct evidence on one release and deduplicates retries across restarts', () => {
	using tmp = mkdtempDisposableSync(join(tmpdir(), 'ship-evidence-'))
	const journal = () => eventsFor(tmp.path, 'evidence')
	journal().record({ kind: 'request', at: iso(1), pr: 42 })
	const live = {
		kind: 'live',
		pr: 42,
		commit: merge,
		tree,
		url: 'https://kody.codes/files',
	}
	const card = 'https://factory.kody.build/c/'
	const checks = [
		{ ...live, expected: 'Preview asset' },
		{ ...live, evidence: card + 'first' },
		{ ...live, evidence: card + 'second' },
		{ ...live, url: 'https://kody.codes/chats', evidence: card + 'second' },
		{ ...live, expected: 'Download asset' },
		{ ...live, evidence: card + 'second', apiCommit: head, apiTree: base },
		{
			...live,
			evidence: card + 'second',
			apiCommit: head,
			apiTree: base,
			apiDeployment: '602.1',
		},
		{
			...live,
			evidence: card + 'second',
			apiCommit: head,
			apiTree: base,
			apiDeployment: '602.2',
		},
		{ ...live, evidence: card + 'second', workerCheckpoint: head },
		{ ...live, evidence: card + 'second', workerCheckpoint: base },
		{
			...live,
			evidence: card + 'second',
			workerCheckpoint: head,
			workerVersions: 'jobs=' + merge,
		},
		{
			...live,
			evidence: card + 'second',
			workerCheckpoint: head,
			workerVersions: 'jobs=' + head,
		},
	]
	const first = checks.map((event, i) => ({ ...event, at: iso(2 + i) }))
	for (const event of first) journal().record(event)
	for (const event of first)
		journal().record({ ...event, at: iso(2 + first.length) })
	const report = summarizeTrip(journal().events())
	expect(report.events.filter((event) => event.kind === 'live')).toEqual(first)
	expect(report.requestToLiveMs).toBe(1000)
})

test('deduplicates observations across restarts, recovers deleted PR branches and reports a missing main run', async () => {
	using tmp = mkdtempDisposableSync(join(tmpdir(), 'ship-events-'))
	const id = 'request-42'
	const first = eventsFor(tmp.path, id)
	first.record({ kind: 'ready', at: iso(1), tree, commit: head })
	first.record({ kind: 'request', at: iso(10) })
	expect(requestIds(tmp.path)).toEqual([id])
	const again = eventsFor(tmp.path, id)
	again.record({ kind: 'request', at: iso(22) })
	const pull = {
		number: 42,
		created_at: iso(0),
		head: { repo: { full_name: repository }, sha: head, ref: 'feature' },
		base: { ref: 'main' },
		merged_at: iso(30),
		merge_commit_sha: merge,
	}
	const run = {
		event: 'pull_request',
		id: 7,
		head_repository: { full_name: repository },
		head_branch: 'feature',
		head_sha: head,
		pull_requests: [],
		created_at: iso(2),
		run_started_at: iso(3),
		updated_at: iso(7),
		status: 'completed',
		conclusion: 'success',
	}
	const api = async <T>(path: string) =>
		(path.includes('/git/commits/')
			? { tree: { sha: tree } }
			: {
					jobs: [{ started_at: iso(3), completed_at: iso(6), steps: [] }],
					workflow_runs: path.includes('event=pull_request')
						? [run, { ...run, id: 8, head_branch: 'different' }]
						: [],
				}) as T
	for (let i = 0; i < 2; i++) await collectEvents(pull, again.record, api)
	expect(summarizeTrip(first.events(), 90_000).checkMain).toBe(true)
	expect(first.events().map((e) => e.kind)).toEqual([
		'ready',
		'ci-created',
		'ci-started',
		'ci-finished',
		'request',
		'merged',
	])
	again.record({ kind: 'live', at: iso(610), tree })
	expect(summarizeTrip(first.events())).toMatchObject({
		prepared: true,
		onTime: true,
		requestToLiveMs: 600_000,
		prRunnerMs: 3000,
		firstCheckMs: 5000,
		finalCheckMs: 5000,
	})
	expect(() => again.record({ pr: 20, kind: 'approved', at: iso(10) })).toThrow(
		'another PR',
	)
	expect(() => eventsFor(tmp.path, '../escape')).toThrow('request ID')
})

test.each([
	{
		event: 'workflow_dispatch',
		product: true,
		api: 'success',
		checkpoint: 'success',
		ms: 38_000,
	},
	{
		event: 'workflow_run',
		product: true,
		api: 'skipped',
		checkpoint: 'success',
		ms: 30_000,
	},
	{
		event: 'workflow_run',
		product: false,
		api: 'success',
		checkpoint: 'success',
		ms: 38_000,
	},
	{
		event: 'workflow_run',
		product: false,
		api: 'success',
		checkpoint: 'failure',
		ms: null,
	},
	{
		event: 'workflow_run',
		product: false,
		api: 'skipped',
		checkpoint: 'success',
		ms: null,
	},
	{
		event: 'workflow_run',
		product: false,
		api: 'skipped',
		worker: 'jobs',
		checkpoint: 'success',
		ms: 38_000,
	},
	{
		event: 'workflow_run',
		product: false,
		api: 'failure',
		worker: 'highlight',
		checkpoint: 'skipped',
		ms: null,
	},
])(
	'records the merged production deploy via $event with product=$product, API=$api, worker=$worker and checkpoint=$checkpoint',
	async ({ event, product, api: apiResult, checkpoint, ms, worker }) => {
		using tmp = mkdtempDisposableSync(join(tmpdir(), 'ship-deploy-'))
		const journal = eventsFor(tmp.path, 'deploy')
		const pull = {
			number: 42,
			created_at: iso(0),
			head: { repo: { full_name: repository }, sha: head, ref: 'feature' },
			base: { ref: 'main' },
			merged_at: iso(10),
			merge_commit_sha: merge,
		}
		const run = {
			id: 42,
			event,
			head_sha: event === 'workflow_dispatch' ? merge : head,
			display_title:
				'🚀 Deploy ' +
				merge +
				(event === 'workflow_dispatch' ? ' (production)' : ''),
			created_at: iso(15),
			updated_at: iso(60),
			status: 'completed',
			conclusion: checkpoint,
		}
		const api = async <T>(path: string) => {
			if (path.includes('/git/commits/')) return { tree: { sha: tree } } as T
			if (path.includes('/deploy.yml/'))
				return {
					workflow_runs: [
						run,
						{
							...run,
							id: 43,
							display_title: '🚀 Deploy ' + merge + ' (rehearsal)',
						},
						{
							...run,
							id: 44,
							display_title: run.display_title.replace(merge, head),
						},
						{
							...run,
							id: 45,
							event: 'workflow_dispatch',
							head_sha: head,
							display_title: '🚀 Deploy ' + merge + ' (production)',
						},
					],
				} as T
			if (path.includes('/jobs?')) {
				expect(path).toContain('/runs/42/')
				return {
					jobs: [
						{
							started_at: iso(20),
							steps: [
								...(worker
									? [
											{
												name: `🩺 Healthcheck (${worker} worker)`,
												conclusion: 'success',
												completed_at: iso(28),
											},
										]
									: []),
								...[
									'Deploy and probe the isolated candidate',
									'☁️ Release tested Worker bundles',
									'Record successful production Worker tuple',
								].map((name, i) => ({
									name,
									conclusion: product ? 'success' : 'skipped',
									completed_at: iso(30 + i * 10),
								})),
							],
						},
						{
							started_at: iso(51),
							steps: [
								{
									name: '🩺 Healthcheck (API worker)',
									conclusion: apiResult,
									completed_at: iso(55),
								},
							],
						},
						{
							started_at: iso(56),
							steps: [
								{
									name: 'Advance checkpoint',
									conclusion: checkpoint,
									completed_at: iso(58),
								},
							],
						},
					],
				} as T
			}
			return { workflow_runs: [] } as T
		}
		for (let i = 0; i < 2; i++)
			await collectEvents(pull, journal.record, api, journal.events())
		const trip = summarizeTrip(journal.events())
		expect(trip).toMatchObject({ productionMs: ms, deployQueueMs: 5000 })
		const mixed = product && apiResult === 'success' && checkpoint === 'success'
		expect(trip.events.map((e) => e.kind)).toEqual([
			'merged',
			'deploy-created',
			'deploy-started',
			...(product ? ['candidate', 'promoted'] : []),
			...(ms === null ? [] : ['released']),
			...(mixed ? ['api-released'] : []),
			...(checkpoint === 'success' && apiResult === 'skipped' && !worker
				? ['worker-checkpoint']
				: []),
			'deploy-finished',
		])
		if (checkpoint === 'success') {
			expect(trip.events.find((event) => event.workerCheckpoint)).toMatchObject(
				{
					at: iso(58),
					workerCheckpoint: merge,
				},
			)
		}
		if (mixed) {
			// A later combined deploy can also ship an independent API PR.
			expect(
				summarizeTrip([
					...trip.events,
					{
						kind: 'live',
						at: iso(62),
						commit: merge,
						target: 'api',
					},
				]),
			).toMatchObject({ productionMs: 38_000, pageCheckMs: 4000 })
			journal.record({
				kind: 'live',
				at: iso(62),
				commit: merge,
				apiCommit: merge,
			})
			expect(summarizeTrip(journal.events())).toMatchObject({
				productionMs: 38_000,
				pageCheckMs: 4000,
			})
		}
	},
)

test('overlapping jobs cost runner time but only count once on the clock', () => {
	const job = (start: number, end: number) => ({
		started_at: iso(start),
		completed_at: iso(end),
		steps: [],
	})
	const jobs = [
		job(1, 7),
		job(3, 8),
		{
			...job(10, 12),
			steps: [
				{
					name: '🌳 Reused exact-tree verification',
					conclusion: 'success',
					started_at: iso(10),
					completed_at: iso(12),
				},
			],
		},
		{ ...job(0, 14), conclusion: 'skipped' },
	]
	expect(jobTiming(jobs, iso(0), iso(14))).toEqual({
		runnerMs: 13_000,
		activeMs: 9_000,
		unoccupiedMs: 5_000,
		reused: true,
	})
	expect(jobTiming([], iso(0), iso(14))).toBeUndefined()
})

test('a restart recovers failed attempts and counts only the final attempt in the final check', async () => {
	using tmp = mkdtempDisposableSync(join(tmpdir(), 'ship-attempts-'))
	const journal = eventsFor(tmp.path, 'retried')
	const pull = {
		number: 42,
		created_at: iso(0),
		base: { ref: 'main' },
		head: { repo: { full_name: repository }, sha: head, ref: 'branch' },
		merge_commit_sha: null,
		merged_at: null,
	}
	const run = {
		id: 55,
		run_attempt: 2,
		event: 'pull_request',
		head_sha: head,
		pull_requests: [{ number: 42 }],
		created_at: iso(1),
		run_started_at: iso(30),
		updated_at: iso(35),
		status: 'completed',
		conclusion: 'success',
	}
	let attempts = 0
	const api = async <T>(path: string) => {
		if (path.includes('event=pull_request'))
			return { workflow_runs: [run] } as T
		if (path.endsWith('/attempts/1')) {
			attempts++
			return {
				...run,
				run_attempt: 1,
				run_started_at: iso(3),
				updated_at: iso(8),
				conclusion: 'failure',
			} as T
		}
		const start = path.includes('/attempts/1/jobs') ? 3 : 31
		return {
			jobs: [
				{ started_at: iso(start), completed_at: iso(start + 4), steps: [] },
			],
		} as T
	}
	for (let i = 0; i < 2; i++)
		await collectEvents(pull, journal.record, api, journal.events())
	const trip = summarizeTrip(journal.events())
	expect(trip).toMatchObject({
		firstCheckMs: 7000,
		firstCheckWaitMs: 2000,
		finalCheckMs: 5000,
		prRunnerMs: 8000,
		checkSpanMs: 34000,
	})
	expect(
		trip.events.filter((e) => e.kind === 'ci-finished').map((e) => e.outcome),
	).toEqual(['failure', 'success'])
	expect(attempts).toBe(1)
})

test('revoked readiness, repeated repairs and a PR assigned later survive restarts', () => {
	using tmp = mkdtempDisposableSync(join(tmpdir(), 'ship-repairs-'))
	const journal = eventsFor(tmp.path, 'repairs')
	journal.record({ kind: 'ready', at: iso(1), tree })
	journal.record({ kind: 'blocked', at: iso(2) })
	journal.record({ kind: 'request', at: iso(3) })
	journal.record({ kind: 'request', at: iso(4), pr: 8 })
	expect(() => journal.record({ kind: 'request', at: iso(5), pr: 9 })).toThrow(
		'another PR',
	)
	for (const at of [6, 6, 10]) {
		journal.record({ kind: 'repair-started', at: iso(at) })
		journal.record({ kind: 'repair-finished', at: iso(at + 2) })
	}
	journal.record({ kind: 'ready', at: iso(14), tree })
	journal.record({ kind: 'merged', at: iso(15), tree })
	const trip = summarizeTrip(journal.events())
	expect(trip).toMatchObject({
		requestedAt: iso(3),
		prepared: false,
		repairMs: 4000,
	})
	expect(trip.events.find((e) => e.kind === 'request')?.pr).toBe(8)
	expect(trip.events.filter((e) => e.kind === 'repair-started')).toHaveLength(2)
})

test('manual events can recur on the same head and replaying a timestamp is idempotent', () => {
	using tmp = mkdtempDisposableSync(join(tmpdir(), 'ship-marks-'))
	const journal = eventsFor(tmp.path, 'repeated')
	journal.record({ kind: 'local-started', at: iso(0) })
	for (const kind of ['local-passed', 'failed', 'pushed']) {
		for (const time of [10, 40, 40]) journal.record({ kind, at: iso(time) })
		expect(
			journal
				.events()
				.filter((e) => e.kind === kind)
				.map((e) => e.at),
		).toEqual([iso(10), iso(40)])
	}
	expect(summarizeTrip(journal.events()).localMs).toBe(40_000)
})

test('the same head on a new main needs a distinct readiness observation', () => {
	using tmp = mkdtempDisposableSync(join(tmpdir(), 'ship-events-'))
	const journal = eventsFor(tmp.path, 'updated')
	journal.record({ kind: 'ready', at: iso(1), commit: head, tree: base })
	journal.record({ kind: 'ready', at: iso(2), commit: head, tree })
	journal.record({ kind: 'request', at: iso(3) })
	journal.record({ kind: 'merged', at: iso(4), tree })
	expect(summarizeTrip(journal.events()).prepared).toBe(true)
})

test('speculation backs off at 16 active jobs and ages out, and slow Mac assignments are reported', () => {
	const jobs = Array.from({ length: 16 }, () => ({
		name: 'check',
		created_at: iso(0),
		started_at: iso(2),
		status: 'in_progress',
	}))
	expect(backgroundCapacity(jobs.slice(1), 0, 1000).deferBackground).toBe(false)
	const mac = {
		name: 'CLI macOS',
		created_at: iso(0),
		started_at: null,
		status: 'queued',
	}
	expect(backgroundCapacity([...jobs, mac], 0, 60_000)).toMatchObject({
		deferBackground: true,
		waitingMacs: 1,
	})
	expect(backgroundCapacity(jobs, 0, 600_000).deferBackground).toBe(false)
})

test('two local agents cannot reserve main together and a late release cannot clear another owner', () => {
	using folder = mkdtempDisposableSync(join(tmpdir(), 'reservation-'))
	expect(reserveMain(folder.path, 'a', 0)).toBe(45_000)
	expect(reserveMain(folder.path, 'b', 4_000)).toBeNull()
	expect(reserveMain(folder.path, 'b', 45_001)).toBe(90_001)
	expect(releaseMain(folder.path, 'a', 45_000)).toBe(false)
	expect(releaseMain(folder.path, 'b', 90_001)).toBe(true)
	expect(reserveMain(folder.path, 'c', 46_000)).toBeTruthy()
})

test('late cleanup cannot release a replacement reservation for the same request', () => {
	using folder = mkdtempDisposableSync(join(tmpdir(), 'reservation-'))
	const first = reserveMain(folder.path, 'same', 0)
	const next = reserveMain(folder.path, 'same', 45_001)
	expect(first).toBe(45_000)
	expect(next).toBe(90_001)
	expect(releaseMain(folder.path, 'same', first!)).toBe(false)
	expect(reserveMain(folder.path, 'other', 46_000)).toBeNull()
	expect(releaseMain(folder.path, 'same', next!)).toBe(true)
})
