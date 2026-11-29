// effect-edge: MCP capability handler must return a Promise
import type {
	CapabilityContext,
	InferCapabilitySchema,
} from '#mcp/capabilities/types.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { showBuildOrigin } from '#worker/publish-offload/policy.ts'
import { getCommittedPublishBuildOrigin } from '#worker/publish-offload/store.ts'
import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import { toSecretCapabilityOutput } from '#mcp/capabilities/secrets/shared.ts'
import { listPackageSecretsByPackageIds } from '#mcp/secrets/service.ts'
import { applySavedPackageForkListingAncestry } from '#worker/community/fork-listing-relation.ts'
import {
	buildPendingCommunityForkLookupMessage,
	findPendingCommunityForkForLookup,
} from '#worker/community/pending-fork-lookup.ts'
import { describePackageCredentialNeeds } from '#worker/credentials/package-credential-needs.ts'
import { isPackageCredentialSuppliersEnabled } from '#worker/credentials/credential-suppliers-flag.ts'
import { loadModuleSourceParser } from '#worker/module-source.ts'
import { buildPackageSearchProjection } from '#worker/package-registry/manifest.ts'
import { packageMachineNeedsFor } from '#worker/package-registry/types.ts'
import { buildPackageImportSpecifier } from '#worker/package-registry/package-import-specifier.ts'
import { resolvePackageOwnerContext } from '#worker/package-registry/package-owner.ts'
import { getSavedPackageWithCommunityProvenanceById } from '#worker/package-registry/repo.ts'
import {
	loadPackageSourceBySourceId,
	loadServingPackageSourceBySourceId,
} from '#worker/package-registry/source.ts'
import { buildPackageCapabilityApprovalUrl } from '#worker/package-capabilities/capability-approval-url.ts'
import { loadPackageAppRunsAs } from '#worker/package-runtime/package-app-authority.ts'
import { heldForApprovalFromSource } from '#worker/package-capabilities/held-for-approval.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { servingCommitForSource } from '#worker/repo/serving-commit.ts'
import { listPublishedBundleArtifactProvenance } from '#worker/repo/published-bundle-artifacts-repo.ts'
import {
	buildPlainRepoPromotionErrorMessage,
	findPlainRepoPromotionHint,
} from '#worker/repo/user-repos.ts'
import {
	AuthorizationError,
	authorize,
	packageResource,
} from '#worker/authorization/authorize.ts'
import { packageDetailSchema } from './shared.ts'

const packageGetInputSchema = z.object({
	package_id: z.string().min(1),
})

