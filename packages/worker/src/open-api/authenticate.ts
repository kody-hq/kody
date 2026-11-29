// effect-edge: authentication schedules background writes through waitUntil
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { loadProfileChain } from '#worker/profiles/store.ts'
import { profileStatus } from '#worker/profiles/rules.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import {
	parseApiToken,
	readBearerApiToken,
} from '@kody-internal/shared/api-token-format.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	authenticateApiToken,
	getApiTokenIssuedAtMs,
	slideApiTokenExpiry,
	touchApiToken,
	type ApiTokenAuthenticationFailure,
	type ApiTokenRecord,
} from '#worker/api-tokens/service.ts'
import {
	getOrgById,
	getOrgBySlug,
	loadOrgBindingForOrg,
	type OrgBinding,
} from '#worker/orgs/repo.ts'
import { cliClientIdMetadataPath } from '#worker/cli-client-metadata.ts'
import {
	buildMcpAuthContextCached,
	buildMcpUserContextFromGrantProps,
} from '#worker/mcp-auth-user-context.ts'
import { evictMcpAuthCache } from '#worker/mcp-auth-cache.ts'
import { resolveOAuthHelpers } from '#worker/oauth-helpers.ts'
import { isCredentialInvalidatedByStoredPasswordChange } from '#worker/password-change-lockout.ts'
import {
	createApiInvocationContext,
	type ApiInvocationContext,
} from './context.ts'
import { ApiError } from './errors.ts'
import { grantHasRetiredConnectionProfile } from '#worker/orgs/oauth-grant.ts'
import {
	ecpRunHeader,
	ecpSignatureHeader,
	parseEcpSignatureHeader,
	sha256Base64Url,
} from '@kody-internal/shared/execution-context-protocol/index.ts'
import { sessionStub } from '#worker/execution-contexts/store.ts'
import { isOperatorContextRun } from '#worker/execution-contexts/credential-grant.ts'
import { readClaimedGuestOrgForSlug } from '#worker/guest/guest-accounts.ts'
import { credentialCallMapFromJson } from '#worker/credentials/credential-call-map.ts'
import { loadExecutionContextRunAccess } from './execution-context-run-access.ts'

type McpOauthGrantProps = {
	userId?: unknown
	email?: unknown
	username?: unknown
	displayName?: unknown
	authTime?: unknown
	nonce?: unknown
}

