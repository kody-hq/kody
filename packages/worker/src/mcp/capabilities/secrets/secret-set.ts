// effect-edge: MCP capability handler must return a Promise
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	entitlementEmailForOwner,
	ownerIdFromCaller,
} from '#worker/request-context/owner-id.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpUser } from '#mcp/capabilities/meta/require-user.ts'
import { orgAuditWriterFromCaller } from '#worker/orgs/org-audit.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { assertPackageCanAccessResolvedSecret } from '#mcp/secrets/package-access.ts'
import { secretPageOrgSlugFromCaller } from '#mcp/secrets/package-approval-url.ts'
import { resolveCallerSecretAuthority } from '#mcp/secrets/secret-authority.ts'
import {
	findSecret,
	readSecretMetadata,
	saveSecret,
	updateSecret,
	updateUserSecretForPackage,
} from '#mcp/secrets/service.ts'
import { secretScopeValues } from '#mcp/secrets/types.ts'
import {
	containsSealedToken,
	packageSealedTokenRefusal,
} from '#worker/credentials/sealed-token.ts'
import { authorizeSecretSet } from './authorize-secret.ts'
import { resolvePackageScopedSecretWriteContext } from './package-scoped-secret-write.ts'
import {
	applyCredentialFieldsOnly,
	optInCredentialInputFields,
	planOptInCredentialFields,
	toSaveSecretCredential,
} from './secret-set-opt-in.ts'
import { saveSealedTokenSecret } from './secret-set-sealed.ts'
import { secretMetadataSchema, toSecretCapabilityOutput } from './shared.ts'

const secretSetInputSchema = z
	.object({
		name: z.string().min(1).describe('Secret name to create or update.'),
		value: z
			.string()
			.min(1)
			.optional()
			.describe(
				'Secret value to persist. Required when creating a secret. Optional on updates that only change description or expires_at. Write-only and must never be returned to the caller. A sealed token (kody-sealed.…) is refused here; pass it as sealed_token.',
			),
		sealed_token: z
			.string()
			.min(1)
			.optional()
			.describe(
				'A sealed token this run received, e.g. the {{integration-token:kody-sealed.…}} access_token a token exchange returned. Kody opens it and saves the real token as this user-scope Key, which code never sees. The Key goes only to the hosts the token was minted for (the token endpoint host plus the filling credentials\' exact approved hosts), in a header or the body. Use instead of value; scope must be "user". With login_exchange, a sealed refresh_token is saved as a login credential instead, refreshed by Kody across runs. Not available to package code. Refuses a token from another run, an expired one, and a signed JWT.',
			),
		description: z
			.string()
			.optional()
			.describe('Optional human-readable description of the secret.'),
		expires_at: z
			.string()
			.nullable()
			.optional()
			.describe(
				'Optional UTC ISO expiry (or YYYY-MM-DD). Null or empty clears expiry. Omit on update to leave the existing expiry unchanged.',
			),
		scope: z
			.enum(secretScopeValues)
			.describe(
				"Storage scope that owns the secret: 'user' (owner-level Key of this org), 'package' (bound to one package), or 'session'. A 'user' or 'package' Key reads scope 'org' in credentialList and credential(key).scope; 'personal' there means a personal credential granted to the org.",
			),
		package_id: z
			.string()
			.trim()
			.min(1)
			.optional()
			.describe(
				"With scope 'package': the saved package (id from packageList or search, in this org) that owns the secret, so only that package can use it. Needs the same secret create/write permission as the website. Package code may only name its own package; omit it there to use the running package.",
			),
		...optInCredentialInputFields,
	})
	.superRefine((value, ctx) => {
		if (value.sealed_token !== undefined) {
			const conflicting = (
				['value', 'provider', 'inject', 'placement', 'kind', 'hosts'] as const
			).filter((field) => value[field] !== undefined)
			if (conflicting.length > 0) {
				ctx.addIssue({
					code: 'custom',
					message: `sealed_token sets the value, hosts, and placement from the sealed token; drop ${conflicting.join(', ')}.`,
					path: ['sealed_token'],
				})
			}
			return
		}
		if (
			(typeof value.value !== 'string' || value.value.length === 0) &&
			value.description === undefined &&
			value.expires_at === undefined &&
			value.provider === undefined &&
			value.inject === undefined &&
			value.placement === undefined &&
			value.kind === undefined &&
			value.hosts === undefined &&
			value.login_exchange === undefined
		) {
			ctx.addIssue({
				code: 'custom',
				message:
					'Provide a secret value, or a description / expires_at / provider / inject / placement update for an existing secret.',
				path: ['value'],
			})
		}
	})

