import type { QueryClient } from '@tanstack/react-query'
import { settleCredentialConnectionResources } from '../connection-resource-settlement.ts'

export function mcpServerMutationOptions<TInput, TResult>(
	client: QueryClient,
	scope: { actorKey: string | null; orgSlug: string | null },
	send: (input: TInput) => Promise<TResult>,
) {
	return {
		gcTime: 0,
		retry: false,
		mutationFn: send,
		onMutate: () => ({ ...scope }),
		onSettled: (
			_data: unknown,
			_error: unknown,
			_input: TInput,
			submitted: typeof scope | undefined,
		) =>
			submitted
				? settleCredentialConnectionResources(
						client,
						submitted.actorKey,
						submitted.orgSlug,
						[
							'loadMcpServersPage',
							'loadOnboarding',
							'loadAccountPage',
							'loadUsagePage',
						],
					)
				: undefined,
	}
}
