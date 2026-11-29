// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { fileStorageUsageSchema } from '#universal/file-storage.ts'
import type { websiteCapabilityContext as WebsiteCapabilityContext } from '../../src/app/website-capability.ts'
import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import {
	fileAccessSchema,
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
	files: z.array(fileMetadataSchema.extend({ access: fileAccessSchema })),
	can_create: z.boolean(),
	writes_enabled: z.boolean(),
	storage: fileStorageUsageSchema,
})
const getSchema = z.object({
	file: fileDocumentSchema,
	access: fileAccessSchema,
})

const call = Effect.fn('files.call')(function* (
	input: Parameters<typeof WebsiteCapabilityContext>[0],
	name: string,
	args: Record<string, unknown>,
) {
	const [{ getStaticRegistry }, { callCapabilityAsWebsite }] =
		yield* Effect.all(
			[
				loadServerModule(
					'../../src/mcp/capabilities/registry.ts',
					() => import('../../src/mcp/capabilities/registry.ts'),
				),
				loadServerModule(
					'../../src/app/website-capability.ts',
					() => import('../../src/app/website-capability.ts'),
				),
			],
			{ concurrency: 'unbounded' },
		)
	const capability = (yield* legacy('getStaticRegistry', () =>
		getStaticRegistry(),
	)).capabilityMap[name]
	if (!capability)
		return yield* Effect.fail(new Error(`Missing capability ${name}`))
	return yield* legacy('callCapabilityAsWebsite', () =>
		callCapabilityAsWebsite(input, capability, args),
	)
})

const previewFile = Effect.fn('files.previewFile')(function* (
	input: Parameters<typeof call>[0],
	fileId: string,
	revisionId?: string,
) {
	const [
		{ websiteCapabilityContext },
		{ getFile },
		{ fileCollaborationEnabled },
	] = yield* Effect.all(
		[
			loadServerModule(
				'../../src/app/website-capability.ts',
				() => import('../../src/app/website-capability.ts'),
			),
			loadServerModule(
				'../../src/files/service.ts',
				() => import('../../src/files/service.ts'),
			),
			loadServerModule(
				'../../src/files/feature.ts',
				() => import('../../src/files/feature.ts'),
			),
		],
		{ concurrency: 'unbounded' },
	)
	if (
		!(yield* legacy('fileCollaborationEnabled', () =>
			fileCollaborationEnabled(input.env, input.user.request),
		))
	)
		return yield* Effect.fail(notFound())
	return getSchema.parse(
		yield* legacy('getFile', () =>
			getFile(websiteCapabilityContext(input), fileId, revisionId, {
				streamBinary: true,
			}),
		),
	)
})
export const readFilePreview = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug,
			fileId: fileIdSchema,
			revisionId: fileIdSchema.optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteRead } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteRead(
					{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
					(context) =>
						Effect.gen(function* () {
							return yield* previewFile(context, data.fileId, data.revisionId)
						}),
				)
			}),
		),
	)
export const loadFilesPage = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug, fileId: fileIdSchema.optional() }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ loadScopedCollection }, { loadDocumentHead }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./collection-context.ts',
								() => import('./collection-context.ts'),
							),
							loadServerModule(
								'./document-head.ts',
								() => import('./document-head.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				const path = `/@${data.orgSlug}/-/files`
				const {
					bindings: env,
					request,
					user,
				} = yield* loadScopedCollection({
					orgSlug: data.orgSlug,
					section: 'files',
					returnTo: path + (data.fileId ? `?file=${data.fileId}` : ''),
				})
				const { fileCollaborationEnabled } = yield* loadServerModule(
					'../../src/files/feature.ts',
					() => import('../../src/files/feature.ts'),
				)
				if (
					!(yield* legacy('fileCollaborationEnabled', () =>
						fileCollaborationEnabled(env, user.request),
					))
				)
					return yield* Effect.fail(notFound())
				const input = { env, request, user }
				const [files, selected] = yield* Effect.all(
					[
						call(input, 'fileList', { include_trash: true }),
						data.fileId
							? previewFile(input, data.fileId)
							: Effect.sync(() => null),
					],
					{ concurrency: 'unbounded' },
				)
				const list = listSchema.parse(files)

				const embeds: z.infer<typeof fileDocumentSchema>[] = []
				return {
					...list,
					canManageStorage: user.request.membership?.role === 'owner',
					personId: user.request.actor?.userId ?? user.mcpUser.userId,
					collaborationEnabled: true,
					files: list.files.filter((file) => !file.trashedAt),
					trashed: list.files.filter((file) => file.trashedAt),
					embeds: embeds.filter((file) => file !== null),
					selected,
					orgSlug: data.orgSlug,
					head: loadDocumentHead('orgFiles', path),
				}
			}),
		),
	)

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
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
					(context) =>
						Effect.gen(function* () {
							return yield* Effect.catchCause(
								Effect.gen(function* () {
									let input = data.input
									if (
										'restore_revision_id' in input &&
										input.restore_revision_id
									) {
										const source = getSchema.parse(
											yield* call(context, 'fileGet', {
												file_id: input.file_id,
												revision_id: input.restore_revision_id,
											}),
										)
										const { restore_revision_id: _restore, ...write } = input
										input = { ...write, content: source.file.content }
									}
									const result = fileWriteOutputSchema.parse(
										yield* call(
											context,
											'name' in input ? 'fileCreate' : 'fileWrite',
											input,
										),
									)
									return result.ok && result.file.encoding === 'base64'
										? { ...result, file: { ...result.file, content: '' } }
										: result
								}),
								(cause1) => {
									const error = Cause.squash(cause1)
									return Effect.sync(() => {
										return {
											ok: false as const,
											code: 'file_error' as const,
											message:
												error instanceof Error
													? error.message
													: 'Could not save. Your draft is still here.',
										}
									})
								},
							)
						}),
				)
			}),
		),
	)

