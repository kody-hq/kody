import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { invalidatePackageAppOwnerCache } from '#app/package-app-owner.ts'
import { getUniqueConstraintField } from '#worker/database-errors.ts'
import { assessAccountEmail } from '#worker/identity/account-email-policy.ts'
import { normalizeEmail } from '#worker/identity/normalize-email.ts'
import {
	adminPasswordSetupTokenExpiryMs,
	createPasswordResetToken,
} from '#worker/identity/password-reset-tokens.ts'
import { assignUserRole } from '#worker/identity/permissions-db.ts'
import { releaseSoftDeletedAccountsForEmail } from '#worker/identity/deleted-account-identity-release.ts'
import {
	getAvailableGeneratedUsername,
	userExistsByUsername,
} from '#worker/identity/generated-username.ts'
import {
	getEffectiveUsernameValidationError,
	normalizeUsername,
} from '#worker/identity/username.ts'
import {
	allocateSignupIdentity,
	claimAccountEmail,
} from '#worker/identity/email-claims.ts'
import { unusablePasswordHash } from '#worker/identity/usable-password.ts'
import { maybeGrantSignupWelcomeCredits } from '#worker/billing/signup-welcome-credits.ts'
import {
	mintPersonalOrgIdForSignup,
	provisionPersonalOrgForSignup,
	rollbackPersonalOrgAfterFailedSignup,
} from '#worker/orgs/signup-provision.ts'

import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
export type AdminCreateUserErrorCode =
	| 'invalid_email'
	| 'email_typo'
	| 'disposable_email'
	| 'email_domain_nxdomain'
	| 'email_domain_no_mx'
	| 'email_domain_null_mx'
	| 'invalid_username'
	| 'email_exists'
	| 'username_exists'
	| 'default_role_assignment_failed'
	| 'setup_token_failed'
	| 'create_failed'

export class AdminCreateUserError extends Error {
	readonly code: AdminCreateUserErrorCode

	constructor(code: AdminCreateUserErrorCode, message: string) {
		super(message)
		this.name = 'AdminCreateUserError'
		this.code = code
	}
}

export type AdminCreatedUser = {
	userId: number
	stableUserId: string
	email: string
	username: string
	setupLink: string
	setupTokenExpiresAt: number
}

const resolveUsername = Effect.fn('admin-user-creation.resolveUsername')(
	function* (input: {
		db: D1Database
		env?: Pick<Env, 'BUNDLE_ARTIFACTS_KV'>
		email: string
		username?: string | null
	}) {
		const explicitUsername = normalizeUsername(input.username)
		if (!explicitUsername) {
			return yield* getAvailableGeneratedUsername(
				input.db,
				input.email,
				input.env,
			)
		}

		const usernameError = yield* getEffectiveUsernameValidationError(
			explicitUsername,
			input.env,
		)
		if (usernameError) {
			return yield* Effect.fail(
				new AdminCreateUserError('invalid_username', usernameError),
			)
		}
		if (yield* userExistsByUsername(input.db, explicitUsername)) {
			return yield* Effect.fail(
				new AdminCreateUserError(
					'username_exists',
					'Username already registered.',
				),
			)
		}
		return explicitUsername
	},
)

const assertExplicitUsernameUsable = Effect.fn(
	'admin-user-creation.assertExplicitUsernameUsable',
)(function* (input: {
	db: D1Database
	env?: Pick<Env, 'BUNDLE_ARTIFACTS_KV'>
	username?: string | null
}) {
	const explicitUsername = normalizeUsername(input.username)
	if (!explicitUsername) return
	const usernameError = yield* getEffectiveUsernameValidationError(
		explicitUsername,
		input.env,
	)
	if (usernameError) {
		return yield* Effect.fail(
			new AdminCreateUserError('invalid_username', usernameError),
		)
	}
	const liveUser = yield* d1(
		'admin-user-creation.assertExplicitUsernameUsable.first',
		() =>
			input.db
				.prepare(
					`SELECT id FROM users WHERE username = ?${andLiveDeletedAtSql()}`,
				)
				.bind(explicitUsername)
				.first<{ id: number }>(),
	).pipe(Effect.mapError(outboundCause))
	if (liveUser) {
		return yield* Effect.fail(
			new AdminCreateUserError(
				'username_exists',
				'Username already registered.',
			),
		)
	}
})

