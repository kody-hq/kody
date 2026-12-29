import * as Sentry from '@sentry/cloudflare'
import {
	isDeadlineExceededError,
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { classifyTransientDurableObjectError } from '#worker/durable-object-reset-retry.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { loadProfileChain } from '#worker/profiles/store.ts'
import { profileStatus } from '#worker/profiles/rules.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import { apiRoutePathSegments } from '@kody-internal/shared/api-route-path.ts'
import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { logAuditEvent } from '#worker/audit-log.ts'
import {
	parseApiToken,
	readBearerApiToken,
} from '@kody-internal/shared/api-token-format.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	authenticateApiToken,
	getApiTokenIssuedAtMs,
	recordApiTokenUse,
	type ApiTokenAuthenticationFailure,
	type ApiTokenRecord,
} from '#worker/api-tokens/service.ts'
import {
	listOrgsForPerson,
	loadOrgBindingForOrg,
	loadOrgBindingsForSlugs,
	type OrgBinding,
} from '#worker/orgs/repo.ts'
import { cliClientIdMetadataPath } from '#worker/cli-client-metadata.ts'
import {
	buildMcpAuthContextCached,
	buildMcpUserContextFromGrantProps,
	buildMcpUserContextWithOrgBindingFromGrantProps,
} from '#worker/mcp-auth-user-context.ts'
import { evictMcpAuthCache } from '#worker/mcp-auth-cache.ts'
import { resolveOAuthHelpers } from '#worker/oauth-helpers.ts'
import { isCredentialInvalidatedByStoredPasswordChange } from '#worker/password-change-lockout.ts'
import {
	createApiInvocationContext,
	type ApiInvocationContext,
} from './context.ts'
import { ApiError } from './errors.ts'
import { currentApiRequestId } from './request-progress.ts'
import {
	parseClientVersion,
	recordClientVersion,
} from '#worker/usage/client-version-telemetry.ts'
import { grantHasRetiredConnectionProfile } from '#worker/orgs/oauth-grant.ts'
import { readEffectiveOrgAccess } from '#worker/orgs/oauth-org-access-lifecycle.ts'
import {
	callOrgErrorMessages,
	resolveCallOrg,
} from '#worker/orgs/resolve-call-org.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { resolveOAuthGrantProfile } from '#worker/profiles/oauth-binding.ts'
import {
	ecpRunHeader,
	ecpSignatureHeader,
	parseEcpSignatureHeader,
	sha256Base64Url,
} from '@kody-internal/shared/execution-context-protocol/index.ts'
import { sessionStub } from '#worker/execution-contexts/store.ts'
import type {
	HopDiagnosticBinding,
	LeaseRunDiagnostic,
} from '#worker/execution-contexts/hop-diagnostic.ts'
import { isOperatorContextRun } from '#worker/execution-contexts/credential-grant.ts'
import { readClaimedGuestOrgForSlug } from '#worker/guest/guest-accounts.ts'
import { credentialCallMapFromJson } from '#worker/credentials/credential-call-map.ts'
import {
	loadExecutionContextRunAccess,
	sameRunAccess,
	type RunAccessLease,
} from './execution-context-run-access.ts'
import {
	pushServerTiming,
	type ServerTimingEntry,
} from '#worker/server-timing.ts'

type McpOauthGrantProps = {
	userId?: unknown
	email?: unknown
	username?: unknown
	displayName?: unknown
	authTime?: unknown
	nonce?: unknown
}

type McpOauthTokenSummary = {
	grantId?: string
	userId?: string
	createdAt: number
	expiresAt: number
	audience?: string | Array<string>
	scope?: Array<string>
	grant: {
		clientId: string
		scope: Array<string>
		props: McpOauthGrantProps
	}
}

type McpOauthHelpers = {
	unwrapToken: (token: string) => Promise<McpOauthTokenSummary | null>
}

function unauthorized(
	message: string,
	invalidToken: boolean,
	meteringUserId?: OwnerId,
) {
	return new ApiError({
		status: 401,
		code: 'unauthorized',
		message,
		headers: {
			'WWW-Authenticate': invalidToken
				? `Bearer realm="kody-api", error="invalid_token"`
				: `Bearer realm="kody-api"`,
		},
		meteringUserId,
	})
}

function describeFailure(reason: ApiTokenAuthenticationFailure) {
	switch (reason) {
		case 'malformed':
		case 'unknown':
			return 'Invalid API token.'
		case 'expired':
			return 'API token expired. Humans: run `kody login`. Agents on MCP: call cliCredentialBootstrap, then run its cli_command. CI/headless: mint with tokenCreate.'
		case 'revoked':
			return 'API token was revoked.'
		default: {
			const exhaustive: never = reason
			throw new Error(`Unexpected API token failure: ${String(exhaustive)}`)
		}
	}
}

