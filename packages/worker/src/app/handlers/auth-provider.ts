// effect-edge: framework callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { loadPersonalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { applyPasswordChange } from '#app/apply-password-change.ts'
import { normalizeRedirectTo } from '#app/auth-redirect.ts'
import {
	createAuthCookie,
	destroyAuthCookie,
	isSecureRequest,
} from '#app/auth-session.ts'
import { readLiveAuthSession } from '#app/request-auth-cache.ts'
import { clearedFactorsAuditReason } from '#app/clear-account-factors.ts'
import {
	destroyOauthLoginStateCookie,
	readOauthLoginState,
	setOauthLoginStateSecret,
} from '#app/oauth-login-state.ts'
import {
	createOauthPendingSignupCookie,
	setOauthPendingSignupSecret,
} from '#app/oauth-pending-signup.ts'
import {
	generateOauthRandomValue,
	getOauthClientConfig,
	isOauthProviderId,
	resolveOauthProfile,
	type OauthProfile,
	type OauthProviderId,
} from '#app/oauth-providers.ts'
import { isTwoFactorEnabled } from '#worker/identity/two-factor.ts'
import {
	createVerifySessionCookie,
	setVerifySessionSecret,
} from '#app/verify-session.ts'
import type { OauthLoginErrorCode } from '#universal/oauth-login-errors.ts'
import { isNonProductionRuntime } from '#app/deployment-env.ts'
import {
	assessAccountEmail,
	type AccountEmailRejectionCode,
} from '#worker/identity/account-email-policy.ts'
import { serializeReferralCookie } from '#universal/referral-cookie.ts'
import {
	findRestorableDeletedAccountByEmail,
	findRestorableDeletedAccountById,
	startAccountRecovery,
} from '#worker/identity/account-recovery-operations.ts'
import { routes } from '#universal/routes.ts'
import { resolvePostAuthLandingPath } from '#universal/safe-redirect.ts'
import {
	AccountDeletionInProgressError,
	assertAccountWritableDb,
} from '#worker/account/deletion-state.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import { reconcileSignupWelcomeCreditsIfPending } from '#worker/billing/signup-welcome-credits.ts'
import { getUniqueConstraintField } from '#worker/database-errors.ts'
import { createDb, oauthConnectionsTable, usersTable } from '#worker/db.ts'
import {
	maybeJoinOfficialDiscordGuild,
	maybeSyncDiscordGuildRolesForUser,
} from '#worker/discord/guild-role.ts'
import { touchLastActiveAt } from '#worker/identity/activation-stamps.ts'
import { findActiveEmailClaim } from '#worker/identity/email-claims.ts'
import {
	findSoftDeletedAccountById,
	releaseSoftDeletedAccounts,
	releaseSoftDeletedAccountsForEmail,
} from '#worker/identity/deleted-account-identity-release.ts'
import { getAvailableUsernameFromBase } from '#worker/identity/generated-username.ts'
import { normalizeEmail } from '#worker/identity/normalize-email.ts'
import { getCallbackRedirectUri } from '#worker/identity/oauth-provider-redirect.ts'
import { recordOnboardingFunnelEvent } from '#worker/identity/onboarding-funnel.ts'
import { onEmailVerified } from '#worker/identity/email-verified.ts'
import { unusablePasswordHash } from '#worker/identity/usable-password.ts'
import { usernameFromEmail } from '#worker/identity/username.ts'
import type { OAuthGrantHelpers } from '#worker/oauth-grants.ts'
import {
	personIdFromStored,
	personalOrgId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { readGuestAccountByClaimCode } from '#worker/guest/guest-accounts.ts'
import {
	convertGuestInPlace,
	findClaimTargetByDbId,
	findClaimTargetByEmail,
	GuestClaimError,
	guestClaimDonePath,
	guestComesWithCounts,
} from '#worker/guest/guest-claim.ts'

function oauthCodeForAccountEmail(
	code: AccountEmailRejectionCode,
): OauthLoginErrorCode {
	switch (code) {
		case 'invalid_email':
			return 'email-invalid'
		case 'email_typo':
			return 'email-typo'
		case 'disposable_email':
			return 'email-disposable'
		case 'email_domain_nxdomain':
		case 'email_domain_no_mx':
		case 'email_domain_null_mx':
			return 'email-undeliverable'
		default: {
			const exhaustive: never = code
			throw new Error(`Unhandled account email code: ${String(exhaustive)}`)
		}
	}
}

function redirect(location: string, cookies: Array<string>) {
	const headers = new Headers({ Location: location })
	for (const cookie of cookies) {
		headers.append('Set-Cookie', cookie)
	}
	return new Response(null, { status: 302, headers })
}

function redirectToLoginWithError(
	code: OauthLoginErrorCode,
	cookies: Array<string> = [],
	redirectTo: string | null = null,
) {
	// Keep the deep-link target alive across failures so retrying from the
	// login page still lands the user where they were headed.
	const redirectToSuffix = redirectTo
		? `&redirectTo=${encodeURIComponent(redirectTo)}`
		: ''
	return redirect(`/login?oauthError=${code}${redirectToSuffix}`, cookies)
}

function oauthResultLocation(
	path: string,
	key: 'oauthLinked' | 'oauthError',
	value: string,
) {
	const url = new URL(path, 'https://kody.local')
	url.searchParams.set(key, value)
	return `${url.pathname}${url.search}${url.hash}`
}

function signedInOauthReturnLocation(
	redirectTo: string | null,
	key: 'oauthLinked' | 'oauthError',
	value: string,
) {
	return oauthResultLocation(
		redirectTo ?? routes.accountSecurity.href(),
		key,
		value,
	)
}

/**
 * The login and connections UIs start flows via fetch (Accept: json) and
 * navigate to the returned authorize URL themselves: the CSP locks
 * `form-action`/`connect-src` to 'self', so neither a form POST redirect nor
 * a fetch-followed redirect may leave the origin — but a top-level JS
 * navigation may.
 */
export function createAuthProviderCallbackHandler(env: Env) {
	const db = createDb(env.APP_DB)

	const createConnection = Effect.fn('auth-provider.createConnection')(
		function* (input: {
			provider: OauthProviderId
			profile: OauthProfile
			userId: number
			requireVerifiedEmail?: boolean
		}) {
			const insertSql = input.requireVerifiedEmail
				? `INSERT INTO oauth_connections (
				provider_name, provider_id, user_id, provider_display_name
			)
			 SELECT ?, ?, id, ?
			 FROM users
			 WHERE id = ? AND email_verified_at IS NOT NULL AND deleting_at IS NULL`
				: `INSERT INTO oauth_connections (
				provider_name, provider_id, user_id, provider_display_name
			)
			 SELECT ?, ?, id, ?
			 FROM users
			 WHERE id = ? AND deleting_at IS NULL`
			const inserted = yield* d1('auth-provider.createConnection.run', () =>
				env.APP_DB.prepare(insertSql)
					.bind(
						input.provider,
						input.profile.providerUserId,
						input.profile.username ?? input.profile.displayName ?? null,
						input.userId,
					)
					.run(),
			).pipe(Effect.mapError(outboundCause))
			if ((inserted.meta.changes ?? 0) !== 1) {
				return yield* Effect.fail(new AccountDeletionInProgressError())
			}
		},
	)

	const completeDiscordGuildLogin = Effect.fn(
		'auth-provider.completeDiscordGuildLogin',
	)(function* (input: {
		provider: OauthProviderId
		userId: number
		discordUserId: string
		accessToken: string | null
	}) {
		if (input.provider !== 'discord') return
		yield* legacy(
			'auth-provider.completeDiscordGuildLogin.maybeJoinOfficialDiscordGuild',
			() =>
				maybeJoinOfficialDiscordGuild({
					env,
					discordUserId: input.discordUserId,
					accessToken: input.accessToken,
				}),
		)
		yield* legacy(
			'auth-provider.completeDiscordGuildLogin.maybeSyncDiscordGuildRolesForUser',
			() =>
				maybeSyncDiscordGuildRolesForUser({
					env,
					userId: input.userId,
					discordUserId: input.discordUserId,
				}),
		)
	})

	return ({
		request,
		params,
	}: {
		request: Request
		params: { provider: string }
	}) =>
		runEdge(
			Effect.gen(function* () {
				const url = new URL(request.url)

				setOauthLoginStateSecret(env.COOKIE_SECRET)
				const secure = isSecureRequest(request)
				const clearStateCookie = yield* legacy(
					'auth-provider.createAuthProviderCallbackHandler.destroyOauthLoginStateCookie',
					() => destroyOauthLoginStateCookie(secure),
				)
				const requestIp = getRequestIp(request) ?? undefined
				const loginState = yield* legacy(
					'auth-provider.createAuthProviderCallbackHandler.readOauthLoginState',
					() => readOauthLoginState(request),
				)
				const redirectTo = normalizeRedirectTo(loginState?.redirectTo ?? null)
				// Signed in means a live session: an expired or password-revoked cookie
				// must not link a provider to the account it names.
				const session = (yield* legacy(
					'auth-provider.createAuthProviderCallbackHandler.readLiveAuthSession',
					() => readLiveAuthSession(request, env),
				)).parsed?.session

				const fail = Effect.fnUntraced(function* (
					code: OauthLoginErrorCode,
					reason: string,
				) {
					yield* Effect.forkDetach(
						legacy(
							'auth-provider.createAuthProviderCallbackHandler.logAuditEvent',
							() =>
								logAuditEvent({
									db: auditDatabaseFromEnv(env),
									category: 'auth',
									action: 'oauth_login',
									result: 'failure',
									ip: requestIp,
									path: url.pathname,
									reason,
								}),
						),
						{ startImmediately: true },
					)
					// A signed-in user is connecting a provider from their account
					// page; bouncing them to /login would immediately redirect back
					// and drop the message.
					if (session) {
						return redirect(
							signedInOauthReturnLocation(redirectTo, 'oauthError', code),
							[clearStateCookie],
						)
					}
					return redirectToLoginWithError(code, [clearStateCookie], redirectTo)
				})

				const providerParam = params.provider
				if (!isOauthProviderId(providerParam)) {
					return yield* fail('unknown-provider', 'unknown_provider')
				}
				const provider = providerParam
				if (!getOauthClientConfig(env, provider)) {
					return yield* fail('not-configured', 'provider_not_configured')
				}

				if (url.searchParams.get('error')) {
					return yield* fail('denied', 'provider_denied')
				}

				const stateFromQuery = url.searchParams.get('state')
				const code = url.searchParams.get('code')
				if (
					!loginState ||
					loginState.provider !== provider ||
					!stateFromQuery ||
					stateFromQuery !== loginState.state ||
					!code
				) {
					return yield* fail('state-mismatch', 'state_mismatch')
				}

				let profile!: OauthProfile
				let accessToken: string | null = null
				const outcome1 = yield* Effect.gen(function* () {
					;({ profile, accessToken } = yield* legacy(
						'auth-provider.createAuthProviderCallbackHandler.resolveOauthProfile',
						() =>
							resolveOauthProfile({
								env,
								provider,
								code,
								codeVerifier: loginState.codeVerifier,
								redirectUri: getCallbackRedirectUri(env, url, provider),
							}),
					))
				}).pipe(
					Effect.catchCause((cause) =>
						Effect.gen(function* () {
							if (Cause.hasInterrupts(cause))
								return yield* Effect.failCause(cause)
							const error = Cause.squash(cause)
							console.error('OAuth login provider exchange failed:', error)
							return {
								value: yield* fail(
									'provider-error',
									'provider_exchange_failed',
								),
							}
						}),
					),
				)
				if (outcome1) return outcome1.value

				const issueLogin = Effect.fn('auth-provider.issueLogin')(function* (
					user: {
						id: number
						stable_user_id: string | null
						email: string
					},
					defaultRedirectTo = '/account',
					options: {
						/**
						 * Absolute post-login destination. When set, wins over both the
						 * OAuth-state redirectTo and defaultRedirectTo (used so new
						 * signups can append accountCreated=1 for Fathom).
						 */
						destination?: string
						/**
						 * Cookie `issuedAt`. Reclaim stamps `password_changed_at` first,
						 * so the new session must postdate that timestamp.
						 */
						issuedAt?: number
						/** Drop the last-wins share cookie after a new account is created. */
						clearReferralCookie?: boolean
					} = {},
				) {
					// Authentication sessions are person-owned.
					const stableUserId = personalOrgId(
						personIdFromStored(user.stable_user_id),
					)
					const rawPostLoginPath =
						options.destination ?? redirectTo ?? defaultRedirectTo
					// Authorize resumes drop prompt=login after this completed auth
					// so consent can use the session cookie just issued.
					const postLoginPath =
						resolvePostAuthLandingPath(rawPostLoginPath) ?? rawPostLoginPath
					// Two-factor accounts get the same pending-verification gate as
					// password and passkey logins; the session cookie is only
					// issued once the TOTP code passes.
					if (
						yield* legacy('auth-provider.issueLogin.isTwoFactorEnabled', () =>
							isTwoFactorEnabled(env.APP_DB, user.id),
						)
					) {
						setVerifySessionSecret(env.COOKIE_SECRET)
						const verifyCookie = yield* legacy(
							'auth-provider.issueLogin.createVerifySessionCookie',
							() =>
								createVerifySessionCookie(
									{ stableUserId, email: user.email, rememberMe: false },
									secure,
								),
						)
						yield* Effect.forkDetach(
							legacy('auth-provider.issueLogin.logAuditEvent', () =>
								logAuditEvent({
									db: auditDatabaseFromEnv(env),
									category: 'auth',
									action: 'oauth_login_2fa_challenge',
									result: 'success',
									email: user.email,
									ip: requestIp,
									path: url.pathname,
									reason: `provider=${provider}`,
								}),
							),
							{ startImmediately: true },
						)
						const verifyPath = redirectTo
							? `/verify?redirectTo=${encodeURIComponent(redirectTo)}`
							: '/verify'
						const cookies = [
							verifyCookie,
							yield* legacy('auth-provider.issueLogin.destroyAuthCookie', () =>
								destroyAuthCookie(secure),
							),
							clearStateCookie,
						]
						if (options.clearReferralCookie) {
							cookies.push(serializeReferralCookie({ code: null, secure }))
						}
						return redirect(verifyPath, cookies)
					}

					const sessionCookie = yield* Effect.gen(function* () {
						const argument1 = yield* Clock.currentTimeMillis
						return yield* legacy(
							'auth-provider.issueLogin.createAuthCookie',
							() =>
								createAuthCookie(
									{ stableUserId, email: user.email, rememberMe: false },
									secure,
									options.issuedAt ?? argument1,
								),
						)
					})
					yield* legacy('auth-provider.issueLogin.touchLastActiveAt', () =>
						touchLastActiveAt(env.APP_DB, { stableUserId }),
					)
					yield* Effect.gen(function* () {
						const argument1 = yield* legacy(
							'auth-provider.issueLogin.loadPersonalOrgIdForPerson',
							() =>
								loadPersonalOrgIdForPerson(
									env.APP_DB,
									personIdFromStored(user.stable_user_id),
								),
						)
						return yield* legacy(
							'auth-provider.issueLogin.reconcileSignupWelcomeCreditsIfPending',
							() =>
								reconcileSignupWelcomeCreditsIfPending({
									db: env.APP_DB,
									userId: argument1,
								}),
						)
					})
					yield* Effect.forkDetach(
						legacy('auth-provider.issueLogin.logAuditEvent', () =>
							logAuditEvent({
								db: auditDatabaseFromEnv(env),
								category: 'auth',
								action: 'oauth_login',
								result: 'success',
								email: user.email,
								ip: requestIp,
								path: url.pathname,
								reason: `provider=${provider}`,
							}),
						),
						{ startImmediately: true },
					)
					const cookies = [sessionCookie, clearStateCookie]
					if (options.clearReferralCookie) {
						cookies.push(serializeReferralCookie({ code: null, secure }))
					}
					return redirect(postLoginPath, cookies)
				})

				const completeGuestClaim = Effect.fn(
					'auth-provider.completeGuestClaim',
				)(function* (
					claim: { code: string; username: string | null },
					existingConnection: { user_id: number } | null,
				) {
					const claimPath = `/claim/${encodeURIComponent(claim.code)}`
					const back = (error: string) =>
						redirect(`${claimPath}?error=${encodeURIComponent(error)}`, [
							clearStateCookie,
						])
					const guest = yield* legacy(
						'auth-provider.completeGuestClaim.readGuestAccountByClaimCode',
						() => readGuestAccountByClaimCode(env, claim.code),
					)
					if (!guest || guest.claimedAt) {
						return redirect(claimPath, [clearStateCookie])
					}
					const email =
						profile.email && profile.emailVerified
							? normalizeEmail(profile.email)
							: null
					return yield* Effect.gen(function* () {
						const comesWith = yield* legacy(
							'auth-provider.completeGuestClaim.guestComesWithCounts',
							() => guestComesWithCounts(env, guest),
						)
						let target = existingConnection
							? yield* legacy(
									'auth-provider.completeGuestClaim.findClaimTargetByDbId',
									() =>
										findClaimTargetByDbId(
											env.APP_DB,
											existingConnection.user_id,
										),
								)
							: null
						if (!target && !existingConnection && email) {
							target = yield* legacy(
								'auth-provider.completeGuestClaim.findClaimTargetByEmail',
								() => findClaimTargetByEmail(env.APP_DB, email),
							)
						}
						if (existingConnection && !target)
							return back('account_unavailable')
						if (target) {
							if (!existingConnection) {
								yield* createConnection({
									provider,
									profile,
									userId: target.dbUserId,
									requireVerifiedEmail: true,
								}).pipe(
									Effect.catch((error: unknown) =>
										Effect.sync(() => {
											console.warn('guest-claim-link-provider-failed', error)
										}),
									),
								)
							}
							return yield* issueLogin(
								{
									id: target.dbUserId,
									stable_user_id: target.personId,
									email: target.email,
								},
								claimPath,
								{ destination: claimPath },
							)
						}
						if (!email) return back('no_verified_email')
						const username =
							claim.username ??
							(yield* legacy(
								'auth-provider.completeGuestClaim.getAvailableUsernameFromBase',
								() =>
									getAvailableUsernameFromBase(
										env.APP_DB,
										profile.username ?? usernameFromEmail(email),
										env,
									),
							))
						yield* legacy(
							'auth-provider.completeGuestClaim.convertGuestInPlace',
							() =>
								convertGuestInPlace({
									env,
									guest,
									email,
									username,
									displayName: profile.displayName,
									method: 'social',
									provider,
								}),
						)
						const user = yield* legacy(
							'auth-provider.completeGuestClaim.findOne',
							() =>
								db.findOne(usersTable, {
									where: { stable_user_id: guest.personId },
								}),
						)
						if (!user) return back('account_unavailable')
						yield* createConnection({
							provider,
							profile,
							userId: user.id,
							requireVerifiedEmail: true,
						})
						return yield* issueLogin(user, claimPath, {
							destination: guestClaimDonePath(claim.code, 'new', comesWith),
						})
					}).pipe(
						Effect.catchCause((cause) =>
							Effect.gen(function* () {
								if (Cause.hasInterrupts(cause))
									return yield* Effect.failCause(cause)
								const error = Cause.squash(cause)
								if (error instanceof GuestClaimError) return back(error.code)
								return yield* Effect.fail(error)
							}),
						),
					)
				})

				let connection = yield* legacy(
					'auth-provider.createAuthProviderCallbackHandler.findOne',
					() =>
						db.findOne(oauthConnectionsTable, {
							where: {
								provider_name: provider,
								provider_id: profile.providerUserId,
							},
						}),
				)
				// Signed out, the same provider identity proves the person behind a
				// deleted account; release it so this sign-in starts a fresh account.
				// Signed-in linking never supersedes (it stays a connection conflict).
				const supersededAccount =
					connection && !session
						? yield* legacy(
								'auth-provider.createAuthProviderCallbackHandler.findSoftDeletedAccountById',
								() =>
									findSoftDeletedAccountById(env.APP_DB, connection!.user_id),
							)
						: null
				const releasedUsernames: Array<string> = []
				// Inside the restore window the person chooses on the restore page:
				// restore the account, or release it and start a new one.
				if (!session && !loginState.guestClaim) {
					const restorable = supersededAccount
						? yield* legacy(
								'auth-provider.createAuthProviderCallbackHandler.findRestorableDeletedAccountById',
								() =>
									findRestorableDeletedAccountById(
										env.APP_DB,
										supersededAccount.id,
									),
							)
						: // An identity linked to a live account signs in to that account.
							// An unverified deleted signup may be someone else's; it takes
							// the supersede path below instead of coming back to life.
							!connection && profile.email && profile.emailVerified
							? yield* legacy(
									'auth-provider.createAuthProviderCallbackHandler.findRestorableDeletedAccountByEmail',
									() =>
										findRestorableDeletedAccountByEmail(
											env.APP_DB,
											normalizeEmail(profile.email!),
										),
								)
							: null
					if (restorable && (supersededAccount || restorable.emailVerified)) {
						return redirect(routes.restoreAccount.href(), [
							...(yield* legacy(
								'auth-provider.createAuthProviderCallbackHandler.startAccountRecovery',
								() =>
									startAccountRecovery({
										env,
										request,
										account: restorable,
										proof: 'provider',
									}),
							)),
							clearStateCookie,
						])
					}
				}
				if (supersededAccount) connection = null

				// 0. Claiming a guest account from /claim/<code>.
				if (loginState.guestClaim) {
					return yield* completeGuestClaim(loginState.guestClaim, connection)
				}

				// 1. A signed-in user links the provider identity to their account
				// (an existing connection for another user is a conflict, never an
				// account switch).
				if (session) {
					const currentUser = yield* legacy(
						'auth-provider.createAuthProviderCallbackHandler.findOne',
						() =>
							db.findOne(usersTable, {
								where: { stable_user_id: session.stableUserId },
							}),
					)
					if (!currentUser || currentUser.deleted_at) {
						return yield* fail('account-error', 'session_user_missing')
					}
					// Check the live users row, not the session cookie. A password
					// squat must not attach a provider and skip the unverified
					// account purge; this sits before any oauth_connections write.
					if (currentUser.email_verified_at == null) {
						return yield* fail('email-unverified', 'email_unverified')
					}
					if (connection) {
						if (connection.user_id === currentUser.id) {
							yield* completeDiscordGuildLogin({
								provider,
								userId: currentUser.id,
								discordUserId: profile.providerUserId,
								accessToken,
							})
							return redirect(
								signedInOauthReturnLocation(
									redirectTo,
									'oauthLinked',
									provider,
								),
								[clearStateCookie],
							)
						}
						return yield* fail('connection-conflict', 'connection_conflict')
					}
					const outcome3 = yield* Effect.gen(function* () {
						yield* createConnection({
							provider,
							profile,
							userId: currentUser.id,
							requireVerifiedEmail: true,
						})
					}).pipe(
						Effect.catchCause((cause) =>
							Effect.gen(function* () {
								if (Cause.hasInterrupts(cause))
									return yield* Effect.failCause(cause)
								const error = Cause.squash(cause)
								if (error instanceof AccountDeletionInProgressError) {
									return {
										value: yield* fail('email-unavailable', 'account_deleting'),
									}
								}
								if (getUniqueConstraintField(error)) {
									return {
										value: yield* fail(
											'connection-conflict',
											'connection_conflict',
										),
									}
								}
								return yield* Effect.fail(error)
							}),
						),
					)
					if (outcome3) return outcome3.value
					yield* completeDiscordGuildLogin({
						provider,
						userId: currentUser.id,
						discordUserId: profile.providerUserId,
						accessToken,
					})
					yield* Effect.forkDetach(
						legacy(
							'auth-provider.createAuthProviderCallbackHandler.logAuditEvent',
							() =>
								logAuditEvent({
									db: auditDatabaseFromEnv(env),
									category: 'auth',
									action: 'oauth_connection_linked',
									result: 'success',
									email: currentUser.email,
									ip: requestIp,
									path: url.pathname,
									reason: `provider=${provider}`,
								}),
						),
						{ startImmediately: true },
					)
					return redirect(
						signedInOauthReturnLocation(redirectTo, 'oauthLinked', provider),
						[clearStateCookie],
					)
				}

				// 2. A known connection signs its user in directly.
				if (connection) {
					const user = yield* legacy(
						'auth-provider.createAuthProviderCallbackHandler.findOne',
						() =>
							db.findOne(usersTable, {
								where: { id: connection.user_id },
							}),
					)
					if (!user || user.deleted_at) {
						return yield* fail('account-error', 'connection_user_missing')
					}
					yield* completeDiscordGuildLogin({
						provider,
						userId: user.id,
						discordUserId: profile.providerUserId,
						accessToken,
					})
					return yield* issueLogin(user)
				}

				// Without a provider-verified email we can neither match an
				// existing account nor create one safely.
				if (!profile.email || !profile.emailVerified) {
					return yield* fail('no-verified-email', 'no_verified_email')
				}
				const email = normalizeEmail(profile.email)
				if (supersededAccount) {
					const released = yield* legacy(
						'auth-provider.createAuthProviderCallbackHandler.releaseSoftDeletedAccounts',
						() => releaseSoftDeletedAccounts(env.APP_DB, [supersededAccount]),
					)
					releasedUsernames.push(...released.releasedUsernames)
				}
				const releasedForEmail = yield* legacy(
					'auth-provider.createAuthProviderCallbackHandler.releaseSoftDeletedAccountsForEmail',
					() => releaseSoftDeletedAccountsForEmail(env.APP_DB, email),
				)
				releasedUsernames.push(...releasedForEmail.releasedUsernames)

				// 3. A provider-verified email matching an existing account links
				// the identity and signs that account in. An unverified row is
				// treated as a possible squat: invalidate the password, drop
				// attacker-added factors, then link.
				const existingUser = yield* legacy(
					'auth-provider.createAuthProviderCallbackHandler.findOne',
					() => db.findOne(usersTable, { where: { email } }),
				)
				if (existingUser && !existingUser.deleted_at) {
					const outcome4 = yield* Effect.gen(function* () {
						yield* legacy(
							'auth-provider.createAuthProviderCallbackHandler.assertAccountWritableDb',
							() =>
								assertAccountWritableDb(
									env.APP_DB,
									personalOrgId(
										personIdFromStored(existingUser.stable_user_id),
									),
								),
						)
					}).pipe(
						Effect.catchCause((cause) =>
							Effect.gen(function* () {
								if (Cause.hasInterrupts(cause))
									return yield* Effect.failCause(cause)
								const error = Cause.squash(cause)
								if (error instanceof AccountDeletionInProgressError) {
									return {
										value: yield* fail('email-unavailable', 'account_deleting'),
									}
								}
								return yield* Effect.fail(error)
							}),
						),
					)
					if (outcome4) return outcome4.value
					let sessionIssuedAt: number | undefined
					if (!existingUser.email_verified_at) {
						const helpers = (
							env as Env & { OAUTH_PROVIDER?: OAuthGrantHelpers }
						).OAUTH_PROVIDER
						const outcome5 = yield* Effect.gen(function* () {
							const reclaim = yield* legacy(
								'auth-provider.createAuthProviderCallbackHandler.applyPasswordChange',
								() =>
									applyPasswordChange({
										db,
										d1: env.APP_DB,
										helpers,
										userId: existingUser.id,
										stableUserId: personalOrgId(
											personIdFromStored(existingUser.stable_user_id),
										),
										unusablePasswordHash:
											unusablePasswordHash.reclaimedUnverified,
										clearSecondFactorsAndConnections: true,
										requireWritableAccount: true,
									}),
							)
							if (!reclaim.ok) {
								return {
									value: yield* fail(
										'account-error',
										reclaim.reason === 'oauth_grant_revoke_failed'
											? reclaim.detail
											: reclaim.reason,
									),
								}
							}
							sessionIssuedAt = reclaim.changedAtMs + 1
							yield* Effect.forkDetach(
								legacy(
									'auth-provider.createAuthProviderCallbackHandler.logAuditEvent',
									() =>
										logAuditEvent({
											db: auditDatabaseFromEnv(env),
											category: 'auth',
											action: 'social_link_reclaimed_unverified_account',
											result: 'success',
											email: existingUser.email,
											ip: requestIp,
											path: url.pathname,
											reason: `provider=${provider};${clearedFactorsAuditReason(reclaim.cleared ?? { twoFactorRows: 0, passkeys: 0, oauthConnections: 0 })}`,
										}),
								),
								{ startImmediately: true },
							)
						}).pipe(
							Effect.catchCause((cause) =>
								Effect.gen(function* () {
									if (Cause.hasInterrupts(cause))
										return yield* Effect.failCause(cause)
									const error = Cause.squash(cause)
									if (error instanceof AccountDeletionInProgressError) {
										return {
											value: yield* fail(
												'email-unavailable',
												'account_deleting',
											),
										}
									}
									return yield* Effect.fail(error)
								}),
							),
						)
						if (outcome5) return outcome5.value
					}
					const outcome6 = yield* Effect.gen(function* () {
						yield* createConnection({
							provider,
							profile,
							userId: existingUser.id,
						})
					}).pipe(
						Effect.catchCause((cause) =>
							Effect.gen(function* () {
								if (Cause.hasInterrupts(cause))
									return yield* Effect.failCause(cause)
								const error = Cause.squash(cause)
								if (error instanceof AccountDeletionInProgressError) {
									return {
										value: yield* fail('email-unavailable', 'account_deleting'),
									}
								}
								if (getUniqueConstraintField(error)) {
									return {
										value: yield* fail(
											'connection-conflict',
											'connection_conflict',
										),
									}
								}
								return yield* Effect.fail(error)
							}),
						),
					)
					if (outcome6) return outcome6.value
					// The provider asserted ownership of this exact email, which is
					// the same proof the verification email flow provides.
					if (!existingUser.email_verified_at) {
						const stamped = yield* Effect.gen(function* () {
							const argument1 = new Date(yield* Clock.currentTimeMillis)
							return yield* d1(
								'auth-provider.createAuthProviderCallbackHandler.run',
								() =>
									env.APP_DB.prepare(
										`UPDATE users
						 SET email_verified_at = ?, updated_at = CURRENT_TIMESTAMP
						 WHERE id = ? AND deleting_at IS NULL${andLiveDeletedAtSql()}`,
									)
										.bind(argument1.toISOString(), existingUser.id)
										.run(),
							).pipe(Effect.mapError(outboundCause))
						})
						if ((stamped.meta.changes ?? 0) === 1) {
							recordOnboardingFunnelEvent(env, {
								stage: 'email_verified',
								userId: personalOrgId(
									personIdFromStored(existingUser.stable_user_id),
								),
							})
							yield* legacy(
								'auth-provider.createAuthProviderCallbackHandler.onEmailVerified',
								() =>
									onEmailVerified({
										env,
										stableUserId: existingUser.stable_user_id,
									}),
							)
						}
						if ((stamped.meta.changes ?? 0) !== 1) {
							yield* d1(
								'auth-provider.createAuthProviderCallbackHandler.run',
								() =>
									env.APP_DB.prepare(
										`DELETE FROM oauth_connections
							 WHERE user_id = ? AND provider_name = ? AND provider_id = ?`,
									)
										.bind(existingUser.id, provider, profile.providerUserId)
										.run(),
							).pipe(Effect.mapError(outboundCause))
							return yield* fail('email-unavailable', 'account_deleting')
						}
					}
					yield* completeDiscordGuildLogin({
						provider,
						userId: existingUser.id,
						discordUserId: profile.providerUserId,
						accessToken,
					})
					return yield* issueLogin(existingUser, '/account', {
						issuedAt: sessionIssuedAt,
					})
				}

				// 4. New account. Reject addresses we would not store, then park the
				// verified provider identity so the person chooses a permanent
				// username before any user row is written.
				const emailDecision = yield* legacy(
					'auth-provider.createAuthProviderCallbackHandler.assessAccountEmail',
					() =>
						assessAccountEmail(email, {
							allowExampleDomain: isNonProductionRuntime(env),
						}),
				)
				if (!emailDecision.ok) {
					return yield* fail(
						oauthCodeForAccountEmail(emailDecision.code),
						emailDecision.code,
					)
				}
				// Former-email claims block new accounts; fail before parking pending
				// so the person never reaches the username chooser for a dead end.
				if (
					yield* legacy(
						'auth-provider.createAuthProviderCallbackHandler.findActiveEmailClaim',
						() => findActiveEmailClaim(env.APP_DB, email),
					)
				) {
					return yield* fail('email-claimed', 'former_email_claimed')
				}

				const suggestedUsername = yield* legacy(
					'auth-provider.createAuthProviderCallbackHandler.getAvailableUsernameFromBase',
					() =>
						getAvailableUsernameFromBase(
							env.APP_DB,
							releasedUsernames[0] ??
								profile.username ??
								usernameFromEmail(email),
							env,
						),
				)
				setOauthPendingSignupSecret(env.COOKIE_SECRET)
				const pendingCookie = yield* Effect.gen(function* () {
					const argument1 = yield* Clock.currentTimeMillis
					return yield* legacy(
						'auth-provider.createAuthProviderCallbackHandler.createOauthPendingSignupCookie',
						() =>
							createOauthPendingSignupCookie(
								{
									provider,
									providerUserId: profile.providerUserId,
									email,
									providerUsername: profile.username,
									displayName: profile.displayName,
									suggestedUsername,
									redirectTo,
									csrf: generateOauthRandomValue(),
									accessToken,
									issuedAt: argument1,
								},
								secure,
							),
					)
				})
				yield* Effect.forkDetach(
					legacy(
						'auth-provider.createAuthProviderCallbackHandler.logAuditEvent',
						() =>
							logAuditEvent({
								db: auditDatabaseFromEnv(env),
								category: 'auth',
								action: 'oauth_signup_pending',
								result: 'success',
								email,
								ip: requestIp,
								path: url.pathname,
								reason: `provider=${provider}`,
							}),
					),
					{ startImmediately: true },
				)
				// The query copy only rebuilds a restart link if the cookie expires;
				// completion always reads the signed cookie's redirectTo.
				const chooseUsernamePath = redirectTo
					? `/signup/choose-username?${new URLSearchParams({ redirectTo })}`
					: '/signup/choose-username'
				return redirect(chooseUsernamePath, [pendingCookie, clearStateCookie])
			}),
		)
}
