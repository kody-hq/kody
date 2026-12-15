import {
	withDeadline,
	outboundTimeoutMs,
} from '@kody-internal/shared/with-deadline.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	readWorkspacePresentation,
	presentationSnapshotsSchema,
	workspacePresentationMediaType,
	type PresentationAudienceData,
} from '#universal/workspace-presentation.ts'
import { fileCollaborationAccess } from './collaboration-access.ts'
import { fileStoreRpc } from './client.ts'
import { fileRoomRpc } from './room-client.ts'

export async function readPresentationLiveData(
	env: Env,
	caller: RequestContext,
	fileId: string,
	revisionId?: string,
): Promise<PresentationAudienceData> {
	const { request, access } = await fileCollaborationAccess(env, caller, fileId)
	if (!access.read) return {}
	const ownerId = request.org.id
	const store = fileStoreRpc(env, ownerId)
	const file = revisionId
		? await withDeadline(
				{
					label: 'presentation-live-data.read',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => store.read(ownerId, fileId, revisionId),
			)
		: await withDeadline(
				{
					label: 'presentation-live-data.read',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => fileRoomRpc(env, ownerId, fileId).read(request, fileId),
			)
	if (file.mediaType !== workspacePresentationMediaType) return {}
	const sources = readWorkspacePresentation(file.content).dataSources ?? {}
	const entries = await Promise.all(
		Object.entries(sources).map(async ([key, source]) => {
			try {
				const sourceAccess = await fileCollaborationAccess(
					env,
					request,
					source.fileId,
				)
				if (!sourceAccess.access.read) return []
				const metadata = await withDeadline(
					{
						label: 'presentation-live-data.metadata',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => store.metadata(ownerId, source.fileId),
				)
				if (
					!metadata ||
					metadata.trashedAt ||
					metadata.encoding === 'base64' ||
					metadata.mediaType !== 'application/json'
				)
					return []
				const head = metadata.collaboration
					? await withDeadline(
							{
								label: 'presentation-live-data.read',
								timeoutMs: outboundTimeoutMs.durableObject,
							},
							() =>
								fileRoomRpc(env, ownerId, source.fileId).read(
									sourceAccess.request,
									source.fileId,
								),
						)
					: await withDeadline(
							{
								label: 'presentation-live-data.read',
								timeoutMs: outboundTimeoutMs.durableObject,
							},
							() => store.read(ownerId, source.fileId),
						)
				if (new TextEncoder().encode(head.content).byteLength > 32768) return []
				const value: unknown = JSON.parse(head.content)
				return [[key, value]] as const
			} catch (error) {
				console.info('Presentation data source unavailable', error)
				return []
			}
		}),
	)
	const result = presentationSnapshotsSchema.safeParse(
		Object.fromEntries(entries.flat()),
	)
	return result.success ? result.data : {}
}
