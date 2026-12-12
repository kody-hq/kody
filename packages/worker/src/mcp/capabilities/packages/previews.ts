import { z } from 'zod'
import { buildPackageAppOpenPath } from '@kody-internal/shared/public-urls.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import {
	buildPackagePreviewHostLabel,
	packagePreviewIdPattern,
} from '@kody-internal/shared/package-app-host-label.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import {
	getCanonicalAppBaseUrl,
	getPackageAppBaseUrl,
} from '#worker/app-base-url.ts'
import {
	authorizePackageCreate,
	authorizePackageRead,
	authorizePackageWrite,
	checkPermission,
	computeEffectivePermissions,
	packageResource,
} from '#worker/authorization/authorize.ts'
import { issueStaticPreviewPass } from '#worker/package-previews/access.ts'
import {
	buildPreviewUrl,
	previewPassQueryParam,
} from '#worker/package-previews/address.ts'
import {
	activateStaticPreview,
	adoptStaticPreviewDeployment,
	getActivePackagePreview,
	listActivePackagePreviews,
	maxPackagePreviewTtlSeconds,
	reservePackagePreview,
	revokePackagePreview,
	type PackagePreviewRow,
} from '#worker/package-previews/repo.ts'
import { readDirectDeploymentAsset } from '#worker/package-previews/assets.ts'
import { getPackageAppEntryPath } from '#worker/package-registry/manifest.ts'
import {
	getPackageNameLeaf,
	normalizePackageNameInput,
} from '#worker/package-registry/package-name.ts'
import { resolvePackageOwnerContext } from '#worker/package-registry/package-owner.ts'
import { buildPackageUnlockUrl } from '#worker/package-registry/package-publish-lock.ts'
import {
	getSavedPackageById,
	resolveSavedPackageRef,
} from '#worker/package-registry/repo.ts'
import { deleteSavedPackageProjection } from '#worker/package-registry/service.ts'
import { loadServingPackageSourceBySourceId } from '#worker/package-registry/source.ts'
import { publishOffloadLimits } from '#worker/publish-offload/policy.ts'
import { createPublishBuild } from '#worker/publish-offload/store.ts'
import { readArtifactSourceSnapshot } from '#worker/repo/artifact-source-snapshot.ts'
import { resolveArtifactSourceHead } from '#worker/repo/artifacts.ts'
import {
	claimEntitySourcePublishAttempt,
	getEntitySourceByIdForUser,
} from '#worker/repo/entity-sources.ts'
import { hasSnapshotOnlySourceRemote } from '#worker/repo/source-sync.ts'
import { savePackageCapability } from './save-package.ts'

const previewId = z.string().regex(packagePreviewIdPattern)
const ttl = z.number().int().min(1).max(maxPackagePreviewTtlSeconds).optional()
const sourceRef = z.string().trim().min(1).optional()
const previewTarget = z.object({ preview_id: previewId })
const previewSummary = z.object({
	preview_id: previewId,
	source_package_id: z.string().nullable(),
	kind: z.enum(['static', 'full_stack']),
	name: z.string(),
	expires_at: z.string(),
	url: z.string(),
	deployment_digest: z.string().nullable(),
})

async function previewContext(ctx: CapabilityContext) {
	const user = requireMcpUser(ctx.callerContext)
	const request = requireMcpRequest(ctx.callerContext)
	const owner = await resolvePackageOwnerContext(ctx.env, { user, request })
	return { env: ctx.env, request, owner }
}

async function resolveSource(
	ctx: Awaited<ReturnType<typeof previewContext>>,
	ref: string,
) {
	const source = await resolveSavedPackageRef(ctx.env.APP_DB, {
		userId: ctx.owner.ownerUserId,
		ref,
	})
	if (!source?.hasApp) throw new McpCallerError('Source app not found.')
	return source
}

function previewUrl(
	ctx: CapabilityContext,
	preview: PackagePreviewRow,
	share = false,
) {
	return buildPreviewUrl({
		previewId: preview.id,
		hostLabel: preview.host_label,
		appOrigin: getCanonicalAppBaseUrl({
			env: ctx.env,
			requestUrl: ctx.callerContext.baseUrl,
		}),
		packageAppOrigin: share ? getPackageAppBaseUrl({ env: ctx.env }) : null,
	})
}

function summary(ctx: CapabilityContext, preview: PackagePreviewRow) {
	return {
		preview_id: preview.id,
		source_package_id: preview.source_package_id,
		kind: preview.kind,
		name: preview.destination_leaf,
		expires_at: preview.expires_at,
		url: previewUrl(ctx, preview).href,
		deployment_digest: preview.deployment_digest,
	}
}

