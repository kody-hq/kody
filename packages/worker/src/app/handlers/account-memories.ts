import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { optionalOrgAuditWriter } from '#worker/orgs/org-audit.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import { memoryLegacyWriteFrozenMessage } from '#mcp/memory/memory-owner.ts'
import { deleteMemory } from '#mcp/memory/service.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'

type AuthenticatedUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

const handleDeleteAction = Effect.fn('account-memories.handleDeleteAction')(
	function* (input: {
		env: Env
		user: AuthenticatedUser
		memoryId: string
		force: boolean
	}) {
		const memoryId = input.memoryId.trim()
		if (!memoryId) {
			return operationResult(
				{ ok: false as const, error: 'Memory id is required.' as const },
				400,
			)
		}
		const force = input.force
		const deleted = yield* legacy(
			'account-memories.handleDeleteAction.deleteMemory',
			() =>
				deleteMemory({
					env: input.env,
					userId: ownerIdFromCaller({
						request: input.user.request,
						user: input.user.mcpUser,
					}),
					memoryId,
					force,
					audit: optionalOrgAuditWriter(input.env, input.user.request),
				}),
		)
		if (!deleted) {
			return operationResult(
				{ ok: false as const, error: 'Memory not found.' as const },
				404,
			)
		}
		return operationResult({ ok: true as const, deletedMemoryId: memoryId })
	},
)

export const deleteAccountMemoryRecord = Effect.fn(
	'account-memories.deleteAccountMemoryRecord',
)(function* ({
	env,
	user,
	memoryId,
	force,
}: {
	env: Env
	user: AuthenticatedUser
	memoryId: string
	force: boolean
}) {
	return yield* Effect.gen(function* () {
		const ownerId = ownerIdFromCaller({
			request: user.request,
			user: user.mcpUser,
		})
		if (
			!(yield* legacy(
				'account-memories.deleteAccountMemoryRecord.isPersonalOrg',
				() => isPersonalOrg(env.APP_DB, ownerId),
			))
		) {
			return operationResult(
				{ ok: false as const, error: memoryLegacyWriteFrozenMessage },
				400,
			)
		}
		return yield* handleDeleteAction({
			env,
			user,
			memoryId,
			force,
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				return operationResult(
					{
						ok: false as const,
						error:
							error instanceof Error
								? error.message
								: 'Unable to update memories.',
					},
					400,
				)
			}),
		),
	)
})