const deleteUserBestEffort = Effect.fn(
	'admin-user-creation.deleteUserBestEffort',
)(function* (input: {
	db: D1Database
	userId: number
	stableUserId: string
	personalOrgId?: string
}) {
	yield* legacy(
		'admin-user-creation.deleteUserBestEffort.rollbackPersonalOrgAfterFailedSignup',
		() =>
			rollbackPersonalOrgAfterFailedSignup(
				input.db,
				input.stableUserId,
				input.personalOrgId,
			),
	)
	const result1 = yield* Effect.gen(function* () {
		yield* d1('admin-user-creation.deleteUserBestEffort.run', () =>
			input.db
				.prepare(`DELETE FROM users WHERE id = ?${andLiveDeletedAtSql()}`)
				.bind(input.userId)
				.run(),
		).pipe(Effect.mapError(outboundCause))
	}).pipe(
		Effect.catchCause((cause2) =>
			Cause.hasInterrupts(cause2)
				? Effect.failCause(cause2)
				: Effect.sync(() => {
						const error = Cause.squash(cause2)
						console.error('Failed to roll back admin-created user:', error)
						return { value: undefined } as const
					}),
		),
	)
	if (result1) return result1.value
	// Use the known stable id: a post-DELETE SELECT would find nothing.
	invalidatePackageAppOwnerCache({ stableUserId: input.stableUserId })
})

function buildSetupLink(input: { origin: string; token: string }) {
	const setupUrl = new URL('/reset-password', input.origin)
	setupUrl.searchParams.set('token', input.token)
	return setupUrl.toString()
}

function runtimeAllowsExampleDomain(env?: {
	WRANGLER_IS_LOCAL_DEV?: string
	SENTRY_ENVIRONMENT?: string
}) {
	if (!env) return false
	if (env.WRANGLER_IS_LOCAL_DEV === 'true') return true
	return (
		env.SENTRY_ENVIRONMENT === 'test' || env.SENTRY_ENVIRONMENT === 'preview'
	)
}