const packageGetEffect = Effect.fn('get-package.packageGet')(function* (
	args: InferCapabilitySchema<typeof packageGetInputSchema>,
	ctx: CapabilityContext,
) {
	const user = yield* Effect.try({
		try: () => requireMcpUser(ctx.callerContext),
		catch: (error) => error,
	})
	const request = yield* Effect.try({
		try: () => requireMcpRequest(ctx.callerContext),
		catch: (error) => error,
	})
	const owner = yield* legacy('resolvePackageOwnerContext', () =>
		resolvePackageOwnerContext(ctx.env, {
			user,
			request,
		}),
	)
	const loadedRecord = yield* legacy(
		'getSavedPackageWithCommunityProvenanceById',
		() =>
			getSavedPackageWithCommunityProvenanceById(ctx.env.APP_DB, {
				userId: owner.ownerUserId,
				packageId: args.package_id,
			}),
	)
	const [saved] = loadedRecord
		? yield* legacy('applySavedPackageForkListingAncestry', () =>
				applySavedPackageForkListingAncestry({
					env: ctx.env,
					records: [loadedRecord],
				}),
			)
		: [null]
	if (!saved) {
		const plainRepo = yield* legacy('findPlainRepoPromotionHint', () =>
			findPlainRepoPromotionHint(ctx.env.APP_DB, {
				userId: owner.ownerUserId,
				packageIdOrKodyId: args.package_id,
			}),
		)
		if (plainRepo) {
			return yield* Effect.fail(
				new McpCallerError(
					buildPlainRepoPromotionErrorMessage(args.package_id),
				),
			)
		}
		const pendingFork = yield* legacy('findPendingCommunityForkForLookup', () =>
			findPendingCommunityForkForLookup(ctx.env.APP_DB, {
				forkerUserId: owner.ownerUserId,
				packageIdOrKodyId: args.package_id,
			}),
		)
		if (pendingFork) {
			return yield* Effect.fail(
				new McpCallerError(
					buildPendingCommunityForkLookupMessage({
						fork: pendingFork,
						ownerScope: owner.ownerScope,
					}),
				),
			)
		}
		return yield* Effect.fail(
			new McpCallerError('Saved package not found for this user.'),
		)
	}
	yield* legacy('authorize', () =>
		authorize(
			{ env: ctx.env, request },
			'package:read',
			packageResource(saved),
		),
	)
	// A held publish is not live, so the record describes the serving
	// commit and names the held one beside it.
	const held =
		saved.hasApp && saved.isInternetVisible
			? heldForApprovalFromSource(
					yield* legacy('getEntitySourceById', () =>
						getEntitySourceById(ctx.env.APP_DB, saved.sourceId),
					),
				)
			: null
	const loaded = yield* legacy('loadPackageSource', () =>
		(held ? loadServingPackageSourceBySourceId : loadPackageSourceBySourceId)({
			env: ctx.env,
			baseUrl: ctx.callerContext.baseUrl,
			userId: owner.ownerUserId,
			sourceId: saved.sourceId,
		}),
	)
	// An approval can land between the two reads: trust the loaded row.
	const servingCommit = servingCommitForSource(loaded.source)
	const showHeld =
		held !== null &&
		servingCommit === held.servingCommit &&
		(yield* legacy('authorize', () =>
			authorize(
				{ env: ctx.env, request },
				'package:write',
				packageResource(saved),
			),
		).pipe(
			Effect.match({
				onSuccess: () => true,
				onFailure: (error: unknown) => {
					if (error instanceof AuthorizationError) return false
					throw error
				},
			}),
		))
	const projection = buildPackageSearchProjection(loaded.manifest, {
		files: loaded.files,
		parser: yield* legacy('loadModuleSourceParser', () =>
			loadModuleSourceParser(),
		),
	})
	const packageSecretsById = yield* legacy(
		'listPackageSecretsByPackageIds',
		() =>
			listPackageSecretsByPackageIds({
				env: ctx.env,
				userId: owner.ownerUserId,
				packageIds: [saved.id],
			}),
	)
	const packageSecrets = (packageSecretsById.get(saved.id) ?? []).map(
		(secret) => toSecretCapabilityOutput(secret),
	)
	const suppliersEnabled = yield* legacy(
		'isPackageCredentialSuppliersEnabled',
		() =>
			isPackageCredentialSuppliersEnabled({
				db: ctx.env.APP_DB,
				orgId: owner.ownerUserId,
				request,
			}),
	).pipe(Effect.catch(() => Effect.succeed(false)))
	const credentialNeeds = yield* legacy('describePackageCredentialNeeds', () =>
		describePackageCredentialNeeds({
			env: ctx.env,
			request,
			ownerUserId: owner.ownerUserId,
			sourceId: saved.sourceId,
			packageId: saved.id,
			supplierSemanticsEnabled: suppliersEnabled,
			...(held ? { source: loaded.source } : {}),
		}),
	)
	const publishedCommit = loaded.source.published_commit ?? null
	const outsideBuild = showBuildOrigin
		? yield* legacy('getCommittedPublishBuildOrigin', () =>
				getCommittedPublishBuildOrigin({
					db: ctx.env.APP_DB,
					sourceId: saved.sourceId,
					commit: publishedCommit,
				}),
			)
		: null
	// Informational only: a failed read must not fail packageGet.
	const provenanceArtifacts = publishedCommit
		? yield* legacy('listPublishedBundleArtifactProvenance', () =>
				listPublishedBundleArtifactProvenance(ctx.env.APP_DB, {
					userId: owner.ownerUserId,
					sourceId: saved.sourceId,
					publishedCommit,
				}),
			).pipe(Effect.catch(() => Effect.succeed([])))
		: []
	const runsAs = saved.hasApp
		? yield* legacy('loadPackageAppRunsAs', () =>
				loadPackageAppRunsAs({
					env: ctx.env,
					scope: { orgId: owner.ownerUserId, packageId: saved.id },
				}),
			).pipe(
				Effect.catch((error: unknown) =>
					Effect.sync(() => {
						console.warn(
							'packageGet: could not read who the app runs as, so app_runs_as_warning is omitted',
							error,
						)
						return null
					}),
				),
			)
		: null
	return {
		...(runsAs?.status === 'unavailable'
			? { app_runs_as_warning: runsAs.message }
			: {}),
		...(publishedCommit && provenanceArtifacts.length > 0
			? {
					provenance: {
						commit: publishedCommit,
						artifacts: provenanceArtifacts.map((artifact) => ({
							kind: artifact.artifactKind,
							name: artifact.artifactName,
							entry_point: artifact.entryPoint,
							built_in: artifact.builtIn,
							context_name: artifact.builtContextName,
							bundle_sha256: artifact.bundleSha256,
						})),
					},
				}
			: {}),
		...(outsideBuild
			? {
					build_origin: {
						origin: outsideBuild.origin,
						context_name: outsideBuild.context_name ?? null,
					},
				}
			: {}),
		package_id: saved.id,
		kody_id: saved.kodyId,
		slug: saved.kodyId,
		name: saved.name,
		description: saved.description,
		tags: saved.tags,
		has_app: saved.hasApp,
		hidden: saved.hidden,
		visibility: saved.isPrivate ? ('private' as const) : ('public' as const),
		internet_visible: saved.isInternetVisible,
		locked_at: saved.lockedAt ?? null,
		source_id: saved.sourceId,
		published_commit: publishedCommit,
		serving_commit: servingCommit,
		held_commit: held && showHeld ? held.heldCommit : null,
		approval_url:
			held && showHeld
				? buildPackageCapabilityApprovalUrl({
						baseUrl: ctx.callerContext.baseUrl,
						username: owner.ownerScope,
						kodyId: saved.kodyId,
					})
				: null,
		source_listing_id: saved.sourceListingId,
		listing_current: saved.listingCurrent,
		listing_kody_id: saved.listingKodyId,
		listing_name: saved.listingName,
		origin_commit: saved.originCommit,
		listing_pinned_commit: saved.listingPinnedCommit,
		listing_published_at: saved.listingPublishedAt,
		listing_ahead: saved.listingAhead,
		created_at: saved.createdAt,
		updated_at: saved.updatedAt,
		package_secrets: packageSecrets,
		credentials: {
			needs: credentialNeeds,
			invalidSlots: Object.entries(
				loaded.manifest.kody.invalidCredentialSlots ?? {},
			).map(([key, message]) => ({ key, message })),
			suppliersEnabled,
		},
		machine: {
			needs: Object.keys(loaded.manifest.kody.machine ?? {}).flatMap((name) =>
				packageMachineNeedsFor(loaded.manifest.kody.machine, name).map(
					(need) => ({ name, ...need }),
				),
			),
		},
		exports: (projection.exports ?? []).map((exportDetail) => ({
			subpath: exportDetail.subpath,
			import_specifier: buildPackageImportSpecifier(
				saved.name,
				exportDetail.subpath,
			),
			runtime_target: exportDetail.runtimeTarget,
			types_path: exportDetail.typesPath,
			description: exportDetail.description,
			type_definition: exportDetail.typeDefinition,
			functions: (exportDetail.functions ?? []).map((exportedFunction) => ({
				name: exportedFunction.name,
				description: exportedFunction.description,
				type_definition: exportedFunction.typeDefinition,
			})),
			referenced_types: (exportDetail.referencedTypes ?? []).map(
				(referencedType) => ({
					name: referencedType.name,
					kind: referencedType.kind,
					definition: referencedType.definition,
				}),
			),
		})),
	}
})

export const getPackageCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packageGet',
		contextRuns: 'allow',
		orgPermission: 'package:read',
		description:
			'Load one saved package metadata record for the signed-in user, including community-fork source listing provenance, the full export array, callable export contracts, and FYI metadata for associated package-scoped secrets (names and package_id, never values), its credential needs with how each resolves for you (`credentials.needs`), and the machine access it declares (`machine.needs`). `serving_commit` is the commit that is live; when a publish is held for capability approval the record describes the serving commit, and `held_commit` plus `approval_url` name the commit that waits (shown to people who can publish the package). For a single export contract, prefer search({ entity: "package:{kodyId}#{subpath}" }). Does not return README, AGENTS.md, or source files; use repoOpenSession + repoReadFile (or packageGetGitRemote) for those.',
		keywords: ['package', 'get', 'read', 'metadata', 'exports', 'imports'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: packageGetInputSchema,
		outputSchema: packageDetailSchema,
		handler: (args, ctx) => runEdge(packageGetEffect(args, ctx)),
	},
)