/**
 * MCP OAuth access tokens are audience-bound to the app origin `/mcp` resource
 * (same check as `mcp-auth.ts`). Local-execute HTTP may accept that class only
 * on CapabilityProxy / package-graph — not as a general Open API bearer.
 */
function mcpOauthAudienceMatches(
	audience: string | Array<string> | undefined,
	appOrigin: string,
) {
	if (!audience) return false
	const allowed = Array.isArray(audience) ? audience : [audience]
	const resourcePath = `${appOrigin}/mcp`
	return allowed.some((value) => value === appOrigin || value === resourcePath)
}

/**
 * Resolve `?org=` for a user-owned token. Accepts a public slug or an org id.
 * Blank/missing defaults to the person's personal org (`users.personal_org_id`,
 * which need not equal the person id).
 */
export async function resolveOrgBindingForUserOwnedToken(input: {
	db: D1Database
	userId: string
	personalOrgId: string
	orgHint: string | null | undefined
}): Promise<OrgBinding | null> {
	const hint = input.orgHint?.trim() ?? ''
	const lookup = async (target: string, lookupById: boolean) => {
		const excluded = new Set<string>()
		const key = lookupById ? target : target.toLowerCase()
		const binding = (
			await loadOrgBindingsForSlugs(input.db, input.userId, [key], {
				excluded,
				lookupById,
			})
		).get(key)
		if (excluded.has(key)) {
			throw new ApiError({
				status: 400,
				code: 'org_requires_dedicated_connection',
				message: callOrgErrorMessages.org_requires_dedicated_connection,
			})
		}
		return binding ?? null
	}
	if (!hint) return lookup(input.personalOrgId, true)
	const direct = (await lookup(hint, false)) ?? (await lookup(hint, true))
	if (direct) return direct
	const claimedGuestOrgId = await readClaimedGuestOrgForSlug(input.db, {
		slug: hint,
		personId: input.userId,
	})
	if (claimedGuestOrgId) {
		return lookup(claimedGuestOrgId, true)
	}
	return null
}

async function resolveOrgBindingForApiTokenRecord(input: {
	db: D1Database
	userId: string
	personalOrgId: string
	record: ApiTokenRecord
	orgHint: string | null | undefined
}): Promise<OrgBinding | null> {
	if (input.record.org_binding === 'user') {
		return resolveOrgBindingForUserOwnedToken({
			db: input.db,
			userId: input.userId,
			personalOrgId: input.personalOrgId,
			orgHint: input.orgHint,
		})
	}
	const orgId = input.record.org_id.trim() || input.record.user_id
	return loadOrgBindingForOrg(input.db, input.userId, orgId)
}

// A room agent can send several parts per second. For a fixed profile, the
// verified token already names both lookups. Read identity and membership
// from one D1 snapshot, alongside the profile path. The latter is a hint for
// attribution and grant prefetch. Authorization still rechecks every layer.
async function loadTokenIdentity(env: Env, record: ApiTokenRecord) {
	const userId = record.user_id
	if (
		!record.profile_id ||
		record.org_binding === 'user' ||
		record.created_via === 'cli-login'
	) {
		return {
			context: await buildMcpUserContextFromGrantProps(env, { userId }),
			fixedProfile: null,
		}
	}
	const orgId = record.org_id.trim() || userId
	const props = { userId, orgId }
	const [identity, chain] = await Promise.all([
		buildMcpUserContextWithOrgBindingFromGrantProps(env, props),
		loadProfileChain(env.APP_DB, { orgId, profileId: record.profile_id }),
	])
	return {
		context: identity?.context,
		fixedProfile: {
			binding: identity?.orgBinding,
			path: chain.map((row) => row.id),
		},
	}
}