export const adminCreateUserWithPasswordSetup = Effect.fn(
	'admin-user-creation.adminCreateUserWithPasswordSetup',
)(function* (input: {
	db: D1Database
	env?: Pick<
		Env,
		'BUNDLE_ARTIFACTS_KV' | 'WRANGLER_IS_LOCAL_DEV' | 'SENTRY_ENVIRONMENT'
	>
	email: string
	username?: string | null
	setupLinkOrigin: string | URL
	now?: Date
	/** Test seam for mail-domain DNS. Production callers omit it. */
	fetchImpl?: typeof fetch
	/** Local, preview, and test runtimes may store example.com fixtures. */
	allowExampleDomain?: boolean
}) {
	const emailDecision = yield* assessAccountEmail(input.email, {
		fetchImpl: input.fetchImpl,
		allowExampleDomain:
			input.allowExampleDomain ?? runtimeAllowsExampleDomain(input.env),
	})
	if (!emailDecision.ok) {
		return yield* Effect.fail(
			new AdminCreateUserError(emailDecision.code, emailDecision.error),
		)
	}
	const email = normalizeEmail(emailDecision.email)
	if (!email) {
		return yield* Effect.fail(
			new AdminCreateUserError(
				'invalid_email',
				'Enter a valid email address, like name@gmail.com.',
			),
		)
	}

	const existingUser = yield* d1(
		'admin-user-creation.adminCreateUserWithPasswordSetup.first',
		() =>
			input.db
				.prepare(`SELECT id FROM users WHERE email = ?${andLiveDeletedAtSql()}`)
				.bind(email)
				.first<{ id: number }>(),
	).pipe(Effect.mapError(outboundCause))
	if (existingUser) {
		return yield* Effect.fail(
			new AdminCreateUserError('email_exists', 'Email already registered.'),
		)
	}
	// Superseding is irreversible: reject a bad explicit username first.
	yield* assertExplicitUsernameUsable(input)
	yield* releaseSoftDeletedAccountsForEmail(input.db, email, input.now)

	const username = yield* resolveUsername({
		db: input.db,
		env: input.env,
		email,
		username: input.username,
	})
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const nowIso = now.toISOString()
	const allocated = yield* allocateSignupIdentity(input.db, email)
	if (!allocated.ok) {
		return yield* Effect.fail(
			new AdminCreateUserError('email_exists', 'Email already registered.'),
		)
	}
	const stableUserId = allocated.stableUserId
	const personalOrgId = mintPersonalOrgIdForSignup()
	let userId = null as number | null

	yield* Effect.gen(function* () {
		const result = yield* d1(
			'admin-user-creation.adminCreateUserWithPasswordSetup.run',
			() =>
				input.db
					.prepare(
						`INSERT INTO users (
					username, email, password_hash, email_verified_at,
					stable_user_id, personal_org_id
				) VALUES (?, ?, ?, ?, ?, ?)`,
					)
					.bind(
						username,
						email,
						unusablePasswordHash.adminCreated,
						nowIso,
						stableUserId,
						personalOrgId,
					)
					.run(),
		).pipe(Effect.mapError(outboundCause))
		const lastRowId = result.meta.last_row_id
		if (!Number.isSafeInteger(lastRowId) || lastRowId < 1) {
			return yield* Effect.fail(
				new AdminCreateUserError('create_failed', 'Unable to create account.'),
			)
		}
		userId = lastRowId
		yield* legacy(
			'admin-user-creation.adminCreateUserWithPasswordSetup.provisionPersonalOrgForSignup',
			() =>
				provisionPersonalOrgForSignup(input.db, {
					stableUserId,
					orgId: personalOrgId,
					username,
					createdAt: nowIso,
					plan: 'free',
					signupWelcomeCreditsPending: 1,
				}),
		)
	}).pipe(
		Effect.catchCause((cause4) =>
			Cause.hasInterrupts(cause4)
				? Effect.failCause(cause4)
				: Effect.gen(function* () {
						const error = Cause.squash(cause4)
						if (userId != null) {
							yield* deleteUserBestEffort({
								db: input.db,
								userId,
								stableUserId,
								personalOrgId,
							})
						}
						const uniqueField = getUniqueConstraintField(error)
						if (uniqueField === 'email') {
							return yield* Effect.fail(
								new AdminCreateUserError(
									'email_exists',
									'Email already registered.',
								),
							)
						}
						if (uniqueField === 'username') {
							return yield* Effect.fail(
								new AdminCreateUserError(
									'username_exists',
									'Username already registered.',
								),
							)
						}
						return yield* Effect.fail(error)
					}),
		),
	)

	if (userId === null)
		return yield* Effect.fail(
			new AdminCreateUserError('create_failed', 'Unable to create account.'),
		)
	const createdUserId = userId
	const { assigned } = yield* assignUserRole({
		db: input.db,
		userId: createdUserId,
		roleName: 'user',
	})
	if (!assigned) {
		yield* deleteUserBestEffort({
			db: input.db,
			userId: createdUserId,
			stableUserId,
			personalOrgId,
		})
		return yield* Effect.fail(
			new AdminCreateUserError(
				'default_role_assignment_failed',
				'Unable to create account.',
			),
		)
	}

	yield* Effect.gen(function* () {
		yield* claimAccountEmail(input.db, { userId: createdUserId, email, now })
	}).pipe(
		Effect.catchCause((cause6) =>
			Cause.hasInterrupts(cause6)
				? Effect.failCause(cause6)
				: Effect.gen(function* () {
						const error = Cause.squash(cause6)
						yield* deleteUserBestEffort({
							db: input.db,
							userId: createdUserId,
							stableUserId,
							personalOrgId,
						})
						return yield* Effect.fail(
							new AdminCreateUserError(
								'create_failed',
								error instanceof Error
									? error.message
									: 'Unable to create account.',
							),
						)
					}),
		),
	)

	const setupTokenExpiresAt = now.getTime() + adminPasswordSetupTokenExpiryMs
	let resetToken!: Effect.Success<ReturnType<typeof createPasswordResetToken>>
	yield* Effect.gen(function* () {
		resetToken = yield* createPasswordResetToken({
			db: input.db,
			userId: createdUserId,
			expiresAt: setupTokenExpiresAt,
		})
	}).pipe(
		Effect.catchCause((cause8) =>
			Cause.hasInterrupts(cause8)
				? Effect.failCause(cause8)
				: Effect.gen(function* () {
						const error = Cause.squash(cause8)
						yield* deleteUserBestEffort({
							db: input.db,
							userId: createdUserId,
							stableUserId,
							personalOrgId,
						})
						return yield* Effect.fail(
							new AdminCreateUserError(
								'setup_token_failed',
								error instanceof Error
									? error.message
									: 'Unable to create setup link.',
							),
						)
					}),
		),
	)

	yield* legacy(
		'admin-user-creation.adminCreateUserWithPasswordSetup.maybeGrantSignupWelcomeCredits',
		() =>
			maybeGrantSignupWelcomeCredits({
				db: input.db,
				userId: personalOrgId,
				now,
			}),
	)

	return {
		userId: createdUserId,
		stableUserId,
		email,
		username,
		setupTokenExpiresAt,
		setupLink: buildSetupLink({
			origin: new URL(input.setupLinkOrigin).origin,
			token: resetToken.token,
		}),
	} satisfies AdminCreatedUser
})
