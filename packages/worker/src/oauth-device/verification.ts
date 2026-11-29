// effect-edge: framework callbacks and background work cross the Promise boundary
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { waitUntil } from 'cloudflare:workers'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import {
	accountDeviceApproveRateLimit,
	describeAccountDeviceRequest,
	notifyAccountDeviceSignInApproved,
	type AccountDeviceVerificationRequest,
} from '#app/account-device-sign-in.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { cliClientName } from '#worker/cli-client-metadata.ts'
import { isAccountEmailVerified } from '#worker/identity/email-verification-state.ts'
import {
	resolveAccessibleOrgBySlug,
	selectConsentOrgsForLoader,
} from '#worker/orgs/oauth-authorize.ts'
import { isOrgAuthorizeError } from '#worker/orgs/authorize-error.ts'
import { listOrgsForPerson } from '#worker/orgs/repo.ts'
import {
	checkRateLimit,
	releaseRateLimit,
	type RateLimitConfig,
} from '#worker/rate-limit.ts'
import {
	deviceGrantClientIds,
	formatUserCode,
	normalizeUserCode,
} from './device-grant.ts'
import {
	decideAccountDeviceAuthorization,
	decideDeviceAuthorization,
	findPendingDeviceAuthorizationByUserCode,
	type DeviceAuthorizationRow,
} from './store.ts'

/**
 * Code entry is the only place a user_code is guessable, so it is limited per
 * person and per IP. A successful lookup gives its slot back, so only misses
 * count. At 10 misses per 15 minutes a person needs about 2.5 billion windows
 * to cover the 20^8 code space once.
 */
export const deviceUserCodeRateLimit: RateLimitConfig = {
	maxRequests: 10,
	windowSeconds: 15 * 60,
}
export const deviceUserCodeIpRateLimit: RateLimitConfig = {
	maxRequests: 30,
	windowSeconds: 15 * 60,
}

export type DeviceVerificationUser = {
	/** Stable person id (`users.stable_user_id`). */
	personId: string
	email: string
}

export type DeviceVerificationOrg = {
	slug: string
	displayName: string | null
	role: string | null
}

export type DeviceVerificationRequest = {
	userCode: string
	clientName: string
	clientId: string
	scopes: Array<string>
	expiresAt: number
	orgs: Array<DeviceVerificationOrg>
	selectedOrgSlug: string | null
	requestedOrgSlug: string | null
	/** The CLI asked for an org this person cannot use. */
	requestedOrgUnavailable: boolean
}

export type DeviceLookupResult =
	| { kind: 'found'; request: DeviceVerificationRequest }
	/** A package-app visitor sign-in; approve it on the app's consent page. */
	| { kind: 'package_app'; userCode: string }
	/** A browser asking to sign in to this person's full Kody account. */
	| { kind: 'account'; request: AccountDeviceVerificationRequest }
	| { kind: 'invalid_code' }
	| { kind: 'not_found' }
	| { kind: 'rate_limited'; retryAfterSeconds: number }

export type DeviceDecisionResult =
	| { kind: 'approved' | 'denied'; account?: true }
	| {
			kind:
				| 'invalid_code'
				| 'not_found'
				| 'email_unverified'
				/** Full-account approval needs its explicit confirmation. */
				| 'confirm_required'
	  }
	| { kind: 'org_error'; message: string }
	| { kind: 'rate_limited'; retryAfterSeconds: number }

function rateLimitKeys(request: Request, user: DeviceVerificationUser) {
	return {
		person: `oauth-device:verify:person:${user.personId}`,
		ip: `oauth-device:verify:ip:${getRequestIp(request) ?? 'unknown'}`,
	}
}

