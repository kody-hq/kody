import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import type { ProfileVisibility } from '#universal/loader-data.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import { CommunityActionError } from '#worker/community/errors.ts'
import { updateCommunityProfile } from '#worker/community/profile-service.ts'
import {
	normalizeUsername,
	usernamePermanentError,
} from '#worker/identity/username.ts'

function readOptionalString(
	body: Record<string, unknown>,
	key: string,
): string | undefined {
	if (!(key in body)) return undefined
	const value = body[key]
	if (value === null) return ''
	if (typeof value !== 'string') return undefined
	return value
}

function readProfileVisibility(
	body: Record<string, unknown>,
): ProfileVisibility | undefined | 'invalid' {
	if (!('profileVisibility' in body)) return undefined
	const value = body.profileVisibility
	if (value === 'public' || value === 'private') return value
	return 'invalid'
}

export const saveAccountProfile = Effect.fn(
	'account-profile.saveAccountProfile',
)(function* ({
	env,
	request,
	user,
	body,
}: {
	env: Env
	request: Request
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	body: Record<string, unknown>
}) {
	const record = body
	const hasUsername = 'username' in record
	const displayName = readOptionalString(record, 'displayName')
	const bio = readOptionalString(record, 'bio')
	const profileVisibility = readProfileVisibility(record)
	const hasProfileFields =
		displayName !== undefined ||
		bio !== undefined ||
		profileVisibility !== undefined

	if (!hasUsername && !hasProfileFields) {
		return yield* Effect.fail(new Error('Invalid request body.'))
	}

	if (profileVisibility === 'invalid') {
		return yield* Effect.fail(new Error('Profile visibility is invalid.'))
	}

	const requestIp = getRequestIp(request) ?? undefined

	// An unchanged username is a no-op so accounts with grandfathered (e.g.
	// reserved) usernames can still save display name, bio, and visibility
	// from the combined form. Any other username is a rename, and usernames
	// are permanent.
	if (hasUsername && normalizeUsername(record.username) !== user.username) {
		return yield* Effect.fail(new Error(usernamePermanentError))
	}

	if (hasProfileFields) {
		yield* Effect.gen(function* () {
			yield* legacy(
				'account-profile.saveAccountProfile.updateCommunityProfile',
				() =>
					updateCommunityProfile({
						env,
						numericUserId: user.userId,
						...(displayName !== undefined ? { displayName } : {}),
						...(bio !== undefined ? { bio } : {}),
						...(profileVisibility !== undefined
							? { visibility: profileVisibility }
							: {}),
					}),
			)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					if (error instanceof CommunityActionError) {
						return yield* Effect.fail(error)
					}
					return yield* Effect.fail(error)
				}),
			),
		)

		yield* Effect.forkDetach(
			legacy('account-profile.saveAccountProfile.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'account',
					action: 'update_profile',
					result: 'success',
					email: user.email,
					ip: requestIp,
					path: new URL(request.url).pathname,
				}),
			),
			{ startImmediately: true },
		)
	}

	return { ok: true as const }
})
