// effect-edge: MCP capability handler must return a Promise
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpUser } from '#mcp/capabilities/meta/require-user.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { createUnresolvedSecretMessage } from '#mcp/secrets/unresolved-secret.ts'
import { secretPageOrgSlugFromCaller } from '#mcp/secrets/package-approval-url.ts'
import { parseSecretNameOrPlaceholder } from '#mcp/secrets/placeholders.ts'
import { attestedPackageStampFromCaller } from '#worker/credentials/package-stamp.ts'
import { resolveCredential } from '#worker/credentials/resolve-credential.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import {
	anySealedTokenDomain,
	jwtSignMayFillAnyHost,
	jwtSignSendToHostRequiredDate,
	sealToken,
	sealedTokenMinter,
	sealedTokenDomainForUrl,
} from '#worker/credentials/sealed-token.ts'
import { secretScopeValues } from '#mcp/secrets/types.ts'
import {
	inferJwtSignSendToHost,
	isJwtSignAnyHostCallerGrandfathered,
	jwtSignAnyHostEventKinds,
	jwtSignNewAnyHostCallerCutoffDate,
	type JwtSignAnyHostCaller,
	recordJwtSignAnyHostEvent,
} from '#worker/credentials/jwt-sign-any-host.ts'
import {
	jwtAlgorithms,
	jwtKeyEncodings,
	signJwtWithSecret,
} from './jwt-signing.ts'

const jwtAlgorithmSchema = z.enum(jwtAlgorithms)
const jwtKeyEncodingSchema = z.enum(jwtKeyEncodings)

const jwtClaimsSchema = z.record(z.string(), z.unknown())

const jwtSignInputSchema = z.object({
	private_key_secret_name: z
		.string()
		.min(1)
		.describe(
			'Saved signing-key secret name, or an opaque {{secret:…}} ref from packageSecrets.get. PEM private key (PKCS#8, PKCS#1 RSA, or SEC1 EC) for RS*, PS*, ES*, and EdDSA, or HMAC key material for HS*.',
		),
	private_key_secret_scope: z
		.enum(secretScopeValues)
		.optional()
		.describe(
			'Optional secret scope. When omitted, Kody checks accessible scopes in precedence order.',
		),
	private_key_json_field: z
		.string()
		.min(1)
		.optional()
		.describe(
			'Optional JSON object field containing the signing key, for example "private_key" for service-account JSON.',
		),
	algorithm: jwtAlgorithmSchema.default('RS256'),
	key_encoding: jwtKeyEncodingSchema
		.optional()
		.describe(
			'HMAC key encoding when algorithm is HS256, HS384, or HS512. Defaults to base64 (DoorDash Drive signing_secret). Not valid for RS*, PS*, ES*, or EdDSA.',
		),
	send_to_host: z
		.string()
		.min(1)
		.optional()
		.describe(
			`Host the sealed JWT will be sent to, for example "api.github.com". The sealed JWT then fills only on that host's registrable domain. Required when the "aud" claim is not an https URL, starting ${jwtSignSendToHostRequiredDate}.`,
		),
	header: z
		.record(z.string(), z.unknown())
		.optional()
		.describe(
			'Optional JWT header fields. "alg" must match the requested algorithm when provided.',
		),
	claims: jwtClaimsSchema.describe('JWT claims to sign.'),
})