async function authenticateWithApiToken(input: {
	token: string
	request: Request
	env: Env
	backgroundEnv?: Env
	appOrigin: string
	waitUntil: (promise: Promise<unknown>) => void
	orgHint?: string | null
}): Promise<ApiInvocationContext> {
	const now = new Date()
	const authentication = await authenticateApiToken({
		db: input.env.APP_DB,
		token: input.token,
		now,
	})
	if (!authentication.ok) {
		const record = authentication.record
		if (record?.created_via === 'cli-login' && record.profile_id) {
			const profile = await resolveOAuthGrantProfile(input.env.APP_DB, {
				orgId: record.org_id,
				personId: record.user_id,
				grantProps: { profileId: record.profile_id },
			})
			if (profile && 'error' in profile)
				throw unauthorized(
					profile.error,
					true,
					ownerIdFromStored(record.user_id),
				)
		}
		throw unauthorized(
			describeFailure(authentication.reason),
			true,
			authentication.record?.user_id
				? ownerIdFromStored(authentication.record.user_id)
				: undefined,
		)
	}
	const { record } = authentication
	const { context: authContext, fixedProfile } = await loadTokenIdentity(
		input.env,
		record,
	)
	if (!authContext)
		throw unauthorized(
			'Invalid API token.',
			true,
			ownerIdFromStored(record.user_id),
		)
	if (!authContext.emailVerified) {
		recordKnownTokenDenial(
			input,
			'api_token_principal_denied',
			authContext.user.email,
		)
		throw new ApiError({
			status: 403,
			code: 'email_verification_required',
			message: `Your account email address is not verified, so API access is disabled. Verify it from ${input.appOrigin}/account.`,
			meteringUserId: personalOrgIdForPerson(authContext.user),
		})
	}
	if (authContext.suspended) {
		recordKnownTokenDenial(
			input,
			'api_token_principal_denied',
			authContext.user.email,
		)
		throw new ApiError({
			status: 403,
			code: 'account_suspended',
			message:
				'This account is suspended, so API access is disabled. Contact the operator of this Kody deployment to appeal.',
			meteringUserId: personalOrgIdForPerson(authContext.user),
		})
	}
	if (
		isCredentialInvalidatedByStoredPasswordChange({
			issuedAtMs: getApiTokenIssuedAtMs(record),
			storedPasswordChangedAt: authContext.passwordChangedAt,
		})
	) {
		recordKnownTokenDenial(
			input,
			'api_token_principal_denied',
			authContext.user.email,
		)
		throw unauthorized(
			'API token predates a password change. Mint a new one.',
			true,
			personalOrgIdForPerson(authContext.user),
		)
	}
	const orgBinding = fixedProfile
		? fixedProfile.binding
		: await resolveOrgBindingForApiTokenRecord({
				db: input.env.APP_DB,
				userId: authContext.user.userId,
				personalOrgId: personalOrgIdForPerson(authContext.user),
				record,
				orgHint: input.orgHint,
			})
	if (!orgBinding) {
		recordKnownTokenDenial(
			input,
			'api_token_principal_denied',
			authContext.user.email,
		)
		throw unauthorized(
			record.org_binding === 'user'
				? 'API token cannot access that org. Pass ?org=<slug> for an org you belong to (or have a grant in), or omit it for your personal org.'
				: 'API token is not bound to an org you can access.',
			true,
			personalOrgIdForPerson(authContext.user),
		)
	}
	const cliProfile =
		record.created_via === 'cli-login' && record.profile_id
			? await resolveOAuthGrantProfile(input.env.APP_DB, {
					orgId: orgBinding.org.id,
					personId: authContext.user.userId,
					grantProps: { profileId: record.profile_id },
				})
			: null
	if (cliProfile && 'error' in cliProfile) {
		throw unauthorized(
			cliProfile.error,
			true,
			personalOrgIdForPerson(authContext.user),
		)
	}
	const profileChain =
		cliProfile?.profileChain ??
		fixedProfile?.path ??
		(record.profile_id
			? (
					await loadProfileChain(input.env.APP_DB, {
						orgId: orgBinding.org.id,
						profileId: record.profile_id,
					})
				).map((row) => row.id)
			: null)
	const used = await recordApiTokenUse({
		db: input.env.APP_DB,
		...(input.backgroundEnv ? { deferredDb: input.backgroundEnv.APP_DB } : {}),
		record,
		waitUntil: input.waitUntil,
		deferredErrorLabel: 'api_token.touch',
	})
	if (!used)
		throw unauthorized(
			'API token is no longer active.',
			true,
			personalOrgIdForPerson(authContext.user),
		)
	return createApiInvocationContext({
		env: input.env,
		callerContext: {
			...createMcpCallerContext({
				baseUrl: input.appOrigin,
				source: { kind: 'api-token', tokenId: record.id },
				...(parseClientVersion(input.request.headers, 'api', now)?.client ===
				'cli'
					? { clientKind: 'kody-cli' }
					: {}),
				executionOrigin: 'interactive',
				user: authContext.user,
				profileId: record.profile_id ?? null,
				profileChain,
				orgBinding,
				scopes: record.scopes,
			}),
			user: authContext.user,
		},
		principal: { kind: 'token', token: used },
		waitUntil: input.waitUntil,
	})
}

