import { recordMintedToken } from '#worker/credentials/legacy-fill-audit.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpUser,
	requireMcpRequest,
} from '#mcp/capabilities/meta/require-user.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { createUnresolvedSecretMessage } from '#worker/secrets/unresolved-secret.ts'
import { secretPageOrgSlugFromCaller } from '#worker/secrets/package-approval-url.ts'
import {
	buildIntegrationTokenPlaceholder,
	parseSecretNameOrPlaceholder,
} from '#worker/secrets/placeholders.ts'
import { attestedPackageStampFromCaller } from '#worker/credentials/package-stamp.ts'
import { resolveCredential } from '#worker/credentials/resolve-credential.ts'
import {
	sealTokenHandle,
	sealedTokenHandleSchema,
	sealedTokenMinter,
	sealedTokenDomainForUrl,
} from '#worker/credentials/sealed-token.ts'
import { secretScopeValues } from '#worker/secrets/types.ts'
import {
	inferJwtSignSendToHost,
	jwtSignAnyHostEventKinds,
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
	tokenFormat: z
		.literal('client')
		.optional()
		.describe(
			"In execute, use tokenFormat: 'client' to get a client with fetch().",
		),
	private_key_secret_name: z
		.string()
		.min(1)
		.describe(
			'Saved signing-key secret name, or a legacy opaque ref from packageSecrets.get. PEM private key (PKCS#8, PKCS#1 RSA, or SEC1 EC) for RS*, PS*, ES*, and EdDSA, or HMAC key material for HS*.',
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
			'Host the sealed JWT will be sent to, for example "api.github.com". Its registrable domain is added to the allowed destinations. Pass this when the "aud" claim is not an HTTPS URL.',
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
		description:
			'Sign caller-provided JWT header and claims using a saved secret. In execute use tokenFormat: "client" and client.fetch() to an HTTPS aud host or send_to_host; code sees neither JWT nor key. Set send_to_host if aud is not HTTPS. Without either, Kody infers the host only if the caller has a single historical destination domain, and otherwise refuses. Token endpoint access_token is sealed too. HS256, HS384 and HS512 use secret key material; RS*, PS*, ES*, EdDSA need PEM (PKCS#8, PKCS#1 RSA or SEC1 EC). Do OAuth exchange separately.',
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
			jwt: z.string().describe('Legacy sealed JWT placeholder.'),
			jwt_handle: sealedTokenHandleSchema.describe(
				'Opaque JWT handle. In scoped fetch, JSON-encode { handle: jwt_handle, placement: { kind: "bearer" } } as the x-kody-credential-client header. For a URL-encoded form use placement: { kind: "form", field: "<field>" } instead.',
			),
			algorithm: jwtAlgorithmSchema,
			warning: z
				.string()
				.optional()
				.describe(
					"Notice when Kody inferred the destination from the caller's historical fills. Pass send_to_host to make it explicit.",
				),
		}),
		async handler(args, ctx: CapabilityContext) {
			requireMcpUser(ctx.callerContext)
			const { packageStamp, storageContext } = attestedPackageStampFromCaller({
				storageContext: ctx.callerContext.storageContext,
			})
			const referenced = parseSecretNameOrPlaceholder(
				args.private_key_secret_name,
				'private_key_secret_name',
			)
			const secretName = referenced.name
			const secretScope =
				args.private_key_secret_scope ?? referenced.scope ?? undefined
			const secretUserId = requireMcpRequest(ctx.callerContext).org.id
			const resolved = await resolveCredential({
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
			})
			if (!resolved.found || typeof resolved.value !== 'string') {
				// Missing or scope-unavailable secrets are caller-clearable
				// (wrong name/runtime). Keep them off Sentry via McpCallerError.
				throw new McpCallerError(
					await createUnresolvedSecretMessage({
						env: ctx.env,
						userId: secretUserId,
						name: secretName,
						scope: secretScope,
						storageContext,
						baseUrl: ctx.callerContext.baseUrl,
					}),
				)
			}

			const audienceDomains = sealedJwtDomains(args.claims, args.send_to_host)
			const binding = audienceDomains.length
				? { domains: audienceDomains, warning: undefined }
				: await inferJwtBinding({
						env: ctx.env,
						caller: {
							ownerId: secretUserId,
							packageId: packageStamp?.packageId ?? '',
						},
					})
			const jwt = await signJwtWithSecret(resolved.value, {
				algorithm: args.algorithm,
				keyEncoding: args.key_encoding,
				jsonField: args.private_key_json_field,
				header: args.header,
				claims: args.claims,
			})
			const exp = typeof args.claims.exp === 'number' ? args.claims.exp : null
			const handle = await sealTokenHandle({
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
				},
				expiresInSeconds:
					exp === null ? null : exp - Math.floor(Date.now() / 1000),
			})
			recordMintedToken({
				env: ctx.env,
				orgId: secretUserId,
				packageId: packageStamp?.packageId,
				helper: 'secretJwtSign',
				format: args.tokenFormat === 'client' ? 'client' : 'dual',
			})
			return {
				jwt: buildIntegrationTokenPlaceholder(handle.token),
				jwt_handle: handle,
				algorithm: args.algorithm,
				...(binding.warning ? { warning: binding.warning } : {}),
			}
		},
	},
)

const secretJwtSignSendToHostRequiredMessage = `secretJwtSign needs send_to_host (for example "api.example.com") when the "aud" claim is not an https URL. Pass the host this JWT is sent to as send_to_host.`

function secretJwtSignInferredHostWarning(host: string) {
	return `send_to_host was not passed, so Kody bound this sealed JWT to the domain of ${host}, the only domain this caller's earlier any-host JWTs were sent to. Pass send_to_host: "${host}" to make it explicit.`
}

async function inferJwtBinding(input: {
	env: CapabilityContext['env']
	caller: JwtSignAnyHostCaller
}) {
	const { env, caller } = input
	const host = await inferJwtSignSendToHost({ env, caller })
	const domain = host ? sealedTokenDomainForUrl(`https://${host}`) : null
	if (!host || !domain) {
		recordJwtSignAnyHostEvent({
			env,
			kind: jwtSignAnyHostEventKinds.refused,
			caller,
		})
		throw new McpCallerError(secretJwtSignSendToHostRequiredMessage)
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
