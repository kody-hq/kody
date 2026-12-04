import {
	loadWorkflowDetail,
	loadWorkflowsPage,
} from '#start/server/account-collections'
import { useQuery, type QueryClient } from '@tanstack/react-query'
import { createPageQuery, loadPageQuery, usePageQuery } from './page-query.ts'

const listQuery = createPageQuery('loadWorkflowsPage', loadWorkflowsPage, {
	staleTime: 10_000,
})
const detailQuery = createPageQuery('loadWorkflowDetail', loadWorkflowDetail, {
	staleTime: 10_000,
})

type WorkflowsInput = { orgSlug: string; workflowId: string | null }

export async function loadWorkflowsQuery(
	client: QueryClient,
	actorKey: string | null,
	input: WorkflowsInput,
	preload: boolean,
) {
	const { orgSlug, workflowId } = input
	const list = listQuery(actorKey, { orgSlug })
	// A cold page can render the saved runs while any stale active status is checked.
	const refreshStatus = client.getQueryData(list.queryKey) !== undefined
	const head = await loadPageQuery(
		client,
		{
			...list,
			queryFn: ({ signal }) =>
				loadWorkflowsPage({
					data: {
						orgSlug,
						returnToWorkflowId: workflowId ?? undefined,
						refreshStatus,
					},
					signal,
				}),
		},
		preload,
	)
	const payload = client.getQueryData(list.queryKey)?.payload
	if (workflowId && !payload?.workflows.some((run) => run.id === workflowId)) {
		const detail = detailQuery(actorKey, { orgSlug, workflowId })
		if (
			payload?.selectedWorkflowId === workflowId &&
			client.getQueryState(detail.queryKey) === undefined
		) {
			// A direct entry can resolve the list and its missing selection under
			// the same authenticated request. Keep the selection in its own cache.
			client.setQueryData(detail.queryKey, payload.selectedWorkflow)
		}
		await client.ensureQueryData({ ...detail, revalidateIfStale: true })
	}
	return head
}

export function useWorkflowsPage(
	actorKey: string | null,
	input: WorkflowsInput,
) {
	const { orgSlug, workflowId } = input
	const {
		data: { payload },
	} = usePageQuery({
		...listQuery(actorKey, { orgSlug }),
		refetchOnMount: (query) =>
			query.state.data?.payload.refreshStatusInBackground ? 'always' : true,
	})
	const listed = payload.workflows.find((run) => run.id === workflowId)
	const { data: fallback } = useQuery({
		...detailQuery(actorKey, { orgSlug, workflowId: workflowId ?? '' }),
		enabled: workflowId !== null && !listed,
		throwOnError: true,
	})
	return {
		...payload,
		selectedWorkflow: workflowId ? (listed ?? fallback ?? null) : null,
		selectedWorkflowId: workflowId,
	}
}
