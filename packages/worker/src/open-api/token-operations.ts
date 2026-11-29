import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { z } from 'zod'
import {
	apiTokenScopeDescriptions,
	apiTokenScopeIncludes,
	apiTokenScopes,
	type ApiTokenScope,
} from '#worker/api-tokens/scopes.ts'
import {
	apiTokenIdleTtlDescription,
	apiTokenLifetimeAliasNames,
	apiTokenPolicy,
	getApiTokenRecord,
	listApiTokens,
	mintApiToken,
	resolveApiTokenLifetime,
	revokeApiToken,
	rotateApiToken,
	toApiTokenView,
	type ApiTokenOrgBinding,
} from '#worker/api-tokens/service.ts'
import { redeemCliCredentialBootstrap } from '#worker/api-tokens/cli-credential-bootstrap.ts'
import type { ApiInvocationContext } from './context.ts'
import { ApiError, invalidRequest, notFound } from './errors.ts'
import {
	parseNativeInput,
	requireTokenPrincipal,
	type NativeApiOperationDefinition,
} from './native-operation-helpers.ts'
import type { NativeApiOperationId } from './operations.ts'
import {
	ProfileTokenError,
	resolveProfileTokenTarget,
} from '#worker/profiles/tokens.ts'
import { loadProfileChain } from '#worker/profiles/store.ts'
import {
	createProfile,
	requireProfilesCaller,
	revokeProfile,
} from '#worker/profiles/service.ts'
import type { RequestedProfileGrant } from '#worker/profiles/rules.ts'
import {
	isOrgPermission,
	type OrgPermission,
} from '@kody-internal/shared/org-permissions.ts'
const scopeSchema = z.enum(
	apiTokenScopes as [ApiTokenScope, ...Array<ApiTokenScope>],
)

const scopeListDescription = Object.entries(apiTokenScopeDescriptions)
	.map(([scope, description]) => `\`${scope}\`: ${description}`)
	.join('\n')

const tokenIdSchema = z
	.string()
	.min(1)
	.describe('API token id (the part after `kody_at_` and before `_`).')

const orgBindingSchema = z.enum(['org', 'user'] as const)

const tokenViewSchema = z.object({
	id: z.string(),
	name: z.string(),
	org_id: z
		.string()
		.describe(
			'For org-bound tokens: the fixed org id. For user-owned tokens: the personal org id (placeholder; each request picks an org via `?org=`).',
		),
	org_binding: orgBindingSchema.describe(
		'`org`: fixed to org_id. `user`: person-owned; pass `?org=<slug>` on each request (default personal org). Membership/grants are checked live.',
	),
	scopes: z.array(scopeSchema),
	status: z.enum(['active', 'expired', 'revoked']),
	idle_ttl_seconds: z.number().int(),
	expires_at: z
		.string()
		.describe('Sliding expiry. Each successful request pushes it forward.'),
	max_expires_at: z
		.string()
		.describe('Absolute expiry. The token never outlives it.'),
	created_via: z.string(),
	created_at: z.string(),
	last_used_at: z.string().nullable(),
	rotated_at: z.string().nullable(),
	revoked_at: z.string().nullable(),
	profile_id: z
		.string()
		.nullable()
		.describe(
			'Profile this token acts as (guide:profiles), or null when it acts as you.',
		),
})

export const tokenSecretViewSchema = tokenViewSchema.extend({
	token: z
		.string()
		.describe(
			'The bearer token. Shown once; Kody stores only a hash. Send it as `Authorization: Bearer <token>`.',
		),
	token_type: z.literal('Bearer'),
})

export const emptyInputSchema = z.object({}).strict()

const lifetimeAliasSchema = z.enum(
	apiTokenLifetimeAliasNames as [string, ...Array<string>],
)

