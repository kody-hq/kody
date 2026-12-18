import { z } from 'zod'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	AuthorizationError,
	authorize,
	authorizePackageCreate,
	checkPermission,
	computeEffectivePermissions,
	packageResource,
} from '#worker/authorization/authorize.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import {
	gitAuthorIdentityFromUser,
	gitAuthorIdentitySchema,
	gitAuthorSetupCommands,
	shellQuote,
} from '#worker/identity/git-author-identity.ts'
import {
	normalizePackageNameInput,
	packageIdLookupDescription,
	packageKodyIdOptionalInput,
	packageNameLookupDescription,
} from '#worker/package-registry/package-name.ts'
import { resolvePackageOwnerContext } from '#worker/package-registry/package-owner.ts'
import { resolveSavedPackageRef } from '#worker/package-registry/repo.ts'
import {
	KODY_DESCRIPTION_MAX_LENGTH,
	kodyDescriptionTooLongMessage,
} from '#worker/package-registry/types.ts'
import { mintPackageGitRemoteCredential } from '#worker/repo/package-git-remote-credential.ts'
import { notePackageGitWriteMinter } from '#worker/package-runtime/package-app-authority.ts'
import { markEntitySourcePendingExternalReconcile } from '#worker/repo/entity-sources.ts'
import { getCommunityPackageGitHref } from '#universal/community-links.ts'
import {
	enhanceGitRemoteReadDenial,
	enhanceGitRemoteWriteDenial,
	pickGitRemoteAccessScope,
} from '#worker/repo/git-remote-scope.ts'
import {
	assertPublishedPackageSourceRepoHead,
	assertRestorablePackageSourceSnapshot,
} from '#worker/repo/source-safety-policy.ts'
import {
	describeKodyAuthoredCommit,
	getKodyAuthoredPublishedCommit,
} from '#worker/package-codemods/kody-commit.ts'
import { createStubSavedPackage } from './create-stub-package.ts'
import { resolveOwnedPackageSource } from './resolve-package-source.ts'

const getGitRemoteInputSchema = z.object({
	package_id: z.string().min(1).optional().describe(packageIdLookupDescription),
	name: z.string().min(1).optional().describe(packageNameLookupDescription),
	kody_id: packageKodyIdOptionalInput(),
	create: z
		.boolean()
		.optional()
		.default(false)
		.describe(
			'Set true with the new `@scope/leaf` name (or the name leaf) to register a new stub saved package (private, minimal scaffold) when none exists yet, then mint its remote in the same call. Existing packages are reused as-is. Prefer the scoped name for existing packages; use `package_id` only when the name is not known.',
		),
	description: z
		.string()
		.min(1)
		.max(KODY_DESCRIPTION_MAX_LENGTH, kodyDescriptionTooLongMessage())
		.optional()
		.describe(
			`Package description used when \`create: true\` registers a new stub package. At most ${KODY_DESCRIPTION_MAX_LENGTH} characters (short public tagline). Ignored for existing packages.`,
		),
	scope: z
		.enum(['read', 'write'])
		.optional()
		.describe(
			"Access scope for the short-lived Kody git credential. When omitted, defaults to write if you have write access to the package, otherwise read. Explicit scope is honored; requesting write without write access is denied. A read remote rejects push with: this remote is read-only; request scope: 'write'.",
		),
	ttl_seconds: z.number().int().min(60).max(86_400).default(14_400),
})

const outputSchema = z.toJSONSchema(
	z.object({
		package_id: z.string(),
		kody_id: z.string().describe('Package name leaf (same value as `slug`).'),
		slug: z.string().describe('Package name leaf (same value as `kody_id`).'),
		created: z
			.boolean()
			.describe(
				'True when this call registered a new stub saved package before minting the remote.',
			),
		remote: z.string(),
		authenticated_remote: z.string(),
		git_extra_header: z.string(),
		scope: z.enum(['read', 'write']),
		expires_at: z.string(),
		git_author: gitAuthorIdentitySchema,
		setup_commands: z.array(z.string()),
		kody_commit: z
			.object({
				commit: z.string(),
				codemod_id: z.string(),
				written_at: z.string(),
				message: z.string(),
			})
			.nullable()
			.describe(
				'Set when Kody, not the owner, wrote the published commit (a platform codemod). An existing local clone does not have it: fetch and merge it before pushing, or the push is not a fast-forward.',
			),
	}),
) as Record<string, unknown>