async function requireManagedPreview(
	ctx: Awaited<ReturnType<typeof previewContext>>,
	id: string,
) {
	const preview = await getActivePackagePreview({
		db: ctx.env.APP_DB,
		target: { id },
	})
	if (!preview || preview.org_id !== ctx.owner.ownerUserId)
		throw new McpCallerError('Active preview not found.')
	if (preview.source_package_id) {
		await authorizePackageWrite(ctx, {
			id: preview.source_package_id,
			userId: preview.org_id,
		})
	} else {
		if (preview.creator_user_id !== ctx.owner.actorUserId)
			throw new McpCallerError('Active preview not found.')
		await authorizePackageCreate(ctx)
	}
	return preview
}

const upload = z.object({
	build_id: z.string(),
	upload_path: z.string(),
	upload_ticket: z.string(),
	expires_at: z.string(),
	chunk_bytes: z.number(),
	max_upload_bytes: z.number(),
})

export const packagePreviewCreateCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packagePreviewCreate',
		contextRuns: 'deny',
		orgPermission: ['package:write', 'package:create'],
		walletGuard: 'publish',
		description:
			'Start a private static preview upload from built files, then finalize the preview with the sealed build ID. No Git commit is needed.',
		keywords: ['package', 'preview', 'deploy', 'assets'],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: z.object({
			name: z
				.string()
				.trim()
				.min(1)
				.optional()
				.describe('Destination package name for a standalone preview.'),
			from: sourceRef.describe('Existing source app name or ID.'),
			ttl_seconds: ttl,
			preview_id: previewId.optional(),
			build_id: z.string().min(1).optional(),
		}),
		outputSchema: z.object({
			preview: previewSummary,
			upload: upload.optional(),
		}),
		async handler(args, ctx) {
			const operation = await previewContext(ctx)
			const { owner } = operation
			const db = ctx.env.APP_DB
			if (args.preview_id || args.build_id) {
				if (
					!args.preview_id ||
					!args.build_id ||
					args.name ||
					args.from ||
					args.ttl_seconds !== undefined
				)
					throw new McpCallerError(
						'To finalize a preview, pass only preview_id and build_id.',
					)
				await requireManagedPreview(operation, args.preview_id)
				const preview = await activateStaticPreview({
					db,
					orgId: owner.ownerUserId,
					previewId: args.preview_id,
					requesterUserId: owner.actorUserId,
					buildId: args.build_id,
				})
				if (!preview)
					throw new McpCallerError(
						'No sealed build is available for this preview.',
					)
				return { preview: summary(ctx, preview) }
			}
			const source = args.from
				? await resolveSource(operation, args.from)
				: null
			if (source) {
				await authorizePackageWrite(operation, source)
			} else {
				await authorizePackageCreate(operation)
			}
			if (source && args.name)
				throw new McpCallerError('Use either from or name, not both.')
			if (!source && !args.name)
				throw new McpCallerError('Provide from or a destination package name.')
			const destinationLeaf = source
				? getPackageNameLeaf(source.name)
				: normalizePackageNameInput({
						value: args.name!,
						ownerScope: owner.ownerScope,
						action: 'create',
					})
			const id = crypto.randomUUID().replaceAll('-', '').slice(0, 24)
			const preview = await reservePackagePreview({
				db,
				id,
				orgId: owner.ownerUserId,
				creatorUserId: owner.actorUserId,
				source: source && { packageId: source.id, sourceId: source.sourceId },
				destinationLeaf,
				hostLabel: await buildPackagePreviewHostLabel({
					id,
					leaf: destinationLeaf,
					handle: owner.ownerScope,
				}),
				kind: 'static',
				ttlSeconds: args.ttl_seconds,
			})
			if (!preview)
				throw new McpCallerError(
					'Could not reserve a preview. Check that the source app is active and that the app and organization are below their preview limits.',
				)
			const build = await createPublishBuild({
				db,
				packageId: preview.id,
				sourceId: preview.source_id ?? preview.id,
				ownerUserId: owner.ownerUserId,
				requesterUserId: owner.actorUserId,
				orgId: owner.ownerUserId,
				origin: 'cli',
				purpose: 'direct_assets',
			}).catch(async (error: unknown) => {
				await revokePackagePreview({
					db,
					orgId: owner.ownerUserId,
					previewId: preview.id,
				})
				throw error
			})
			return {
				preview: summary(ctx, preview),
				upload: {
					build_id: build.buildId,
					upload_path: `/v1/publish-builds/${build.buildId}`,
					upload_ticket: build.ticket,
					expires_at: build.expiresAt,
					chunk_bytes: publishOffloadLimits.chunkBytes,
					max_upload_bytes: publishOffloadLimits.maxUploadBytes,
				},
			}
		},
	},
)

