import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { ApiInvocationContext } from './context.ts'
import { z } from 'zod'
import { mintCliLoginDeviceToken } from '#worker/api-tokens/cli-login-device-token.ts'
import { toApiTokenView } from '#worker/api-tokens/service.ts'
import { executeOperationDefinition } from './execute-operation.ts'
import { searchToolOperationDefinition } from './search-tool-operation.ts'
import { secretLocalReadDefinition } from './secret-local-read-operation.ts'
import {
	capabilityProxyCallInputSchema,
	capabilityProxyCallOutputSchema,
	capabilityProxyFeatures,
	capabilityProxyLimits,
	capabilityProxySessionOutputSchema,
	capabilityProxyUsageEntityId,
	runCapabilityProxyCall,
} from './capability-proxy.ts'
import { invalidRequest } from './errors.ts'
import { localExecutePackageGraphOperationDefinitions } from './local-execute-package-graph.ts'
import {
	parseNativeInput,
	requireLocalExecuteHttpPrincipal,
	assertContextRunRuntimePathAllowed,
	assertContextRunSpecialPathAllowed,
	type NativeApiOperationDefinition,
} from './native-operation-helpers.ts'
import type { NativeApiOperationId } from './operations.ts'
import {
	emptyInputSchema,
	cliCredentialBootstrapRedeemDefinition,
	tokenCreateInputSchema,
	tokenSecretViewSchema,
	tokenOperationDefinitions,
} from './token-operations.ts'

function capabilityProxySessionFromPrincipal(
	ctx: Parameters<NativeApiOperationDefinition['handler']>[1],
	now: number,
) {
	const principal = requireLocalExecuteHttpPrincipal(ctx)
	const user = {
		userId: ctx.callerContext.user.userId,
		email: ctx.callerContext.user.email,
	}
	const limits = {
		maxPathSegments: capabilityProxyLimits.maxPathSegments,
		maxArgs: capabilityProxyLimits.maxArgs,
		maxRequestBytes: capabilityProxyLimits.maxRequestBytes,
	}
	const features = [...capabilityProxyFeatures]
	switch (principal.kind) {
		case 'token': {
			const token = toApiTokenView(principal.token)
			return {
				scopes: token.scopes,
				expiresAt: token.expires_at,
				maxExpiresAt: token.max_expires_at,
				idleTtlSeconds: token.idle_ttl_seconds,
				user,
				features,
				limits,
			}
		}
		case 'mcp-oauth': {
			// Effective grant for these surfaces matches an `org:execute` API
			// token (full kody.* via CapabilityProxy). OIDC grant scopes are
			// identity claims, not capability scopes (ADR 0049/0055).
			const expiresAt = new Date(principal.expiresAtUnix * 1000).toISOString()
			const remainingSeconds = Math.max(
				0,
				principal.expiresAtUnix - Math.floor(now / 1000),
			)
			return {
				scopes: ['org:execute'],
				expiresAt,
				maxExpiresAt: expiresAt,
				idleTtlSeconds: remainingSeconds,
				user,
				features,
				limits,
			}
		}
		case 'execution-context-run': {
			const expiresAt = new Date(principal.deadline).toISOString()
			return {
				scopes: principal.scopes ?? ['org:execute'],
				expiresAt,
				maxExpiresAt: expiresAt,
				idleTtlSeconds: Math.max(
					0,
					Math.floor((principal.deadline - now) / 1000),
				),
				user,
				features,
				limits,
			}
		}
		default: {
			const exhaustive: never = principal
			throw new Error(
				`Unexpected local-execute principal: ${String(exhaustive)}`,
			)
		}
	}
}

const capabilityProxyOperationDefinitions: Record<
	Extract<NativeApiOperationId, `capabilityProxy${string}`>,
	NativeApiOperationDefinition