export const getGitRemoteCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packageGetGitRemote',
		walletGuard: 'git',
		contextRuns: 'deny',
		orgPermission: ['package:read', 'package:create'],
		description:
			"Mint a short-lived clone credential for `https://<host>/@owner/name.git`. Prefer the scoped name; use package_id only if unknown. For new packages use create: true with @scope/leaf or leaf; clone, edit, push and publish instead of sending file blobs. Run setup_commands to use git_author; never invent an email. Scope defaults to write when allowed, otherwise read. Explicit write without access is denied: use scope: 'read', ask an Owner, or communityFork. Pushes to read remotes fail: this remote is read-only; request scope: 'write'. Write requires a verified restorable snapshot. Pushes are checked per branch. Do not push kody/*, sessions/*, kody-published or kody-source-repair. For protected packages push a topic branch and open a merge request; only website Merge updates the default branch. Artifacts allows 64 MiB and 50,000 objects per push, up to 32 MiB per file. Publish filters paths with .kodyignore before reading blobs. Keep large inputs in Git and ignore both their paths and any symlinks to them to exclude their bytes from the 10 MiB per-file, 15 MiB total source checks.",
		keywords: [
			'package',
			'create',
			'new',
			'scaffold',
			'git',
			'remote',
			'artifacts',
			'clone',
			'push',
			'local clone',
			'temporary directory',
		],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: getGitRemoteInputSchema,
		outputSchema,
		async handler(args, ctx) {
			const user = requireMcpUser(ctx.callerContext)
			const request = requireMcpRequest(ctx.callerContext)
			const authorizeCtx = {
				env: ctx.env,
				request,
			}
			const gitAuthor = gitAuthorIdentityFromUser(user)
			const owner = await resolvePackageOwnerContext(ctx.env, {
				user,
				request,
			})
			const nameInput = args.name?.trim() || undefined
			const leftoverKodyIdInput = args.kody_id?.trim() || undefined
			if (nameInput !== undefined && leftoverKodyIdInput !== undefined) {
				throw new McpCallerError(
					'Provide `name` or leftover `kody_id`, not both. Prefer `name`.',
				)
			}
			const packageNameInput = nameInput ?? leftoverKodyIdInput
			const requestedKodyId =
				packageNameInput === undefined
					? undefined
					: normalizePackageNameInput({
							value: packageNameInput,
							ownerScope: owner.ownerScope,
							action: args.create ? 'create' : 'resolve',
						})
			const access = await computeEffectivePermissions({
				env: ctx.env,
				request,
			})
			let created = false
			let scope: 'read' | 'write' | undefined
			if (args.create) {
				if (requestedKodyId === undefined || args.package_id !== undefined) {
					throw new McpCallerError(
						'`create: true` requires `name` (package name leaf or `@scope/leaf`) without `package_id`; new package ids are generated by Kody.',
					)
				}
				const existing = await resolveSavedPackageRef(ctx.env.APP_DB, {
					userId: owner.ownerUserId,
					ref: requestedKodyId,
					match: 'slug',
				})
				if (!existing) {
					// Creating is the grant: `package:create` covers minting the
					// first remote, write included, for this new package only.
					// Authorized before the stub exists so a denial leaves no orphan.
					await authorizePackageCreate(authorizeCtx)
					scope = pickGitRemoteAccessScope({
						requested: args.scope,
						canWrite: true,
					})
					await createStubSavedPackage({
						env: ctx.env,
						baseUrl: ctx.callerContext.baseUrl,
						owner,
						kodyId: requestedKodyId,
						description: args.description,
					})
					created = true
				}
			}
			const { source, packageId, userId, kodyId, name } =
				await resolveOwnedPackageSource({
					db: ctx.env.APP_DB,
					userId: owner.ownerUserId,
					ownerScope: owner.ownerScope,
					args: {
						package_id: args.package_id,
						kody_id: requestedKodyId,
					},
					caller: { env: ctx.env, request: ctx.callerContext.request },
				})
			const pkg = { id: packageId, userId, label: name }
			const resource = packageResource(pkg)
			const resourceLabel = `package ${name}`
			if (!created) {
				// Existing package: mint access is resource-scoped (profiles/grants).
				const canWrite = checkPermission(
					access,
					'package:write',
					resource,
				).allowed
				const canRead =
					canWrite || checkPermission(access, 'package:read', resource).allowed
				scope = pickGitRemoteAccessScope({
					requested: args.scope,
					canWrite,
				})
				try {
					if (scope === 'write') {
						await authorize(authorizeCtx, 'package:write', resource)
					} else {
						await authorize(authorizeCtx, 'package:read', resource)
					}
				} catch (error) {
					if (error instanceof AuthorizationError) {
						throw scope === 'write'
							? enhanceGitRemoteWriteDenial({
									error,
									resourceLabel,
									operation: 'packageGetGitRemote',
									canRead,
								})
							: enhanceGitRemoteReadDenial({
									error,
									resourceLabel,
									operation: 'packageGetGitRemote',
								})
					}
					throw error
				}
			}
			if (scope === undefined) {
				throw new Error('packageGetGitRemote failed to resolve mint scope.')
			}
			const headPromise = assertPublishedPackageSourceRepoHead({
				env: ctx.env,
				source,
				operation: 'packageGetGitRemote',
			})
			let sourceHead: Awaited<typeof headPromise>
			if (scope === 'write') {
				const [snapshotResult, headResult] = await Promise.allSettled([
					assertRestorablePackageSourceSnapshot({
						env: ctx.env,
						userId: owner.ownerUserId,
						source,
						operation: 'packageGetGitRemote write access',
					}),
					headPromise,
				])
				if (snapshotResult.status === 'rejected') {
					throw snapshotResult.reason
				}
				if (headResult.status === 'rejected') {
					throw headResult.reason
				}
				sourceHead = headResult.value
			} else {
				sourceHead = await headPromise
			}
			if (!sourceHead) {
				throw new Error('packageGetGitRemote requires a package source.')
			}
			const credential = await mintPackageGitRemoteCredential({
				env: ctx.env,
				packageId,
				ownerId: owner.ownerUserId,
				personId: user.userId,
				scope,
				ttlSeconds: args.ttl_seconds,
			})
			if (scope === 'write') {
				await markEntitySourcePendingExternalReconcile(ctx.env.APP_DB, {
					id: source.id,
					userId: owner.ownerUserId,
					tokenExpiresAt: credential.expiresAt,
				})
				await notePackageGitWriteMinter({
					db: ctx.env.APP_DB,
					scope: { orgId: owner.ownerUserId, packageId },
					personId: user.userId,
					expiresAt: credential.expiresAt,
				})
			}
			const remote = new URL(
				getCommunityPackageGitHref({
					username: owner.ownerScope,
					kodyId,
				}),
				ctx.callerContext.baseUrl,
			).toString()
			const gitExtraHeader = `Authorization: Bearer ${credential.token}`
			const authenticatedRemoteUrl = new URL(remote)
			authenticatedRemoteUrl.username = 'x-access-token'
			authenticatedRemoteUrl.password = credential.token
			const cloneDirectory = source.entity_id
			const setupCommands = [
				`git -c http.extraHeader=${shellQuote(gitExtraHeader)} clone ${shellQuote(remote)} ${shellQuote(cloneDirectory)}`,
				`cd ${shellQuote(cloneDirectory)}`,
				...gitAuthorSetupCommands(gitAuthor),
				`git remote add kody ${shellQuote(remote)}`,
				`git config remote.kody.fetch '+refs/heads/*:refs/remotes/kody/*'`,
				`git config --add remote.kody.fetch '+refs/notes/*:refs/notes/*'`,
				`git -c http.extraHeader=${shellQuote(gitExtraHeader)} fetch kody 'refs/notes/*:refs/notes/*'`,
			]
			if (scope === 'write') {
				setupCommands.push(
					`git -c http.extraHeader=${shellQuote(gitExtraHeader)} push kody HEAD:${shellQuote(sourceHead.defaultBranch)}`,
				)
			}
			const kodyCommit = await getKodyAuthoredPublishedCommit(ctx.env.APP_DB, {
				userId: owner.ownerUserId,
				packageId,
				publishedCommit: source.published_commit ?? null,
			})
			return {
				package_id: packageId,
				kody_id: kodyId,
				slug: kodyId,
				created,
				remote,
				authenticated_remote: authenticatedRemoteUrl.toString(),
				git_extra_header: gitExtraHeader,
				scope,
				expires_at: credential.expiresAt,
				git_author: gitAuthor,
				setup_commands: setupCommands,
				kody_commit: kodyCommit
					? { ...kodyCommit, message: describeKodyAuthoredCommit(kodyCommit) }
					: null,
			}
		},
	},
)
