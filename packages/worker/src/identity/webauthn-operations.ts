import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { personalOrgIdFromUserRow } from '#worker/orgs/personal-org-id.ts'
import { authOperationResult } from './auth-operation-result.ts'
import {
	findRestorableDeletedAccountById,
	startAccountRecovery,
} from './account-recovery-operations.ts'
import {
	generateAuthenticationOptions,
	generateRegistrationOptions,
	verifyAuthenticationResponse,
	verifyRegistrationResponse,
	type AuthenticationResponseJSON,
	type RegistrationResponseJSON,
} from '@simplewebauthn/server'
import { isoBase64URL } from '@simplewebauthn/server/helpers'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import {
	createAuthCookie,
	isSecureRequest,
	setAuthSessionSecret,
} from '#app/auth-session.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { buildDefaultPasskeyName } from '#app/passkey-label.ts'
import {
	createPasskey,
	findPasskeyById,
	listPasskeysForUser,
	updatePasskeyCounter,
} from '#app/passkeys.ts'
import { touchLastActiveAt } from '#worker/identity/activation-stamps.ts'
import { reconcileSignupWelcomeCreditsIfPending } from '#worker/billing/signup-welcome-credits.ts'
import {
	createWebAuthnChallengeCookie,
	destroyWebAuthnChallengeCookie,
	getWebAuthnConfig,
	readWebAuthnChallenge,
	setWebAuthnChallengeSecret,
} from '#app/webauthn.ts'
import { createDb, usersTable } from '#worker/db.ts'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'

export const webauthnRegistrationOptions = Effect.fn(
	'webauthn-operations.webauthnRegistrationOptions',
)(function* ({
	env,
	request,
}: {
	env: Env
	request: Request
	url: URL
	body: Record<string, unknown>
}) {
	setWebAuthnChallengeSecret(env.COOKIE_SECRET)
	const user = yield* legacy(
		'webauthn-operations.webauthnRegistrationOptions.readAuthenticatedAppUser',
		() => readAuthenticatedAppUser(request, env),
	)
	if (!user) {
		return authOperationResult({ ok: false, error: 'Unauthorized.' }, 401)
	}

	const config = getWebAuthnConfig(request)
	const secure = isSecureRequest(request)

	const existingPasskeys = yield* legacy(
		'webauthn-operations.webauthnRegistrationOptions.listPasskeysForUser',
		() => listPasskeysForUser(env.APP_DB, user.userId),
	)
	const options = yield* outbound(
		'webauthn-operations.webauthnRegistrationOptions.generateRegistrationOptions',
		() =>
			generateRegistrationOptions({
				rpName: config.rpName,
				rpID: config.rpID,
				userName: user.username,
				userID: new TextEncoder().encode(user.mcpUser.userId),
				userDisplayName: user.displayName || user.email,
				attestationType: 'none',
				excludeCredentials: existingPasskeys.map((passkey) => ({
					id: passkey.id,
				})),
				// Passkeys are MFA-complete here, so user verification is required
				// end-to-end (matching requireUserVerification below; `preferred`
				// could register credentials the server then rejects).
				authenticatorSelection: {
					residentKey: 'preferred',
					userVerification: 'required',
				},
			}),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))

	return authOperationResult(
		{ ok: true, options },
		{
			headers: {
				'Set-Cookie': yield* legacy(
					'webauthn-operations.webauthnRegistrationOptions.createWebAuthnChallengeCookie',
					() =>
						createWebAuthnChallengeCookie(
							{
								challenge: options.challenge,
								webauthnUserId: options.user.id,
								stableUserId: user.mcpUser.userId,
							},
							secure,
						),
				),
			},
		},
	)
})

