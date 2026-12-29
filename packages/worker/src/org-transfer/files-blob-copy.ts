import { fileBlobKey } from '#worker/files/object-keys.ts'
import { managedUploadLimit, uploadPartBytes } from '#universal/file-uploads.ts'
import { sha256HexOfStream } from '#worker/dr/sha256.ts'
import { fileByteLimit, type FileRevision } from '#universal/files.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

export async function copyManagedFileRevisionObject(input: {
	bucket: Pick<R2Bucket, 'get' | 'put'>
	from: OwnerId
	to: OwnerId
	fileId: string
	revision: FileRevision
	object: 'content' | 'collaboration'
	transferId: string
}) {
	const { bucket, from, to, fileId, revision, transferId } = input
	if (from === to || revision.storageId)
		throw new Error(
			'Files transfer requires separate owners and managed storage.',
		)
	const collaboration = input.object === 'collaboration'
	const bytes = collaboration ? revision.collaborationBytes : revision.bytes
	const digest = collaboration ? revision.collaborationSha256 : revision.sha256
	if (
		bytes === undefined ||
		!Number.isSafeInteger(bytes) ||
		bytes < 0 ||
		bytes > (collaboration ? fileByteLimit : managedUploadLimit) ||
		!digest ||
		!/^[a-f0-9]{64}$/u.test(digest)
	)
		throw new Error('The file revision has invalid object evidence.')
	const suffix = collaboration ? '/yjs' : ''
	const sourceKey = fileBlobKey(from, fileId, revision.id) + suffix
	const targetKey = fileBlobKey(to, fileId, revision.id) + suffix
	const verified = async (key: string) => {
		return withDeadline(
			{
				label: 'files.transfer.read_revision_object',
				timeoutMs: outboundTimeoutMs.r2,
			},
			async () => {
				const object = await bucket.get(key)
				if (!object || object.size !== bytes)
					throw new Error(
						'A transfer revision object is missing or has a different size.',
					)
				if (
					key === targetKey &&
					object.customMetadata?.filesTransferId !== transferId
				)
					throw new Error(
						'The destination revision object was not staged by this transfer attempt. Retry after staging cleanup finishes.',
					)
				if (bytes > uploadPartBytes) {
					// R2 verifies the source checksum while writing. A replay verifies
					// the previously staged destination without buffering it.
					if (
						key === targetKey &&
						(await sha256HexOfStream(object.body)) !== digest
					)
						throw new Error(
							'A transfer revision object has a different digest.',
						)
					return { data: object.body, httpMetadata: object.httpMetadata }
				}
				const data = await object.arrayBuffer()
				if (data.byteLength !== bytes || (await sha256Hex(data)) !== digest)
					throw new Error('A transfer revision object has a different digest.')
				return { data, httpMetadata: object.httpMetadata }
			},
		)
	}
	return withDeadline(
		{
			label: 'files.transfer.copy_revision_object',
			timeoutMs: outboundTimeoutMs.r2,
			drainMs: 5_000,
		},
		async (signal) => {
			const { data, httpMetadata } = await verified(sourceKey)
			signal.throwIfAborted()
			const stored = await bucket.put(targetKey, data, {
				onlyIf: { etagDoesNotMatch: '*' },
				httpMetadata,
				sha256: digest,
				customMetadata: { filesTransferId: transferId },
			})
			if (!stored) await verified(targetKey)
			return { bytes, digest }
		},
	)
}