export const tokenCreateInputSchema = z
	.object({
		name: z
			.string()
			.min(1)
			.max(apiTokenPolicy.maxNameLength)
			.describe('Label shown in token lists, e.g. `kody-cli on laptop`.'),
		scopes: z
			.array(scopeSchema)
			.min(1)
			.describe(
				`Org-permission scopes to grant. There is no write-implies-read hierarchy. A token can only mint tokens with scopes it holds.\n${scopeListDescription}`,
			),
		org_binding: orgBindingSchema
			.optional()
			.describe(
				'`org` (default): bind to the current request org. `user`: person-owned token; each call picks an org with `?org=<slug>` (default personal). Existing org-bound tokens stay unchanged.',
			),
		profile: z
			.string()
			.min(1)
			.max(64)
			.optional()
			.describe(
				'Removed: connection profiles no longer exist. Passing it fails; use profile_id.',
			),
		profile_id: z
			.string()
			.min(1)
			.max(64)
			.optional()
			.describe(
				'Bind the token to one of your profiles (guide:profiles), so every request with it acts as that profile: it reaches only what you, the profile, and every parent profile allow. A profile-bound caller may only name itself or a sub-profile, and its own profile is the default. The token never outlives the profile chain. Profiles experiment only.',
			),
		lifetime: lifetimeAliasSchema
			.optional()
			.describe(
				'Required unless idle_ttl_seconds and max_lifetime_seconds are both set. `short` = 1h idle / 24h max. `long` = 14d idle / 3mo max. Single-task agents should use `short`.',
			),
		idle_ttl_seconds: z
			.number()
			.int()
			.min(apiTokenPolicy.minIdleTtlSeconds)
			.max(apiTokenPolicy.maxIdleTtlSeconds)
			.optional()
			.describe(
				'Seconds without use before the token expires. Required with max_lifetime_seconds when lifetime is omitted.',
			),
		max_lifetime_seconds: z
			.number()
			.int()
			.min(apiTokenPolicy.minIdleTtlSeconds)
			.max(apiTokenPolicy.maxMaxLifetimeSeconds)
			.optional()
			.describe(
				'Absolute lifetime cap in seconds. Required with idle_ttl_seconds when lifetime is omitted.',
			),
	})
	.strict()

const tokenListInputSchema = z
	.object({
		include_inactive: z
			.boolean()
			.optional()
			.describe('Include expired and revoked tokens (kept for 7 days).'),
	})
	.strict()

/**
 * `tokenList` / `tokenGet` return `id`. Accept that field as an alias for
 * `token_id` on revoke/rotate/get so MCP `api` callers need not rename.
 * HTTP path params still use `{token_id}`; keep that name in the schema.
 */
const tokenIdInputSchema = z
	.object({
		token_id: tokenIdSchema
			.optional()
			.describe('API token id (path param on `/v1/tokens/{token_id}`).'),
		id: tokenIdSchema
			.optional()
			.describe(
				'Alias for `token_id` (same value as `tokenList` / `tokenGet` output `id`).',
			),
	})
	.strict()
	.superRefine((value, ctx) => {
		if (!value.token_id && !value.id) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: 'Provide token_id or id.',
			})
		}
		if (value.token_id && value.id && value.token_id !== value.id) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: 'token_id and id must match when both are set.',
			})
		}
	})

/** Normalize `token_id` / `id` alias after tokenIdInputSchema parse. */
function resolveTokenIdInput(input: {
	token_id?: string
	id?: string
}): string {
	return input.token_id ?? input.id!
}

const tokenRevokeOutputSchema = z.object({
	id: z.string(),
	revoked: z.literal(true),
})

function userIdOf(ctx: ApiInvocationContext) {
	return ctx.callerContext.user.userId
}

/**
 * Rotating returns a fresh secret for the target, so a token may only rotate
 * another token it could have minted: every target scope held, and no later
 * absolute expiry.
 */