type McpOauthTokenSummary = {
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
 * Blank/missing defaults to the person's personal org.
 */
export const resolveOrgBindingForUserOwnedToken = Effect.fn(
	'open-api.resolveOrgBindingForUserOwnedToken',
)(function* (input: {
	db: D1Database
	userId: string
	orgHint: string | null | undefined
}): Effect.fn.Return<OrgBinding | null, unknown> {
	const hint = input.orgHint?.trim() ?? ''
	if (!hint) {
		return yield* legacy('open-api.loadOrgBindingForOrg', () =>
			loadOrgBindingForOrg(input.db, input.userId, input.userId),
		)
	}
	const bySlug = yield* legacy('open-api.getOrgBySlug', () =>
		getOrgBySlug(input.db, hint),
	)
	if (bySlug) {
		return yield* legacy('open-api.loadOrgBindingForOrg', () =>
			loadOrgBindingForOrg(input.db, input.userId, bySlug.id),
		)
	}
	const byId = yield* legacy('open-api.getOrgById', () =>
		getOrgById(input.db, hint),
	)
	if (byId) {
		return yield* legacy('open-api.loadOrgBindingForOrg', () =>
			loadOrgBindingForOrg(input.db, input.userId, byId.id),
		)
	}
	const claimedGuestOrgId = yield* legacy(
		'open-api.readClaimedGuestOrgForSlug',
		() =>
			readClaimedGuestOrgForSlug(input.db, {
				slug: hint,
				personId: input.userId,
			}),
	)
	if (claimedGuestOrgId) {
		return yield* legacy('open-api.loadOrgBindingForOrg', () =>
			loadOrgBindingForOrg(input.db, input.userId, claimedGuestOrgId),
		)
	}
	return null
})

const resolveOrgBindingForApiTokenRecord = Effect.fn(
	'open-api.resolveOrgBindingForApiTokenRecord',
)(function* (input: {
	db: D1Database
	userId: string
	record: ApiTokenRecord
	orgHint: string | null | undefined
}): Effect.fn.Return<OrgBinding | null, unknown> {
	if (input.record.org_binding === 'user') {
		return yield* resolveOrgBindingForUserOwnedToken({
			db: input.db,
			userId: input.userId,
			orgHint: input.orgHint,
		})
	}
	const orgId = input.record.org_id.trim() || input.record.user_id
	return yield* legacy('open-api.loadOrgBindingForOrg', () =>
		loadOrgBindingForOrg(input.db, input.userId, orgId),
	)
})

const authenticateWithApiToken = Effect.fn('open-api.authenticateWithApiToken')(
	function* (input: {
		token: string
		env: Env
		appOrigin: string
		waitUntil: (promise: Promise<unknown>) => void
		orgHint?: string | null
	}): Effect.fn.Return<ApiInvocationContext, unknown> {
		const now = new Date(yield* Clock.currentTimeMillis)
		const authentication = yield* legacy('open-api.authenticateApiToken', () =>
			authenticateApiToken({
				db: input.env.APP_DB,
				token: input.token,
				now,
			}),
		)
		if (!authentication.ok) {
			return yield* Effect.fail(
				unauthorized(
					describeFailure(authentication.reason),
					true,
					authentication.record?.user_id
						? ownerIdFromStored(authentication.record.user_id)
						: undefined,
				),
			)
		}
		const { record } = authentication
		const authContext = yield* legacy(
			'open-api.buildMcpUserContextFromGrantProps',
			() =>
				buildMcpUserContextFromGrantProps(input.env, {
					userId: record.user_id,
				}),
		)
		if (!authContext)
			return yield* Effect.fail(
				unauthorized(
					'Invalid API token.',
					true,
					ownerIdFromStored(record.user_id),
				),
			)
		if (!authContext.emailVerified) {
			return yield* Effect.fail(
				new ApiError({
					status: 403,
					code: 'email_verification_required',
					message: `Your account email address is not verified, so API access is disabled. Verify it from ${input.appOrigin}/account.`,
					meteringUserId: personalOrgIdForPerson(authContext.user),
				}),
			)
		}
		if (authContext.suspended) {
			return yield* Effect.fail(
				new ApiError({
					status: 403,
					code: 'account_suspended',
					message:
						'This account is suspended, so API access is disabled. Contact the operator of this Kody deployment to appeal.',
					meteringUserId: personalOrgIdForPerson(authContext.user),
				}),
			)
		}
		if (
			isCredentialInvalidatedByStoredPasswordChange({
				issuedAtMs: getApiTokenIssuedAtMs(record),
				storedPasswordChangedAt: authContext.passwordChangedAt,
			})
		) {
			return yield* Effect.fail(
				unauthorized(
					'API token predates a password change. Mint a new one.',
					true,
					personalOrgIdForPerson(authContext.user),
				),
			)
		}
		const slid = slideApiTokenExpiry(record, now)
		if (slid) {
			input.waitUntil(
				runEdge(
					legacy('open-api.touchApiToken', () =>
						touchApiToken({ db: input.env.APP_DB, record: slid }),
					).pipe(
						Effect.tapError((error) =>
							Effect.sync(() => {
								// The request still succeeds; the token keeps its previous idle expiry.
								reportHandledError('api_token.touch', error)
							}),
						),
						Effect.ignore,
					),
				),
			)
		}
		const orgBinding = yield* resolveOrgBindingForApiTokenRecord({
			db: input.env.APP_DB,
			userId: authContext.user.userId,
			record,
			orgHint: input.orgHint,
		})
		if (!orgBinding) {
			return yield* Effect.fail(
				unauthorized(
					record.org_binding === 'user'
						? 'API token cannot access that org. Pass ?org=<slug> for an org you belong to (or have a grant in), or omit it for your personal org.'
						: 'API token is not bound to an org you can access.',
					true,
					personalOrgIdForPerson(authContext.user),
				),
			)
		}
		const profileId = record.profile_id
		return createApiInvocationContext({
			env: input.env,
			callerContext: {
				...createMcpCallerContext({
					baseUrl: input.appOrigin,
					source: { kind: 'api-token', tokenId: record.id },
					executionOrigin: 'interactive',
					user: authContext.user,
					profileId: profileId ?? null,
					profileChain: profileId
						? (yield* legacy('open-api.loadProfileChain', () =>
								loadProfileChain(input.env.APP_DB, {
									orgId: orgBinding.org.id,
									profileId,
								}),
							)).map((row) => row.id)
						: null,
					orgBinding,
					scopes: record.scopes,
				}),
				user: authContext.user,
			},
			principal: { kind: 'token', token: slid ?? record },
			waitUntil: input.waitUntil,
		})
	},
)

const authenticateWithMcpOauth = Effect.fn('open-api.authenticateWithMcpOauth')(
	function* (input: {
		token: string
		env: Env
		appOrigin: string
		waitUntil: (promise: Promise<unknown>) => void
	}): Effect.fn.Return<ApiInvocationContext, unknown> {
		const helpers = yield* legacy('open-api.resolveOAuthHelpers', () =>
			resolveOAuthHelpers<McpOauthHelpers>(input.env),
		)
		const tokenSummary = helpers
			? yield* legacy<Awaited<ReturnType<typeof helpers.unwrapToken>>>(
					'open-api.unwrapToken',
					() => helpers.unwrapToken(input.token),
				)
			: null
		const expectedCliClientId = `${new URL(input.appOrigin).origin}${cliClientIdMetadataPath}`
		if (
			!tokenSummary ||
			!mcpOauthAudienceMatches(tokenSummary.audience, input.appOrigin) ||
			tokenSummary.grant.clientId !== expectedCliClientId
		) {
			return yield* Effect.fail(unauthorized('Invalid API token.', true))
		}
		// Same one-batch read and per-isolate cache as `/mcp`: the user row and
		// org epochs are read fresh every call, roles and binding come from the
		// cache while those epochs match. Sequential reads cost one D1 round trip
		// each on every CLI and package-graph call.
		const authed = yield* legacy('open-api.buildMcpAuthContextCached', () =>
			buildMcpAuthContextCached(input.env, {
				grantProps: tokenSummary.grant.props as Record<string, unknown>,
				accessToken: input.token,
			}),
		)
		if (!authed) {
			evictMcpAuthCache(input.token)
			return yield* Effect.fail(unauthorized('Invalid API token.', true))
		}
		const { context: authContext, orgBinding } = authed
		if (!authContext.emailVerified) {
			return yield* Effect.fail(
				new ApiError({
					status: 403,
					code: 'email_verification_required',
					message: `Your account email address is not verified, so API access is disabled. Verify it from ${input.appOrigin}/account.`,
					meteringUserId: personalOrgIdForPerson(authContext.user),
				}),
			)
		}
		if (authContext.suspended) {
			return yield* Effect.fail(
				new ApiError({
					status: 403,
					code: 'account_suspended',
					message:
						'This account is suspended, so API access is disabled. Contact the operator of this Kody deployment to appeal.',
					meteringUserId: personalOrgIdForPerson(authContext.user),
				}),
			)
		}
		if (
			isCredentialInvalidatedByStoredPasswordChange({
				issuedAtMs: tokenSummary.createdAt * 1000,
				storedPasswordChangedAt: authContext.passwordChangedAt,
			})
		) {
			return yield* Effect.fail(
				unauthorized(
					'Access token predates a password change. Run kody login again.',
					true,
					personalOrgIdForPerson(authContext.user),
				),
			)
		}
		const grantScopes =
			tokenSummary.scope ??
			(Array.isArray(tokenSummary.grant.scope) ? tokenSummary.grant.scope : [])
		if (grantHasRetiredConnectionProfile(tokenSummary.grant.props)) {
			return yield* Effect.fail(
				unauthorized(
					'Access token was bound to a connection profile, which no longer exists. Run kody login again.',
					true,
					personalOrgIdForPerson(authContext.user),
				),
			)
		}
		if (!orgBinding) {
			return yield* Effect.fail(
				unauthorized(
					'Access token is not bound to an org you can access.',
					true,
					personalOrgIdForPerson(authContext.user),
				),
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
					orgBinding,
				}),
				user: authContext.user,
			},
			principal: {
				kind: 'mcp-oauth',
				expiresAtUnix: tokenSummary.expiresAt,
				grantScopes,
			},
			waitUntil: input.waitUntil,
		})
	},
)