function recordKnownTokenDenial(
	input: { env: Env; waitUntil: (promise: Promise<unknown>) => void },
	action: 'api_token_principal_denied' | 'cli_token_principal_denied',
	email: string,
) {
	if (!input.env.AUDIT_DB) return
	input.waitUntil(
		logAuditEvent({
			db: input.env.AUDIT_DB,
			category: 'auth',
			action,
			result: 'failure',
			email,
		}),
	)
}

async function authenticateWithMcpOauth(input: {
	token: string
	request: Request
	env: Env
	appOrigin: string
	waitUntil: (promise: Promise<unknown>) => void
}): Promise<ApiInvocationContext> {
	const helpers = await resolveOAuthHelpers<McpOauthHelpers>(input.env)
	const tokenSummary = helpers ? await helpers.unwrapToken(input.token) : null
	const expectedCliClientId = `${new URL(input.appOrigin).origin}${cliClientIdMetadataPath}`
	if (
		!tokenSummary ||
		!mcpOauthAudienceMatches(tokenSummary.audience, input.appOrigin) ||
		tokenSummary.grant.clientId !== expectedCliClientId
	) {
		throw unauthorized('Invalid API token.', true)
	}
	// Same one-batch read and per-isolate cache as `/mcp`: the user row and
	// org epochs are read fresh every call, roles and binding come from the
	// cache while those epochs match. Sequential reads cost one D1 round trip
	// each on every CLI and package-graph call.
	const authed = await buildMcpAuthContextCached(input.env, {
		grantProps: tokenSummary.grant.props as Record<string, unknown>,
		accessToken: input.token,
	})
	if (!authed) {
		evictMcpAuthCache(input.token)
		throw unauthorized('Invalid API token.', true)
	}
	const { context: authContext } = authed
	let { orgBinding } = authed
	if (!authContext.emailVerified) {
		recordKnownTokenDenial(
			input,
			'cli_token_principal_denied',
			authContext.user.email,
		)
		throw new ApiError({
			status: 403,
			code: 'email_verification_required',
			message: `Your account email address is not verified, so API access is disabled. Verify it from ${input.appOrigin}/account.`,
			meteringUserId: personalOrgIdForPerson(authContext.user),
		})
	}
	if (authContext.suspended) {
		recordKnownTokenDenial(
			input,
			'cli_token_principal_denied',
			authContext.user.email,
		)
		throw new ApiError({
			status: 403,
			code: 'account_suspended',
			message:
				'This account is suspended, so API access is disabled. Contact the operator of this Kody deployment to appeal.',
			meteringUserId: personalOrgIdForPerson(authContext.user),
		})
	}
	if (
		isCredentialInvalidatedByStoredPasswordChange({
			issuedAtMs: tokenSummary.createdAt * 1000,
			storedPasswordChangedAt: authContext.passwordChangedAt,
		})
	) {
		recordKnownTokenDenial(
			input,
			'cli_token_principal_denied',
			authContext.user.email,
		)
		throw unauthorized(
			'Access token predates a password change. Run kody login again.',
			true,
			personalOrgIdForPerson(authContext.user),
		)
	}
	const grantScopes =
		tokenSummary.scope ??
		(Array.isArray(tokenSummary.grant.scope) ? tokenSummary.grant.scope : [])
	if (grantHasRetiredConnectionProfile(tokenSummary.grant.props)) {
		recordKnownTokenDenial(
			input,
			'cli_token_principal_denied',
			authContext.user.email,
		)
		throw unauthorized(
			'Access token was bound to a connection profile, which no longer exists. Run kody login again.',
			true,
			personalOrgIdForPerson(authContext.user),
		)
	}
	const orgAccess = await runOnD1Primary(() =>
		readEffectiveOrgAccess(
			input.env.APP_DB,
			authContext.user.userId,
			tokenSummary.grant.props,
		),
	)
	if (!orgAccess) throw unauthorized('Invalid API token.', true)
	const requestUrl = new URL(input.request.url)
	const orgHint = requestUrl.searchParams.get('org')
	const isCliTokenExchange =
		apiRoutePathSegments(requestUrl.pathname).join('/') === 'v1/tokens/device'
	if (orgAccess.mode === 'all' && isCliTokenExchange) {
		orgBinding = await runOnD1Primary(async () => {
			const db = input.env.APP_DB
			const personId = authContext.user.userId
			const homeId = personalOrgIdForPerson(authContext.user)
			const orgs = await listOrgsForPerson(db, personId)
			const eligible = await loadOrgBindingsForSlugs(
				db,
				personId,
				orgs.map((org) => org.slug),
				{ excluded: new Set() },
			)
			const homeSlug = orgs.find((org) => org.id === homeId)?.slug
			return (
				(homeSlug ? eligible.get(homeSlug) : undefined) ??
				eligible.values().next().value ??
				null
			)
		})
	} else if (orgAccess.mode === 'selected' && isCliTokenExchange) {
		throw new ApiError({
			status: 400,
			code: 'invalid_request',
			message: 'This workspace connection cannot be exchanged for a CLI token.',
		})
	} else if (orgAccess.mode !== 'single' || orgHint) {
		const result = await runOnD1Primary(() =>
			resolveCallOrg({
				db: input.env.APP_DB,
				personId: authContext.user.userId,
				claim: orgAccess,
				explicitOrg: orgHint,
			}),
		)
		if ('code' in result)
			throw new ApiError({
				status: 400,
				code: result.code,
				message: callOrgErrorMessages[result.code],
				...('orgs' in result ? { details: { orgs: result.orgs } } : {}),
			})
		orgBinding = result.binding
	}
	if (!orgBinding) {
		recordKnownTokenDenial(
			input,
			'cli_token_principal_denied',
			authContext.user.email,
		)
		throw unauthorized(
			'Access token is not bound to an org you can access.',
			true,
			personalOrgIdForPerson(authContext.user),
		)
	}
	const profile = await resolveOAuthGrantProfile(input.env.APP_DB, {
		orgId: orgBinding.org.id,
		personId: authContext.user.userId,
		grantProps: tokenSummary.grant.props,
	})
	if (profile && 'error' in profile) {
		recordKnownTokenDenial(
			input,
			'cli_token_principal_denied',
			authContext.user.email,
		)
		throw unauthorized(
			profile.error,
			true,
			personalOrgIdForPerson(authContext.user),
		)
	}
	return createApiInvocationContext({
		env: input.env,
		callerContext: {
			...createMcpCallerContext({
				baseUrl: input.appOrigin,
				source: { kind: 'cli' },
				executionOrigin: 'interactive',
				user: authContext.user,
				oauthClientId: tokenSummary.grant.clientId,
				orgAccessMode: orgAccess.mode,
				orgBinding,
				...profile,
			}),
			user: authContext.user,
			...(tokenSummary.grantId &&
			tokenSummary.userId === authContext.user.userId
				? {
						liveOAuthGrant: {
							id: tokenSummary.grantId,
							userId: authContext.user.userId,
							clientId: tokenSummary.grant.clientId,
							issuedAt: tokenSummary.createdAt * 1000,
							expiresAt: tokenSummary.expiresAt * 1000,
						},
					}
				: {}),
		},
		principal: {
			kind: 'mcp-oauth',
			orgAccess,
			profileId: profile?.profileId ?? null,
			expiresAtUnix: tokenSummary.expiresAt,
			grantScopes,
		},
		waitUntil: input.waitUntil,
	})
}

