import { base64ToBytes } from '@kody-internal/shared/base64.ts'
import {
	hyperFramesImportSchema,
	powerPointImportSchema,
	presentationPatchSchema,
	workspacePresentationMediaType,
} from '#universal/workspace-presentation.ts'
import { workbookPatchSchema } from '#universal/workspace-workbook.ts'
import {
	prepareSharedCopy,
	copySharedItem,
	publicCopySourceSchema,
	publicCopyStepSchema,
} from '#worker/files/shared-copy-service.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import type { importPowerPointPresentation as importPowerPointType } from '#worker/files/powerpoint-import.ts'
import type { importHyperFramesPresentation as importHyperFramesType } from '#worker/files/hyperframes-import.ts'
import { readBundleJson } from '#worker/package-runtime/bundle-rpc-stream.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import {
	getFileStorage,
	configureFileStorage,
	getFileStorageMigrationStatus,
	startFileStorageMigration,
} from '#worker/files/storage-settings.ts'
import {
	fileStorageConfigSchema,
	fileStorageMigrationStatusSchema,
	fileStorageStatusSchema,
	fileStorageUsageSchema,
} from '#universal/file-storage.ts'
import {
	commentCommandSchema,
	fileLiveUpdateSchema,
	fileAgentPresenceSchema,
	encodeCollaborationBytes,
	roomSnapshotSchema,
	threadSchema,
	commentSchema,
	threadCommentPageSchema,
} from '#universal/file-collaboration.ts'
import { pagePatchSchema } from '#universal/workspace-page.ts'
import { z } from 'zod'
import { defineDomain } from '#mcp/capabilities/define-domain.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '../domain-metadata.ts'
import {
	fileAccessSchema,
	fileContentSchema,
	fileManageSchema,
	fileCreateSchema,
	fileDocumentSchema,
	fileIdSchema,
	fileMetadataSchema,
	fileWriteOutputSchema,
	fileWriteSchema,
	pagePatchOutputSchema,
} from '#universal/files.ts'
import {
	getFileThreadComments,
	getFileAsset,
	applyFileLiveUpdate,
	setFileAgentPresence,
	getFileHistory,
	listFileDirectory,
	previewFileMove,
	getFileCollaboration,
	commentOnFile,
	deleteFile,
	manageFile,
	patchPage,
	patchWorkbook,
	patchPresentation,
	getFile,
	listFiles,
	listPageBacklinks,
	writeFile,
} from '#worker/files/service.ts'

import { assetCacheControls } from '#universal/file-assets.ts'
import {
	changeFilePublicLink,
	getFileAssetSettings,
	setFileAssetSettings,
	mintFileAssetUrl,
} from '#worker/files/public-links.ts'

const assetSettingsSchema = z.object({
	cacheControl: z.enum(assetCacheControls),
	disposition: z.enum(['inline', 'attachment']),
})

const batchWriteSchema = z
	.array(z.union([fileWriteSchema, fileCreateSchema]))
	.min(1)
	.max(32)
	.refine(
		(items) =>
			items.reduce(
				(size, item) => size + new TextEncoder().encode(item.content).length,
				0,
			) <=
			24 * 1024 * 1024,
		'The batch payload exceeds 24 MiB.',
	)
const downloadChunkSchema = z.object({
	file_id: fileIdSchema,
	revision_id: fileIdSchema.optional(),
	offset: z
		.number()
		.int()
		.min(0)
		.max(Number.MAX_SAFE_INTEGER - 262144)
		.default(0),
	length: z.number().int().min(1).max(262144).default(262144),
})

