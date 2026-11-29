// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { fileIdSchema } from '#universal/files.ts'
import {
	commentCommandSchema,
	roomSnapshotSchema,
	threadSchema,
	commentSchema,
	threadCommentPageSchema,
} from '#universal/file-collaboration.ts'
const scope = z.object({
	orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
	fileId: fileIdSchema,
})
const commentResult = z.object({
	sequence: z.number(),
	replayed: z.boolean(),
	threads: z.array(threadSchema),
	comments: z.array(commentSchema),
	nextCursor: z.string().nullable(),
	commentCursors: z.record(z.string(), z.string().nullable()),
})
export const readFileCollaboration = createServerFn({ method: 'GET' })
	.validator(scope.extend({ cursor: z.string().optional() }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteRead },
					{ websiteCapabilityContext },
					{ getFileCollaboration },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/website-capability.ts',
							() => import('../../src/app/website-capability.ts'),
						),
						loadServerModule(
							'../../src/files/service.ts',
							() => import('../../src/files/service.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteRead(
					{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
					(context) =>
						Effect.gen(function* () {
							return roomSnapshotSchema.parse(
								yield* legacy('getFileCollaboration', () =>
									getFileCollaboration(
										websiteCapabilityContext(context),
										data.fileId,
										data.cursor,
									),
								),
							)
						}),
				)
			}),
		),
	)
export const sendFileComment = createServerFn({ method: 'POST' })
	.validator(scope.extend({ command: commentCommandSchema }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ websiteCapabilityContext },
					{ commentOnFile },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/website-capability.ts',
							() => import('../../src/app/website-capability.ts'),
						),
						loadServerModule(
							'../../src/files/service.ts',
							() => import('../../src/files/service.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
					(context) =>
						Effect.gen(function* () {
							return commentResult.parse(
								yield* legacy('commentOnFile', () =>
									commentOnFile(
										websiteCapabilityContext(context),
										data.fileId,
										data.command,
									),
								),
							)
						}),
				)
			}),
		),
	)
export const readFileMovePreview = createServerFn({ method: 'GET' })
	.validator(scope.extend({ parentId: fileIdSchema.nullable() }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteRead },
					{ websiteCapabilityContext },
					{ previewFileMove },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/website-capability.ts',
							() => import('../../src/app/website-capability.ts'),
						),
						loadServerModule(
							'../../src/files/service.ts',
							() => import('../../src/files/service.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteRead(
					{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
					(context) =>
						Effect.gen(function* () {
							return yield* legacy('previewFileMove', () =>
								previewFileMove(
									websiteCapabilityContext(context),
									data.fileId,
									data.parentId,
								),
							)
						}),
				)
			}),
		),
	)

export const readFileThreadComments = createServerFn({ method: 'GET' })
	.validator(
		scope.extend({
			threadId: fileIdSchema,
			cursor: z.string().max(300).optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteRead },
					{ websiteCapabilityContext },
					{ getFileThreadComments },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/website-capability.ts',
							() => import('../../src/app/website-capability.ts'),
						),
						loadServerModule(
							'../../src/files/service.ts',
							() => import('../../src/files/service.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteRead(
					{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
					(context) =>
						Effect.gen(function* () {
							return threadCommentPageSchema.parse(
								yield* legacy('getFileThreadComments', () =>
									getFileThreadComments(
										websiteCapabilityContext(context),
										data.fileId,
										data.threadId,
										data.cursor,
									),
								),
							)
						}),
				)
			}),
		),
	)
