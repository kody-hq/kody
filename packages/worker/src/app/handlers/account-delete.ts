import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import { destroyAuthCookie, isSecureRequest } from '#app/auth-session.ts'
import { isAccountDeletionConfirmation } from '#universal/account-deletion-confirmation.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import { createDb, usersTable } from '#worker/db.ts'
import { AccountDeletionWritersActiveError } from '#worker/account/deletion-state.ts'
import { scheduleUserDeletedEvent } from '#worker/identity/schedule-user-lifecycle-event.ts'
import { isUsablePasswordHash } from '#worker/identity/usable-password.ts'
import {
	UserDeleteBlockedSoleOwnerError,
	softDeleteUserAccount,
} from '#worker/orgs/soft-delete.ts'
import { personalOrgId } from '@kody-internal/shared/owner-person-ids.ts'
import { verifyPassword } from '@kody-internal/shared/password-hash.ts'

function readDeleteRequestFields(body: unknown) {
	if (!body || typeof body !== 'object') {
		return { confirmation: null, password: null }
	}
	const record = body as Record<string, unknown>
	return {
		confirmation:
			typeof record.confirmation === 'string' ? record.confirmation : null,
		password: typeof record.password === 'string' ? record.password : null,
	}
}

export const deleteAccount = Effect.fn('account-delete.deleteAccount')(
	function* ({
		env,
		request,
		user,
		body,
	}: {
		env: Env
		request: Request
		user: AuthenticatedAppUser
		body: unknown
	}) {
		const requestIp = getRequestIp(request) ?? undefined
		const url = new URL(request.url)
		const { confirmation, password } = readDeleteRequestFields(body)
		if (!confirmation || !isAccountDeletionConfirmation(confirmation)) {
			yield* Effect.forkDetach(
				legacy('account-delete.deleteAccount.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'account_delete',
						result: 'failure',
						email: user.email,
						ip: requestIp,
						path: url.pathname,
						reason: 'invalid_confirmation',
					}),
				),
				{ startImmediately: true },
			)
			return {
				status: 400 as const,
				payload: {
					error:
						'Account deletion requires typing GOODBYE KODY to confirm.' as const,
				},
			}
		}

		const db = createDb(env.APP_DB)
		const userRow = yield* legacy('account-delete.deleteAccount.findOne', () =>
			db.findOne(usersTable, {
				where: { id: user.userId },
			}),
		)
		if (!userRow) {
			return {
				status: 404 as const,
				payload: { error: 'User not found.' as const },
			}
		}

		if (isUsablePasswordHash(userRow.password_hash)) {
			if (!password) {
				return {
					status: 400 as const,
					payload: {
						error:
							'Account deletion requires re-entering the current password.' as const,
					},
				}
			}
			const passwordValid = yield* legacy(
				'account-delete.deleteAccount.verifyPassword',
				() => verifyPassword(password, userRow.password_hash),
			)
			if (!passwordValid) {
				yield* Effect.forkDetach(
					legacy('account-delete.deleteAccount.logAuditEvent', () =>
						logAuditEvent({
							db: auditDatabaseFromEnv(env),
							category: 'auth',
							action: 'account_delete',
							result: 'failure',
							email: user.email,
							ip: requestIp,
							path: url.pathname,
							reason: 'invalid_password',
						}),
					),
					{ startImmediately: true },
				)
				return {
					status: 401 as const,
					payload: { error: 'Current password did not match.' as const },
				}
			}
		}

		let result!: Awaited<ReturnType<typeof softDeleteUserAccount>>
		const outcome1 = yield* Effect.gen(function* () {
			result = yield* legacy(
				'account-delete.deleteAccount.softDeleteUserAccount',
				() =>
					softDeleteUserAccount({
						env,
						// Account deletion targets the person, not their personal org.
						userId: personalOrgId(user.mcpUser.userId),
						actorUserId: personalOrgId(user.mcpUser.userId),
						actorUsername: user.username,
					}),
			)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					if (error instanceof UserDeleteBlockedSoleOwnerError) {
						yield* Effect.forkDetach(
							legacy('account-delete.deleteAccount.logAuditEvent', () =>
								logAuditEvent({
									db: auditDatabaseFromEnv(env),
									category: 'auth',
									action: 'account_delete',
									result: 'failure',
									email: user.email,
									ip: requestIp,
									path: url.pathname,
									reason: 'sole_owner_with_members',
								}),
							),
							{ startImmediately: true },
						)
						const orgList = error.blockers
							.map((blocker) => `@${blocker.orgSlug}`)
							.join(', ')
						return {
							value: {
								status: 409 as const,
								payload: {
									error: `Account deletion is blocked while you are the only Owner of ${orgList}. Promote another Owner or remove the other members first.`,
									blockers: error.blockers,
								},
							},
						}
					}
					if (error instanceof AccountDeletionWritersActiveError) {
						return {
							value: {
								status: 409 as const,
								payload: { error: error.message },
							},
						}
					}
					return yield* Effect.fail(error)
				}),
			),
		)
		if (outcome1) return outcome1.value

		scheduleUserDeletedEvent({
			env,
			user: {
				id: personalOrgId(user.mcpUser.userId),
				username: user.username,
				email: user.email,
			},
			// Soft delete keeps the row, so the signup time read above is current.
			createdAt: userRow.created_at,
		})

		yield* Effect.forkDetach(
			legacy('account-delete.deleteAccount.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'auth',
					action: 'account_delete',
					result: 'success',
					email: user.email,
					ip: requestIp,
					path: url.pathname,
					reason: 'soft_deleted',
				}),
			),
			{ startImmediately: true },
		)

		return {
			status: 200 as const,
			payload: {
				ok: true as const,
				softDeleted: true,
				restoreWindowDays: 30,
				...result,
			},
			sessionCookie: yield* legacy(
				'account-delete.deleteAccount.destroyAuthCookie',
				() => destroyAuthCookie(isSecureRequest(request)),
			),
		}
	},
)
