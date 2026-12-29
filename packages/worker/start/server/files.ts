import { pagePatchSchema } from '#universal/workspace-page.ts'
import { powerPointImportSchema } from '#universal/workspace-presentation.ts'
import { fileStorageUsageSchema } from '#universal/file-storage.ts'
import { fileDocumentHead } from '#universal/document-head.ts'
import type { websiteCapabilityContext as WebsiteCapabilityContext } from '../../src/app/website-capability.ts'
import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { readLinkedFile } from './linked-file.ts'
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
} from '#universal/files.ts'

const orgSlug = z.string().regex(/^[a-zA-Z0-9_-]+$/)
const listSchema = z.object({
	context: z.array(fileMetadataSchema.extend({ access: fileAccessSchema })),
	nextCursor: z.string().nullable(),
	files: z.array(fileMetadataSchema.extend({ access: fileAccessSchema })),
	can_create: z.boolean(),
	writes_enabled: z.boolean(),
	storage: fileStorageUsageSchema,
})
const getSchema = z.object({
	file: fileDocumentSchema,
	access: fileAccessSchema,
})

async function call(
	input: Parameters<typeof WebsiteCapabilityContext>[0],
	name: string,
	args: Record<string, unknown>,
) {
	const [{ getStaticRegistry }, { callCapabilityAsWebsite }] =
		await Promise.all([
			import('../../src/mcp/capabilities/registry.ts'),
			import('../../src/app/website-capability.ts'),
		])
	const capability = (await getStaticRegistry()).capabilityMap[name]
	if (!capability) throw new Error(`Missing capability ${name}`)
	return callCapabilityAsWebsite(input, capability, args)
}

async function previewFile(
	input: Parameters<typeof call>[0],
	fileId: string,
	revisionId?: string,
	// The Files page read also runs when a pointer rests on a link, so by
	// default a read does not list the reader as a viewer. Opening the file
	// connects to its room, which does.
	{ noteView = false } = {},
) {
	const [
		{ websiteCapabilityContext },
		{ getFile },
		{ fileCollaborationEnabled },
	] = await Promise.all([
		import('../../src/app/website-capability.ts'),
		import('../../src/files/service.ts'),
		import('../../src/files/feature.ts'),
	])
	if (!(await fileCollaborationEnabled(input.env, input.user.request)))
		throw notFound()
	return getSchema.parse(
		await getFile(websiteCapabilityContext(input), fileId, revisionId, {
			streamBinary: true,
			noteView,
		}),
	)
}
export const readFilePreview = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug,
			fileId: fileIdSchema,
			revisionId: fileIdSchema.optional(),
		}),
	)
	.handler(async ({ data }) => {
		const { withWebsiteRead } = await import('./mutation-context.ts')
		return withWebsiteRead(
			{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
			(context) =>
				previewFile(context, data.fileId, data.revisionId, {
					noteView: true,
				}),
		)
	})
export const loadFilesPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug,
			fileId: fileIdSchema.optional(),
			includeTrash: z.literal(true).optional(),
			focusId: fileIdSchema.optional(),
			/** `listVersion` of the list the browser already holds. */
			knownList: z
				.string()
				.regex(/^[0-9a-f]{64}$/)
				.optional(),
		}),
	)
	.handler(async ({ data }) => {
		const { loadScopedCollection } = await import('./collection-context.ts')
		const path = `/@${data.orgSlug}/-/files`
		const {
			bindings: env,
			request,
			user,
		} = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'files',
			returnTo:
				path +
				(data.fileId
					? `?file=${data.fileId}`
					: data.includeTrash
						? '?trash=1'
						: ''),
		})
		const { fileCollaborationEnabled, filesWorkspaceOverride } =
			await import('../../src/files/feature.ts')
		if (!(await fileCollaborationEnabled(env, user.request))) {
			// The environment kill switch cannot be opted around.
			if (filesWorkspaceOverride(env) === false) throw notFound()
			return {
				enabled: false as const,
				head: fileDocumentHead(undefined, 'Files'),
			}
		}
		const { isAuthorizedOwner } =
			await import('../../src/authorization/authorize.ts')
		const canManageStorage = await isAuthorizedOwner(
			{ env, request: user.request },
			'file:manage_access',
		)
		const input = { env, request, user }
		const { fileId } = data
		const [files, { selected, unavailable }] = await Promise.all([
			call(input, 'fileList', {
				include_trash: data.includeTrash,
				focus_id: fileId ?? data.focusId,
			}),
			// A link to a file that is gone, or that this person cannot read, opens
			// Files with a notice instead of failing the whole page.
			fileId
				? readLinkedFile(
						fileId,
						() => previewFile(input, fileId),
						async () => {
							const page = listSchema.parse(
								await call(input, 'fileList', {
									include_trash: true,
									focus_id: fileId,
								}),
							)
							return [...page.files, ...page.context]
						},
					)
				: { selected: null, unavailable: undefined },
		])
		const { context, ...list } = listSchema.parse(files)
		const { filesPageList } = await import('./files-page-list.ts')

		const embeds: Array<z.infer<typeof fileDocumentSchema>> = []
		return {
			enabled: true as const,
			...list,
			canManageStorage,
			personId: user.request.actor?.userId ?? user.mcpUser.userId,
			collaborationEnabled: true,
			...(await filesPageList(list.files, data.knownList, context)),
			embeds: embeds.filter((file) => file !== null),
			selected,
			unavailable,
			orgSlug: data.orgSlug,
			head: fileDocumentHead(selected?.file.name, 'Files'),
		}
	})

