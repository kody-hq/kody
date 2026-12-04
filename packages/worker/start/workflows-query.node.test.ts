import { QueryClient } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import {
	absolutizeDocumentHead,
	resolveDocumentHead,
} from '#universal/document-head.ts'
import {
	loadWorkflowDetail,
	loadWorkflowsPage,
} from '#start/server/account-collections'
import { loadWorkflowsQuery } from './workflows-query.ts'

vi.mock('#start/server/account-collections', () => ({
	loadWorkflowsPage: vi.fn(),
	loadWorkflowDetail: vi.fn(),
}))

it('uses a listed run for detail and checks an older run only when needed', async () => {
	const list = vi.mocked(loadWorkflowsPage)
	const detail = vi.mocked(loadWorkflowDetail)
	const run = {
		id: 'listed',
		sourceType: 'inline',
		packageId: null,
		kodyId: null,
		sourceId: null,
		workflowName: 'Listed',
		exportName: null,
		idempotencyKey: 'test',
		runAt: '2026-01-01T00:00:00.000Z',
		planDate: null,
		status: 'complete',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		completedAt: '2026-01-01T00:00:00.000Z',
		lastError: null,
	} as const
	const listResult = {
		payload: {
			ok: true as const,
			username: 'team',
			workflows: [run],
			selectedWorkflow: null,
			selectedWorkflowId: null,
		},
		head: absolutizeDocumentHead(
			resolveDocumentHead('orgWorkflows', '/@team/-/workflows'),
			'https://example.com',
		),
	}
	list.mockResolvedValue(listResult)
	detail.mockResolvedValue({ ...run, id: 'older' })
	const client = new QueryClient()
	const input = { orgSlug: 'team', workflowId: null }
	await loadWorkflowsQuery(client, 'actor', input, false)
	await loadWorkflowsQuery(
		client,
		'actor',
		{ ...input, workflowId: 'listed' },
		false,
	)
	expect(detail).not.toHaveBeenCalled()

	await loadWorkflowsQuery(
		client,
		'actor',
		{ ...input, workflowId: 'older' },
		false,
	)
	await loadWorkflowsQuery(
		client,
		'actor',
		{ ...input, workflowId: 'older' },
		false,
	)
	expect(list).toHaveBeenCalledTimes(1)
	expect(list).toHaveBeenCalledWith(
		expect.objectContaining({
			data: expect.objectContaining({ orgSlug: 'team', refreshStatus: false }),
		}),
	)
	expect(detail).toHaveBeenCalledTimes(1)
	expect(detail).toHaveBeenCalledWith(
		expect.objectContaining({
			data: { orgSlug: 'team', workflowId: 'older' },
		}),
	)
	client.clear()

	// A cold deep link uses the selection returned with the list. It should
	// also reuse a null result when the scoped request found no such run.
	for (const selectedWorkflow of [{ ...run, id: 'older' }, null]) {
		const cold = new QueryClient()
		list.mockResolvedValueOnce({
			...listResult,
			payload: {
				...listResult.payload,
				selectedWorkflowId: 'older',
				selectedWorkflow,
			},
		})
		await loadWorkflowsQuery(
			cold,
			'actor',
			{ ...input, workflowId: 'older' },
			false,
		)
		expect(list).toHaveBeenLastCalledWith(
			expect.objectContaining({
				data: {
					orgSlug: 'team',
					returnToWorkflowId: 'older',
					refreshStatus: false,
				},
			}),
		)
		expect(detail).toHaveBeenCalledTimes(1)
		expect(
			cold.getQueryData([
				'page',
				'actor',
				'loadWorkflowDetail',
				{ orgSlug: 'team', workflowId: 'older' },
			]),
		).toEqual(selectedWorkflow)
		cold.clear()
	}
})