> = {
	capabilityProxySession: {
		summary: 'Open a CapabilityProxy session',
		description:
			'Preflight for local execute: confirms the bearer is valid (scoped `kody_at_` with `org:execute`, or CLI `kody login` MCP OAuth). Returns scopes, expiry, and proxy limits. Call before starting user code.',
		inputSchema: emptyInputSchema,
		outputSchema: capabilityProxySessionOutputSchema,
		readOnly: true,
		handler: Effect.fn('open-api.capabilityProxySession')(function* (
			params: unknown,
			ctx: ApiInvocationContext,
		) {
			parseNativeInput(emptyInputSchema, params)
			return capabilityProxySessionFromPrincipal(
				ctx,
				yield* Clock.currentTimeMillis,
			)
		}),
	},
	capabilityProxyCall: {
		summary: 'Proxy one kody:runtime call',
		description:
			"Run one `kody:runtime` call from a local execute venue: `path` is the runtime property path (`['kody','emailSend']`, `['kody','authenticatedFetch']`, `['kody','oauthClientCredentials']`, `['kody','mcp',server,tool]`, `['kody','packageStorageGet']`, `['workflows','create']`) and `args` the positional arguments. Behaves like the same call inside cloud execute. Authenticated fetch, OAuth client-credentials grants, and stamped packageStorage / packageSecrets hop here so OAuth tokens and secret plaintext stay on origin. Accepts a scoped API token or CLI MCP OAuth. Errors use the standard envelope; capability failures return `capability_error` with the capability's message.",
		inputSchema: capabilityProxyCallInputSchema,
		outputSchema: capabilityProxyCallOutputSchema,
		readOnly: false,
		usageEntityId: capabilityProxyUsageEntityId,
		handler: Effect.fn('open-api.capabilityProxyCall')(function* (
			params: unknown,
			ctx: ApiInvocationContext,
		) {
			requireLocalExecuteHttpPrincipal(ctx)
			const call = parseNativeInput(capabilityProxyCallInputSchema, params)
			assertContextRunRuntimePathAllowed(ctx, call.path)
			assertContextRunSpecialPathAllowed(ctx, call.path)
			return yield* runCapabilityProxyCall({ ctx, call })
		}),
	},
	capabilityProxyGatewayFetch: {
		summary: 'Stream a secret-bearing outbound fetch',
		description:
			'Native streaming hop for local execute: the request body is the outbound fetch body (raw bytes, no JSON wrapper). Hop metadata is in `X-Kody-Gateway-Url` (required), `X-Kody-Gateway-Method`, `X-Kody-Gateway-Package-Id`, `X-Kody-Gateway-Headers`, and `x-kody-secret-resolution`. A successful response is the upstream HTTP response, streamed — not `{ status, headers, bodyBase64 }`. Requires `org:execute` and a scoped API token or CLI MCP OAuth bearer. Not available as a JSON MCP `api` invoke; use `POST /v1/capability-proxy/gateway-fetch`.',
		inputSchema: emptyInputSchema,
		outputSchema: emptyInputSchema,
		readOnly: false,
		handler: Effect.fn('open-api.capabilityProxyGatewayFetch')(function* () {
			return yield* Effect.fail(
				invalidRequest(
					'capabilityProxyGatewayFetch is a streaming HTTP route only. POST /v1/capability-proxy/gateway-fetch with X-Kody-Gateway-* headers; do not invoke it as JSON.',
				),
			)
		}),
	},
}

const cliLoginDeviceTokenDefinition: NativeApiOperationDefinition = {
	summary: 'Mint a device API token from CLI login',
	description:
		'Exchange the official CLI OAuth access token from `kody login` for a user-owned `kody_at_` device token. The OAuth bearer is accepted only on this route (and on local-execute HTTP for older CLIs). The token value is returned once. Scopes are the org-permission vocabulary; the caller role still applies. Requires `lifetime` (`short` or `long`) or both idle and max seconds.',
	inputSchema: tokenCreateInputSchema.pick({
		lifetime: true,
		idle_ttl_seconds: true,
		max_lifetime_seconds: true,
		name: true,
	}),
	outputSchema: tokenSecretViewSchema.extend({
		login_org: z
			.object({
				slug: z.string(),
			})
			.nullable()
			.describe(
				'Org the CLI OAuth grant was bound to. The device token is user-owned; pass this slug as ?org= on later calls.',
			),
	}),
	readOnly: false,
	handler: Effect.fn('open-api.cliLoginDeviceTokenDefinition')(function* (
		params: unknown,
		ctx: ApiInvocationContext,
	) {
		const input = parseNativeInput(
			tokenCreateInputSchema.pick({
				lifetime: true,
				idle_ttl_seconds: true,
				max_lifetime_seconds: true,
				name: true,
			}),
			params,
		)
		return yield* legacy('open-api.mintCliLoginDeviceToken', () =>
			mintCliLoginDeviceToken({
				ctx,
				...(input.lifetime === undefined ? {} : { lifetime: input.lifetime }),
				...(input.idle_ttl_seconds === undefined
					? {}
					: { idleTtlSeconds: input.idle_ttl_seconds }),
				...(input.max_lifetime_seconds === undefined
					? {}
					: { maxLifetimeSeconds: input.max_lifetime_seconds }),
				...(input.name === undefined ? {} : { name: input.name }),
			}),
		)
	}),
}

export const nativeApiOperationDefinitions: Record<
	NativeApiOperationId,
	NativeApiOperationDefinition
> = {
	...tokenOperationDefinitions,
	cliCredentialBootstrapRedeem: cliCredentialBootstrapRedeemDefinition,
	cliLoginDeviceToken: cliLoginDeviceTokenDefinition,
	...capabilityProxyOperationDefinitions,
	...localExecutePackageGraphOperationDefinitions,
	execute: executeOperationDefinition,
	searchTool: searchToolOperationDefinition,
	secretLocalRead: secretLocalReadDefinition,
}