function leaseDenied(message: string, details?: { reason: 'clock_skew' }) {
	return new ApiError({
		status: 401,
		code: 'execution_context_lease_invalid',
		message,
		details,
	})
}

function leaseRejectionMessage(code: string) {
	switch (code) {
		case 'lease_ended':
			return 'This run lease has ended on the execution context session, so it can no longer call Kody (lease_ended). Retry the run if it ended unexpectedly.'
		case 'revoked':
			return 'This execution context was revoked, so its run lease is no longer valid (revoked). Re-register or reconnect the execution context.'
		case 'clock_skew':
			return 'Execution context hop rejected because the signed request was outside the 60-second window (clock_skew). Retry the run. If this keeps happening, sync the runner system clock and retry.'
		case 'bad_signature':
			return 'Execution context hop rejected because its signature did not match the registered context key (bad_signature). Reconnect or re-register the execution context.'
		case 'replay':
			return 'Execution context hop rejected because its request nonce was already used (replay). Retry the run.'
		default:
			return `Execution context hop rejected by session validation (${code}). Retry the run or reconnect the execution context.`
	}
}

function classifyLeaseValidationError(
	error: unknown,
	transient: ReturnType<typeof classifyTransientDurableObjectError>,
): {
	reason: 'session_overloaded' | 'session_timeout' | 'session_error'
	message: string
} {
	if (transient === 'overloaded') {
		return {
			reason: 'session_overloaded',
			message:
				'The execution context session is temporarily overloaded and could not validate this hop (session_overloaded). Retry the run; if this persists, reduce concurrent runs on this context.',
		}
	}
	if (isDeadlineExceededError(error)) {
		return {
			reason: 'session_timeout',
			message:
				'The execution context session timed out while validating this hop (session_timeout). Retry the run or check the execution context status.',
		}
	}
	return {
		reason: 'session_error',
		message:
			'The execution context session failed while validating this hop (session_error). Retry the run or reconnect the execution context.',
	}
}