export const readFilesBatch = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug,
			cursor: z.string().max(1024).optional(),
			search: z.string().max(200).optional(),
			trash: z.boolean().optional(),
			parentId: fileIdSchema.nullable().optional(),
		}),
	)
	.handler(async ({ data }) => {
		const { withWebsiteRead } = await import('./mutation-context.ts')
		return withWebsiteRead(
			{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
			async (context) => {
				const {
					files,
					context: parents,
					nextCursor,
				} = listSchema.parse(
					await call(context, 'fileList', {
						cursor: data.cursor,
						search: data.search,
						trash_only: data.trash,
						parent_id: data.parentId,
					}),
				)
				return { files: [...files, ...parents], nextCursor }
			},
		)
	})

/** The storage meter alone, behind the same access checks as the Files page. */
export const readFilesStorageUsage = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug }))
	.handler(async ({ data }) => {
		const [
			{ loadScopedCollection },
			{ fileCollaborationEnabled },
			{ websiteCapabilityContext },
			{ readStorageUsage },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('../../src/files/feature.ts'),
			import('../../src/app/website-capability.ts'),
			import('../../src/files/service.ts'),
		])
		const {
			bindings: env,
			request,
			user,
		} = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'files',
			returnTo: `/@${data.orgSlug}/-/files`,
		})
		if (!(await fileCollaborationEnabled(env, user.request))) throw notFound()
		return fileStorageUsageSchema.parse(
			await readStorageUsage(websiteCapabilityContext({ env, request, user })),
		)
	})

export const importWorkspacePowerPoint = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug, input: powerPointImportSchema }))
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
			async (context) =>
				fileWriteOutputSchema.parse(
					await call(context, 'presentationImportPowerPoint', data.input),
				),
		)
	})

export const patchWorkspacePageBlocks = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug, input: pagePatchSchema }))
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
			async (context) =>
				fileWriteOutputSchema.parse(
					await call(context, 'pagePatch', data.input),
				),
		)
	})

export const saveFile = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug,
			input: z.union([
				fileWriteSchema.extend({
					restore_revision_id: fileIdSchema.optional(),
				}),
				fileCreateSchema,
			]),
		}),
	)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
			async (context) => {
				try {
					let input = data.input
					if ('restore_revision_id' in input && input.restore_revision_id) {
						const [{ websiteCapabilityContext }, { restoreBinaryRevision }] =
							await Promise.all([
								import('../../src/app/website-capability.ts'),
								import('../../src/files/service.ts'),
							])
						const restored = await restoreBinaryRevision(
							websiteCapabilityContext(context),
							{
								...input,
								restore_revision_id: input.restore_revision_id,
							},
						)
						if (restored)
							return { ok: true as const, file: { ...restored, content: '' } }
						const source = getSchema.parse(
							await call(context, 'fileGet', {
								file_id: input.file_id,
								revision_id: input.restore_revision_id,
							}),
						)
						const { restore_revision_id: _restore, ...write } = input
						input = { ...write, content: source.file.content }
					}
					const result = fileWriteOutputSchema.parse(
						await call(
							context,
							'name' in input ? 'fileCreate' : 'fileWrite',
							input,
						),
					)
					return result.ok && result.file.encoding === 'base64'
						? { ...result, file: { ...result.file, content: '' } }
						: result
				} catch (error) {
					return {
						ok: false as const,
						code: 'file_error' as const,
						message:
							error instanceof Error
								? error.message
								: 'Could not save. Your draft is still here.',
					}
				}
			},
		)
	})

