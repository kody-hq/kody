import { expect, test, vi } from 'vitest'
import {
	parsePackageMergeRequestCommand,
	runPackageMergeRequestPlan,
} from './package-merge-requests.ts'

test('package mr open parses the branch and title flags', () => {
	expect(
		parsePackageMergeRequestCommand({
			action: 'open',
			positionals: ['pkg-1'],
			values: {
				branch: 'agent/change',
				title: 'Add change',
				description: 'Short description',
			},
		}),
	).toEqual({
		action: 'open',
		packageId: 'pkg-1',
		branch: 'agent/change',
		title: 'Add change',
		description: 'Short description',
	})
})

test('package mr merge uses the current request pins and prints owner guidance', async () => {
	const call = vi
		.fn()
		.mockResolvedValueOnce({
			headCommit: 'head-1',
			current_base_commit: 'base-1',
		})
		.mockResolvedValueOnce({
			status: 'owner_must_merge',
			request_url: 'https://kody.dev/@ada/pkg?merge_request=mr-1',
		})
	const output = await runPackageMergeRequestPlan({
		plan: {
			action: 'merge',
			packageId: 'pkg-1',
			requestId: 'mr-1',
		},
		call,
		json: false,
	})
	expect(call).toHaveBeenNthCalledWith(2, 'packageMergeRequestMerge', {
		package_id: 'pkg-1',
		request_id: 'mr-1',
		expected_head_commit: 'head-1',
		expected_base_commit: 'base-1',
	})
	expect(output).toContain('https://kody.dev/@ada/pkg?merge_request=mr-1')
})

test('package mr merge reports when newer commits remain on the request branch', async () => {
	const call = vi
		.fn()
		.mockResolvedValueOnce({
			branch: 'feature/change',
			headCommit: 'head-1',
			current_base_commit: 'base-1',
		})
		.mockResolvedValueOnce({
			status: 'merged',
			merged_commit: 'merge-1',
			branch_kept_newer_commits: true,
		})
	const output = await runPackageMergeRequestPlan({
		plan: {
			action: 'merge',
			packageId: 'pkg-1',
			requestId: 'mr-1',
		},
		call,
		json: false,
	})
	expect(output).toContain('Newer commits remain on feature/change.')
})

test('package mr merge explains when a locked package has never been published', async () => {
	const result = {
		status: 'main_not_published',
		current_base_commit: 'main-tip',
		published_commit: null,
	}
	const call = vi
		.fn()
		.mockResolvedValueOnce({
			headCommit: 'head-1',
			current_base_commit: 'base-1',
		})
		.mockResolvedValueOnce(result)
	const output = await runPackageMergeRequestPlan({
		plan: {
			action: 'merge',
			packageId: 'pkg-1',
			requestId: 'mr-1',
		},
		call,
		json: false,
	})
	expect(output).toContain('Current default-branch tip: main-tip')
	expect(output).toContain('published commit: never published')
})

test('package mr reject returns structured JSON when requested', async () => {
	const result = { id: 'mr-1', status: 'rejected' }
	const output = await runPackageMergeRequestPlan({
		plan: {
			action: 'reject',
			packageId: 'pkg-1',
			requestId: 'mr-1',
			reason: 'not ready',
		},
		call: vi.fn(async () => result),
		json: true,
	})
	expect(JSON.parse(output)).toEqual(result)
})
