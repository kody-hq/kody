import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { buildUserAvatarUrl } from '#app/community-public.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import {
	deleteUserAvatar,
	processUserAvatar,
	saveUserAvatar,
} from '#worker/community/avatar.ts'
import { personalOrgId } from '@kody-internal/shared/owner-person-ids.ts'

const readFileBytes = Effect.fn('account-avatar.readFileBytes')(function* (
	file: File,
): Effect.fn.Return<Uint8Array, unknown> {
	return new Uint8Array(
		yield* outbound(
			'account-avatar.readFileBytes.arrayBuffer',
			() => file.arrayBuffer(),
			{ timeout: 5_000 },
		).pipe(Effect.mapError(outboundCause)),
	)
})

export const updateAccountAvatar = Effect.fn(
	'account-avatar.updateAccountAvatar',
)(function* ({
	env,
	user,
	request,
	avatar,
}: {
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	request: Request
	avatar: File | null
}) {
	// Avatars belong to the person, not their personal org.
	const stableUserId = personalOrgId(user.mcpUser.userId)
	let avatarKey: string | null = null
	if (avatar === null)
		yield* legacy('account-avatar.updateAccountAvatar.deleteUserAvatar', () =>
			deleteUserAvatar({ env, numericUserId: user.userId, stableUserId }),
		)
	else {
		if (avatar.size === 0)
			return yield* Effect.fail(new Error('Avatar file is required.'))
		const processed = processUserAvatar({
			contentType: avatar.type || 'application/octet-stream',
			sourceBytes: yield* readFileBytes(avatar),
		})
		avatarKey = yield* legacy(
			'account-avatar.updateAccountAvatar.saveUserAvatar',
			() =>
				saveUserAvatar({
					env,
					numericUserId: user.userId,
					stableUserId,
					bytes: processed.bytes,
					contentType: processed.contentType,
				}),
		)
	}
	yield* Effect.forkDetach(
		legacy('account-avatar.updateAccountAvatar.logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'account',
				action: avatar === null ? 'delete_avatar' : 'upload_avatar',
				result: 'success',
				email: user.email,
				ip: getRequestIp(request) ?? undefined,
				path: '/account',
			}),
		),
		{ startImmediately: true },
	)
	return {
		ok: true as const,
		avatarUrl: buildUserAvatarUrl({ username: user.username, avatarKey }),
	}
})
