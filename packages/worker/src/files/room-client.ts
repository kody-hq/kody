import { McpCallerError } from '#worker/errors/caller-error.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import type { FileRoom, FileSessionProof } from './room.ts'

async function unwrapCallerResult<T>(
	result: Promise<{ ok: true; value: T } | { ok: false; message: string }>,
) {
	const response = await result
	if (!response.ok) throw new McpCallerError(response.message)
	return response.value
}

export function fileRoomRpc(env: Env, ownerId: OwnerId, fileId: string) {
	const stub = env.FILE_ROOM.get(
		env.FILE_ROOM.idFromName(`${ownerId}:file:${fileId}:v1`),
	)
	const rpc = stub as unknown as Pick<
		FileRoom,
		| 'read'
		| 'noteActivity'
		| 'setAgentPresence'
		| 'readPublished'
		| 'setPresentationSession'
		| 'issueAudienceTicket'
		| 'approvePresentationAudienceData'
		| 'presentationAudienceData'
		| 'publicPresentationSession'
		| 'threadCommentsResult'
		| 'snapshot'
		| 'issueTicket'
		| 'update'
		| 'write'
		| 'commentResult'
		| 'flushForRead'
		| 'exportMetadata'
		| 'transferAcquireFence'
		| 'transferRecords'
		| 'transferReviewRecord'
		| 'transferInstallRecords'
		| 'transferReleaseFence'
		| 'purge'
	>
	return {
		setAgentPresence: (...args: Parameters<FileRoom['setAgentPresence']>) =>
			rpc.setAgentPresence(...args),
		noteActivity: (...args: Parameters<FileRoom['noteActivity']>) =>
			rpc.noteActivity(...args),
		read: (...args: Parameters<FileRoom['read']>) => rpc.read(...args),
		threadComments: (...args: Parameters<FileRoom['threadComments']>) =>
			unwrapCallerResult(rpc.threadCommentsResult(...args)),
		approvePresentationAudienceData: (
			...args: Parameters<FileRoom['approvePresentationAudienceData']>
		) => rpc.approvePresentationAudienceData(...args),
		presentationAudienceData: (
			...args: Parameters<FileRoom['presentationAudienceData']>
		) => rpc.presentationAudienceData(...args),
		setPresentationSession: (
			...args: Parameters<FileRoom['setPresentationSession']>
		) => rpc.setPresentationSession(...args),
		publicPresentationSession: (
			...args: Parameters<FileRoom['publicPresentationSession']>
		) => rpc.publicPresentationSession(...args),
		readPublished: (...args: Parameters<FileRoom['readPublished']>) =>
			rpc.readPublished(...args),
		snapshot: (...args: Parameters<FileRoom['snapshot']>) =>
			rpc.snapshot(...args),
		update: (...args: Parameters<FileRoom['update']>) => rpc.update(...args),
		write: (...args: Parameters<FileRoom['write']>) => rpc.write(...args),
		comment: (...args: Parameters<FileRoom['comment']>) =>
			unwrapCallerResult(rpc.commentResult(...args)),
		flushForRead: (...args: Parameters<FileRoom['flushForRead']>) =>
			rpc.flushForRead(...args),
		exportMetadata: (...args: Parameters<FileRoom['exportMetadata']>) =>
			rpc.exportMetadata(...args),
		transferAcquireFence: (
			...args: Parameters<FileRoom['transferAcquireFence']>
		) => rpc.transferAcquireFence(...args),
		transferRecords: (...args: Parameters<FileRoom['transferRecords']>) =>
			rpc.transferRecords(...args),
		transferReviewRecord: (
			...args: Parameters<FileRoom['transferReviewRecord']>
		) => rpc.transferReviewRecord(...args),
		transferInstallRecords: (
			...args: Parameters<FileRoom['transferInstallRecords']>
		) => rpc.transferInstallRecords(...args),
		transferReleaseFence: (
			...args: Parameters<FileRoom['transferReleaseFence']>
		) => rpc.transferReleaseFence(...args),
		purge: (...args: Parameters<FileRoom['purge']>) => rpc.purge(...args),

		openAudience: async (
			subscription: Parameters<FileRoom['issueAudienceTicket']>[0],
			knownRevision?: string,
		) => {
			const ticket = await rpc.issueAudienceTicket(subscription, knownRevision)
			return withDeadline(
				{ label: 'room.fetch', timeoutMs: outboundTimeoutMs.durableObject },
				(signal) =>
					stub.fetch(
						new Request(`https://file-room/socket?ticket=${ticket}`, {
							headers: { Upgrade: 'websocket' },
							signal,
						}),
					),
			)
		},

		openSession: async (
			request: RequestContext,
			id: string,
			sessionId: string,
			session: FileSessionProof = {
				issuedAt: Date.now(),
				expiresAt: Date.now() + 15 * 60_000,
			},
			observe = false,
		) => {
			const ticket = await rpc.issueTicket(
				request,
				id,
				sessionId,
				session,
				observe,
			)
			// No signal: the deadline covers only the wait for the 101.
			return withDeadline(
				{
					label: 'file_room.socket_upgrade',
					timeoutMs: outboundTimeoutMs.http,
				},
				() =>
					stub.fetch(
						new Request(`https://file-room/socket?ticket=${ticket}`, {
							headers: { Upgrade: 'websocket' },
						}),
					),
			)
		},
	}
}