const assertCallerMayRotate = Effect.fn('open-api.assertCallerMayRotate')(
	function* (ctx: ApiInvocationContext, tokenId: string) {
		if (ctx.principal.kind !== 'token') return
		const caller = ctx.principal.token
		if (caller.id === tokenId) return
		const target = yield* legacy('open-api.getApiTokenRecord', () =>
			getApiTokenRecord({
				db: ctx.env.APP_DB,
				userId: userIdOf(ctx),
				tokenId,
			}),
		)
		if (!target) return
		const missing = target.scopes.filter(
			(scope) => !apiTokenScopeIncludes(caller.scopes, scope),
		)
		const outlives =
			Date.parse(target.max_expires_at) > Date.parse(caller.max_expires_at)
		const profileEscalation =
			caller.profile_id != null &&
			!(yield* profileTokenWithin(ctx, {
				callerProfileId: caller.profile_id,
				targetProfileId: target.profile_id ?? null,
			}))
		if (missing.length === 0 && !outlives && !profileEscalation) return
		return yield* Effect.fail(
			new ApiError({
				status: 403,
				code: 'insufficient_scope',
				message: profileEscalation
					? 'This profile-bound API token can only rotate tokens for its own profile or its sub-profiles.'
					: missing.length > 0
						? `This API token cannot rotate a token with scopes it does not hold: ${missing.join(', ')}.`
						: 'This API token cannot rotate a token that outlives it.',
				details: { missing_scopes: missing },
			}),
		)
	},
)

/** Whether `targetProfileId` is the caller's profile or a sub-profile of it. */
const profileTokenWithin = Effect.fn('open-api.profileTokenWithin')(function* (
	ctx: ApiInvocationContext,
	input: { callerProfileId: string; targetProfileId: string | null },
) {
	const { targetProfileId } = input
	if (!targetProfileId) return false
	if (targetProfileId === input.callerProfileId) return true
	const orgId = ctx.callerContext.request?.org.id
	if (!orgId) return false
	const chain = yield* legacy('open-api.loadProfileChain', () =>
		loadProfileChain(ctx.env.APP_DB, {
			orgId,
			profileId: targetProfileId,
		}),
	)
	return chain.some((row) => row.id === input.callerProfileId)
})

const rotateOrThrow = Effect.fn('open-api.rotateOrThrow')(function* (
	ctx: ApiInvocationContext,
	tokenId: string,
) {
	yield* assertCallerMayRotate(ctx, tokenId)
	const rotated = yield* legacy('open-api.rotateApiToken', () =>
		rotateApiToken({
			db: ctx.env.APP_DB,
			userId: userIdOf(ctx),
			tokenId,
		}),
	)
	if (!rotated)
		return yield* Effect.fail(
			notFound(`Active API token "${tokenId}" not found.`),
		)
	return rotated
})

const revokeOrThrow = Effect.fn('open-api.revokeOrThrow')(function* (
	ctx: ApiInvocationContext,
	tokenId: string,
) {
	const revoked = yield* legacy('open-api.revokeApiToken', () =>
		revokeApiToken({
			db: ctx.env.APP_DB,
			userId: userIdOf(ctx),
			tokenId,
		}),
	)
	if (!revoked)
		return yield* Effect.fail(
			notFound(`Active API token "${tokenId}" not found.`),
		)
	return { id: tokenId, revoked: true as const }
})

const ttlDescription = apiTokenIdleTtlDescription()

