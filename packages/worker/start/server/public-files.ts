import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { fileIdSchema } from '#universal/files.ts'
import { presentationMemberAudienceToken } from '#universal/presentation-session.ts'
const scope = z.object({
	orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
	rootId: fileIdSchema,
	token: z.union([
		z.string().regex(/^[a-f0-9]{64}$/),
		z.literal(presentationMemberAudienceToken),
	]),
	itemId: fileIdSchema.optional(),
	sessionId: z.uuid().optional(),
	invite: z.boolean().optional(),
})
async function memberPresentation(data: {
	orgSlug: string
	rootId: string
	sessionId: string
	knownRevision?: string
}) {
	const [
		{ withWebsiteRead },
		{ fileCollaborationAccess },
		{ fileRoomRpc },
		{ fileStoreRpc },
	] = await Promise.all([
		import('./mutation-context.ts'),
		import('../../src/files/collaboration-access.ts'),
		import('../../src/files/room-client.ts'),
		import('../../src/files/client.ts'),
	])
	return withWebsiteRead(
		{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
		async ({ env, user }) => {
			const { access, request } = await fileCollaborationAccess(
				env,
				user.request,
				data.rootId,
			)
			if (!access.read) throw new Error('Presentation unavailable.')
			const result = await fileRoomRpc(
				env,
				request.org.id,
				data.rootId,
			).publicPresentationSession(
				request.org.id,
				data.rootId,
				data.sessionId,
				data.knownRevision,
			)
			const file = await fileStoreRpc(env, request.org.id).metadata(
				request.org.id,
				data.rootId,
			)
			if (!result || !file || file.trashedAt)
				throw new Error('Presentation unavailable.')
			return { ...result, file }
		},
	)
}

export const loadPublicFile = createServerFn({ method: 'GET' })
	.validator(scope.extend({ cursor: z.string().min(1).max(2048).optional() }))
	.handler(async ({ data }) => {
		const [
			{ getStartRequestEnv },
			{ publicFileScope, resolveLivePresentationInvitation },
			{ setResponseHeader },
		] = await Promise.all([
			import('./request-env.ts'),
			import('../../src/files/public-links.ts'),
			import('@tanstack/react-start/server'),
		])
		setResponseHeader('Cache-Control', 'private, no-store')
		setResponseHeader('Referrer-Policy', 'no-referrer')
		try {
			if (
				data.sessionId &&
				(data.invite || data.token === presentationMemberAudienceToken)
			) {
				const result =
					data.token === presentationMemberAudienceToken
						? await memberPresentation({ ...data, sessionId: data.sessionId })
						: await resolveLivePresentationInvitation(
								getStartRequestEnv(),
								data.orgSlug,
								data.rootId,
								data.sessionId,
								data.token,
							)
				const file = result.deck ?? {
					id: result.file.id,
					name: result.file.name,
					revisionId: result.position.revisionId,
					mediaType: result.file.mediaType,
					encoding: result.file.encoding,
					content: '',
				}
				return { ok: true as const, file, files: [], liveOnly: true as const }
			}
			const result = await publicFileScope(
				getStartRequestEnv(),
				data.orgSlug,
				data.rootId,
				data.token,
				data.itemId,
				data.cursor,
			)
			const file = result.file
			return {
				ok: true as const,
				file: {
					id: file.id,
					name: file.name,
					revisionId: file.headVersion ?? file.revisionId,
					mediaType: file.mediaType,
					encoding: file.encoding,
					content: file.encoding === 'base64' ? '' : file.content,
				},
				files: result.files,
				nextCursor: result.nextCursor,
			}
		} catch {
			return { ok: false as const }
		}
	})
export const loadPublicPresentationPosition = createServerFn({ method: 'GET' })
	.validator(
		scope.extend({
			sessionId: z.uuid(),
			knownRevision: z.uuid().optional(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ getStartRequestEnv },
			{ resolvePublicFileScope, resolveLivePresentationInvitation },
			{ fileRoomRpc },
			{ setResponseHeader },
			{ workspacePresentationMediaType },
		] = await Promise.all([
			import('./request-env.ts'),
			import('../../src/files/public-links.ts'),
			import('../../src/files/room-client.ts'),
			import('@tanstack/react-start/server'),
			import('#universal/workspace-presentation.ts'),
		])
		setResponseHeader('Cache-Control', 'private, no-store')
		setResponseHeader('Referrer-Policy', 'no-referrer')
		try {
			const env = getStartRequestEnv()
			if (data.invite || data.token === presentationMemberAudienceToken) {
				const { status, position, deck } =
					data.token === presentationMemberAudienceToken
						? await memberPresentation({ ...data, sessionId: data.sessionId })
						: await resolveLivePresentationInvitation(
								env,
								data.orgSlug,
								data.rootId,
								data.sessionId,
								data.token,
								data.knownRevision,
							)
				return { ok: true as const, status, position, deck }
			}
			const { ownerId, file } = await resolvePublicFileScope(
				env,
				data.orgSlug,
				data.rootId,
				data.token,
				data.itemId ?? data.rootId,
			)
			if (
				file.mediaType !== workspacePresentationMediaType ||
				!file.collaboration
			)
				return { ok: false as const }
			const session = await fileRoomRpc(
				env,
				ownerId,
				file.id,
			).publicPresentationSession(
				ownerId,
				file.id,
				data.sessionId,
				data.knownRevision,
			)
			return session
				? { ok: true as const, ...session }
				: { ok: false as const }
		} catch {
			return { ok: false as const }
		}
	})
export const setFilePublicLink = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: scope.shape.orgSlug,
			fileId: fileIdSchema,
			enabled: z.boolean(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ websiteCapabilityContext },
			{ changeFilePublicLink },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/website-capability.ts'),
			import('../../src/files/public-links.ts'),
		])
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
			(context) =>
				changeFilePublicLink(
					websiteCapabilityContext(context),
					data.fileId,
					data.enabled,
				),
		)
	})