/** Looks a code up under the brute-force limits; misses keep their slot. */
const findPendingForPerson = Effect.fn('verification.findPendingForPerson')(
	function* (input: {
		request: Request
		env: Env
		user: DeviceVerificationUser
		userCode: string | null
	}): Effect.fn.Return<
		| { kind: 'found'; row: DeviceAuthorizationRow }
		| { kind: 'invalid_code' | 'not_found' }
		| { kind: 'rate_limited'; retryAfterSeconds: number },
		unknown
	> {
		const userCode = normalizeUserCode(input.userCode)
		if (!userCode) return { kind: 'invalid_code' }
		const keys = rateLimitKeys(input.request, input.user)
		const person = yield* legacy(
			'verification.findPendingForPerson.checkRateLimit',
			() =>
				checkRateLimit(input.env.APP_DB, keys.person, deviceUserCodeRateLimit),
		)
		if (!person.allowed) {
			return {
				kind: 'rate_limited',
				retryAfterSeconds: person.retryAfterSeconds ?? 60,
			}
		}
		const ip = yield* legacy(
			'verification.findPendingForPerson.checkRateLimit',
			() =>
				checkRateLimit(input.env.APP_DB, keys.ip, deviceUserCodeIpRateLimit),
		)
		if (!ip.allowed) {
			yield* legacy('verification.findPendingForPerson.releaseRateLimit', () =>
				releaseRateLimit(input.env.APP_DB, keys.person),
			)
			return {
				kind: 'rate_limited',
				retryAfterSeconds: ip.retryAfterSeconds ?? 60,
			}
		}
		const appOrigin = getAppBaseUrl({
			env: input.env,
			requestUrl: input.request.url,
		})
		const row = yield* findPendingDeviceAuthorizationByUserCode(
			input.env.APP_DB,
			userCode,
		)
		const admitted =
			row &&
			(row.kind === 'package_app' ||
				row.kind === 'account' ||
				deviceGrantClientIds(appOrigin).includes(row.client_id))
		if (!row || !admitted) {
			yield* Effect.forkDetach(
				legacy('verification.findPendingForPerson.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(input.env),
						category: 'oauth',
						action: 'device_verify',
						result: 'failure',
						email: input.user.email,
						ip: getRequestIp(input.request) ?? undefined,
						reason: 'user_code_not_found',
					}),
				),
				{ startImmediately: true },
			)
			return { kind: 'not_found' }
		}
		yield* legacy('verification.findPendingForPerson.releaseRateLimit', () =>
			releaseRateLimit(input.env.APP_DB, keys.person),
		)
		yield* legacy('verification.findPendingForPerson.releaseRateLimit', () =>
			releaseRateLimit(input.env.APP_DB, keys.ip),
		)
		return { kind: 'found', row }
	},
)

function clientNameFor(clientId: string, appOrigin: string) {
	// v1 only admits the official CLI; a future allowlisted client brings its
	// own CIMD client_name through this switch.
	return deviceGrantClientIds(appOrigin)[0] === clientId
		? cliClientName
		: clientId
}

export const lookupDeviceAuthorization = Effect.fn(
	'verification.lookupDeviceAuthorization',
)(function* (input: {
	request: Request
	env: Env
	user: DeviceVerificationUser
	userCode: string | null
}): Effect.fn.Return<DeviceLookupResult, unknown> {
	const found = yield* findPendingForPerson(input)
	if (found.kind !== 'found') return found
	const { row } = found
	if (row.kind === 'package_app') {
		return { kind: 'package_app', userCode: formatUserCode(row.user_code) }
	}
	if (row.kind === 'account') {
		return {
			kind: 'account',
			request: describeAccountDeviceRequest({
				row,
				approverRequest: input.request,
			}),
		}
	}
	const appOrigin = getAppBaseUrl({
		env: input.env,
		requestUrl: input.request.url,
	})
	const accessible = yield* legacy(
		'verification.lookupDeviceAuthorization.listOrgsForPerson',
		() => listOrgsForPerson(input.env.APP_DB, input.user.personId),
	)
	const requestedOrgUnavailable = Boolean(
		row.requested_org_slug &&
		!accessible.some((org) => org.slug === row.requested_org_slug),
	)
	const consent = selectConsentOrgsForLoader(accessible, row.requested_org_slug)
	// A sign-in started for an org this person cannot use must not fall back to
	// their sole org on the consent screen; approve would refuse it anyway.
	const orgs = requestedOrgUnavailable ? [] : consent.orgs
	const selectedOrgSlug = requestedOrgUnavailable
		? null
		: consent.selectedOrgSlug
	return {
		kind: 'found',
		request: {
			userCode: formatUserCode(row.user_code),
			clientName: clientNameFor(row.client_id, appOrigin),
			clientId: row.client_id,
			scopes: row.scope.split(' ').filter(Boolean),
			expiresAt: row.expires_at,
			orgs,
			selectedOrgSlug,
			requestedOrgSlug: row.requested_org_slug,
			requestedOrgUnavailable,
		},
	}
})