const profileHandoffInputSchema = z
	.object({
		name: z
			.string()
			.min(1)
			.max(63)
			.describe(
				'Name for the new sub-profile (lowercase letters, digits, dashes).',
			),
		parent_profile_id: z
			.string()
			.min(1)
			.optional()
			.describe(
				'Parent profile id. Defaults to the calling profile; a person-level caller may omit it for a top-level profile.',
			),
		expires_at: z
			.string()
			.datetime()
			.optional()
			.describe(
				'When the sub-profile expires. Capped by every parent profile.',
			),
		grants: z
			.array(
				z.object({
					resource_type: z.string().min(1),
					resource_id: z.string().min(1),
					permissions: z
						.array(z.string().refine(isOrgPermission, 'Unknown permission'))
						.min(1),
				}),
			)
			.max(50)
			.optional()
			.describe(
				'Snapshot grants for the sub-profile. Each must be held by you and by every parent profile.',
			),
		scopes: tokenCreateInputSchema.shape.scopes,
		lifetime: lifetimeAliasSchema
			.optional()
			.describe(
				'Handoff token lifetime. Defaults to `short` (1h idle / 24h max), still capped by the profile chain.',
			),
		token_name: z
			.string()
			.min(1)
			.max(apiTokenPolicy.maxNameLength)
			.optional()
			.describe('Label for the handoff token. Defaults to `handoff <name>`.'),
	})
	.strict()

export const tokenOperationDefinitions: Record<
	Extract<NativeApiOperationId, `token${string}`> | 'profileHandoff',
	NativeApiOperationDefinition
