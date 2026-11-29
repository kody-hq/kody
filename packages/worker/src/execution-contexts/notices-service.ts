import * as Effect from 'effect/Effect'
import { loadBoxAccess } from './box-access.ts'
import { excessForUser } from './box-notices.ts'
import { ExecutionContextError } from './errors.ts'
import { dismissNotice, openShellFingerprint } from './notices.ts'
import { type ExecutionContextCaller, loadVisibleContext } from './service.ts'
import { canManageContext } from './store.ts'

/** Only the person a notice is about dismisses it, and never as a profile. */
export const dismissContextNotice = Effect.fn(
	'notices-service.dismissContextNotice',
)(function* (caller: ExecutionContextCaller, ref: string, fingerprint: string) {
	if (caller.request.credential.profileId) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 403,
				code: 'not_granted',
				message:
					'Only the person a notice is about can dismiss it, signed in as themselves (not as an agent profile).',
			}),
		)
	}
	const { row } = yield* loadVisibleContext(caller, ref)
	const result = yield* dismissNotice(caller.env.APP_DB, {
		contextId: row.id,
		// The open shell notice belongs to the machine, so it lives in its own org.
		orgId: fingerprint === openShellFingerprint ? row.org_id : caller.orgId,
		userId: caller.userId,
		fingerprint,
	})
	if (result === 'changed') {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 409,
				code: 'invalid_request',
				message:
					'That notice changed since you saw it. Read the context again and dismiss the current one.',
			}),
		)
	}
	return { dismissed: result === 'dismissed' }
})

/** What sharing with these people would give them beyond their own access. */
export const previewShare = Effect.fn('notices-service.previewShare')(
	function* (
		caller: ExecutionContextCaller,
		ref: string,
		userIds: ReadonlyArray<string>,
	) {
		const { row, access } = yield* loadVisibleContext(caller, ref)
		if (!canManageContext(access)) {
			return yield* Effect.fail(
				new ExecutionContextError({
					status: 403,
					code: 'not_granted',
					message:
						'Only the operator or someone with Manage on this context can preview a share.',
				}),
			)
		}
		const db = caller.env.APP_DB
		const box = yield* loadBoxAccess(db, row, caller.orgId)
		const people = yield* Effect.forEach(
			userIds.slice(0, 200),
			(userId) =>
				Effect.gen(function* () {
					return {
						userId,
						excess: yield* excessForUser(db, box, caller.orgId, userId),
					}
				}),
			{ concurrency: 'unbounded' },
		)
		// People past the cap are unchecked; callers treat them as possible excess.
		return {
			box: box.principal,
			people,
			unchecked: Math.max(0, userIds.length - people.length),
		}
	},
)
