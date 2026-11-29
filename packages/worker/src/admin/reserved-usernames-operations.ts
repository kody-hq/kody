import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	adminOperationFailure,
	adminOperationResult,
} from './operation-result.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import {
	addReservedUsernames,
	InvalidReservedUsernameError,
	PermanentlyReservedUsernameError,
	removeReservedUsernames,
} from '#worker/identity/reserved-username-settings.ts'
import { requireUserWithRole } from '#app/permissions-server.ts'

type ReservedUsernamesInput = {
	env: Env
	request: Request
	usernames: string[]
}
export const addAdminReservedUsernames = Effect.fn(
	'reserved-usernames-operations.addAdminReservedUsernames',
)(function* (input: ReservedUsernamesInput) {
	const actor = yield* legacy('requireUserWithRole', () =>
		requireUserWithRole(input.request, input.env, 'admin'),
	)
	return yield* updateReservedUsernames({ ...input, actor, kind: 'add' })
})
export const removeAdminReservedUsernames = Effect.fn(
	'reserved-usernames-operations.removeAdminReservedUsernames',
)(function* (input: ReservedUsernamesInput) {
	const actor = yield* legacy('requireUserWithRole', () =>
		requireUserWithRole(input.request, input.env, 'admin'),
	)
	return yield* updateReservedUsernames({ ...input, actor, kind: 'remove' })
})

const updateReservedUsernames = Effect.fn(
	'reserved-usernames-operations.updateReservedUsernames',
)(function* (input: {
	env: Env
	request: Request
	actor: Awaited<ReturnType<typeof requireUserWithRole>>
	usernames: string[]
	kind: 'add' | 'remove'
}) {
	const usernames = input.usernames
	const failure = yield* (
		input.kind === 'add'
			? legacy('addReservedUsernames', () =>
					addReservedUsernames({
						env: input.env,
						usernames,
						updatedBy: input.actor.mcpUser.userId,
					}),
				)
			: legacy('removeReservedUsernames', () =>
					removeReservedUsernames({
						env: input.env,
						usernames,
						updatedBy: input.actor.mcpUser.userId,
					}),
				)
	).pipe(
		Effect.as(null),
		Effect.catch((error) => Effect.succeed({ error })),
	)
	if (failure) {
		const { error } = failure
		const message =
			error instanceof Error
				? error.message
				: 'Unable to update reserved usernames.'
		const status =
			error instanceof PermanentlyReservedUsernameError ||
			error instanceof InvalidReservedUsernameError ||
			(error instanceof Error &&
				error.message === 'Provide at least one username.')
				? 400
				: 500
		return yield* adminOperationFailure({ ok: false, error: message }, status)
	}

	const requestIp = getRequestIp(input.request) ?? undefined
	yield* Effect.forkDetach(
		legacy('logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(input.env),
				category: 'admin',
				action:
					input.kind === 'add'
						? 'reserved_username_add'
						: 'reserved_username_remove',
				result: 'success',
				email: input.actor.email,
				ip: requestIp,
				path: '/admin/reserved-usernames',
				reason: `usernames=${usernames.join(',')}`,
			}),
		),
		{ startImmediately: true },
	)

	return adminOperationResult({ ok: true as const })
})