export const secretSetCapability = defineDomainCapability(
	capabilityDomainNames.secrets,
	{
		name: 'secretSet',
		contextRuns: 'deny',
		orgPermission: ['secret:write', 'secret:create'],
		description:
			'Create or update a stored secret reference for the signed-in user. Use this for API keys, PATs, webhook HMAC secrets, and other static credentials already available inside trusted execution. Do not persist OAuth access or refresh tokens of a connection here — `/connect/oauth` and `createAuthenticatedFetch` / `integrationTokenRefresh` write those on the connection. To keep a long-lived token a token exchange returned sealed (e.g. the Plaid access_token from /item/public_token/exchange), pass it as `sealed_token` instead of `value`: Kody saves the real token, bound to the hosts it was minted for, and code never sees it (from execute, not package code: a package keeps a token it refreshes as a `login` credential used through `credential(key)`). Optional expires_at is a UTC ISO timestamp or YYYY-MM-DD; null clears expiry. Updates that only change description or expiry may omit value. Optional `placement` sets which request parts placeholders may fill (headers, query, path, body; null = anywhere); new credentials default to headers-only. Distinct from `inject` (scoped credential() client). The gateway enforces placement; query, path, and body fill only after the owner opts in on the credential page, because the host may store the value. Changing inject or widening placement is website-only from execute (hosted or --local), package, and app code. When the value has to come from the user (you do not have it), do not ask for it in chat and do not call secretSet: send a prefilled `/connect/secret-set` link (`guide:connect_secret`) and wait for the user to confirm they saved it. Its URL params are `name` (required), `description`, `allowedHosts` (comma-separated), `expiresAt`, `scope` (`user` or `package`), `packageId` (required for scope=package), and `allowedPackages`. The same link rotates a stored value. Host use is authorized through secret policy approvals. Saved secrets are consumed in outbound `fetch` calls by placeholder, e.g. `{{secret:name}}`, resolved only for approved hosts.',
		keywords: [
			'secret',
			'persist',
			'store',
			'api key',
			'pat',
			'credential',
			'expires',
			'expiry',
			'placement',
			'sealed token',
			'token exchange',
		],
		readOnly: false,
		idempotent: false,
		destructive: false,
		// Zod (not z.toJSONSchema): wrapper parse_input → McpCallerError (KODY-8T).
		inputSchema: secretSetInputSchema,
		outputSchema: secretMetadataSchema,
		handler: (parsed, ctx) =>
			runEdge(
				Effect.fn('secret-set.secretSet')(function* () {
					yield* Effect.try({
						try: () => requireMcpUser(ctx.callerContext),
						catch: (error) => error,
					})
					const { authorityPackageId, storageContext: callerStorageContext } =
						resolveCallerSecretAuthority({
							storageContext: ctx.callerContext.storageContext,
						})
					if (
						authorityPackageId &&
						(parsed.sealed_token !== undefined ||
							(parsed.value !== undefined && containsSealedToken(parsed.value)))
					) {
						return yield* Effect.fail(
							new McpCallerError(packageSealedTokenRefusal),
						)
					}
					if (parsed.sealed_token !== undefined && parsed.scope !== 'user') {
						return yield* Effect.fail(
							new McpCallerError(
								'sealed_token saves a user-scope Key; set scope to "user".',
							),
						)
					}
					const storageContext = yield* resolvePackageScopedSecretWriteContext(
						ctx,
						{
							scope: parsed.scope,
							packageId: parsed.package_id,
							authorityPackageId,
							storageContext: callerStorageContext,
						},
					)
					yield* authorizeSecretSet(ctx, {
						name: parsed.name,
						scope: parsed.scope,
						storageContext,
					})
					if (parsed.sealed_token !== undefined) {
						const { saved, report } = yield* saveSealedTokenSecret(ctx, {
							name: parsed.name,
							sealedToken: parsed.sealed_token,
							loginExchange: parsed.login_exchange,
							description: parsed.description,
							expiresAt: parsed.expires_at,
							userEmail: entitlementEmailForOwner(
								ctx.callerContext,
								ownerIdFromCaller(ctx.callerContext),
							),
							storageContext,
						})
						return { ...toSecretCapabilityOutput(saved), ...report }
					}
					const optIn = yield* planOptInCredentialFields(ctx, {
						input: parsed,
						authorityPackageId,
					})
					if (optIn.mode === 'fields-only') {
						const report = yield* applyCredentialFieldsOnly(ctx, optIn)
						const metadata = yield* legacy('readSecretMetadata', () =>
							readSecretMetadata({
								env: ctx.env,
								userId: ownerIdFromCaller(ctx.callerContext),
								scope: parsed.scope,
								name: parsed.name,
								storageContext,
							}),
						)
						return { ...toSecretCapabilityOutput(metadata), ...report }
					}
					let saved
					const value = parsed.value
					if (parsed.scope === 'user' && authorityPackageId) {
						if (parsed.expires_at !== undefined) {
							return yield* Effect.fail(
								new McpCallerError(
									'Package runtimes cannot change user secret expiry. Set expires_at from the account page or secretSet outside a package.',
								),
							)
						}
						if (typeof value !== 'string' || value.length === 0) {
							return yield* Effect.fail(
								new McpCallerError(
									'Package runtimes must supply a secret value when updating a user secret.',
								),
							)
						}
						const existing = yield* legacy('findSecret', () =>
							findSecret({
								env: ctx.env,
								userId: ownerIdFromCaller(ctx.callerContext),
								name: parsed.name,
								scope: 'user',
								storageContext,
							}),
						)
						if (!existing.found) {
							return yield* Effect.fail(
								new McpCallerError(
									'Package runtimes cannot create user-scoped secrets. Create the secret from the account page and approve the package first.',
								),
							)
						}
						yield* legacy('assertPackageCanAccessResolvedSecret', () =>
							assertPackageCanAccessResolvedSecret({
								env: ctx.env,
								baseUrl: ctx.callerContext.baseUrl,
								orgSlug: secretPageOrgSlugFromCaller(ctx.callerContext),
								userId: ownerIdFromCaller(ctx.callerContext),
								storageContext,
								authorityPackageId,
								secretName: parsed.name,
								resolved: existing,
								intent: 'mutate',
							}),
						)
						saved = yield* legacy('updateUserSecretForPackage', () =>
							updateUserSecretForPackage({
								env: ctx.env,
								audit: orgAuditWriterFromCaller(ctx.env, ctx.callerContext),
								userId: ownerIdFromCaller(ctx.callerContext),
								userEmail: entitlementEmailForOwner(
									ctx.callerContext,
									ownerIdFromCaller(ctx.callerContext),
								),
								packageId: authorityPackageId,
								name: parsed.name,
								value,
								description: parsed.description,
							}),
						)
					} else if (typeof value === 'string' && value.length > 0) {
						saved = yield* legacy('saveSecret', () =>
							saveSecret({
								env: ctx.env,
								audit:
									parsed.scope === 'user'
										? orgAuditWriterFromCaller(ctx.env, ctx.callerContext)
										: null,
								userId: ownerIdFromCaller(ctx.callerContext),
								userEmail: entitlementEmailForOwner(
									ctx.callerContext,
									ownerIdFromCaller(ctx.callerContext),
								),
								scope: parsed.scope,
								name: parsed.name,
								value,
								description: parsed.description ?? '',
								expiresAt: parsed.expires_at,
								storageContext,
								baseUrl: ctx.callerContext.baseUrl,
								...(optIn.mode === 'with-value'
									? { credential: toSaveSecretCredential(ctx, optIn) }
									: {}),
							}),
						)
					} else {
						saved = yield* legacy('updateSecret', () =>
							updateSecret({
								env: ctx.env,
								audit:
									parsed.scope === 'user'
										? orgAuditWriterFromCaller(ctx.env, ctx.callerContext)
										: null,
								userId: ownerIdFromCaller(ctx.callerContext),
								scope: parsed.scope,
								name: parsed.name,
								description: parsed.description,
								expiresAt: parsed.expires_at,
								storageContext,
							}),
						)
					}
					const output = toSecretCapabilityOutput(saved)
					return optIn.mode === 'with-value'
						? { ...output, ...optIn.report }
						: output
				})(),
			),
	},
)