export const packagePreviewListCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packagePreviewList',
		contextRuns: 'deny',
		orgPermission: ['package:read', 'package:create'],
		description:
			'List active one-off previews you can access, optionally for one source app.',
		keywords: ['package', 'preview', 'list'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({ from: sourceRef }),
		outputSchema: z.object({ previews: z.array(previewSummary) }),
		async handler(args, ctx) {
			const operation = await previewContext(ctx)
			const source = args.from
				? await resolveSource(operation, args.from)
				: null
			if (source) await authorizePackageRead(operation, source)
			const access = await computeEffectivePermissions(operation)
			const rows = await listActivePackagePreviews({
				db: ctx.env.APP_DB,
				orgId: operation.owner.ownerUserId,
				sourcePackageId: source?.id,
			})
			return {
				previews: rows
					.filter((row) =>
						row.source_package_id
							? checkPermission(
									access,
									'package:read',
									packageResource({
										id: row.source_package_id,
										userId: row.org_id,
									}),
								).allowed
							: row.creator_user_id === operation.owner.actorUserId &&
								checkPermission(access, 'package:create').allowed,
					)
					.map((row) => summary(ctx, row)),
			}
		},
	},
)

export const packagePreviewShareCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packagePreviewShare',
		contextRuns: 'deny',
		orgPermission: ['package:write', 'package:create'],
		description:
			'Issue an expiring read-only friend link for a static preview. Do not share unless the user intends to give someone access.',
		keywords: ['package', 'preview', 'share'],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: previewTarget.extend({ ttl_seconds: ttl }),
		outputSchema: z.object({ url: z.string(), expires_at: z.string() }),
		async handler(args, ctx) {
			const operation = await previewContext(ctx)
			const preview = await requireManagedPreview(operation, args.preview_id)
			if (preview.kind !== 'static')
				throw new McpCallerError(
					'Only static previews can be shared with friends.',
				)
			const url = previewUrl(ctx, preview, true)
			const pass = await issueStaticPreviewPass({
				db: ctx.env.APP_DB,
				orgId: preview.org_id,
				previewId: preview.id,
				origin: url.origin,
				ttlSeconds: args.ttl_seconds ?? maxPackagePreviewTtlSeconds,
			})
			if (!pass)
				throw new McpCallerError(
					'Only an active, sealed preview can be shared.',
				)
			url.searchParams.set(previewPassQueryParam, pass.token)
			return { url: url.href, expires_at: pass.expiresAt }
		},
	},
)

const staticEntryPath = 'src/static-app.ts'
const staticEntry =
	"export default () => new Response('Not found', { status: 404 })\n"