export const jwtSignCapability = defineDomainCapability(
	capabilityDomainNames.secrets,
	{
		name: 'secretJwtSign',
		contextRuns: 'deny',
		orgPermission: 'secret:use',
		description: `Sign a JWT with a key stored in a saved secret without revealing the key or the JWT. The returned jwt is a sealed handle: put it in a fetch header or body to the domain of an https aud claim or of send_to_host and Kody fills the signed JWT there. Pass send_to_host when aud is not an https URL; starting ${jwtSignSendToHostRequiredDate} (America/Denver) a call with neither is refused. A token endpoint's access_token comes back sealed the same way. HMAC algorithms (HS256, HS384, HS512) use key material from the secret; RS*, PS*, ES*, and EdDSA use a PEM private key (PKCS#8, PKCS#1 RSA, or SEC1 EC). This generic primitive only signs caller-provided header and claims; package or execute code should perform any OAuth token exchange separately.`,
		keywords: [
			'jwt',
			'sign',
			'signing key',
			'private key',
			'hmac',
			'hs256',
			'rs256',
			'ps256',
			'es256',
			'ecdsa',
			'eddsa',
			'ed25519',
			'service account',
			'oauth',
			'doordash',
		],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: jwtSignInputSchema,
		outputSchema: z.object({
			jwt: z.string(),
			algorithm: jwtAlgorithmSchema,
			warning: z
				.string()
				.optional()
				.describe(
					`Deprecation notice when the sealed JWT may fill on any host. Pass send_to_host to bind it; starting ${jwtSignSendToHostRequiredDate} the call is refused instead.`,
				),
		}),
		handler: (args, ctx) =>
			runEdge(
				Effect.fn('jwt-sign.secretJwtSign')(function* () {
					yield* Effect.try({
						try: () => requireMcpUser(ctx.callerContext),
						catch: (error) => error,
					})
					const { packageStamp, storageContext } =
						attestedPackageStampFromCaller({
							storageContext: ctx.callerContext.storageContext,
						})
					const referenced = yield* Effect.try({
						try: () =>
							parseSecretNameOrPlaceholder(
								args.private_key_secret_name,
								'private_key_secret_name',
							),
						catch: (error) => error,
					})
					const secretName = referenced.name
					const secretScope =
						args.private_key_secret_scope ?? referenced.scope ?? undefined
					const secretUserId = ownerIdFromCaller(ctx.callerContext)
					const resolved = yield* legacy('resolveCredential', () =>
						resolveCredential({
							env: ctx.env,
							orgId: secretUserId,
							actor: ctx.callerContext.request,
							packageStamp,
							baseUrl: ctx.callerContext.baseUrl,
							credential: {
								use: 'secret',
								name: secretName,
								scope: secretScope,
								storageContext,
								orgSlug: secretPageOrgSlugFromCaller(ctx.callerContext),
							},
						}),
					)
					if (!resolved.found || typeof resolved.value !== 'string') {
						// Missing or scope-unavailable secrets are caller-clearable
						// (wrong name/runtime). Keep them off Sentry via McpCallerError.
						return yield* Effect.fail(
							new McpCallerError(
								yield* legacy('createUnresolvedSecretMessage', () =>
									createUnresolvedSecretMessage({
										env: ctx.env,
										userId: secretUserId,
										name: secretName,
										scope: secretScope,
										storageContext,
										baseUrl: ctx.callerContext.baseUrl,
									}),
								),
							),
						)
					}

					const audienceDomains = yield* Effect.try({
						try: () => sealedJwtDomains(args.claims, args.send_to_host),
						catch: (error) => error,
					})
					const binding = audienceDomains.length
						? { domains: audienceDomains }
						: yield* bindAnyHostJwt({
								env: ctx.env,
								caller: {
									ownerId: secretUserId,
									packageId: packageStamp?.packageId ?? '',
								},
							})
					const jwt = yield* signJwtWithSecret(resolved.value, {
						algorithm: args.algorithm,
						keyEncoding: args.key_encoding,
						jsonField: args.private_key_json_field,
						header: args.header,
						claims: args.claims,
					})
					const exp =
						typeof args.claims.exp === 'number' ? args.claims.exp : null
					const expiresInSeconds =
						exp === null
							? null
							: exp - Math.floor((yield* Clock.currentTimeMillis) / 1000)
					return {
						jwt: yield* legacy('sealToken', () =>
							sealToken({
								env: ctx.env,
								value: jwt,
								to: {
									org: secretUserId,
									binding: ctx.credentialClientBinding ?? null,
									domains: binding.domains,
									source: 'jwt-sign',
									mintedWith: [
										sealedTokenMinter({
											secret: secretName,
											scope: resolved.scope ?? secretScope ?? 'user',
											hosts: resolved.allowedHosts,
											storageContext,
										}),
									],
									...(binding.anyHostPackageId === undefined
										? {}
										: { anyHostPackageId: binding.anyHostPackageId }),
								},
								expiresInSeconds,
							}),
						),
						algorithm: args.algorithm,
						...(binding.warning ? { warning: binding.warning } : {}),
					}
				})(),
			),
	},
)

