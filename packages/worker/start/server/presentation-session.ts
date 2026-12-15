import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { presentationPositionSchema } from '#universal/presentation-session.ts'

export const setWorkspacePresentationSession = createServerFn({
	method: 'POST',
})
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			fileId: z.uuid(),
			id: z.uuid(),
			command: z.enum([
				'start',
				'resume',
				'advance',
				'end',
				'invite',
				'revoke-invite',
			]),
			position: presentationPositionSchema.optional(),
			invitationToken: z
				.string()
				.regex(/^[a-f0-9]{64}$/)
				.optional(),
		}),
	)
	.handler(async ({ data }) => {
		const [{ withWebsiteMutation }, { fileRoomRpc }] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/files/room-client.ts'),
		])
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
			({ env, user }) =>
				fileRoomRpc(
					env,
					user.request.org.id,
					data.fileId,
				).setPresentationSession(
					user.request,
					data.fileId,
					data.id,
					data.command,
					data.position,
					data.invitationToken,
				),
		)
	})

export const loadWorkspacePresentationData = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			fileId: z.uuid(),
			revisionId: z.uuid().optional(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteRead },
			{ readPresentationLiveData },
			{ setResponseHeader },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/files/presentation-live-data.ts'),
			import('@tanstack/react-start/server'),
		])
		setResponseHeader('Cache-Control', 'private, no-store')
		try {
			return await withWebsiteRead(
				{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
				({ env, user }) =>
					readPresentationLiveData(
						env,
						user.request,
						data.fileId,
						data.revisionId,
					),
			)
		} catch {
			return {}
		}
	})

export const captureWorkspacePresentationFrame = createServerFn({
	method: 'POST',
})
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			fileId: z.uuid(),
			revisionId: z.uuid(),
			slideId: z.uuid(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteRead },
			{ websiteCapabilityContext },
			{ getFile, getFileAsset },
			{ readPresentationLiveData },
			{ capturePresentationFrame },
			{ fileCollaborationEnabled },
			{ readWorkspacePresentation, workspacePresentationMediaType },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/website-capability.ts'),
			import('../../src/files/service.ts'),
			import('../../src/files/presentation-live-data.ts'),
			import('../../src/files/presentation-frame.ts'),
			import('../../src/files/feature.ts'),
			import('#universal/workspace-presentation.ts'),
		])
		return withWebsiteRead(
			{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
			async (context) => {
				const { env, request, user } = context
				if (!(await fileCollaborationEnabled(env, user.request)))
					throw new Error('Files is unavailable in this workspace.')
				const capability = websiteCapabilityContext(context)
				const { file } = await getFile(capability, data.fileId, data.revisionId)
				if (file.mediaType !== workspacePresentationMediaType)
					throw new Error('This file is not a presentation.')
				if (!env.PRESENTATION_BROWSER || !env.PRESENTATION_CAPTURE_LIMITER)
					throw new Error('Custom slide export is unavailable on this server.')
				const limit = await env.PRESENTATION_CAPTURE_LIMITER.limit({
					key: user.mcpUser.userId,
				})
				if (!limit.success)
					throw new Error('Too many slides were exported. Try again shortly.')
				const deck = readWorkspacePresentation(file.content)
				let timeline = deck.timelineHtml
				if (deck.timelineFile) {
					const { object, file: asset } = await getFileAsset(
						capability,
						deck.timelineFile.fileId,
						deck.timelineFile.revisionId,
					)
					if (asset.mediaType !== 'text/html' || !object)
						throw new Error('The presentation timeline is unavailable.')
					timeline = new TextDecoder().decode(await object.arrayBuffer())
				}
				return capturePresentationFrame({
					browser: env.PRESENTATION_BROWSER,
					loadAsset: async (path) => {
						const result = await env.ASSETS.fetch(new URL(path, request.url))
						if (!result.ok)
							throw new Error('The presentation renderer is unavailable.')
						return result.text()
					},
					deck,
					slideId: data.slideId,
					timeline,
					data: await readPresentationLiveData(
						env,
						user.request,
						data.fileId,
						data.revisionId,
					),
				})
			},
		)
	})
