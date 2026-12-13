import { listScopeIncludes } from '#worker/authorization/authorize.ts'
import { type ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import {
	requireMcpUser,
	requireMcpRequest,
} from '#mcp/capabilities/meta/require-user.ts'
import { packageHasImplicitUserSecretReadAccess } from '#mcp/secrets/package-access.ts'
import { resolveCallerSecretAuthority } from '#mcp/secrets/secret-authority.ts'
import { listSecrets } from '#mcp/secrets/service.ts'
import { secretScopeValues } from '#mcp/secrets/types.ts'
import { loadSecretListScope } from './authorize-secret.ts'
import { listedSecretSchema, toListedSecretCapabilityOutput } from './shared.ts'
import {
	hostApprovalOutputFields,
	requestedHostsSchema,
	secretHostApprovalOutput,
} from './host-approval-output.ts'

export const secretListCapability = defineDomainCapability(
	capabilityDomainNames.secrets,
	{
		name: 'secretList',
		contextRuns: 'allow',
		orgPermission: 'secret:use',
		description:
			'List secret metadata, never values. Use credential_id for accessGrant. Execute can list owned package-scoped metadata but needs package context to use it. Package code sees secrets allowlisted for it; self-authored/adopted packages also see empty allowlists, never nonempty lists that exclude them. Listing does not approve hosts for credential(key).fetch. Pass requested_hosts to get a scoped host_approval_url per secret. Share the returned URL unchanged and wait for approval. Call kody.secretList({ scope }) inside execute. scope means storage (user/package/session), not owner scope as in credentialList or credential(key).scope. For user entry or rotation use `/@<org-slug>/-/credentials/new?kind=secret`.',
		keywords: ['secret', 'list', 'discovery', 'metadata', 'credentials'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			requested_hosts: requestedHostsSchema,
			scope: z
				.enum(secretScopeValues)
				.optional()
				.describe(
					'Optional scope filter. When omitted, list all accessible scopes. Package-scoped metadata is included for caller-owned secrets (with package_id) even without a package runtime; session secrets stay session-bound. Using a package secret still requires package context.',
				),
		}),
		outputSchema: z.object({
			secrets: z.array(listedSecretSchema.extend(hostApprovalOutputFields)),
		}),
		async handler(args, ctx: CapabilityContext) {
			requireMcpUser(ctx.callerContext)
			// Same declaring-package stamp as secretSet / secretDelete so an
			// imported provider export lists that package's bucket, not the
			// consumer run's. Stamps outside the host grant set fall back to
			// the run package id.
			const { authorityPackageId, storageContext } =
				resolveCallerSecretAuthority({
					storageContext: ctx.callerContext.storageContext,
				})
			const packageId = authorityPackageId?.trim() || null
			const listScope = await loadSecretListScope(ctx, 'secret:use')
			const listed = await listSecrets({
				env: ctx.env,
				userId: requireMcpRequest(ctx.callerContext).org.id,
				scope: args.scope ?? null,
				storageContext,
			})
			const secrets = listed.filter((secret) =>
				listScopeIncludes(listScope, secret.credentialId),
			)
			const userId = requireMcpRequest(ctx.callerContext).org.id
			const accessibleSecrets = packageId
				? await filterSecretsForPackage({
						env: ctx.env,
						userId,
						packageId,
						secrets,
					})
				: secrets
			return {
				secrets: accessibleSecrets.map((secret) => ({
					...toListedSecretCapabilityOutput(secret),
					...secretHostApprovalOutput({
						secret,
						caller: ctx.callerContext,
						storageContext,
						requestedHosts: args.requested_hosts,
					}),
				})),
			}
		},
	},
)

type ListedSecret = Awaited<ReturnType<typeof listSecrets>>[number]

/** Listing matches `assertPackageCanAccessResolvedSecret` for `use`. */
async function filterSecretsForPackage(input: {
	env: Env
	userId: ReturnType<typeof ownerIdFromCaller>
	packageId: string
	secrets: Array<ListedSecret>
}) {
	const onList = (secret: ListedSecret) =>
		secret.scope !== 'user' || secret.allowedPackages.includes(input.packageId)
	const implicit = await packageHasImplicitUserSecretReadAccess({
		env: input.env,
		userId: input.userId,
		packageId: input.packageId,
	})
	if (!implicit) return input.secrets.filter(onList)
	const locked = (secret: ListedSecret) =>
		!onList(secret) && secret.allowedPackages.length > 0
	return input.secrets.filter((secret) => !locked(secret))
}