const reportedEndedRunLimit = 512
const reportedEndedRuns = new Set<string>()

function reportExecutionContextHopLeaseRejection(input: {
	reason: string
	message: string
	runId: string
	ecid?: string
	path: string
	cause?: unknown
	leaseRun?: LeaseRunDiagnostic
}) {
	if (input.reason === 'lease_ended') {
		if (reportedEndedRuns.has(input.runId)) return
		reportedEndedRuns.add(input.runId)
		if (reportedEndedRuns.size > reportedEndedRunLimit) {
			const oldest = reportedEndedRuns.values().next().value
			if (oldest !== undefined) reportedEndedRuns.delete(oldest)
		}
	}
	const rawCause =
		input.cause instanceof Error
			? input.cause.message
			: input.cause !== undefined
				? String(input.cause)
				: null
	const sentryError = new Error(
		`Execution context hop lease validation failed (${input.reason}): ${rawCause ?? input.message}`,
		input.cause !== undefined ? { cause: input.cause } : undefined,
	)
	sentryError.name = 'ExecutionContextHopLeaseRejected'
	Sentry.withScope((scope) => {
		scope.setTag('execution_context_hop_rejection', input.reason)
		if (input.ecid) scope.setTag('execution_context_id', input.ecid)
		if (input.leaseRun) {
			scope.setTag('execution_context_run_missing', input.leaseRun.rowMissing)
			if (input.leaseRun.outcome) {
				scope.setTag('execution_context_run_outcome', input.leaseRun.outcome)
			}
			if (input.leaseRun.failureReason) {
				scope.setTag(
					'execution_context_run_failure_reason',
					input.leaseRun.failureReason,
				)
			}
		}
		scope.setContext('execution_context_hop', {
			ecid: input.ecid ?? null,
			runId: input.runId,
			path: input.path,
			reason: input.reason,
			rawCause,
			...input.leaseRun,
		})
		Sentry.captureException(sentryError)
	})
}

const knownRunLeases = new Map<string, RunAccessLease>()
const knownRunLeaseLimit = 512

function rememberRunLease(lease: RunAccessLease) {
	const key = `${lease.ecid}:${lease.runId}`
	knownRunLeases.delete(key)
	knownRunLeases.set(key, {
		ecid: lease.ecid,
		runId: lease.runId,
		orgId: lease.orgId,
		profileId: lease.profileId ?? null,
		requester: { userId: lease.requester.userId },
	})
	if (knownRunLeases.size > knownRunLeaseLimit) {
		const oldest = knownRunLeases.keys().next().value
		if (oldest !== undefined) knownRunLeases.delete(oldest)
	}
}

/**
 * A run on an execution context calling back into Kody (CapabilityProxy and
 * package graph only). The context signs the request; its session checks
 * the signature, nonce, and that `runId` holds a live lease. The requester's
 * account, org binding, and access to the context are then re-read fresh, so
 * a lease never outlives the access it was granted under.
 */