function leaseDenied(message: string) {
	return new ApiError({
		status: 401,
		code: 'execution_context_lease_invalid',
		message,
	})
}

/**
 * A run on an execution context calling back into Kody (CapabilityProxy and
 * package graph only). The context signs the request; its session checks
 * the signature, nonce, and that `runId` holds a live lease. The requester's
 * account, org binding, and access to the context are then re-read fresh, so
 * a lease never outlives the access it was granted under.
 */
const authenticateWithExecutionContextLease = Effect.fn(
	'open-api.authenticateWithExecutionContextLease',
)(function* (input: {
	request: Request
	env: Env
	appOrigin: string
	waitUntil: (promise: Promise<unknown>) => void
	runId: string
}): Effect.fn.Return<ApiInvocationContext, unknown> {
	const signature = parseEcpSignatureHeader(
		input.request.headers.get(ecpSignatureHeader),
	)
	if (!signature) {
		return yield* Effect.fail(
			leaseDenied(`Send ${ecpSignatureHeader} with ${ecpRunHeader}.`),
		)
	}
	const url = new URL(input.request.url)
	const body = new Uint8Array(
		yield* legacy('open-api.readSignedBody', () =>
			input.request.clone().arrayBuffer(),
		),
	)
	const session = sessionStub(input.env, signature.ec)
	const bodySha256 = yield* legacy('open-api.sha256Base64Url', () =>
		sha256Base64Url(body),
	)
	const verdict = yield* legacy('execution_context.authorize_run_call', () =>
		withDeadline<Awaited<ReturnType<typeof session.authorizeRunCall>>>(
			{
				label: 'execution_context.authorize_run_call',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				session.authorizeRunCall({
					runId: input.runId,
					signature,
					method: input.request.method,
					pathAndQuery: `${url.pathname}${url.search}`,
					bodySha256,
				}),
		),
	)
	if (!verdict.ok) {
		return yield* Effect.fail(
			leaseDenied(
				verdict.code === 'lease_ended'
					? 'This run has ended, so it can no longer call Kody.'
					: `Execution context request rejected (${verdict.code}).`,
			),
		)
	}
	const { lease } = verdict
	const accessLost = (message: string) => {
		input.waitUntil(
			runEdge(
				legacy('execution_context.end_leases', () =>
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
					),
				).pipe(
					Effect.tapError((error) =>
						Effect.sync(() =>
							reportHandledError('execution_context.end_leases', error),
						),
					),
					Effect.ignore,
				),
			),
		)
		return new ApiError({
			status: 403,
			code: 'execution_context_access_lost',
			message,
		})
	}
	const access = yield* loadExecutionContextRunAccess(input.env, lease)
	if (!access.ok) {
		return yield* Effect.fail(
			accessLost(
				access.reason === 'requester'
					? 'The requester of this run can no longer use Kody.'
					: access.reason === 'org'
						? 'The requester of this run no longer has access to its org.'
						: 'The requester of this run no longer has access to this execution context.',
			),
		)
	}
	const { authContext, orgBinding, context, profileChain } = access
	if (
		lease.profileId &&
		(profileChain?.at(-1)?.id !== lease.profileId ||
			profileStatus(
				profileChain,
				new Date(yield* Clock.currentTimeMillis).toISOString(),
			) !== 'active')
	) {
		return yield* Effect.fail(
			new ApiError({
				status: 403,
				code: 'execution_context_access_lost',
				message:
					'The profile this run acts as, or a parent profile, is revoked or expired.',
			}),
		)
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
		},
		waitUntil: input.waitUntil,
	})
})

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
export const authenticateApiRequest = Effect.fn(
	'open-api.authenticateApiRequest',
)(function* (input: {
	request: Request
	env: Env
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
}): Effect.fn.Return<ApiInvocationContext, unknown> {
	const runId = input.request.headers.get(ecpRunHeader)
	if (runId) {
		if (!input.allowExecutionContextLease) {
			return yield* Effect.fail(
				leaseDenied(
					'Execution context runs can only call CapabilityProxy and package graph routes.',
				),
			)
		}
		return yield* authenticateWithExecutionContextLease({ ...input, runId })
	}
	const token = readBearerApiToken(input.request.headers.get('Authorization'))
	if (!token) {
		return yield* Effect.fail(
			unauthorized(
				'Authentication required. Send Authorization: Bearer <Kody API token>.',
				false,
			),
		)
	}
	if (parseApiToken(token)) {
		const orgHint = new URL(input.request.url).searchParams.get('org')
		return yield* authenticateWithApiToken({
			token,
			env: input.env,
			appOrigin: input.appOrigin,
			waitUntil: input.waitUntil,
			orgHint,
		})
	}
	if (input.allowMcpOauth) {
		return yield* authenticateWithMcpOauth({
			token,
			env: input.env,
			appOrigin: input.appOrigin,
			waitUntil: input.waitUntil,
		})
	}
	return yield* Effect.fail(unauthorized('Invalid API token.', true))
})
