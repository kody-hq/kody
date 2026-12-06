import { expect, test } from 'vitest'
import {
	findTestedTreeStamp,
	findQueueStamp,
	queueStampContext,
	stampContext,
	treeStampDescription,
} from './tested-tree.ts'

const repository = 'kody-hq/kody'
const serverUrl = 'https://github.com'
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

function lookup(overrides: {
	headRepo?: string
	creator?: string
	description?: string
	run?: Record<string, unknown>
	gate?: string | null
	artifactExpired?: boolean
	baseRef?: string
}) {
	const responses: Record<string, unknown> = {
		[`/repos/${repository}/pulls/7`]: {
			number: 7,
			html_url: `${serverUrl}/${repository}/pull/7`,
			base: { ref: overrides.baseRef ?? 'main' },
			head: {
				sha: head,
				repo: { full_name: overrides.headRepo ?? repository },
			},
		},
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
	return findTestedTreeStamp({
		repository,
		serverUrl,
		queuePull: 7,
		description,
		tree: key.tree,
		api: async <T>(path: string) => responses[path] as T,
	})
}

test('stamp description keys on trees and CI inputs and fits a commit status', () => {
	expect(description.length).toBeLessThanOrEqual(140)
	expect(treeStampDescription({ ...key, baseTree: 'v'.repeat(40) })).not.toBe(
		description,
	)
	expect(treeStampDescription({ ...key, nodeVersion: 'v26.0.1' })).not.toBe(
		description,
	)
})

test('skips only for a trusted stamp on a successful same-repo Validate run', async () => {
	expect(await lookup({})).toEqual({
		skip: true,
		prUrl: `${serverUrl}/${repository}/pull/7`,
		runUrl,
	})
	// An abandoned macOS job marks the run failed even when the gate passed.
	expect(await lookup({ run: { conclusion: 'failure' } })).toMatchObject({
		skip: true,
	})
	for (const overrides of [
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
		expect(await lookup(overrides)).toMatchObject({ skip: false })
	}
})

test('main accepts only a passing queue stamp and artifact for its exact tree', async () => {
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
	// E2E report and shadow comparison may still be running.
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