export const packagePreviewPromoteCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packagePreviewPromote',
		contextRuns: 'deny',
		orgPermission: ['package:write', 'package:create'],
		walletGuard: 'publish',
		description:
			'Publish an active preview as the live app without rebuilding or uploading its assets again. Ask for explicit approval before promoting.',
		keywords: ['package', 'preview', 'publish', 'promote'],
		readOnly: false,
		idempotent: false,
		destructive: true,
		inputSchema: previewTarget,
		outputSchema: z.object({
			package_id: z.string(),
			deployment_digest: z.string(),
			url: z.string(),
		}),
		async handler(args, ctx) {
			const operation = await previewContext(ctx)
			const preview = await requireManagedPreview(operation, args.preview_id)
			if (preview.kind !== 'static')
				throw new McpCallerError('This preview cannot be promoted.')
			if (preview.source_package_id) {
				await authorizePackageWrite(
					operation,
					{ id: preview.source_package_id, userId: preview.org_id },
					'package:publish',
				)
			}
			const { build_id: buildId, deployment_digest: deploymentDigest } = preview
			if (
				!buildId ||
				!deploymentDigest ||
				!(await readDirectDeploymentAsset({
					bucket: ctx.env.REPO_SESSION_BLOBS,
					buildId,
					deploymentDigest,
					pathname: '/',
					method: 'HEAD',
				}))
			)
				throw new McpCallerError(
					'The preview has no sealed index.html to publish.',
				)
			const { owner } = operation
			const db = ctx.env.APP_DB
			const baseUrl = getCanonicalAppBaseUrl({
				env: ctx.env,
				requestUrl: ctx.callerContext.baseUrl,
			})
			let createdPackageId: string | undefined
			try {
				if (preview.source_package_id === null) {
					const saved = await savePackageCapability.handler(
						{
							package_id: crypto.randomUUID(),
							files: [
								{
									path: 'package.json',
									content: JSON.stringify({
										name: `@${owner.ownerScope}/${preview.destination_leaf}`,
										private: true,
										exports: { '.': './src/index.ts' },
										kody: {
											description: 'A static site deployed from built assets.',
											app: { entry: `./${staticEntryPath}` },
										},
									}),
								},
								{ path: staticEntryPath, content: staticEntry },
								{
									path: 'src/index.ts',
									content:
										'export default function site() { return { kind: "static" } }',
								},
								{
									path: 'README.md',
									content:
										'# Static site\n\n## Intent\n\nServe the built site promoted from a preview.',
								},
								{
									path: 'AGENTS.md',
									content:
										'# Static site\n\nBuild locally and promote a preview to update the live assets. Open the live app to verify the result.',
								},
							],
						},
						ctx,
					)
					createdPackageId = saved.package_id
				}
				const packageId = preview.source_package_id ?? createdPackageId
				if (!packageId) throw new McpCallerError('No live app was created.')
				const target = await getSavedPackageById(db, {
					userId: owner.ownerUserId,
					packageId,
				})
				if (
					!target ||
					(preview.source_id && target.sourceId !== preview.source_id)
				)
					throw new McpCallerError('The source app no longer exists.')
				if (target.lockedAt)
					throw new McpCallerError(
						`Unlock the app before promoting: ${buildPackageUnlockUrl({
							baseUrl,
							username: owner.ownerScope,
							kodyId: target.kodyId,
						})}`,
					)
				if (target.isInternetVisible)
					throw new McpCallerError(
						'Static previews cannot replace an internet-visible app.',
					)
				const source = await getEntitySourceByIdForUser(db, {
					id: target.sourceId,
					userId: owner.ownerUserId,
				})
				const commit = source?.serving_commit
				if (!commit || source.published_commit !== commit || source.held_commit)
					throw new McpCallerError(
						'Wait for the current publish or approval to finish.',
					)
				const loaded = await loadServingPackageSourceBySourceId({
					env: ctx.env,
					baseUrl,
					userId: owner.ownerUserId,
					sourceId: source.id,
					commit,
				})
				if (
					getPackageAppEntryPath(loaded.manifest) !== staticEntryPath ||
					loaded.files[staticEntryPath] !== staticEntry
				)
					throw new McpCallerError(
						'A static preview cannot replace a full-stack app.',
					)
				const headCommit = (await hasSnapshotOnlySourceRemote(
					ctx.env,
					source.repo_id,
				))
					? (
							await readArtifactSourceSnapshot({
								env: ctx.env,
								repoId: source.repo_id,
								commit: null,
							})
						)?.published_commit
					: (
							await withDeadline(
								{
									label: 'preview.promote_head',
									timeoutMs: outboundTimeoutMs.artifacts,
								},
								() => resolveArtifactSourceHead(ctx.env, source.repo_id),
							)
						).commit
				const attempt =
					headCommit === commit
						? await claimEntitySourcePublishAttempt(db, {
								id: source.id,
								userId: owner.ownerUserId,
							})
						: null
				if (
					attempt === null ||
					!(await adoptStaticPreviewDeployment({
						db,
						previewId: preview.id,
						orgId: owner.ownerUserId,
						packageId: target.id,
						sourceId: source.id,
						expectedCommit: commit,
						expectedPublishAttempt: attempt,
					}))
				)
					throw new McpCallerError(
						'The live app or preview changed. Refresh and try again with a new preview.',
					)
				return {
					package_id: target.id,
					deployment_digest: deploymentDigest,
					url: new URL(
						buildPackageAppOpenPath({
							username: owner.ownerScope,
							kodyId: target.kodyId,
						}),
						baseUrl,
					).href,
				}
			} catch (error) {
				if (createdPackageId)
					await deleteSavedPackageProjection({
						env: ctx.env,
						userId: owner.ownerUserId,
						actorUserId: owner.actorUserId,
						packageId: createdPackageId,
						audit: null,
					})
				throw error
			}
		},
	},
)

export const packagePreviewDeleteCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packagePreviewDelete',
		contextRuns: 'deny',
		orgPermission: ['package:write', 'package:create'],
		description:
			'Revoke a preview and all its friend links immediately, without deleting or changing the source app.',
		keywords: ['package', 'preview', 'delete', 'revoke'],
		readOnly: false,
		idempotent: false,
		destructive: true,
		inputSchema: previewTarget,
		outputSchema: z.object({ deleted: z.boolean() }),
		async handler(args, ctx) {
			const operation = await previewContext(ctx)
			const preview = await requireManagedPreview(operation, args.preview_id)
			return {
				deleted: await revokePackagePreview({
					db: ctx.env.APP_DB,
					orgId: preview.org_id,
					previewId: preview.id,
				}),
			}
		},
	},
)