const domain = capabilityDomainNames.files
const common = {
	featureFlag: 'files-workspace' as const,
	contextRuns: 'allow' as const,
	idempotent: true,
	keywords: ['files', 'documents', 'markdown', 'csv', 'html', 'assets'],
}
export const filesDomain = defineDomain({
	name: domain,
	description:
		'Create, read, edit and version private workspace files. Sharing uses the existing file resource grants and invites.',
	keywords: common.keywords,
	capabilities: [
		defineDomainCapability(domain, {
			...common,
			name: 'fileBatchWrite',
			orgPermission: 'file:read',
			readOnly: false,
			destructive: false,
			description:
				'Create or replace up to 32 files in order, using the same permissions and size limits as fileCreate and fileWrite. A failure stops the batch after any earlier commits. Retry with the same file and write IDs.',
			inputSchema: z.object({ items: batchWriteSchema }),
			outputSchema: z.object({ files: z.array(fileMetadataSchema) }),
			handler: async ({ items }, ctx) => {
				const files = []
				for (const item of items) {
					const result = await writeFile(ctx, item)
					if (!result.ok)
						throw new McpCallerError(
							`Revision conflict on file ${item.file_id}.`,
						)
					files.push(result.file)
				}
				return { files }
			},
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'fileBatchDownload',
			orgPermission: 'file:read',
			readOnly: true,
			destructive: false,
			description:
				'Read up to eight byte ranges as base64. Pin the returned revision_id and pass next_offset to continue a download. List a directory first to download its files.',
			inputSchema: z.object({
				items: z.array(downloadChunkSchema).min(1).max(8),
			}),
			outputSchema: z.object({
				items: z.array(
					z.object({
						file_id: fileIdSchema,
						revision_id: fileIdSchema,
						bytes: z.number(),
						content: z.string(),
						next_offset: z.number().nullable(),
					}),
				),
			}),
			handler: async ({ items }, ctx) => {
				const chunks = []
				for (const item of items) {
					const result = await getFileAsset(
						ctx,
						item.file_id,
						item.revision_id,
						`bytes=${item.offset}-${item.offset + item.length - 1}`,
					)
					if (result.range === false && item.offset !== result.revision.bytes)
						throw new McpCallerError(`Offset is outside file ${item.file_id}.`)
					const bytes = result.object
						? new Uint8Array(await result.object.arrayBuffer())
						: new Uint8Array()
					const next = item.offset + bytes.length
					chunks.push({
						file_id: item.file_id,
						revision_id: result.revision.id,
						bytes: result.revision.bytes,
						content: encodeCollaborationBytes(bytes),
						next_offset: next < result.revision.bytes ? next : null,
					})
				}
				return { items: chunks }
			},
		}),
		defineDomainCapability(domain, {
			...common,
			idempotent: false,
			name: 'fileSharedCopyPrepare',
			orgPermission: 'file:create',
			readOnly: false,
			destructive: false,
			description:
				'Plan a copy of a publicly shared file or folder into the current workspace. Pass the share scope and token, then call fileSharedCopyStep in index order.',
			inputSchema: publicCopySourceSchema,
			outputSchema: z.object({
				ticket: z.string(),
				count: z.number(),
				name: z.string(),
				destination: z.string(),
				fileId: fileIdSchema,
			}),
			handler: (args, ctx) => prepareSharedCopy(ctx, args),
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'fileSharedCopyStep',
			orgPermission: 'file:create',
			readOnly: false,
			destructive: false,
			description:
				'Copy one item from a prepared shared-folder copy. Start at index zero, use the same ticket and index to retry, and continue through count minus one.',
			inputSchema: publicCopyStepSchema,
			outputSchema: z.object({ ok: z.literal(true) }),
			handler: (args, ctx) => copySharedItem(ctx, args),
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'fileLiveUpdate',
			orgPermission: 'file:write',
			readOnly: false,
			destructive: false,
			description:
				'Apply a base64 Yjs update to the live file room. Read state with fileCollaborationGet. Reuse the operation ID when retrying the same update. Browser collaborators receive the update.',
			inputSchema: fileLiveUpdateSchema.extend({ file_id: fileIdSchema }),
			outputSchema: z.object({
				sequence: z.number(),
				revisionId: fileIdSchema,
			}),
			handler: (args, ctx) =>
				applyFileLiveUpdate(ctx, args.file_id, args.operationId, args.update),
		}),
		defineDomainCapability(domain, {
			...common,
			idempotent: false,
			name: 'filePresenceSet',
			orgPermission: 'file:read',
			readOnly: false,
			destructive: false,
			description:
				'Publish your agent presence and optional Yjs selection to live collaborators. Refresh while active. Pass null to clear presence.',
			inputSchema: z.object({
				file_id: fileIdSchema,
				presence: fileAgentPresenceSchema.nullable(),
			}),
			outputSchema: z.object({ ok: z.literal(true) }),
			handler: (args, ctx) =>
				setFileAgentPresence(ctx, args.file_id, args.presence),
		}),

		defineDomainCapability(domain, {
			...common,
			name: 'fileStorageGet',
			orgPermission: 'file:manage_access',
			readOnly: true,
			destructive: false,
			description:
				'Read external storage connections. Workspace owners only. Use fileList to check file space without opening Advanced settings.',
			inputSchema: z.object({}),
			outputSchema: fileStorageStatusSchema,
			handler: (_args, ctx) => getFileStorage(ctx),
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'fileStorageSet',
			orgPermission: 'file:manage_access',
			readOnly: false,
			destructive: false,
			description:
				'Connect external storage for future revisions, or pass null to use included storage. Requires a dedicated workspace credential containing JSON accessKeyId and secretAccessKey, approved for the endpoint host. To move existing included revisions, call fileStorageMigrationStart after connecting. Connecting a bucket keeps any paid file storage subscription active. Workspace owners only.',
			inputSchema: z.object({
				configuration: fileStorageConfigSchema.nullable(),
			}),
			outputSchema: fileStorageStatusSchema,
			handler: (args, ctx) => configureFileStorage(ctx, args.configuration),
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'fileStorageMigrationStart',
			orgPermission: 'file:manage_access',
			readOnly: false,
			destructive: false,
			description:
				'Start a background migration of existing Files revisions from included storage to the active external connection. Call again to retry failed revisions or return the current progress of a running migration. Workspace owners only.',
			inputSchema: z.object({}),
			outputSchema: fileStorageMigrationStatusSchema,
			handler: (_args, ctx) => startFileStorageMigration(ctx),
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'fileStorageMigrationStatus',
			orgPermission: 'file:manage_access',
			readOnly: true,
			destructive: false,
			description:
				'Check the latest Files storage migration progress and failures. Returns null if no migration has started. Workspace owners only.',
			inputSchema: z.object({}),
			outputSchema: fileStorageMigrationStatusSchema.nullable(),
			handler: (_args, ctx) => getFileStorageMigrationStatus(ctx),
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'fileHistoryGet',
			orgPermission: 'file:read',
			readOnly: true,
			destructive: false,
			description:
				'Read immutable file history in pages, newest first. Pass nextCursor to continue. All retained revisions stay readable by ID.',
			inputSchema: z.object({
				file_id: fileIdSchema,
				cursor: fileIdSchema.optional(),
			}),
			outputSchema: z.object({
				revisions: fileMetadataSchema.shape.revisions,
				nextCursor: fileIdSchema.nullable(),
			}),
			handler: (args, ctx) => getFileHistory(ctx, args.file_id, args.cursor),
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'fileDirectoryList',
			orgPermission: 'file:read',
			readOnly: true,
			destructive: false,
			description:
				'Read one directory in alphabetical pages of at most 100 authorized items. Omit parent_id for the workspace root. Pass nextCursor to continue, including when a page has no visible items.',
			inputSchema: z.object({
				parent_id: fileIdSchema.nullable().optional(),
				cursor: z.string().min(1).max(2048).optional(),
			}),
			outputSchema: z.object({
				files: z.array(fileMetadataSchema),
				nextCursor: z.string().nullable().nullable(),
			}),
			handler: (args, ctx) =>
				listFileDirectory(ctx, args.parent_id ?? null, args.cursor),
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'fileThreadCommentsGet',
			orgPermission: 'file:read',
			readOnly: true,
			destructive: false,
			description:
				'Read a discussion’s comments in chronological pages. Pass nextCursor for the next page.',
			inputSchema: z.object({
				file_id: fileIdSchema,
				thread_id: fileIdSchema,
				cursor: z.string().max(300).optional(),
			}),
			outputSchema: threadCommentPageSchema,
			handler: (args, ctx) =>
				getFileThreadComments(ctx, args.file_id, args.thread_id, args.cursor),
		}),
		defineDomainCapability(domain, {
			...common,
			idempotent: false,
			name: 'filePublicLinkSet',
			orgPermission: 'file:manage_access',
			readOnly: false,
			destructive: false,
			description:
				'Explicitly create or revoke an anonymous read link for a file or directory. Creating replaces any previous public link. Directory links include inherited descendants but exclude restricted subtrees. Ordinary file links do not grant access. Comments, people, and history stay private. Enabling a link requires Files to be enabled for the whole workspace; only Kody can turn that on (there is no workspace owner setting). Ask through Kody support (/support) or metaPlatformFeedbackSubmit.',
			inputSchema: z.object({ file_id: fileIdSchema, enabled: z.boolean() }),
			outputSchema: z.object({ href: z.string().nullable() }),
			handler: (args, ctx) =>
				changeFilePublicLink(ctx, args.file_id, args.enabled),
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'fileAssetGet',
			orgPermission: 'file:manage_access',
			readOnly: true,
			destructive: false,
			description:
				'Read asset delivery settings and the public asset path, if the file has its own public link. Use filePublicLinkSet to enable or revoke it.',
			inputSchema: z.object({ file_id: fileIdSchema }),
			outputSchema: assetSettingsSchema.extend({
				publicAssetHref: z.string().nullable(),
				publicAssetUrl: z.string().nullable(),
			}),
			handler: async (args, ctx) => {
				const settings = await getFileAssetSettings(ctx, args.file_id)
				return {
					...settings,
					publicAssetUrl: settings.publicAssetHref
						? new URL(settings.publicAssetHref, getAppBaseUrl(ctx)).href
						: null,
				}
			},
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'fileAssetSet',
			orgPermission: 'file:manage_access',
			readOnly: false,
			destructive: false,
			description:
				'Set public asset cache control and inline or attachment disposition. Signed downloads always bypass caching.',
			inputSchema: assetSettingsSchema.extend({ file_id: fileIdSchema }),
			outputSchema: z.object({ ok: z.literal(true) }),
			handler: ({ file_id, ...settings }, ctx) =>
				setFileAssetSettings(ctx, file_id, settings),
		}),
		defineDomainCapability(domain, {
			...common,
			idempotent: false,
			name: 'fileAssetSign',
			orgPermission: 'file:manage_access',
			readOnly: false,
			destructive: false,
			description:
				'Create a temporary bearer URL for the current saved revision. Returns the URL and an expiration timestamp. Anyone with the URL can fetch the revision until expiry. Requires Files to be enabled for the whole workspace; only Kody can turn that on (there is no workspace owner setting). Ask through Kody support (/support) or metaPlatformFeedbackSubmit.',
			inputSchema: z.object({
				file_id: fileIdSchema,
				minutes: z.number().int().min(1).max(1440),
			}),
			outputSchema: z.object({
				href: z.string(),
				url: z.string(),
				expiresAt: z.string(),
				revisionId: fileIdSchema,
			}),
			handler: async (args, ctx) => {
				const signed = await mintFileAssetUrl(ctx, args.file_id, args.minutes)
				return {
					...signed,
					url: new URL(signed.href, getAppBaseUrl(ctx)).href,
				}
			},
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'fileMovePreview',
			orgPermission: 'file:read',
			readOnly: true,
			destructive: false,
			description:
				'Check whether a move changes inherited access. Pass the returned token as access_preview_token when moving. Direct shares remain attached to stable file IDs.',
			inputSchema: z.object({
				file_id: fileIdSchema,
				parent_id: fileIdSchema.nullable(),
			}),
			outputSchema: z.object({ changed: z.boolean(), token: z.string() }),
			handler: (args, ctx) =>
				previewFileMove(ctx, args.file_id, args.parent_id),
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'fileCollaborationGet',
			orgPermission: 'file:read',
			readOnly: true,
			destructive: false,
			description:
				'Read the current shared document, file discussions, and authorized recent participants. Supports paged discussions. Collaboration must be enabled.',
			inputSchema: z.object({
				file_id: fileIdSchema,
				cursor: z.string().optional(),
			}),
			outputSchema: roomSnapshotSchema,
			handler: (args, ctx) =>
				getFileCollaboration(ctx, args.file_id, args.cursor),
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'fileComment',
			orgPermission: 'file:read',
			readOnly: false,
			destructive: false,
			description:
				'Create or reply to a file discussion, edit your own comment, resolve/reopen a thread, remove a comment under moderation policy, or mark a discussion read. Use unique operation IDs for safe retries and expectedVersion for changes. Video and audio anchors use timeMs from the start of playback. Audio, image, JSON and CSV anchors require the current revisionId from fileCollaborationGet. Image x and y are fractions from the top-left of the image (or anchored element in HTML previews, which may also include optional elementId and imagePath). JSON pointer is a JSON Pointer (empty string for the root). CSV row and column are zero-based and row 0 is the header. For workbook-cell anchors, read fileGet and use the stable sheetId, rowId, and columnId. For presentation anchors, read fileGet and use the stable slideId and optional explicit revealId. Text anchors use encoded Yjs relative positions. On Pages, suggest accepts a blockId and zero-based UTF-16 from/to offsets from the current revisionId. Use decide-suggestion with expectedVersion and accept true or false. Only writers can decide. Author identity comes from authentication. Mentions do not start agents.',
			inputSchema: z.object({
				file_id: fileIdSchema,
				command: commentCommandSchema,
			}),
			outputSchema: z.object({
				sequence: z.number(),
				replayed: z.boolean(),
				threads: z.array(threadSchema),
				comments: z.array(commentSchema),
				nextCursor: z.string().nullable(),
				commentCursors: z.record(z.string(), z.string().nullable()),
			}),
			handler: (args, ctx) => commentOnFile(ctx, args.file_id, args.command),
		}),

		defineDomainCapability(domain, {
			...common,
			name: 'fileList',
			orgPermission: 'file:read',
			readOnly: true,
			destructive: false,
			description:
				'List up to 100 files you can read, most recently changed first. Repeat with the same filters and nextCursor until it is null, even if a page was empty. Context contains readable ancestors and the optional focus file. Storage shows workspace file usage and the allowance, including any paid space. App data has a separate limit in usageGet.',
			inputSchema: z.object({
				include_trash: z.boolean().optional(),
				trash_only: z.boolean().optional(),
				cursor: z.string().min(1).max(1024).optional(),
				search: z.string().trim().max(200).optional(),
				parent_id: fileIdSchema
					.nullable()
					.optional()
					.describe(
						'Only direct children of this folder or Page. Pass null for the workspace root.',
					),
				focus_id: fileIdSchema.optional(),
			}),
			outputSchema: z.object({
				files: z.array(fileMetadataSchema.extend({ access: fileAccessSchema })),
				context: z.array(
					fileMetadataSchema.extend({ access: fileAccessSchema }),
				),
				nextCursor: z.string().nullable(),
				can_create: z.boolean(),
				writes_enabled: z.boolean(),
				storage: fileStorageUsageSchema,
			}),
			handler: (args, ctx) => listFiles(ctx, args.include_trash, args),
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'filePageBacklinks',
			orgPermission: 'file:read',
			readOnly: true,
			destructive: false,
			description:
				'List Pages you can read that link to or embed this workspace file. Results use saved Page revisions. If nextCursor is present, call again with that cursor for more results, even after an empty page.',
			inputSchema: z.object({
				file_id: fileIdSchema,
				cursor: z.string().max(1024).optional(),
			}),
			outputSchema: z.object({
				pages: z.array(fileMetadataSchema.pick({ id: true, name: true })),
				nextCursor: z.string().nullable(),
			}),
			handler: (args, ctx) => listPageBacklinks(ctx, args.file_id, args.cursor),
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'fileGet',
			orgPermission: 'file:read',
			readOnly: true,
			destructive: false,
			description:
				'Read a file or an immutable revision. Use headVersion, when present, or revisionId as base_revision_id for fileWrite. revisionId and the revisions list identify immutable saved checkpoints, while headVersion identifies the current live content.',
			inputSchema: z.object({
				file_id: fileIdSchema,
				revision_id: fileIdSchema.optional(),
			}),
			outputSchema: z.object({
				file: fileDocumentSchema,
				access: fileAccessSchema,
			}),
			handler: (args, ctx) => getFile(ctx, args.file_id, args.revision_id),
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'fileCreate',
			orgPermission: ['file:create', 'file:write'],
			readOnly: false,
			destructive: false,
			description:
				'Create a private file, up to 64 KiB for text or 16 MiB for binary. Set encoding to base64 for raw bytes. For a directory, use media_type application/vnd.kody.directory and empty content. Set parent_id to nest inside a directory or page. Supply unique file_id and write_id UUIDs. Reuse both for a retry of the same creation.',
			inputSchema: fileCreateSchema,
			outputSchema: fileWriteOutputSchema,
			handler: (args, ctx) => writeFile(ctx, args),
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'fileWrite',
			orgPermission: 'file:write',
			readOnly: false,
			destructive: false,
			description:
				'Save a new immutable revision, up to 64 KiB for text or 16 MiB for binary. Supply the current base_revision_id and a unique write_id. Match the encoding returned by fileGet. Conflicts return current and proposed contents without overwriting either.',
			inputSchema: fileWriteSchema,
			outputSchema: fileWriteOutputSchema,
			handler: (args, ctx) => writeFile(ctx, args),
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'pagePatch',
			orgPermission: 'file:write',
			readOnly: false,
			destructive: false,
			description:
				'Atomically edit page blocks by stable ID. Read fileGet first: use headVersion (else revisionId) as base_revision_id and a new UUID as write_id. Insert {kind, after_id, block}, replace {kind, block}, remove {kind, block_id}, or move {kind, block_id, after_id}; null after_id means first. Replace keeps the block ID. Examples (see input schema for block shapes): {"kind":"insert","after_id":null,"block":{"id":"<new uuid>","kind":"paragraph","text":"Hello"}}. On revision_conflict or invalid_patch nothing was written; rebuild from current, use current_revision_id as base_revision_id and send a new write_id. Reuse write_id only for the identical request.',
			inputSchema: pagePatchSchema,
			outputSchema: pagePatchOutputSchema,
			handler: (args, ctx) => patchPage(ctx, args),
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'presentationImportHyperFrames',
			orgPermission: ['file:create', 'file:write'],
			readOnly: false,
			destructive: false,
			description:
				'Create a Files presentation from self-contained HyperFrames HTML. Import the slideshow manifest as slides and reveal stops, and move its speaker notes to private slide metadata. Supply assets by relative path or exact URL to include scripts, stylesheets, fonts and media. Supply timeline_asset with a distinct file ID and write ID to save larger HTML as a sibling Files asset. Read importDiagnostics in the resulting file JSON for warnings and errors that block sharing. Reuse IDs to retry.',
			inputSchema: hyperFramesImportSchema,
			outputSchema: fileWriteOutputSchema,
			handler: async (
				{ html, assets, timeline_asset: timelineAsset, ...file },
				ctx,
			) => {
				let imported: Awaited<ReturnType<typeof importHyperFramesType>>
				try {
					if (typeof __KODY_APP_FRONT__ !== 'undefined' && __KODY_APP_FRONT__) {
						const { appCompute } =
							await import('#worker/app-compute-binding.ts')
						const result = await appCompute().importHyperFrames(
							file.file_id,
							Response.json({ html, assets }).body!,
						)
						if (!result.ok) throw new Error(result.message)
						imported = await readBundleJson<
							Awaited<ReturnType<typeof importHyperFramesType>>
						>(result.value)
					} else if (
						typeof __KODY_ORIGIN_ENGINE_LOADER__ !== 'undefined' &&
						__KODY_ORIGIN_ENGINE_LOADER__
					) {
						const { presentationEngine } =
							await import('#worker/files/origin-engine-loader.ts')
						const result = await presentationEngine().importHyperFrames(
							file.file_id,
							html,
							assets,
						)
						if (!result.ok) throw new Error(result.message)
						imported = result.value
					} else {
						const { importHyperFramesPresentation } =
							await import('#worker/files/hyperframes-import.ts')
						const source = assets
							? (
									await import('#worker/files/presentation-bundle.ts')
								).assemblePresentationBundle(html, assets)
							: html
						imported = await importHyperFramesPresentation(file.file_id, source)
					}
				} catch (error) {
					throw new McpCallerError(
						error instanceof Error
							? error.message
							: 'Could not import the HyperFrames deck.',
					)
				}
				const { presentation, timelineHtml } = imported
				const timelineBytes = new TextEncoder().encode(timelineHtml)
				if (timelineBytes.byteLength > 16 * 1024 * 1024)
					throw new McpCallerError('The assembled timeline exceeds 16 MiB.')
				if (timelineAsset) {
					const timelineFile = {
						fileId: timelineAsset.file_id,
						revisionId: timelineAsset.file_id,
					}
					presentation.timelineFile = timelineFile
					if (
						!fileContentSchema.safeParse(JSON.stringify(presentation)).success
					)
						throw new McpCallerError(
							'The presentation manifest exceeds 64 KiB.',
						)
					const asset = await writeFile(ctx, {
						...timelineAsset,
						parent_id: file.parent_id,
						name: file.name.slice(0, 180) + ' timeline.html',
						media_type: 'text/html',
						encoding: 'base64',
						content: encodeCollaborationBytes(timelineBytes),
					})
					if (!asset.ok) return asset
					if (!asset.file.revisionId)
						throw new McpCallerError(
							'The timeline asset is not ready. Retry the import.',
						)
					timelineFile.revisionId = asset.file.revisionId
				} else {
					presentation.timelineHtml = timelineHtml
				}
				const content = fileContentSchema.safeParse(
					JSON.stringify(presentation),
				)
				if (!content.success)
					throw new McpCallerError(
						'The presentation exceeds 64 KiB. Supply timeline_asset for the HTML.',
					)
				return writeFile(ctx, {
					...file,
					media_type: workspacePresentationMediaType,
					content: content.data,
				})
			},
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'presentationImportPowerPoint',
			orgPermission: ['file:create', 'file:write'],
			readOnly: false,
			destructive: false,
			description:
				'Import a PowerPoint file from Files as a Kody presentation. Imports slide order, basic slide content, and private speaker notes. Supply timeline_asset with separate IDs for large decks. Read importDiagnostics for fidelity warnings and reuse IDs to retry.',
			inputSchema: powerPointImportSchema,
			outputSchema: fileWriteOutputSchema,
			handler: async (
				{
					source_file_id,
					source_revision_id,
					timeline_asset: timelineAsset,
					...file
				},
				ctx,
			) => {
				const { file: source } = await getFile(
					ctx,
					source_file_id,
					source_revision_id,
				)
				if (
					source.encoding !== 'base64' ||
					(!/\.pptx$/i.test(source.name) &&
						source.mediaType !==
							'application/vnd.openxmlformats-officedocument.presentationml.presentation')
				)
					throw new McpCallerError('Choose a PowerPoint (.pptx) file.')
				let imported: Awaited<ReturnType<typeof importPowerPointType>>
				try {
					const bytes = new Uint8Array(base64ToBytes(source.content))
					if (typeof __KODY_APP_FRONT__ !== 'undefined' && __KODY_APP_FRONT__) {
						const { appCompute } =
							await import('#worker/app-compute-binding.ts')
						const result = await appCompute().importPowerPoint(
							file.file_id,
							new Response(bytes).body!,
						)
						if (!result.ok) throw new Error(result.message)
						imported = await readBundleJson<
							Awaited<ReturnType<typeof importPowerPointType>>
						>(result.value)
					} else {
						const { importPowerPointPresentation } =
							await import('#worker/files/powerpoint-import.ts')
						imported = await importPowerPointPresentation(file.file_id, bytes)
					}
				} catch (error) {
					throw new McpCallerError(
						error instanceof Error
							? error.message
							: 'Could not import the PowerPoint file.',
					)
				}
				const { presentation, timelineHtml } = imported
				if (timelineHtml) {
					if (!timelineAsset)
						throw new McpCallerError(
							'Supply timeline_asset to import this large deck.',
						)
					presentation.timelineFile = {
						fileId: timelineAsset.file_id,
						revisionId: timelineAsset.file_id,
					}
					if (
						!fileContentSchema.safeParse(JSON.stringify(presentation)).success
					)
						throw new McpCallerError(
							'The presentation manifest exceeds 64 KiB.',
						)
					const asset = await writeFile(ctx, {
						...timelineAsset,
						parent_id: file.parent_id,
						name: file.name.slice(0, 180) + ' timeline.html',
						media_type: 'text/html',
						encoding: 'base64',
						content: encodeCollaborationBytes(
							new TextEncoder().encode(timelineHtml),
						),
					})
					if (!asset.ok) return asset
					if (!asset.file.revisionId)
						throw new McpCallerError(
							'The timeline asset is not ready. Retry the import.',
						)
					presentation.timelineFile.revisionId = asset.file.revisionId
				}
				return writeFile(ctx, {
					...file,
					media_type: workspacePresentationMediaType,
					content: JSON.stringify(presentation),
				})
			},
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'presentationPatch',
			orgPermission: 'file:write',
			readOnly: false,
			destructive: false,
			description:
				'Insert, update, move, or remove slides by stable ID in one atomic write. A slide can hold custom HTML and JavaScript and optional speaker notes. Replace a shared timeline with timeline_html or a pinned HTML revision in timeline_file. Kody rechecks the timeline and updates importDiagnostics. Declare named workspace JSON data sources in data_sources. A file manager can explicitly approve public snapshot values in approve_audience_data. Read fileGet first and supply headVersion or revisionId as base_revision_id. A null after_id inserts at the beginning. Reuse write_id when retrying.',
			inputSchema: presentationPatchSchema,
			outputSchema: fileWriteOutputSchema,
			handler: (args, ctx) => patchPresentation(ctx, args),
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'workbookPatch',
			orgPermission: 'file:write',
			readOnly: false,
			destructive: false,
			description:
				'Update workbook cell inputs, formulas, number formats, horizontal and vertical alignment, font size and family, text wrapping and overflow, text rotation, text and fill colors, borders, notes, links, bold, italic, underline, strikethrough, or checkboxes in one atomic batch. Set numberFormatCode on a cell for an Excel-style format such as 0000. Set it to null to clear the custom code. Use format for a standard format. Set rotation to an angle from -90 to 90 degrees, stacked for vertical text, or null to clear it. Pass rename_sheet with the sheet ID and new name to rename a tab and update direct formula references. Use delete_sheet with a sheet ID to remove a tab. The workbook must keep a visible sheet. Use add_sheet to create a blank tab. Optionally supply a name and after_sheet_id to insert after an existing tab. Otherwise the tab goes at the end. Use duplicate_sheet with a sheet ID and optional name to copy a tab immediately after its source. Use copy_sheet_from with the source file_id, revision_id, and sheet_id to append a copy of a tab from a readable workbook. Keep the source revision_id fixed on retry. Formulas that reference other tabs may need new references. Use move_sheet to move a tab before or after another tab by ID. Use randomize_range with the sheet ID and stable first and last row and column IDs to shuffle selected rows as a unit. Use replace_text with query and replacement to replace every match. Supply range endpoints, set scope to sheet with a sheet ID, or set scope to workbook to search all visible sheets. Optional flags are regex, match_case, match_entire_cell, and include_formulas. Formulas are skipped by default. Use clear_formatting with range endpoints to reset styles and number formats while keeping inputs, notes, links, and checkboxes. Use trim_whitespace with the same range endpoints to remove extra spaces from text while preserving formulas and nonbreaking spaces. Use remove_duplicates with the range endpoints and matching column IDs to keep the first row with each set of values. Set header to true to keep the first row out of the comparison. Use sort_range with the range endpoints and ordered rules containing a column ID and direction (ascending or descending). Set header to true to leave the first row in place. Use split_text with range endpoints to split text from the leftmost selected column into columns to its right. Omit separator to detect it or supply one character. Occupied destination cells are protected. Use fill_range with range endpoints and a direction (down, up, right, or left) to copy from the opposite edge of the range. Fill replaces destination cells, carries formatting, and adjusts relative formula references. Reuse write_id on retry. Use append_lines with a sheet ID, axis (rows or columns), and new UUIDs to add lines at the end. You may also edit the new cells in the same patch. Keep the same UUIDs on retry. Use insert_lines with a sheet ID, axis, before_id, and new UUIDs to insert lines before an existing row or column and update direct formula references. You can edit the inserted cells in the same patch. Use delete_lines with a sheet ID, axis, and stable line IDs to remove rows or columns and update surviving ranges and formulas. Use import_data with delimited text and a placement. Set new-sheet and sheet_name to create an imported tab. For cell, append, and replace placements supply a sheet ID. Cell writes at a row and column ID, append writes below existing data, and replace clears old values and writes from A1. The grid grows as needed within workbook limits. Set delimiter or custom_separator to choose a separator, and plain_text to keep values as text. Use sheet_visibility to hide or show a sheet without changing its contents. Use sheet_gridlines to show or hide the gridlines on a sheet. Use sheet_tab_color with the sheet ID and a hex color, or null to clear it. Use resize_column or resize_row with a stable sheet and line ID and a size in pixels, or null for the default. Use freeze with a sheet ID, axis, and count of leading rows or columns to pin. Pass zero to unfreeze. Use named_range with a name and stable range endpoints to add or retarget a name, or null as range to remove it. Use chart with a sheet ID, chart ID, and chart definition to add or update a chart, or null as chart to remove it. Use pivot with a sheet ID, pivot ID, and pivot definition to add or update a pivot table, or null as pivot to remove it. Use pivot_snapshot with a sheet ID, saved pivot ID, and optional name to copy current pivot results into a new tab. Formatted percentages remain numeric. Use pivot_details with the same IDs and optional row_labels and column_labels to put matching source rows in a new tab. Supply labels in grouping order, use a leading subset for subtotals, or omit labels for the grand total. Use conditional_format or dropdown with a sheet ID, rule ID, and rule definition, or null as rule to remove it. Use filter_view with a sheet ID, view ID, and named filter view to save scoped filters, or null as view to remove it. Use line_visibility with a sheet ID, axis, and stable line IDs to hide or show rows or columns. Use line_group with a sheet ID, group ID, and group endpoints to create or expand a group, set collapsed to true to collapse it, or pass null as group to remove it. Use merge_cells with stable range IDs to merge empty cells around the first cell or remove a merge with null. Omit fields to preserve them, use null to clear the number format, alignment, color, borders, note, or link, and use false to remove a text style, wrapping, or checkbox. Read fileGet for the workbook JSON and stable sheet, row, and column IDs. Supply headVersion or revisionId as base_revision_id and reuse write_id when retrying. A stale base cannot overwrite newer edits.',
			inputSchema: workbookPatchSchema,
			outputSchema: fileWriteOutputSchema,
			handler: (args, ctx) => patchWorkbook(ctx, args),
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'fileManage',
			orgPermission: 'file:read',
			readOnly: false,
			destructive: false,
			description:
				'Rename, move, trash, restore, or set an item’s inherited/restricted access policy. Access policy changes require manage_access. Use fileMovePreview before moving and include its token when inherited access changes. Use metadataVersion (or zero) as expected_version and a unique operation_id for safe retries. Folder trash and restore include descendants. Moves preserve existing grants and stable IDs.',
			inputSchema: fileManageSchema,
			outputSchema: z.object({ file: fileMetadataSchema }),
			handler: (args, ctx) => manageFile(ctx, args),
		}),
		defineDomainCapability(domain, {
			...common,
			name: 'fileDelete',
			orgPermission: 'file:delete',
			readOnly: false,
			destructive: true,
			description:
				'Permanently delete a file and all its revisions. Its id cannot be reused.',
			inputSchema: z.object({
				file_id: fileIdSchema,
				trashed_version: z
					.number()
					.int()
					.nonnegative()
					.optional()
					.describe(
						'Delete only if the item is still in Trash at this metadataVersion.',
					),
			}),
			outputSchema: z.object({ ok: z.literal(true) }),
			handler: (args, ctx) =>
				deleteFile(ctx, args.file_id, args.trashed_version),
		}),
	],
})
