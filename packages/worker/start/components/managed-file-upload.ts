import { changeFileUpload } from '#start/server/file-uploads'
import {
	uploadPartBytes,
	managedUploadLimit,
	type UploadSpec,
} from '#universal/file-uploads.ts'
import { fileByteLimit } from '#universal/files.ts'
import { uploadFetch } from './upload-fetch.ts'

export class UploadError extends Error {}
export async function discardManagedUpload(orgSlug: string, spec: UploadSpec) {
	// The server's expiry alarm also releases the reservation if we're offline.
	await changeFileUpload({ data: { orgSlug, spec, action: 'cancel' } }).catch(
		() => undefined,
	)
}

/** Retries keep the write ID. The server records acknowledged parts so a lost
 * response, a failed final save or a disconnected browser can resume safely. */
export async function uploadManagedFile(
	orgSlug: string,
	spec: UploadSpec,
	file: File,
	progress: (fraction: number) => void,
	signal?: AbortSignal,
) {
	if (file.size > managedUploadLimit)
		throw new UploadError('Choose a file up to 5 GB.')
	const change = (action: 'begin' | 'finish') =>
		changeFileUpload({
			data: { orgSlug, spec, action },
			signal,
		})
	try {
		const start = await change('begin')
		if (start.state === 'error') throw new UploadError(start.message)
		if (start.state === 'external') {
			if (file.size > fileByteLimit)
				throw new UploadError(
					'This workspace’s connected bucket accepts uploads up to 16 MiB.',
				)
			return null
		}
		if (start.state === 'committed') return start.file
		if (start.state !== 'upload') throw new UploadError('Upload canceled.')
		const complete = new Set(start.parts)
		for (
			let offset = 0, part = 1;
			offset < file.size;
			offset += uploadPartBytes, part++
		) {
			signal?.throwIfAborted()
			const end = Math.min(file.size, offset + uploadPartBytes)
			if (!complete.has(part)) {
				const send = uploadFetch((fraction) =>
					progress((offset + fraction * (end - offset)) / file.size),
				)
				const response = await send(
					`/file-uploads/${orgSlug}/${spec.fileId}/${spec.writeId}/${part}`,
					{
						method: 'PUT',
						body: file.slice(offset, end, 'application/octet-stream'),
						signal,
					},
				)
				if (response.status !== 204) {
					const reason = await response.json().catch(() => null)
					throw new UploadError(
						reason?.message ?? 'Upload interrupted. Retry to continue.',
					)
				}
			}
			progress(end / file.size)
		}
		const result = await change('finish')
		if (result.state === 'committed') return result.file
		throw new UploadError(
			result.state === 'error' ? result.message : 'Retry to finish uploading.',
		)
	} catch (error) {
		if (signal?.aborted) await discardManagedUpload(orgSlug, spec)
		throw error
	}
}