export const webauthnRegistrationVerify = Effect.fn(
	'webauthn-operations.webauthnRegistrationVerify',
)(function* ({
	env,
	request,
	url,
	body,
}: {
	env: Env
	request: Request
	url: URL
	body: { response?: RegistrationResponseJSON; rememberMe?: unknown }
}) {
	setWebAuthnChallengeSecret(env.COOKIE_SECRET)
	const user = yield* legacy(
		'webauthn-operations.webauthnRegistrationVerify.readAuthenticatedAppUser',
		() => readAuthenticatedAppUser(request, env),
	)
	if (!user) {
		return authOperationResult({ ok: false, error: 'Unauthorized.' }, 401)
	}

	const config = getWebAuthnConfig(request)
	const secure = isSecureRequest(request)

	const requestIp = getRequestIp(request) ?? undefined
	const challengeData = yield* legacy(
		'webauthn-operations.webauthnRegistrationVerify.readWebAuthnChallenge',
		() => readWebAuthnChallenge(request),
	)
	const clearChallengeCookie = yield* legacy(
		'webauthn-operations.webauthnRegistrationVerify.destroyWebAuthnChallengeCookie',
		() => destroyWebAuthnChallengeCookie(secure),
	)
	// The ceremony must complete for the same user it started for, so a
	// session swap between GET and POST can't bind the credential to the
	// wrong account.
	if (
		!challengeData?.webauthnUserId ||
		challengeData.stableUserId !== user.mcpUser.userId
	) {
		return authOperationResult(
			{
				ok: false,
				error: 'Registration session expired. Please try again.',
			},
			{ status: 400, headers: { 'Set-Cookie': clearChallengeCookie } },
		)
	}

	const { webauthnUserId } = challengeData
	const response = body?.response
	if (!response || typeof response !== 'object') {
		return authOperationResult(
			{ ok: false, error: 'Invalid registration response.' },
			{ status: 400, headers: { 'Set-Cookie': clearChallengeCookie } },
		)
	}

	let verification!: Awaited<ReturnType<typeof verifyRegistrationResponse>>
	const result1 = yield* Effect.gen(function* () {
		verification = yield* outbound(
			'webauthn-operations.webauthnRegistrationVerify.verifyRegistrationResponse',
			() =>
				verifyRegistrationResponse({
					response,
					expectedChallenge: challengeData.challenge,
					expectedOrigin: config.origin,
					expectedRPID: config.rpID,
					requireUserVerification: true,
				}),
			{ timeout: 5000 },
		).pipe(Effect.mapError(outboundCause))
	}).pipe(
		Effect.catchCause((cause2) =>
			Cause.hasInterrupts(cause2)
				? Effect.failCause(cause2)
				: Effect.gen(function* () {
						const error = Cause.squash(cause2)
						yield* Effect.forkDetach(
							legacy(
								'webauthn-operations.webauthnRegistrationVerify.logAuditEvent',
								() =>
									logAuditEvent({
										db: auditDatabaseFromEnv(env),
										category: 'account',
										action: 'passkey_register',
										result: 'failure',
										email: user.email,
										ip: requestIp,
										path: url.pathname,
										reason: 'verification_error',
									}),
							),
							{ startImmediately: true },
						)
						console.warn('Passkey registration verification failed:', error)
						return {
							value: authOperationResult(
								{ ok: false, error: 'Passkey registration failed.' },
								{
									status: 400,
									headers: { 'Set-Cookie': clearChallengeCookie },
								},
							),
						} as const
					}),
		),
	)
	if (result1) return result1.value

	if (!verification.verified || !verification.registrationInfo) {
		return authOperationResult(
			{ ok: false, error: 'Passkey registration failed.' },
			{ status: 400, headers: { 'Set-Cookie': clearChallengeCookie } },
		)
	}

	const { credential, credentialDeviceType, credentialBackedUp, aaguid } =
		verification.registrationInfo

	const existingPasskey = yield* legacy(
		'webauthn-operations.webauthnRegistrationVerify.findPasskeyById',
		() => findPasskeyById(env.APP_DB, credential.id),
	)
	if (existingPasskey) {
		return authOperationResult(
			{ ok: false, error: 'This passkey is already registered.' },
			{ status: 409, headers: { 'Set-Cookie': clearChallengeCookie } },
		)
	}

	yield* legacy(
		'webauthn-operations.webauthnRegistrationVerify.createPasskey',
		() =>
			createPasskey(env.APP_DB, {
				id: credential.id,
				aaguid,
				publicKey: isoBase64URL.fromBuffer(credential.publicKey),
				userId: user.userId,
				webauthnUserId,
				counter: credential.counter,
				deviceType: credentialDeviceType,
				backedUp: credentialBackedUp,
				transports: credential.transports?.join(',') ?? null,
				name: buildDefaultPasskeyName({
					aaguid,
					deviceType: credentialDeviceType,
					userAgent: request.headers.get('user-agent'),
				}),
			}),
	)

	yield* Effect.forkDetach(
		legacy('webauthn-operations.webauthnRegistrationVerify.logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'account',
				action: 'passkey_register',
				result: 'success',
				email: user.email,
				ip: requestIp,
				path: url.pathname,
			}),
		),
		{ startImmediately: true },
	)
	return authOperationResult(
		{ ok: true },
		{ headers: { 'Set-Cookie': clearChallengeCookie } },
	)
})