> = {
	tokenList: {
		summary: 'List API tokens',
		description: `List this account's API tokens (metadata only; token values are never returned after mint). ${ttlDescription}`,
		inputSchema: tokenListInputSchema,
		outputSchema: z.object({ tokens: z.array(tokenViewSchema) }),
		readOnly: true,
		handler: Effect.fn('open-api.tokenList')(function* (
			params: unknown,
			ctx: ApiInvocationContext,
		) {
			const input = parseNativeInput(tokenListInputSchema, params)
			return {
				tokens: yield* legacy('open-api.listApiTokens', () =>
					listApiTokens({
						db: ctx.env.APP_DB,
						userId: userIdOf(ctx),
						includeInactive: input.include_inactive ?? false,
					}),
				),
			}
		}),
	},
	tokenCreate: {
		summary: 'Mint a scoped API token',
		description: `Mint a scoped API token for this account. The token value is returned once. ${ttlDescription} A token-authenticated caller can only grant scopes it holds and cannot outlive its own max_expires_at.`,
		inputSchema: tokenCreateInputSchema,
		outputSchema: tokenSecretViewSchema,
		readOnly: false,
		handler: Effect.fn('open-api.tokenCreate')(function* (
			params: unknown,
			ctx: ApiInvocationContext,
		) {
			const input = parseNativeInput(tokenCreateInputSchema, params)
			const lifetime = resolveApiTokenLifetime({
				lifetime: input.lifetime,
				idleTtlSeconds: input.idle_ttl_seconds,
				maxLifetimeSeconds: input.max_lifetime_seconds,
			})
			const parent =
				ctx.principal.kind === 'token'
					? {
							scopes: ctx.principal.token.scopes,
							maxExpiresAt: ctx.principal.token.max_expires_at,
							profileId: ctx.principal.token.profile_id ?? null,
						}
					: undefined
			const request = ctx.callerContext.request
			const callerProfileId = request?.credential.profileId ?? null
			if (input.profile !== undefined) {
				return yield* Effect.fail(
					invalidRequest(
						'Connection profiles were removed. Bind the token to a profile with profile_id (see profileList), or call profileHandoff.',
					),
				)
			}
			const targetProfileId = input.profile_id ?? callerProfileId
			let profileTarget: { maxExpiresAt: string | null } | null = null
			if (targetProfileId) {
				if (!request)
					return yield* Effect.fail(
						invalidRequest('Profile tokens need a request.'),
					)
				if (input.org_binding === 'user') {
					return yield* Effect.fail(
						invalidRequest(
							'A profile token is bound to the profile\'s org; omit org_binding or pass "org".',
						),
					)
				}
				profileTarget = yield* legacy(
					'open-api.resolveProfileTokenTarget',
					() =>
						resolveProfileTokenTarget({
							db: ctx.env.APP_DB,
							request,
							profileId: targetProfileId,
						}),
				).pipe(
					Effect.mapError((error) => {
						if (error instanceof ProfileTokenError) {
							return new ApiError({
								status: error.status,
								code:
									error.status === 404
										? 'not_found'
										: error.status === 409
											? 'invalid_request'
											: 'insufficient_scope',
								message: error.message,
							})
						}
						return error
					}),
				)
			}
			const orgBinding: ApiTokenOrgBinding =
				input.org_binding === 'user' ? 'user' : 'org'
			if (
				orgBinding === 'user' &&
				ctx.principal.kind === 'token' &&
				ctx.principal.token.org_binding === 'org'
			) {
				return yield* Effect.fail(
					new ApiError({
						status: 403,
						code: 'insufficient_scope',
						message:
							'An org-bound API token cannot mint a user-owned token. Use an MCP session (cliCredentialBootstrap) or a user-owned parent token.',
					}),
				)
			}
			return yield* legacy('open-api.mintApiToken', () =>
				mintApiToken({
					db: ctx.env.APP_DB,
					userId: userIdOf(ctx),
					orgId: ctx.callerContext.request?.org.id ?? userIdOf(ctx),
					orgBinding,
					name: input.name,
					scopes: input.scopes,
					idleTtlSeconds: lifetime.idleTtlSeconds,
					maxLifetimeSeconds: lifetime.maxLifetimeSeconds,
					createdVia: ctx.principal.kind === 'token' ? 'api' : 'mcp-api',
					...(parent ? { parent } : {}),
					...(ctx.principal.kind === 'token'
						? { excludeTokenId: ctx.principal.token.id }
						: {}),
					profileId: targetProfileId,
					profileMaxExpiresAt: profileTarget?.maxExpiresAt ?? null,
				}),
			)
		}),
	},
	tokenGetCurrent: {
		summary: 'Describe the calling token',
		description:
			'Return the calling API token: scopes, sliding expiry, and absolute expiry. Needs no scope. Use it to check how long a token has left.',
		inputSchema: emptyInputSchema,
		outputSchema: tokenViewSchema,
		readOnly: true,
		handler: Effect.fn('open-api.tokenGetCurrent')(function* (
			params: unknown,
			ctx: ApiInvocationContext,
		) {
			parseNativeInput(emptyInputSchema, params)
			return toApiTokenView(requireTokenPrincipal(ctx))
		}),
	},
	tokenRotateCurrent: {
		summary: 'Rotate the calling token',
		description:
			'Replace the calling token with a new value. The old value stops working immediately; scopes and max_expires_at are unchanged. Needs no scope.',
		inputSchema: emptyInputSchema,
		outputSchema: tokenSecretViewSchema,
		readOnly: false,
		handler: Effect.fn('open-api.tokenRotateCurrent')(function* (
			params: unknown,
			ctx: ApiInvocationContext,
		) {
			parseNativeInput(emptyInputSchema, params)
			return yield* rotateOrThrow(ctx, requireTokenPrincipal(ctx).id)
		}),
	},
	tokenRevokeCurrent: {
		summary: 'Revoke the calling token',
		description:
			'Revoke the calling token immediately (for example when a local session ends). Needs no scope.',
		inputSchema: emptyInputSchema,
		outputSchema: tokenRevokeOutputSchema,
		readOnly: false,
		handler: Effect.fn('open-api.tokenRevokeCurrent')(function* (
			params: unknown,
			ctx: ApiInvocationContext,
		) {
			parseNativeInput(emptyInputSchema, params)
			return yield* revokeOrThrow(ctx, requireTokenPrincipal(ctx).id)
		}),
	},
	tokenGet: {
		summary: 'Get an API token',
		description: 'Return one API token by id (metadata only).',
		inputSchema: tokenIdInputSchema,
		outputSchema: tokenViewSchema,
		readOnly: true,
		handler: Effect.fn('open-api.tokenGet')(function* (
			params: unknown,
			ctx: ApiInvocationContext,
		) {
			const input = parseNativeInput(tokenIdInputSchema, params)
			const tokenId = resolveTokenIdInput(input)
			const record = yield* legacy('open-api.getApiTokenRecord', () =>
				getApiTokenRecord({
					db: ctx.env.APP_DB,
					userId: userIdOf(ctx),
					tokenId,
				}),
			)
			if (!record)
				return yield* Effect.fail(notFound(`API token "${tokenId}" not found.`))
			return toApiTokenView(record)
		}),
	},
	tokenRotate: {
		summary: 'Rotate an API token',
		description:
			'Replace an active token with a new value. The old value stops working immediately; scopes and max_expires_at are unchanged. A token-authenticated caller can only rotate tokens whose scopes it holds and that do not outlive it.',
		inputSchema: tokenIdInputSchema,
		outputSchema: tokenSecretViewSchema,
		readOnly: false,
		handler: Effect.fn('open-api.tokenRotate')(function* (
			params: unknown,
			ctx: ApiInvocationContext,
		) {
			const input = parseNativeInput(tokenIdInputSchema, params)
			return yield* rotateOrThrow(ctx, resolveTokenIdInput(input))
		}),
	},
	tokenRevoke: {
		summary: 'Revoke an API token',
		description:
			'Revoke an API token immediately. Accepts `token_id` or `id` (from tokenList).',
		inputSchema: tokenIdInputSchema,
		outputSchema: tokenRevokeOutputSchema,
		readOnly: false,
		handler: Effect.fn('open-api.tokenRevoke')(function* (
			params: unknown,
			ctx: ApiInvocationContext,
		) {
			const input = parseNativeInput(tokenIdInputSchema, params)
			return yield* revokeOrThrow(ctx, resolveTokenIdInput(input))
		}),
	},
	profileHandoff: {
		summary: 'Hand a sub-agent its own sub-profile and token',
		description:
			'Create a sub-profile (ADR 0092) and mint a token bound to it in one step, for handing work to a sub-agent. The sub-profile gets only the grants you list, capped by every parent profile; the token expires no later than the profile chain. Called as a person without parent_profile_id it creates a top-level profile. If minting fails, Kody tries to revoke the new profile.',
		inputSchema: profileHandoffInputSchema,
		outputSchema: z.object({
			profile: z.object({
				id: z.string(),
				name: z.string(),
				parent_profile_id: z.string().nullable(),
				effective_expires_at: z.string().nullable(),
			}),
			token: tokenSecretViewSchema,
		}),
		readOnly: false,
		handler: Effect.fn('open-api.profileHandoff')(function* (
			params: unknown,
			ctx: ApiInvocationContext,
		) {
			const input = parseNativeInput(profileHandoffInputSchema, params)
			const caller = yield* legacy('open-api.requireProfilesCaller', () =>
				requireProfilesCaller({
					env: ctx.env,
					callerContext: ctx.callerContext,
				}),
			)
			const profile = yield* legacy('open-api.createProfile', () =>
				createProfile(caller, {
					name: input.name,
					parentProfileId:
						input.parent_profile_id ??
						ctx.callerContext.request?.credential.profileId ??
						null,
					expiresAt: input.expires_at ?? null,
					grants: (input.grants ?? []).map((grant) => ({
						resourceType:
							grant.resource_type as RequestedProfileGrant['resourceType'],
						resourceId: grant.resource_id,
						permissions: grant.permissions as Array<OrgPermission>,
					})),
				}),
			)
			const token = yield* tokenOperationDefinitions.tokenCreate
				.handler(
					{
						name: input.token_name ?? `handoff ${profile.name}`,
						scopes: input.scopes,
						lifetime: input.lifetime ?? 'short',
						profile_id: profile.id,
					},
					ctx,
				)
				.pipe(
					Effect.tapCause(() =>
						legacy('open-api.revokeProfileRollback', () =>
							revokeProfile(caller, { profileId: profile.id }),
						).pipe(
							Effect.tapError((rollbackError) =>
								Effect.sync(() =>
									reportHandledError(
										'api_token.revoke_profile_rollback',
										rollbackError,
									),
								),
							),
							Effect.ignore,
						),
					),
				)
			return {
				profile: {
					id: profile.id,
					name: profile.name,
					parent_profile_id: profile.parentProfileId,
					effective_expires_at: profile.effectiveExpiresAt,
				},
				token,
			}
		}),
	},
}