export const decideDeviceAuthorizationForPerson = Effect.fn(
	'verification.decideDeviceAuthorizationForPerson',
)(function* (input: {
	request: Request
	env: Env
	user: DeviceVerificationUser
	userCode: string | null
	decision: 'approve' | 'deny'
	orgSlug: string | null
	/** The approver ticked "I am signing a browser in to my full account". */
	confirmFullAccount?: boolean
}): Effect.fn.Return<DeviceDecisionResult, unknown> {
	const found = yield* findPendingForPerson(input)
	if (found.kind !== 'found') return found
	const { row } = found
	if (row.kind === 'account') {
		return yield* decideAccountDeviceSignIn({ ...input, row })
	}
	// Package-app visitor sign-ins are decided on the app's consent page.
	if (row.kind !== 'cli') return { kind: 'not_found' }
	const personId = personIdFromStored(input.user.personId)
	const ip = getRequestIp(input.request) ?? undefined
	if (input.decision === 'deny') {
		const denied = yield* decideDeviceAuthorization(input.env.APP_DB, {
			id: row.id,
			decision: 'denied',
			userId: personId,
		})
		yield* Effect.forkDetach(
			legacy(
				'verification.decideDeviceAuthorizationForPerson.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(input.env),
						category: 'oauth',
						action: 'device_verify',
						result: 'success',
						email: input.user.email,
						ip,
						clientId: row.client_id,
						reason: 'denied',
					}),
			),
			{ startImmediately: true },
		)
		return denied ? { kind: 'denied' } : { kind: 'not_found' }
	}
	const verified = yield* isAccountEmailVerified({
		db: input.env.APP_DB,
		email: input.user.email,
		stableUserId: personId,
	})
	if (!verified) return { kind: 'email_unverified' }
	let orgId!: string
	const result1 = yield* Effect.gen(function* () {
		const requested = input.orgSlug ?? row.requested_org_slug
		if (requested) {
			if (
				row.requested_org_slug &&
				input.orgSlug &&
				row.requested_org_slug !== input.orgSlug
			) {
				return {
					value: {
						kind: 'org_error',
						message: `This sign-in was started for @${row.requested_org_slug}.`,
					},
				} as const
			}
			orgId = (yield* legacy(
				'verification.decideDeviceAuthorizationForPerson.resolveAccessibleOrgBySlug',
				() =>
					resolveAccessibleOrgBySlug({
						db: input.env.APP_DB,
						userId: personId,
						slug: requested,
					}),
			)).orgId
		} else {
			const orgs = yield* legacy(
				'verification.decideDeviceAuthorizationForPerson.listOrgsForPerson',
				() => listOrgsForPerson(input.env.APP_DB, personId),
			)
			const sole = orgs.length === 1 ? orgs[0] : null
			if (!sole) {
				return {
					value: {
						kind: 'org_error',
						message: 'Choose the organization this sign-in is for.',
					},
				} as const
			}
			orgId = sole.id
		}
	}).pipe(
		Effect.catchCause((cause2) =>
			Cause.hasInterrupts(cause2)
				? Effect.failCause(cause2)
				: Effect.gen(function* () {
						const error = Cause.squash(cause2)
						if (isOrgAuthorizeError(error)) {
							return {
								value: { kind: 'org_error', message: error.message },
							} as const
						}
						return yield* Effect.fail(error)
					}),
		),
	)
	if (result1) return result1.value
	const approved = yield* decideDeviceAuthorization(input.env.APP_DB, {
		id: row.id,
		decision: 'approved',
		userId: personId,
		orgId,
	})
	yield* Effect.forkDetach(
		legacy(
			'verification.decideDeviceAuthorizationForPerson.logAuditEvent',
			() =>
				logAuditEvent({
					db: auditDatabaseFromEnv(input.env),
					category: 'oauth',
					action: 'device_verify',
					result: approved ? 'success' : 'failure',
					email: input.user.email,
					ip,
					clientId: row.client_id,
					...(approved ? {} : { reason: 'not_pending' }),
				}),
		),
		{ startImmediately: true },
	)
	return approved ? { kind: 'approved' } : { kind: 'not_found' }
})

