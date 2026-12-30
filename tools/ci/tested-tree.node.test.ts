import { expect, test } from 'vitest'
import {
	findQueuePrStamp,
	findQueueStamp,
	findTestedTreeStamp,
	queueStampContext,
	stampContext,
	treeStampDescription,
} from './tested-tree.ts'

const repository = 'kody-hq/kody'
const serverUrl = 'https://github.com'
const sha = 'a'.repeat(40)
const before = 'b'.repeat(40)
const head = 'h'.repeat(40)
const key = {
	tree: 't'.repeat(40),
	baseTree: 'u'.repeat(40),
	githubTree: 'g'.repeat(40),
	ciRunner: 'ubuntu-latest',
	nodeVersion: 'v26.0.0',
}
const description = treeStampDescription(key)
const runUrl = `${serverUrl}/${repository}/actions/runs/42`

test('the normal policy never uses a build-only stamp', () => {
	const built = treeStampDescription({ ...key, buildOnly: true })
	expect(built).toMatch(/^build-v1 /)
	expect(built).not.toBe(description)
	expect(built.length).toBeLessThanOrEqual(140)
	expect(treeStampDescription({ ...key, buildOnly: false })).toBe(description)
})

type LookupOverrides = {
	parents?: Array<string>
	mergedAt?: string | null
	mergeCommitSha?: string | null
	headRepo?: string
	creator?: string
	description?: string
	run?: Record<string, unknown>
	gate?: string | null
	artifactExpired?: boolean
	baseRef?: string
}

function buildResponses(overrides: LookupOverrides) {
	const pr = {
		number: 7,
		html_url: `${serverUrl}/${repository}/pull/7`,
		merged_at:
			overrides.mergedAt === undefined
				? '2026-12-08T00:00:00Z'
				: overrides.mergedAt,
		merge_commit_sha:
			overrides.mergeCommitSha === undefined ? sha : overrides.mergeCommitSha,
		base: { ref: overrides.baseRef ?? 'main' },
		head: {
			sha: head,
			repo: { full_name: overrides.headRepo ?? repository },
		},
	}
	const responses: Record<string, unknown> = {
		[`/repos/${repository}/commits/${sha}/pulls`]: [pr],
		[`/repos/${repository}/pulls/7`]: pr,
		[`/repos/${repository}/commits/${head}/statuses?per_page=100`]: [
			{
				context: stampContext,
				state: 'success',
				description: overrides.description ?? description,
				target_url: `${runUrl}/attempts/1`,
				creator: { login: overrides.creator ?? 'github-actions[bot]' },
			},
		],
		[`/repos/${repository}/actions/runs/42`]: {
			path: '.github/workflows/validate.yml',
			event: 'pull_request',
			status: 'completed',
			head_sha: head,
			head_repository: { full_name: repository },
			...overrides.run,
		},
		[`/repos/${repository}/actions/runs/42/jobs?filter=latest&per_page=100`]: {
			jobs: [
				{ name: '🖥️ Host commands (macos-15)', conclusion: null },
				{
					name: '✅ Validate',
					conclusion: overrides.gate === undefined ? 'success' : overrides.gate,
				},
			],
		},
		[`/repos/${repository}/actions/runs/42/artifacts?name=worker-release-${key.tree}`]:
			{
				artifacts: [
					{
						name: `worker-release-${key.tree}`,
						expired: overrides.artifactExpired ?? false,
					},
				],
			},
	}
	return async <T>(path: string) => responses[path] as T
}

function lookupMain(overrides: LookupOverrides = {}) {
	return findTestedTreeStamp({
		repository,
		serverUrl,
		sha,
		parents: overrides.parents ?? [before],
		before,
		description,
		tree: key.tree,
		api: buildResponses(overrides),
	})
}

function lookupQueuePr(overrides: LookupOverrides = {}) {
	return findQueuePrStamp({
		repository,
		serverUrl,
		queuePull: 7,
		description,
		tree: key.tree,
		api: buildResponses(overrides),
	})
}

test('stamp description keys on trees and CI inputs and fits a commit status', () => {
	expect(description.length).toBeLessThanOrEqual(140)
	expect(treeStampDescription({ ...key, builderKeys: '' })).toBe(description)
	const enabled = treeStampDescription({ ...key, builderKeys: 'first' })
	expect(enabled).not.toBe(description)
	expect(treeStampDescription({ ...key, builderKeys: 'second' })).not.toBe(
		enabled,
	)
	expect(treeStampDescription({ ...key, baseTree: 'v'.repeat(40) })).not.toBe(
		description,
	)
	expect(
		treeStampDescription({ ...key, rehearsalRunner: 'dedicated' }),
	).not.toBe(description)
	expect(treeStampDescription({ ...key, nodeVersion: 'v26.0.1' })).not.toBe(
		description,
	)
})