async function authenticateWithExecutionContextLease(input: {
	request: Request
	env: Env
	appOrigin: string
	waitUntil: (promise: Promise<unknown>) => void
	runId: string
	serverTiming?: Array<ServerTimingEntry>
	onHopDiagnostic?: (binding: HopDiagnosticBinding) => void
}): Promise<ApiInvocationContext> {
	const url = new URL(input.request.url)
	const signature = parseEcpSignatureHeader(
		input.request.headers.get(ecpSignatureHeader),
	)
	if (!signature) {
		throw leaseDenied(`Send ${ecpSignatureHeader} with ${ecpRunHeader}.`)
	}
	const body = new Uint8Array(await input.request.clone().arrayBuffer())
	const session = sessionStub(input.env, signature.ec)
	const bodySha256 = await sha256Base64Url(body)
	// A run's requester, org, and profile never change, so once this isolate
	// has seen the run, its D1 access read starts alongside the session check.
	// Its result is used only after the session accepts this call.
	const known = knownRunLeases.get(`${signature.ec}:${input.runId}`)
	const earlyTiming = input.serverTiming
		? ([] as Array<ServerTimingEntry>)
		: undefined
	const earlyAccess = known
		? loadExecutionContextRunAccess(input.env, known, earlyTiming)
		: undefined
	// Awaited below once the session accepts, which surfaces any failure.
	earlyAccess?.catch(() => {})
	let verdict: Awaited<ReturnType<typeof session.authorizeRunCall>>
	try {
		verdict = await pushServerTiming(input.serverTiming, 'lease', () =>
			withDeadline(
				{
					label: 'execution_context.authorize_run_call',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				async () =>
					await session.authorizeRunCall({
						runId: input.runId,
						signature,
						method: input.request.method,
						pathAndQuery: `${url.pathname}${url.search}`,
						bodySha256,
					}),
			),
		)
	} catch (error) {
		const transient = classifyTransientDurableObjectError(error)
		const classified = classifyLeaseValidationError(error, transient)
		if (!transient) {
			reportExecutionContextHopLeaseRejection({
				reason: classified.reason,
				message: classified.message,
				runId: input.runId,
				ecid: signature.ec,
				path: url.pathname,
				cause: error,
			})
		}
		throw new ApiError({
			status: 503,
			code: 'execution_context_unavailable',
			message: classified.message,
			cause: error,
		})
	}
	if (!verdict.ok) {
		if (verdict.code === 'lease_ended') {
			if (verdict.owner?.runId === input.runId && input.onHopDiagnostic) {
				input.onHopDiagnostic({
					owner: verdict.owner,
					leaseRejection: verdict.code,
					leaseRun: verdict.leaseRun,
				})
			} else {
				console.info({
					event: 'execution_context_hop_lease_ended',
					runId: input.runId,
					executionContextId: signature.ec,
					leaseRun: verdict.leaseRun,
				})
			}
		}
		const message = leaseRejectionMessage(verdict.code)
		if (verdict.code === 'clock_skew') {
			console.warn('execution-context-hop-clock-skew', {
				requestId: currentApiRequestId(),
				path: url.pathname,
				signatureAgeAtRejectionMs: Date.now() - signature.ts,
			})
			throw leaseDenied(message, { reason: verdict.code })
		}
		if (verdict.code !== 'lease_ended' || !verdict.normalCompletion) {
			reportExecutionContextHopLeaseRejection({
				reason: verdict.code,
				message,
				runId: input.runId,
				ecid: signature.ec,
				path: url.pathname,
				...(verdict.code === 'lease_ended' && { leaseRun: verdict.leaseRun }),
			})
		}
		throw leaseDenied(message)
	}
	const { lease } = verdict
	if (lease.runId === input.runId) {
		input.onHopDiagnostic?.({
			owner: {
				runId: lease.runId,
				orgId: lease.orgId,
				requesterId: lease.requester.userId,
			},
		})
	}
	input.serverTiming?.push({
		name: 'lease_session',
		durationMs: verdict.sessionMs,
	})
	rememberRunLease(lease)
	const accessLost = async (message: string) => {
		input.waitUntil(
			withDeadline(
				{
					label: 'execution_context.end_leases',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					session.endLeases({
						userIds: [lease.requester.userId],
						reason: 'access_lost',
					}),
			).catch((error: unknown) => {
				reportHandledError('execution_context.end_leases', error)
			}),
		)
		return new ApiError({
			status: 403,
			code: 'execution_context_access_lost',
			message,
		})
	}
	const access = await pushServerTiming(
		input.serverTiming,
		'run_access',
		async () => {
			if (!earlyAccess || !known || !sameRunAccess(known, lease)) {
				return loadExecutionContextRunAccess(
					input.env,
					lease,
					input.serverTiming,
				)
			}
			try {
				return await earlyAccess
			} finally {
				if (earlyTiming) input.serverTiming?.push(...earlyTiming)
			}
		},
	)
	if (!access.ok) {
		throw await accessLost(
			access.reason === 'requester'
				? 'The requester of this run can no longer use Kody.'
				: access.reason === 'org'
					? 'The requester of this run no longer has access to its org.'
					: 'The requester of this run no longer has access to this execution context.',
		)
	}
	const { authContext, orgBinding, context, profileChain } = access
	if (
		lease.profileId &&
		(profileChain?.at(-1)?.id !== lease.profileId ||
			profileStatus(profileChain, new Date().toISOString()) !== 'active')
	) {
		throw new ApiError({
			status: 403,
			code: 'execution_context_access_lost',
			message:
				'The profile this run acts as, or a parent profile, is revoked or expired.',
		})
	}
	const scopes = lease.callerScopes as ReadonlyArray<OrgPermission> | null
	const identity = {
		operatorUserId: context.operator_user_id,
		requesterUserId: authContext.user.userId,
	}
	const byOperator = isOperatorContextRun(identity)
	return createApiInvocationContext({
		env: input.env,
		callerContext: {
			...createMcpCallerContext({
				baseUrl: input.appOrigin,
				source: {
					kind: 'execution-context-run',
					ecid: lease.ecid,
					runId: lease.runId,
					enablementId: lease.enablementId ?? null,
					enablementRevision: lease.enablementRevision,
				},
				executionOrigin: 'interactive',
				user: authContext.user,
				profileId: lease.profileId ?? null,
				profileChain: profileChain?.map((row) => row.id) ?? null,
				orgBinding,
				scopes,
				contextRunByOperator: byOperator,
			}),
			user: authContext.user,
		},
		principal: {
			kind: 'execution-context-run',
			ecid: lease.ecid,
			runId: lease.runId,
			deadline: lease.deadline,
			scopes: lease.callerScopes,
			runtime: lease.runtime,
			byOperator,
			callMap: credentialCallMapFromJson(lease.credentials),
			...(lease.packages ? { packages: lease.packages } : {}),
			...(lease.automationHandler
				? { automationHandler: lease.automationHandler }
				: {}),
			...(lease.automationPackageName
				? { automationPackageName: lease.automationPackageName }
				: {}),
		},
		waitUntil: input.waitUntil,
	})
}

/**
 * Authenticate an Open API request and build the invocation context.
 *
 * Default path: scoped `kody_at_` API tokens (scopes + idle TTL). When
 * `allowMcpOauth` is true (local-execute HTTP surfaces only), a valid MCP /
 * CLI OAuth access token for this app origin is accepted with the full MCP
 * grant — no API-token scope checks. Account gates match `/mcp`: verified
 * email, not suspended, not deleting, and the credential must postdate the
 * last password change. Throws `ApiError` (401/403).
 */
export async function authenticateApiRequest(
	input: Parameters<typeof authenticateApiRequestInternal>[0],
): Promise<ApiInvocationContext> {
	const ctx = await authenticateApiRequestInternal(input)
	input.waitUntil(
		recordClientVersion({
			env: input.backgroundEnv ?? input.env,
			headers: input.request.headers,
			surface: 'api',
			userId: () => ctx.callerContext.user.userId,
		}),
	)
	return ctx
}

async function authenticateApiRequestInternal(input: {
	request: Request
	env: Env
	/**
	 * The env for writes the request does not wait for (client version
	 * telemetry, an API token's deferred last-used time), when `env` carries a
	 * database made for this request's checks. Such a database stops serving
	 * the checks once it has written, and the telemetry recorder remembers
	 * what it wrote by database, so both need the one that outlives the
	 * request.
	 */
	backgroundEnv?: Env
	appOrigin: string
	waitUntil: (promise: Promise<unknown>) => void
	/**
	 * When true, accept a valid MCP OAuth access token (CLI `kody login`) for
	 * CapabilityProxy / package-graph. Keep false for every other Open API
	 * route so OAuth stays out of the general credential class (ADR 0053/0055).
	 */
	allowMcpOauth?: boolean
	/**
	 * When true, accept an execution context lease (`Kody-ECP-Run` plus
	 * `Kody-ECP-Signature`) instead of a bearer. CapabilityProxy and package
	 * graph only.
	 */
	allowExecutionContextLease?: boolean
	onHopDiagnostic?: (binding: HopDiagnosticBinding) => void
	/** Optional request-scoped Server-Timing collector for auth phases. */
	serverTiming?: Array<ServerTimingEntry>
}): Promise<ApiInvocationContext> {
	const runId = input.request.headers.get(ecpRunHeader)
	if (runId) {
		if (!input.allowExecutionContextLease) {
			throw leaseDenied(
				'Execution context runs can only call CapabilityProxy and package graph routes.',
			)
		}
		return authenticateWithExecutionContextLease({ ...input, runId })
	}
	const token = readBearerApiToken(input.request.headers.get('Authorization'))
	if (!token) {
		throw unauthorized(
			'Authentication required. Send Authorization: Bearer <Kody API token>.',
			false,
		)
	}
	if (parseApiToken(token)) {
		const orgHint = new URL(input.request.url).searchParams.get('org')
		return authenticateWithApiToken({
			token,
			request: input.request,
			env: input.env,
			...(input.backgroundEnv ? { backgroundEnv: input.backgroundEnv } : {}),
			appOrigin: input.appOrigin,
			waitUntil: input.waitUntil,
			orgHint,
		})
	}
	if (input.allowMcpOauth) {
		return authenticateWithMcpOauth({
			token,
			request: input.request,
			env: input.env,
			appOrigin: input.appOrigin,
			waitUntil: input.waitUntil,
		})
	}
	throw unauthorized('Invalid API token.', true)
}
