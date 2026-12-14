import { entitlementEmailForOwner } from '#worker/request-context/owner-id.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpUser,
	requireMcpRequest,
} from '#mcp/capabilities/meta/require-user.ts'
import { orgAuditWriterFromCaller } from '#worker/orgs/org-audit.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { assertPackageCanAccessResolvedSecret } from '#worker/secrets/package-access.ts'
import { secretPageOrgSlugFromCaller } from '#worker/secrets/package-approval-url.ts'
import { resolveCallerSecretAuthority } from '#worker/secrets/secret-authority.ts'
import {
	findSecret,
	readSecretMetadata,
	saveSecret,
	updateSecret,
	updateUserSecretForPackage,
} from '#worker/secrets/service.ts'
import { secretScopeValues } from '#worker/secrets/types.ts'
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
import {
	hostApprovalOutputFields,
	requestedHostsSchema,
	secretHostApprovalOutput,
} from './host-approval-output.ts'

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
				'A sealed token this run received, e.g. the sealed access_token a token exchange returned. Kody opens it and saves the real token as this user-scope Key, which code never sees. The Key goes only to the hosts the token was minted for (the token endpoint host plus the filling credentials\' exact approved hosts), in a header or the body. Use instead of value; scope must be "user". With login_exchange, a sealed refresh_token is saved as a login credential instead, refreshed by Kody across runs. Not available to package code. Refuses a token from another run, an expired one, and a signed JWT.',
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
		requested_hosts: requestedHostsSchema,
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
			'Save a static credential already available in trusted execution. Do not store connection access or refresh tokens here; use `/connect/oauth` or createAuthenticatedFetch / integrationTokenRefresh. For a sealed exchange token (e.g. Plaid /item/public_token/exchange), use sealed_token instead of value from execute; it stays bound to its minted hosts. Package code keeps refreshed tokens as login credentials via credential(key). expires_at accepts UTC ISO or YYYY-MM-DD; null clears it. Description/expiry-only updates may omit value. New credentials fill headers only; placement null means anywhere. The owner must opt in before query, path or body fill; widening placement or changing inject is website-only. If the user holds the value, never ask for it in chat or call secretSet. Send `/@<org-slug>/-/credentials/new?kind=secret&name=<name>` (guide:connect_secret) and wait for confirmation. Always set org; name is required, packageId is required for scope=package. Optional params: description, allowedHosts (comma-separated), expiresAt, scope (user/package), allowedPackages. Use the same link to rotate. Pass requested_hosts to get a scoped host_approval_url for the user to review. It never changes allowed_hosts. Use the returned link, not a hand-built URL. Package links include scope=package and packageId; session links include scope=session and sessionId. Packages declare kody.credentials and use credential(key).fetch; only approved hosts receive values.',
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
		outputSchema: secretMetadataSchema.extend(hostApprovalOutputFields),
		async handler(parsed, ctx: CapabilityContext) {
			requireMcpUser(ctx.callerContext)
			const { authorityPackageId, storageContext: callerStorageContext } =
				resolveCallerSecretAuthority({
					storageContext: ctx.callerContext.storageContext,
				})
			if (
				authorityPackageId &&
				(parsed.sealed_token !== undefined ||
					(parsed.value !== undefined && containsSealedToken(parsed.value)))
			) {
				throw new McpCallerError(packageSealedTokenRefusal)
			}
			if (parsed.sealed_token !== undefined && parsed.scope !== 'user') {
				throw new McpCallerError(
					'sealed_token saves a user-scope Key; set scope to "user".',
				)
			}
			const storageContext = await resolvePackageScopedSecretWriteContext(ctx, {
				scope: parsed.scope,
				packageId: parsed.package_id,
				authorityPackageId,
				storageContext: callerStorageContext,
			})
			const toOutput = (
				secret: Parameters<typeof toSecretCapabilityOutput>[0],
			) => ({
				...toSecretCapabilityOutput(secret),
				...secretHostApprovalOutput({
					secret,
					caller: ctx.callerContext,
					storageContext,
					requestedHosts: parsed.requested_hosts,
				}),
			})
			await authorizeSecretSet(ctx, {
				name: parsed.name,
				scope: parsed.scope,
				storageContext,
			})
			if (parsed.sealed_token !== undefined) {
				const { saved, report } = await saveSealedTokenSecret(ctx, {
					name: parsed.name,
					sealedToken: parsed.sealed_token,
					loginExchange: parsed.login_exchange,
					description: parsed.description,
					expiresAt: parsed.expires_at,
					userEmail: entitlementEmailForOwner(
						ctx.callerContext,
						requireMcpRequest(ctx.callerContext).org.id,
					),
					storageContext,
				})
				return { ...toOutput(saved), ...report }
			}
			const optIn = await planOptInCredentialFields(ctx, {
				input: parsed,
				authorityPackageId,
			})
			if (optIn.mode === 'fields-only') {
				const report = await applyCredentialFieldsOnly(ctx, optIn)
				const metadata = await readSecretMetadata({
					env: ctx.env,
					userId: requireMcpRequest(ctx.callerContext).org.id,
					scope: parsed.scope,
					name: parsed.name,
					storageContext,
				})
				return { ...toOutput(metadata), ...report }
			}
			let saved
			if (parsed.scope === 'user' && authorityPackageId) {
				if (parsed.expires_at !== undefined) {
					throw new McpCallerError(
						'Package runtimes cannot change user secret expiry. Set expires_at from the account page or secretSet outside a package.',
					)
				}
				if (typeof parsed.value !== 'string' || parsed.value.length === 0) {
					throw new McpCallerError(
						'Package runtimes must supply a secret value when updating a user secret.',
					)
				}
				const existing = await findSecret({
					env: ctx.env,
					userId: requireMcpRequest(ctx.callerContext).org.id,
					name: parsed.name,
					scope: 'user',
					storageContext,
				})
				if (!existing.found) {
					throw new McpCallerError(
						'Package runtimes cannot create user-scoped secrets. Create the secret from the account page and approve the package first.',
					)
				}
				await assertPackageCanAccessResolvedSecret({
					env: ctx.env,
					baseUrl: ctx.callerContext.baseUrl,
					orgSlug: secretPageOrgSlugFromCaller(ctx.callerContext),
					userId: requireMcpRequest(ctx.callerContext).org.id,
					storageContext,
					authorityPackageId,
					secretName: parsed.name,
					resolved: existing,
					intent: 'mutate',
				})
				saved = await updateUserSecretForPackage({
					env: ctx.env,
					audit: orgAuditWriterFromCaller(ctx.env, ctx.callerContext),
					userId: requireMcpRequest(ctx.callerContext).org.id,
					userEmail: entitlementEmailForOwner(
						ctx.callerContext,
						requireMcpRequest(ctx.callerContext).org.id,
					),
					packageId: authorityPackageId,
					name: parsed.name,
					value: parsed.value,
					description: parsed.description,
				})
			} else if (typeof parsed.value === 'string' && parsed.value.length > 0) {
				saved = await saveSecret({
					env: ctx.env,
					audit:
						parsed.scope === 'user'
							? orgAuditWriterFromCaller(ctx.env, ctx.callerContext)
							: null,
					userId: requireMcpRequest(ctx.callerContext).org.id,
					userEmail: entitlementEmailForOwner(
						ctx.callerContext,
						requireMcpRequest(ctx.callerContext).org.id,
					),
					scope: parsed.scope,
					name: parsed.name,
					value: parsed.value,
					description: parsed.description ?? '',
					expiresAt: parsed.expires_at,
					storageContext,
					baseUrl: ctx.callerContext.baseUrl,
					...(optIn.mode === 'with-value'
						? { credential: toSaveSecretCredential(ctx, optIn) }
						: {}),
				})
			} else {
				saved = await updateSecret({
					env: ctx.env,
					audit:
						parsed.scope === 'user'
							? orgAuditWriterFromCaller(ctx.env, ctx.callerContext)
							: null,
					userId: requireMcpRequest(ctx.callerContext).org.id,
					scope: parsed.scope,
					name: parsed.name,
					description: parsed.description,
					expiresAt: parsed.expires_at,
					storageContext,
				})
			}
			const output = toOutput(saved)
			return optIn.mode === 'with-value'
				? { ...output, ...optIn.report }
				: output
		},
	},
)