export const secretJwtSignAnyHostWarning = `Deprecated: this sealed JWT may fill on any host because the "aud" claim is not an https URL and send_to_host was not passed. Pass send_to_host (for example "api.example.com"). Starting ${jwtSignSendToHostRequiredDate} (America/Denver), secretJwtSign refuses this call.`

export const secretJwtSignSendToHostRequiredMessage = `secretJwtSign needs send_to_host (for example "api.example.com") when the "aud" claim is not an https URL. Since ${jwtSignSendToHostRequiredDate} a sealed JWT no longer fills on any host. Pass the host this JWT is sent to as send_to_host.`

export const secretJwtSignNewAnyHostCallerMessage = `secretJwtSign needs send_to_host (for example "api.example.com") when the "aud" claim is not an https URL. A sealed JWT that fills on any host is deprecated: only callers that used it before ${jwtSignNewAnyHostCallerCutoffDate} keep it, until ${jwtSignSendToHostRequiredDate}. Pass the host this JWT is sent to as send_to_host.`

function secretJwtSignInferredHostWarning(host: string) {
	return `send_to_host was not passed, so Kody bound this sealed JWT to the domain of ${host}, the only domain this caller's earlier any-host JWTs were sent to. Pass send_to_host: "${host}" to make it explicit.`
}

/**
 * Seal target for a JWT with neither an https `aud` nor `send_to_host`
 * (kody-hq/kody#4456). Before the required date only grandfathered callers
 * (pairs seen before the new-caller cutoff)
 * get an any-host JWT; from then a caller whose any-host JWTs all went to
 * one registrable domain is bound there, and any other is refused.
 */
const bindAnyHostJwt = Effect.fn('jwt-sign.bindAnyHostJwt')(function* (input: {
	env: CapabilityContext['env']
	caller: JwtSignAnyHostCaller
}): Effect.fn.Return<
	{
		domains: Array<string>
		anyHostPackageId?: string
		warning?: string
	},
	unknown
> {
	const { env, caller } = input
	if (!jwtSignMayFillAnyHost(yield* Clock.currentTimeMillis)) {
		const host = yield* legacy('inferJwtSignSendToHost', () =>
			inferJwtSignSendToHost({ env, caller }),
		)
		const domain = host ? sealedTokenDomainForUrl(`https://${host}`) : null
		if (!host || !domain) {
			recordJwtSignAnyHostEvent({
				env,
				kind: jwtSignAnyHostEventKinds.refused,
				caller,
			})
			return yield* Effect.fail(
				new McpCallerError(secretJwtSignSendToHostRequiredMessage),
			)
		}
		recordJwtSignAnyHostEvent({
			env,
			kind: jwtSignAnyHostEventKinds.inferred,
			caller,
		})
		return {
			domains: [domain],
			warning: secretJwtSignInferredHostWarning(host),
		}
	}
	if (
		!(yield* legacy('isJwtSignAnyHostCallerGrandfathered', () =>
			isJwtSignAnyHostCallerGrandfathered({ env, caller }),
		))
	) {
		recordJwtSignAnyHostEvent({
			env,
			kind: jwtSignAnyHostEventKinds.refused,
			caller,
		})
		return yield* Effect.fail(
			new McpCallerError(secretJwtSignNewAnyHostCallerMessage),
		)
	}
	recordJwtSignAnyHostEvent({
		env,
		kind: jwtSignAnyHostEventKinds.sealed,
		caller,
	})
	return {
		domains: [anySealedTokenDomain],
		anyHostPackageId: caller.packageId,
		warning: secretJwtSignAnyHostWarning,
	}
})

function sealedJwtDomains(
	claims: Record<string, unknown>,
	sendToHost: string | undefined,
) {
	const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
	const urls = audiences.filter(
		(aud): aud is string => typeof aud === 'string' && /^https:\/\//i.test(aud),
	)
	const domains = urls.flatMap((url) => {
		const domain = sealedTokenDomainForUrl(url)
		return domain ? [domain] : []
	})
	if (sendToHost === undefined) return domains
	const host = sendToHost.trim()
	const hostDomain = /^[a-z0-9.-]+$/i.test(host)
		? sealedTokenDomainForUrl(`https://${host}`)
		: null
	if (!hostDomain) {
		throw new McpCallerError(
			`send_to_host must be a bare host such as "api.example.com".`,
		)
	}
	return [...domains, hostDomain]
}
