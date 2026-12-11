import { z } from 'zod'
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
	getActivePackagePreview,
	listActivePackagePreviews,
	maxPackagePreviewTtlSeconds,
	reservePackagePreview,
	revokePackagePreview,
	type PackagePreviewRow,
} from '#worker/package-previews/repo.ts'
import {
	getPackageNameLeaf,
	normalizePackageNameInput,
} from '#worker/package-registry/package-name.ts'
import { resolvePackageOwnerContext } from '#worker/package-registry/package-owner.ts'
import { resolveSavedPackageRef } from '#worker/package-registry/repo.ts'
import { publishOffloadLimits } from '#worker/publish-offload/policy.ts'
import { createPublishBuild } from '#worker/publish-offload/store.ts'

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