export const bootstrapRedeemInputSchema = z
	.object({
		code: z
			.string()
			.min(1)
			.describe(
				'One-shot `kody_bc_…` bootstrap code from `cliCredentialBootstrap`.',
			),
		lifetime: lifetimeAliasSchema
			.optional()
			.describe(
				'Optional. Omit for the lifetime the code was minted for (default 14d idle / 3mo max, like `kody login`). `short` = 1h idle / 24h max. Cannot exceed what the code authorized.',
			),
		idle_ttl_seconds: z
			.number()
			.int()
			.min(apiTokenPolicy.minIdleTtlSeconds)
			.max(apiTokenPolicy.maxIdleTtlSeconds)
			.optional()
			.describe(
				'Seconds without use before the redeemed token expires. Set together with max_lifetime_seconds instead of lifetime.',
			),
		max_lifetime_seconds: z
			.number()
			.int()
			.min(apiTokenPolicy.minIdleTtlSeconds)
			.max(apiTokenPolicy.maxMaxLifetimeSeconds)
			.optional()
			.describe(
				'Absolute lifetime cap for the redeemed token in seconds. Set together with idle_ttl_seconds instead of lifetime.',
			),
	})
	.strict()

/**
 * CLI-only redeem. Rejected for MCP `api` (returns the secret into chat).
 * HTTP calls skip Bearer auth and authenticate solely by the one-shot code.
 */