export const appendWorkbookSheet = createServerFn({ method: 'POST' })
	.validator(
		z.object({ orgSlug, fileId: fileIdSchema, content: fileContentSchema }),
	)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
			async (context) => {
				const { file, access } = getSchema.parse(
					await call(context, 'fileGet', { file_id: data.fileId }),
				)
				const {
					readWorkspaceWorkbook,
					workspaceWorkbookMediaType,
					appendCopiedWorkbookSheet,
				} = await import('#universal/workspace-workbook.ts')
				const revision = file.headVersion ?? file.revisionId
				if (
					!access.write ||
					!revision ||
					file.mediaType !== workspaceWorkbookMediaType
				)
					throw new Error('Choose a workbook you can edit.')
				const source = readWorkspaceWorkbook(data.content)
				if (source.sheets.length !== 1)
					throw new Error('Choose one sheet to copy.')
				let content: string
				let sheetId: string
				if (
					typeof __KODY_ORIGIN_ENGINE_LOADER__ !== 'undefined' &&
					__KODY_ORIGIN_ENGINE_LOADER__
				) {
					const { workbookEngine } =
						await import('#worker/files/origin-engine-loader.ts')
					const copied = await workbookEngine().appendCopiedSheet(
						file.content,
						data.content,
						source.sheets[0]!.id,
					)
					if (!copied.ok) throw new Error(copied.message)
					;({ content, sheetId } = copied.value)
				} else {
					;({ content, sheetId } = await appendCopiedWorkbookSheet(
						readWorkspaceWorkbook(file.content),
						source,
						source.sheets[0]!.id,
					))
				}
				const result = fileWriteOutputSchema.parse(
					await call(context, 'fileWrite', {
						file_id: file.id,
						write_id: crypto.randomUUID(),
						base_revision_id: revision,
						content,
					}),
				)
				if (!result.ok)
					throw new Error(
						'The destination changed. Try copying the sheet again.',
					)
				return { fileId: file.id, sheetId }
			},
		)
	})

export const readFileRevision = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug,
			fileId: fileIdSchema,
			revisionId: fileIdSchema.optional(),
		}),
	)
	.handler(async ({ data }) => {
		const { withWebsiteRead } = await import('./mutation-context.ts')
		return withWebsiteRead(
			{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
			async (context) =>
				getSchema.parse(
					await call(context, 'fileGet', {
						file_id: data.fileId,
						revision_id: data.revisionId,
					}),
				),
		)
	})

export const shareFile = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug,
			fileId: fileIdSchema,
			email: z.string().email(),
			preset: z.enum(['read', 'contribute', 'manage']),
		}),
	)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
			async (context) => {
				try {
					const result = z.object({ token: z.string() }).parse(
						await call(context, 'inviteCreate', {
							kind: 'grant',
							resource_type: 'file',
							resource_id: data.fileId,
							email: data.email,
							preset: data.preset,
						}),
					)
					return {
						ok: true as const,
						href: `/files/invites/${encodeURIComponent(result.token)}`,
					}
				} catch (error) {
					return {
						ok: false as const,
						message:
							error instanceof Error ? error.message : 'Could not share file.',
					}
				}
			},
		)
	})

export const manageWorkspaceFile = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug, input: fileManageSchema }))
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
			async (context) => {
				try {
					await call(context, 'fileManage', data.input)
					return { ok: true as const }
				} catch (error) {
					return {
						ok: false as const,
						message:
							error instanceof Error
								? error.message
								: 'Could not update this item.',
					}
				}
			},
		)
	})

export const deleteTrashedFile = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug,
			fileId: fileIdSchema,
			version: z.number().int().nonnegative(),
		}),
	)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
			async (context) => {
				try {
					await call(context, 'fileDelete', {
						file_id: data.fileId,
						trashed_version: data.version,
					})
					return { ok: true as const }
				} catch (error) {
					return {
						ok: false as const,
						message:
							error instanceof Error
								? error.message
								: 'Could not delete this file.',
					}
				}
			},
		)
	})

export const readFileHistory = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug,
			fileId: fileIdSchema,
			cursor: fileIdSchema.optional(),
		}),
	)
	.handler(async ({ data }) => {
		const { withWebsiteRead } = await import('./mutation-context.ts')
		return withWebsiteRead(
			{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
			async (context) =>
				z
					.object({
						revisions: fileMetadataSchema.shape.revisions,
						nextCursor: fileIdSchema.nullable(),
					})
					.parse(
						await call(context, 'fileHistoryGet', {
							file_id: data.fileId,
							cursor: data.cursor,
						}),
					),
		)
	})

export const readPageBacklinks = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug,
			fileId: fileIdSchema,
			cursor: z.string().max(1024).optional(),
		}),
	)
	.handler(async ({ data }) => {
		const { withWebsiteRead } = await import('./mutation-context.ts')
		return withWebsiteRead(
			{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
			async (context) =>
				z
					.object({
						pages: z.array(fileMetadataSchema.pick({ id: true, name: true })),
						nextCursor: z.string().nullable(),
					})
					.parse(
						await call(context, 'filePageBacklinks', {
							file_id: data.fileId,
							cursor: data.cursor,
						}),
					),
		)
	})

export const readPageLinkTitle = createServerFn({ method: 'POST' })
	.validator(z.object({ url: z.string().max(2048) }))
	.handler(async ({ data }) => {
		const { withWebsiteRead } = await import('./mutation-context.ts')
		return withWebsiteRead({}, async ({ env, user }) => {
			const [{ checkRateLimit }, { fetchLinkPreviewTitle }] = await Promise.all(
				[
					import('../../src/rate-limit.ts'),
					import('../../src/files/link-preview.ts'),
				],
			)
			const limit = await checkRateLimit(
				env.APP_DB,
				`page-link-preview:${user.mcpUser.userId}`,
				{
					maxRequests: 30,
					windowSeconds: 60,
				},
			)
			return limit.allowed ? fetchLinkPreviewTitle(data.url) : null
		})
	})