export const readFileRevision = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug,
			fileId: fileIdSchema,
			revisionId: fileIdSchema.optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteRead } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteRead(
					{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
					(context) =>
						Effect.gen(function* () {
							return getSchema.parse(
								yield* call(context, 'fileGet', {
									file_id: data.fileId,
									revision_id: data.revisionId,
								}),
							)
						}),
				)
			}),
		),
	)

export const shareFile = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug,
			fileId: fileIdSchema,
			email: z.string().email(),
			preset: z.enum(['read', 'contribute', 'manage']),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
					(context) =>
						Effect.gen(function* () {
							return yield* Effect.catchCause(
								Effect.gen(function* () {
									const result = z.object({ token: z.string() }).parse(
										yield* call(context, 'inviteCreate', {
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
								}),
								(cause2) => {
									const error = Cause.squash(cause2)
									return Effect.sync(() => {
										return {
											ok: false as const,
											message:
												error instanceof Error
													? error.message
													: 'Could not share file.',
										}
									})
								},
							)
						}),
				)
			}),
		),
	)

export const manageWorkspaceFile = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug, input: fileManageSchema }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
					(context) =>
						Effect.gen(function* () {
							return yield* Effect.catchCause(
								Effect.gen(function* () {
									yield* call(context, 'fileManage', data.input)
									return { ok: true as const }
								}),
								(cause3) => {
									const error = Cause.squash(cause3)
									return Effect.sync(() => {
										return {
											ok: false as const,
											message:
												error instanceof Error
													? error.message
													: 'Could not update this item.',
										}
									})
								},
							)
						}),
				)
			}),
		),
	)

export const readFileHistory = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug,
			fileId: fileIdSchema,
			cursor: fileIdSchema.optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteRead } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteRead(
					{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
					(context) =>
						Effect.gen(function* () {
							return z
								.object({
									revisions: fileMetadataSchema.shape.revisions,
									nextCursor: fileIdSchema.nullable(),
								})
								.parse(
									yield* call(context, 'fileHistoryGet', {
										file_id: data.fileId,
										cursor: data.cursor,
									}),
								)
						}),
				)
			}),
		),
	)

export const readPageLinkTitle = createServerFn({ method: 'POST' })
	.validator(z.object({ url: z.string().max(2048) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteRead } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteRead({}, ({ env, user }) =>
					Effect.gen(function* () {
						const [{ checkRateLimit }, { fetchLinkPreviewTitle }] =
							yield* Effect.all(
								[
									loadServerModule(
										'../../src/rate-limit.ts',
										() => import('../../src/rate-limit.ts'),
									),
									loadServerModule(
										'../../src/files/link-preview.ts',
										() => import('../../src/files/link-preview.ts'),
									),
								],
								{ concurrency: 'unbounded' },
							)
						const limit = yield* legacy('checkRateLimit', () =>
							checkRateLimit(
								env.APP_DB,
								`page-link-preview:${user.mcpUser.userId}`,
								{
									maxRequests: 30,
									windowSeconds: 60,
								},
							),
						)
						return yield* limit.allowed
							? legacy('fetchLinkPreviewTitle', () =>
									fetchLinkPreviewTitle(data.url),
								)
							: Effect.sync(() => null)
					}),
				)
			}),
		),
	)