export const cliCredentialBootstrapRedeemDefinition: NativeApiOperationDefinition =
	{
		summary: 'Redeem a CLI credential bootstrap code',
		description: `Exchange a one-shot \`kody_bc_…\` bootstrap code for the same \`kody_at_…\` token \`kody login\` mints (scopes and lifetime chosen when the code was minted; default the full \`kody login\` set and 14d idle / 3mo max). For \`@kodycodes/cli auth bootstrap\` only — not the MCP \`api\` tool. No Authorization header; the code is the credential. The code burns on first successful redeem. Lifetime is optional on redeem and cannot exceed what the code authorized. ${ttlDescription}`,
		inputSchema: bootstrapRedeemInputSchema,
		outputSchema: tokenSecretViewSchema.extend({
			login_org: z
				.object({ slug: z.string() })
				.nullable()
				.describe(
					'Org the minting session was in, like `kody login`. User-owned tokens pass it as ?org= on later calls.',
				),
		}),
		readOnly: false,
		handler: Effect.fn('open-api.cliCredentialBootstrapRedeemDefinition')(
			function* (params: unknown, ctx: ApiInvocationContext) {
				if (ctx.principal.kind === 'mcp') {
					return yield* Effect.fail(
						invalidRequest(
							'cliCredentialBootstrapRedeem is HTTP/CLI only. Call cliCredentialBootstrap for a one-shot code, then run `npx @kodycodes/cli auth bootstrap --code … --lifetime short` — do not redeem through MCP `api` (that would return a kody_at_ into chat).',
						),
					)
				}
				const input = parseNativeInput(bootstrapRedeemInputSchema, params)
				const redeemed = yield* legacy(
					'open-api.redeemCliCredentialBootstrap',
					() =>
						redeemCliCredentialBootstrap({
							db: ctx.env.APP_DB,
							code: input.code,
							env: ctx.env,
							lifetime: input.lifetime,
							idleTtlSeconds: input.idle_ttl_seconds,
							maxLifetimeSeconds: input.max_lifetime_seconds,
						}),
				)
				return { ...redeemed.token, login_org: redeemed.loginOrg }
			},
		),
	}