export const webauthnAuthenticationOptions = Effect.fn(
	'webauthn-operations.webauthnAuthenticationOptions',
)(function* ({
	env,
	request,
}: {
	env: Env
	request: Request
	url: URL
	body: Record<string, unknown>
}) {
	setWebAuthnChallengeSecret(env.COOKIE_SECRET)
	setAuthSessionSecret(env.COOKIE_SECRET)

	const config = getWebAuthnConfig(request)
	const secure = isSecureRequest(request)

	const options = yield* outbound(
		'webauthn-operations.webauthnAuthenticationOptions.generateAuthenticationOptions',
		() =>
			generateAuthenticationOptions({
				rpID: config.rpID,
				userVerification: 'required',
			}),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))
	return authOperationResult(
		{ ok: true, options },
		{
			headers: {
				'Set-Cookie': yield* legacy(
					'webauthn-operations.webauthnAuthenticationOptions.createWebAuthnChallengeCookie',
					() =>
						createWebAuthnChallengeCookie(
							{ challenge: options.challenge },
							secure,
						),
				),
			},
		},
	)
})

export const webauthnAuthenticationVerify = Effect.fn(
	'webauthn-operations.webauthnAuthenticationVerify',
)(function* ({
	env,
	request,
	url,
	body,
}: {
	env: Env
	request: Request
	url: URL
	body: { response?: AuthenticationResponseJSON; rememberMe?: unknown }
}) {
	const db = createDb(env.APP_DB)
	setWebAuthnChallengeSecret(env.COOKIE_SECRET)
	setAuthSessionSecret(env.COOKIE_SECRET)

	const config = getWebAuthnConfig(request)
	const secure = isSecureRequest(request)

	const requestIp = getRequestIp(request) ?? undefined
	const challengeData = yield* legacy(
		'webauthn-operations.webauthnAuthenticationVerify.readWebAuthnChallenge',
		() => readWebAuthnChallenge(request),
	)
	const clearChallengeCookie = yield* legacy(
		'webauthn-operations.webauthnAuthenticationVerify.destroyWebAuthnChallengeCookie',
		() => destroyWebAuthnChallengeCookie(secure),
	)
	if (!challengeData) {
		return authOperationResult(
			{ ok: false, error: 'Sign-in session expired. Please try again.' },
			{ status: 400, headers: { 'Set-Cookie': clearChallengeCookie } },
		)
	}

	const response = body?.response
	if (!response || typeof response !== 'object') {
		return authOperationResult(
			{ ok: false, error: 'Invalid authentication response.' },
			{ status: 400, headers: { 'Set-Cookie': clearChallengeCookie } },
		)
	}
	const rememberMe = body.rememberMe === true

	const passkey = yield* legacy(
		'webauthn-operations.webauthnAuthenticationVerify.findPasskeyById',
		() => findPasskeyById(env.APP_DB, response.id),
	)
	if (!passkey) {
		yield* Effect.forkDetach(
			legacy(
				'webauthn-operations.webauthnAuthenticationVerify.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'passkey_login',
						result: 'failure',
						ip: requestIp,
						path: url.pathname,
						reason: 'unknown_passkey',
					}),
			),
			{ startImmediately: true },
		)
		return authOperationResult(
			{ ok: false, error: 'Passkey not recognized.' },
			{ status: 401, headers: { 'Set-Cookie': clearChallengeCookie } },
		)
	}

	let verification!: Awaited<ReturnType<typeof verifyAuthenticationResponse>>
	const result3 = yield* Effect.gen(function* () {
		verification = yield* outbound(
			'webauthn-operations.webauthnAuthenticationVerify.verifyAuthenticationResponse',
			() =>
				verifyAuthenticationResponse({
					response,
					expectedChallenge: challengeData.challenge,
					expectedOrigin: config.origin,
					expectedRPID: config.rpID,
					credential: {
						id: passkey.id,
						publicKey: isoBase64URL.toBuffer(passkey.public_key),
						counter: passkey.counter,
					},
					requireUserVerification: true,
				}),
			{ timeout: 5000 },
		).pipe(Effect.mapError(outboundCause))
	}).pipe(
		Effect.catchCause((cause4) =>
			Cause.hasInterrupts(cause4)
				? Effect.failCause(cause4)
				: Effect.gen(function* () {
						const error = Cause.squash(cause4)
						yield* Effect.forkDetach(
							legacy(
								'webauthn-operations.webauthnAuthenticationVerify.logAuditEvent',
								() =>
									logAuditEvent({
										db: auditDatabaseFromEnv(env),
										category: 'auth',
										action: 'passkey_login',
										result: 'failure',
										ip: requestIp,
										path: url.pathname,
										reason: 'verification_error',
									}),
							),
							{ startImmediately: true },
						)
						console.warn('Passkey authentication verification failed:', error)
						return {
							value: authOperationResult(
								{ ok: false, error: 'Passkey sign-in failed.' },
								{
									status: 401,
									headers: { 'Set-Cookie': clearChallengeCookie },
								},
							),
						} as const
					}),
		),
	)
	if (result3) return result3.value

	if (!verification.verified) {
		return authOperationResult(
			{ ok: false, error: 'Passkey sign-in failed.' },
			{ status: 401, headers: { 'Set-Cookie': clearChallengeCookie } },
		)
	}

	yield* legacy(
		'webauthn-operations.webauthnAuthenticationVerify.updatePasskeyCounter',
		() =>
			updatePasskeyCounter(
				env.APP_DB,
				passkey.id,
				verification.authenticationInfo.newCounter,
			),
	)

	const userRecord = yield* outbound(
		'webauthn-operations.webauthnAuthenticationVerify.findOne',
		() =>
			db.findOne(usersTable, {
				where: { id: passkey.user_id },
			}),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))
	if (userRecord?.deleted_at) {
		const restorable = yield* findRestorableDeletedAccountById(
			env.APP_DB,
			userRecord.id,
		)
		if (restorable) {
			const recoveryHeaders = new Headers({ 'Cache-Control': 'no-store' })
			recoveryHeaders.append('Set-Cookie', clearChallengeCookie)
			for (const cookie of yield* startAccountRecovery({
				env,
				request,
				account: restorable,
				proof: 'passkey',
			})) {
				recoveryHeaders.append('Set-Cookie', cookie)
			}
			return authOperationResult(
				{ ok: true, accountRestoreRequired: true },
				{ status: 200, headers: recoveryHeaders },
			)
		}
	}
	if (!userRecord || userRecord.deleted_at) {
		return authOperationResult(
			{ ok: false, error: 'Passkey sign-in failed.' },
			{ status: 401, headers: { 'Set-Cookie': clearChallengeCookie } },
		)
	}

	const headers = new Headers({
		'Cache-Control': 'no-store',
		'Content-Type': 'application/json; charset=utf-8',
	})
	headers.append('Set-Cookie', clearChallengeCookie)

	// A verified passkey assertion already satisfies MFA (possession +
	// user verification), so skip the TOTP challenge even when 2FA is
	// enabled. Password and social logins still require it.
	const stableUserId = personIdFromStored(userRecord.stable_user_id)
	headers.append(
		'Set-Cookie',
		yield* legacy(
			'webauthn-operations.webauthnAuthenticationVerify.createAuthCookie',
			() =>
				createAuthCookie(
					{
						stableUserId,
						email: userRecord.email,
						rememberMe,
					},
					secure,
				),
		),
	)
	yield* touchLastActiveAt(env.APP_DB, {
		stableUserId,
	})
	yield* legacy(
		'webauthn-operations.webauthnAuthenticationVerify.reconcileSignupWelcomeCreditsIfPending',
		() =>
			reconcileSignupWelcomeCreditsIfPending({
				db: env.APP_DB,
				userId: personalOrgIdFromUserRow(userRecord),
			}),
	)
	yield* Effect.forkDetach(
		legacy(
			'webauthn-operations.webauthnAuthenticationVerify.logAuditEvent',
			() =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'auth',
					action: 'passkey_login',
					result: 'success',
					email: userRecord.email,
					ip: requestIp,
					path: url.pathname,
				}),
		),
		{ startImmediately: true },
	)
	return authOperationResult(
		{ ok: true },
		{
			status: 200,
			headers,
		},
	)
})
