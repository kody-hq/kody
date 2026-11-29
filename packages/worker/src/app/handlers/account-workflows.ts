import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import { cancelWorkflowRunForUser } from '#worker/package-runtime/package-workflows.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'

type AuthenticatedUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

export const cancelAccountWorkflowRun = Effect.fn(
	'account-workflows.cancelAccountWorkflowRun',
)(function* (input: {
	env: Env
	user: AuthenticatedUser
	id: string
	request: Request
}) {
	const id = input.id.trim()
	if (!id) {
		return yield* Effect.fail(new Error('Workflow run id is required.'))
	}

	const result = yield* legacy(
		'account-workflows.cancelAccountWorkflowRun.cancelWorkflowRunForUser',
		() =>
			cancelWorkflowRunForUser({
				env: input.env,
				userId: ownerIdFromCaller({
					request: input.user.request,
					user: input.user.mcpUser,
				}),
				workflowRunId: id,
			}),
	)

	switch (result.outcome) {
		case 'not_found':
			return yield* Effect.fail(
				new Error(`Workflow run "${id}" was not found for the current user.`),
			)
		case 'already_terminal':
		case 'cancelled': {
			return operationResult({
				ok: true as const,
				workflowRunId: id,
				cancel: {
					cancelled: result.outcome === 'cancelled',
					alreadyTerminal: result.outcome === 'already_terminal',
					status: result.run.status,
				},
			})
		}
		default: {
			const exhaustive: never = result
			return yield* Effect.fail(
				new Error(
					`Unhandled cancelWorkflowRunForUser outcome: ${JSON.stringify(exhaustive)}`,
				),
			)
		}
	}
})