/**
 * Approve or deny a full-account sign-in (ADR 0094). Approving needs the
 * explicit confirmation, a verified email, and a slot in the per-person
 * approval limit, and always emails the account.
 */
const decideAccountDeviceSignIn = Effect.fn(
	'verification.decideAccountDeviceSignIn',
)(function* (input: {
	request: Request
	env: Env
	user: DeviceVerificationUser
	decision: 'approve' | 'deny'
	confirmFullAccount?: boolean
	row: DeviceAuthorizationRow
}): Effect.fn.Return<DeviceDecisionResult, unknown> {
	const { env, row } = input
	const personId = personIdFromStored(input.user.personId)
	const ip = getRequestIp(input.request) ?? undefined
	const audit = (result: 'success' | 'failure', reason?: string) =>
		void logAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'auth',
			action: 'account_device_verify',
			result,
			email: input.user.email,
			ip,
			...(reason ? { reason } : {}),
		})
	if (input.decision === 'deny') {
		const denied = yield* decideAccountDeviceAuthorization(env.APP_DB, {
			id: row.id,
			decision: 'denied',
			userId: personId,
		})
		audit('success', 'denied')
		return denied ? { kind: 'denied', account: true } : { kind: 'not_found' }
	}
	if (input.confirmFullAccount !== true) return { kind: 'confirm_required' }
	const verified = yield* isAccountEmailVerified({
		db: env.APP_DB,
		email: input.user.email,
		stableUserId: personId,
	})
	if (!verified) return { kind: 'email_unverified' }
	const limit = yield* legacy(
		'verification.decideAccountDeviceSignIn.checkRateLimit',
		() =>
			checkRateLimit(
				env.APP_DB,
				`oauth-device:account-approve:person:${personId}`,
				accountDeviceApproveRateLimit,
			),
	)
	if (!limit.allowed) {
		audit('failure', 'rate_limited')
		return {
			kind: 'rate_limited',
			retryAfterSeconds: limit.retryAfterSeconds ?? 60,
		}
	}
	const approved = yield* decideAccountDeviceAuthorization(env.APP_DB, {
		id: row.id,
		decision: 'approved',
		userId: personId,
	})
	audit(approved ? 'success' : 'failure', approved ? undefined : 'not_pending')
	if (!approved) return { kind: 'not_found' }
	waitUntil(
		runEdge(
			legacy(
				'verification.decideAccountDeviceSignIn.notifyAccountDeviceSignInApproved',
				() =>
					notifyAccountDeviceSignInApproved({
						env,
						requestUrl: input.request.url,
						email: input.user.email,
						row,
					}),
			),
		),
	)
	return { kind: 'approved', account: true }
})

/**
 * A pending package-app visitor sign-in (ADR 0094) by the code the visitor
 * typed or scanned, under the same per-person and per-IP code-entry limits as
 * `/device`.
 */
export const findPendingPackageAppDeviceAuthorization = Effect.fn(
	'verification.findPendingPackageAppDeviceAuthorization',
)(function* (input: {
	request: Request
	env: Env
	user: DeviceVerificationUser
	userCode: string | null
}): Effect.fn.Return<
	| { kind: 'found'; row: DeviceAuthorizationRow }
	| { kind: 'invalid_code' | 'not_found' }
	| { kind: 'rate_limited'; retryAfterSeconds: number },
	unknown
> {
	const found = yield* findPendingForPerson(input)
	if (found.kind !== 'found') return found
	return found.row.kind === 'package_app' ? found : { kind: 'not_found' }
})