test('main push lookup skips only for a trusted stamp on a successful same-repo Validate run', async () => {
	expect(await lookupMain()).toEqual({
		skip: true,
		prUrl: `${serverUrl}/${repository}/pull/7`,
		runUrl,
	})
	// An abandoned macOS job marks the run failed even when the gate passed.
	expect(await lookupMain({ run: { conclusion: 'failure' } })).toMatchObject({
		skip: true,
	})
	for (const overrides of [
		{ parents: [before, 'c'.repeat(40)] },
		{ parents: ['c'.repeat(40)] },
		{ mergedAt: null },
		{ mergeCommitSha: 'c'.repeat(40) },
		{ headRepo: 'someone/fork' },
		{ creator: 'kentcdodds' },
		{ description: treeStampDescription({ ...key, tree: 'x'.repeat(40) }) },
		{ gate: 'failure' },
		{ gate: null },
		{ artifactExpired: true },
		{ run: { path: '.github/workflows/preview.yml' } },
		{ run: { head_sha: 'z'.repeat(40) } },
		{ baseRef: 'another-base' },
	]) {
		expect(await lookupMain(overrides)).toMatchObject({ skip: false })
	}
})

test('merge_group PR lookup reuses a matching PR stamp while the queue is active', async () => {
	expect(await lookupQueuePr()).toEqual({
		skip: true,
		prUrl: `${serverUrl}/${repository}/pull/7`,
		runUrl,
	})
	for (const overrides of [
		{ headRepo: 'someone/fork' },
		{ baseRef: 'another-base' },
		{ artifactExpired: true },
		{ gate: 'failure' },
	]) {
		expect(await lookupQueuePr(overrides)).toMatchObject({ skip: false })
	}
})

test('queue stamp lookup accepts only a passing queue stamp and artifact for its exact tree', async () => {
	const path = `/repos/${repository}`
	const name = `worker-release-${key.tree}`
	const artifact = {
		name,
		expired: false,
		workflow_run: { id: 42, head_sha: head },
	}
	const run = {
		path: '.github/workflows/validate.yml',
		event: 'merge_group',
		head_branch: 'gh-readonly-queue/main/pr-7-sha',
		head_sha: head,
		head_repository: { full_name: repository },
		status: 'in_progress',
	}
	const status = {
		context: queueStampContext,
		state: 'success',
		creator: { login: 'github-actions[bot]' },
		description: treeStampDescription({ ...key, baseTree: '' }),
		target_url: runUrl,
	}
	const gate = { name: '✅ Validate', conclusion: 'success' }
	async function lookupQueue(
		overrides: {
			artifact?: Partial<typeof artifact>
			run?: Partial<typeof run>
			status?: Partial<typeof status>
			gate?: Partial<typeof gate>
		} = {},
	) {
		const responses = {
			[`${path}/actions/artifacts?name=${name}&per_page=100&page=1`]: {
				artifacts: [{ ...artifact, ...overrides.artifact }],
			},
			[`${path}/actions/runs/42`]: { ...run, ...overrides.run },
			[`${path}/commits/${head}/statuses?per_page=100`]: [
				{ ...status, ...overrides.status },
			],
			[`${path}/actions/runs/42/jobs?filter=latest&per_page=100`]: {
				jobs: [{ ...gate, ...overrides.gate }],
			},
		}
		return findQueueStamp({
			repository,
			serverUrl,
			key,
			api: async <T>(route: string) => responses[route] as T,
		})
	}
	// E2E report may still be running.
	expect(await lookupQueue()).toBe(runUrl)
	for (const overrides of [
		{ artifact: { expired: true } },
		{ artifact: { name: 'worker-release-other-tree' } },
		{ run: { event: 'pull_request' } },
		{ run: { head_branch: 'gh-readonly-queue/other/pr-7-sha' } },
		{ status: { context: stampContext } },
		{ status: { description } },
		{ status: { target_url: `${runUrl}0` } },
		{ gate: { conclusion: 'failure' } },
	])
		expect(await lookupQueue(overrides)).toBeNull()
})
