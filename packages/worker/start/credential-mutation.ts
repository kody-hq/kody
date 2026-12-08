import {
	useMutation,
	useQueryClient,
	type QueryClient,
} from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import { pageQueryInputOrg } from './page-query-scope.ts'

/** Every page that reads credential state, including MCP servers and OAuth connections. */
export const credentialResources = [
	'loadCredentialsPage',
	'loadPackageCredentialsPage',
	'loadSecretsPage',
	'loadIntegrationsPage',
	'loadJobsPage',
	'loadJobDetail',
	'loadJobParams',
	'loadWorkflowsPage',
	'loadWorkflowDetail',
	'loadWebhooksPage',
] as const
const credentialResourceSet = new Set<string>(credentialResources)
/** Both direct credential edits and approval decisions refresh the same consumers. */
export async function invalidateCredentialResources(
	client: QueryClient,
	actorKey: string | null,
	orgSlug: string | null,
) {
	if (orgSlug === null) return
	const filters = {
		predicate: ({ queryKey }: { queryKey: ReadonlyArray<unknown> }) =>
			queryKey[0] === 'page' &&
			queryKey[1] === actorKey &&
			credentialResourceSet.has(String(queryKey[2])) &&
			pageQueryInputOrg(queryKey[3]) === orgSlug,
	}
	await client.cancelQueries({
		...filters,
		predicate: (query) =>
			query.state.data !== undefined && filters.predicate(query),
	})
	await client.invalidateQueries(filters)
}

/** Credential writes invalidate only the submitting actor and organization. */
export function useCredentialMutation<TInput, TResult>(
	scope: { orgSlug: string | null; refreshInBackground?: boolean },
	send: (input: TInput) => Promise<TResult>,
) {
	const client = useQueryClient()
	const { actorKey } = useRouteContext({ from: '__root__' })
	const org = scope.orgSlug
	return useMutation({
		mutationKey: ['credentials', actorKey, org],
		mutationFn: send,
		onMutate: () => ({ actorKey, org }),
		onSettled: async (_data, _error, _variables, submitted) => {
			if (!submitted) return
			const refresh = invalidateCredentialResources(
				client,
				submitted.actorKey,
				submitted.org,
			)
			if (!scope.refreshInBackground) await refresh
		},
	})
}
