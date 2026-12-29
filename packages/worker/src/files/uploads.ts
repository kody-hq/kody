import {
	withDeadline,
	outboundTimeoutMs,
} from '@kody-internal/shared/with-deadline.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	uploadSpecSchema,
	uploadPartBytes,
	uploadPartSize,
	type UploadSpec,
} from '#universal/file-uploads.ts'
import { fileStorageQuotaError } from '#universal/file-storage.ts'
import { workspaceWorkbookMediaType } from '#universal/workspace-workbook.ts'
import { workspacePresentationMediaType } from '#universal/workspace-presentation.ts'
import { isWorkspaceContainer } from '#universal/workspace-page.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import type { FileCatalog } from './catalog.ts'
import type { PendingObject, StoredFile } from './store.ts'
import { fileBlobKey } from './object-keys.ts'
import { scheduleFileAlarm } from './alarms.ts'

type UploadActor = {
	ownerId: OwnerId
	actorId: string
	profileId: string | null
}
export type UploadRequest = UploadActor & { spec: UploadSpec; author: string }
export type UploadIdentity = UploadActor & { fileId: string; writeId: string }
export type MultipartSession = UploadRequest & {
	uploadId: string
	nonce: string
	expiresAt: number
	completed?: boolean
}
type PendingUpload = PendingObject & { upload: MultipartSession }
const ttl = 24 * 60 * 60 * 1000
const expired = 'This upload has expired. Choose the file again.'
const changed = 'This file changed. Refresh before trying again.'
function matches(
	item: PendingObject | undefined,
	ref: UploadIdentity,
): item is PendingUpload {
	const session = item?.upload
	return (
		!!session &&
		session.ownerId === ref.ownerId &&
		session.actorId === ref.actorId &&
		session.profileId === ref.profileId &&
		item.fileId === ref.fileId &&
		item.writeId === ref.writeId
	)
}

/** FileStore serializes session changes. Only the authenticated request worker
 * handles the byte streams. Every pending upload reserves its full final size. */
export class ManagedUploads {
	private storage: DurableObjectStorage
	private bucket: R2Bucket
	private catalog: FileCatalog<StoredFile>
	constructor(
		storage: DurableObjectStorage,
		bucket: R2Bucket,
		catalog: FileCatalog<StoredFile>,
	) {
		this.storage = storage
		this.bucket = bucket
		this.catalog = catalog
	}
	private async checkTarget({ spec, actorId, profileId }: UploadRequest) {
		const { fileId, writeId, target } = spec
		this.catalog.checkRevisionId(fileId, writeId)
		const file = this.catalog.header(fileId)
		if (
			(await this.storage.get('deleted:' + fileId)) ||
			(!file && this.catalog.hasTransferItem(fileId)) ||
			file?.trashedAt
		)
			throw new McpCallerError('This file is no longer available.')
		if (target.kind === 'create') {
			if (
				isWorkspaceContainer(target.mediaType) ||
				[workspacePresentationMediaType, workspaceWorkbookMediaType].includes(
					target.mediaType,
				)
			)
				throw new McpCallerError('Use the editor to create this kind of file.')
			if (
				file &&
				(file.createdBy !== actorId ||
					file.createdProfileId !== profileId ||
					file.parentId !== target.parentId ||
					file.mediaType !== target.mediaType ||
					file.revisionId !== writeId)
			)
				throw new McpCallerError('This file id is already in use.')
			if (target.parentId) {
				const parent = this.catalog.header(target.parentId)
				if (
					!parent?.revisionId ||
					parent.trashedAt ||
					!isWorkspaceContainer(parent.mediaType)
				)
					throw new McpCallerError('Parent page or directory not found.')
			}
		} else if (
			!file ||
			file.encoding !== 'base64' ||
			(file.revisionId !== target.baseRevisionId && file.revisionId !== writeId)
		)
			throw new McpCallerError(changed)
		const existing = this.catalog.revision(fileId, writeId)
		if (
			existing &&
			(existing.bytes !== spec.bytes || file?.revisionId !== writeId)
		)
			throw new McpCallerError(changed)
		return { file, existing }
	}
	private parts(writeId: string) {
		return this.storage.sql
			.exec<{ partNumber: number; etag: string }>(
				'SELECT part AS partNumber,etag FROM file_upload_parts WHERE write_id=? ORDER BY part',
				writeId,
			)
			.toArray()
	}
	private async session(ref: UploadIdentity) {
		const item = await this.storage.get<PendingObject>('pending:' + ref.writeId)
		if (!matches(item, ref) || item.upload.expiresAt <= Date.now())
			throw new McpCallerError(expired)
		return item
	}
	async begin(input: UploadRequest, availableBytes: () => Promise<number>) {
		const spec = uploadSpecSchema.parse(input.spec)
		const { fileId, writeId, target, bytes } = spec
		const { file, existing } = await this.checkTarget(input)
		if (existing && file) return { state: 'committed' as const, file }
		const pending = await this.storage.list<PendingObject>({
			prefix: 'pending:',
		})
		const previous = pending.get('pending:' + writeId)
		if (previous) {
			if (
				!matches(previous, { ...input, fileId, writeId }) ||
				JSON.stringify(previous.upload.spec) !== JSON.stringify(spec)
			)
				throw new McpCallerError('This write id belongs to another upload.')
			if (previous.upload.expiresAt > Date.now())
				return {
					state: 'upload' as const,
					parts: this.parts(writeId).map((part) => part.partNumber),
				}
			await this.discard(previous)
		}
		if (await this.storage.get('active-provider'))
			return { state: 'external' as const }
		if (pending.size >= 64)
			throw new McpCallerError(
				'Too many incomplete uploads. Finish or cancel an upload and try again.',
			)
		if ((await availableBytes()) < bytes)
			throw new McpCallerError(fileStorageQuotaError)
		const key = fileBlobKey(input.ownerId, fileId, writeId)
		const nonce = crypto.randomUUID()
		const { uploadId } = await withDeadline(
			{ label: 'files.upload.begin', timeoutMs: outboundTimeoutMs.r2 },
			() =>
				this.bucket.createMultipartUpload(key, {
					httpMetadata: {
						contentType:
							target.kind === 'create' ? target.mediaType : file!.mediaType,
					},
					customMetadata: { kodyUpload: nonce },
				}),
		)
		const upload = {
			...input,
			spec,
			uploadId,
			nonce,
			expiresAt: Date.now() + ttl,
		}
		await this.storage.transaction(async (tx) => {
			await tx.put('pending:' + writeId, {
				fileId,
				writeId,
				key,
				bytes,
				sha256: '',
				upload,
			} satisfies PendingUpload)
			await scheduleFileAlarm(tx, upload.expiresAt)
		})
		return { state: 'upload' as const, parts: [] as Array<number> }
	}
	async part(ref: UploadIdentity, part: number, bytes: number) {
		const item = await this.session(ref)
		if (
			!bytes ||
			uploadPartSize(item.bytes, part) !== bytes ||
			item.upload.completed
		)
			throw new McpCallerError('Invalid upload part.')
		return {
			key: item.key,
			uploadId: item.upload.uploadId,
			spec: item.upload.spec,
		}
	}
	async acknowledge(
		ref: UploadIdentity,
		uploadId: string,
		part: R2UploadedPart,
	) {
		const item = await this.session(ref)
		if (
			item.upload.uploadId !== uploadId ||
			item.upload.completed ||
			!uploadPartSize(item.bytes, part.partNumber)
		)
			throw new McpCallerError(expired)
		this.storage.sql.exec(
			'INSERT OR REPLACE INTO file_upload_parts(write_id,part,etag) VALUES (?,?,?)',
			item.writeId,
			part.partNumber,
			part.etag,
		)
	}
	async complete(input: UploadRequest) {
		const { fileId, writeId } = input.spec
		const { file, existing } = await this.checkTarget(input)
		if (existing && file) return { state: 'committed' as const, file }
		const item = await this.session({ ...input, fileId, writeId })
		if (JSON.stringify(item.upload.spec) !== JSON.stringify(input.spec))
			throw new McpCallerError(changed)
		const parts = this.parts(writeId)
		if (parts.length !== Math.ceil(item.bytes / uploadPartBytes))
			throw new McpCallerError('This upload is incomplete. Retry to finish it.')
		if (!item.upload.completed) {
			// Completion can outlive its response. Only accept the object from this exact session.
			const object =
				(await withDeadline(
					{ label: 'files.upload.head', timeoutMs: outboundTimeoutMs.r2 },
					() => this.bucket.head(item.key),
				)) ??
				(await withDeadline(
					{ label: 'files.upload.complete', timeoutMs: outboundTimeoutMs.r2 },
					() =>
						this.bucket
							.resumeMultipartUpload(item.key, item.upload.uploadId)
							.complete(parts),
				))
			if (
				object.customMetadata?.kodyUpload !== item.upload.nonce ||
				object.size !== item.bytes
			)
				throw new McpCallerError('Upload verification failed.')
			await this.storage.put('pending:' + writeId, {
				...item,
				upload: { ...item.upload, completed: true },
			})
		}
		return { state: 'verify' as const, key: item.key, nonce: item.upload.nonce }
	}
	async commit(input: UploadRequest, nonce: string, sha256: string) {
		const { fileId, writeId } = input.spec
		const { file, existing } = await this.checkTarget(input)
		if (existing && file && existing.sha256 === sha256) return file
		const item = await this.session({ ...input, fileId, writeId })
		if (
			!item.upload.completed ||
			nonce !== item.upload.nonce ||
			!/^[0-9a-f]{64}$/.test(sha256) ||
			JSON.stringify(item.upload.spec) !== JSON.stringify(input.spec)
		)
			throw new McpCallerError('Upload verification failed.')
		const now = new Date().toISOString()
		const { target } = item.upload.spec
		const next: StoredFile = {
			...(target.kind === 'create'
				? {
						id: fileId,
						name: target.name,
						mediaType: target.mediaType,
						encoding: 'base64' as const,
						parentId: target.parentId,
						createdBy: input.actorId,
						createdProfileId: input.profileId,
						createdAt: now,
					}
				: file!),
			updatedAt: now,
			revisionId: writeId,
			revisions: [
				{
					id: writeId,
					bytes: item.bytes,
					sha256,
					author: item.upload.author,
					createdAt: now,
				},
			],
		}
		await this.storage.transaction(async (tx) => {
			this.catalog.put(next)
			await this.clear(tx, writeId)
		})
		return this.catalog.header(fileId)!
	}
	private async clear(tx: DurableObjectTransaction, writeId: string) {
		this.storage.sql.exec(
			'DELETE FROM file_upload_parts WHERE write_id=?',
			writeId,
		)
		await tx.delete('pending:' + writeId)
	}
	private async discard(item: PendingUpload) {
		const object = await withDeadline(
			{ label: 'files.upload.head', timeoutMs: outboundTimeoutMs.r2 },
			() => this.bucket.head(item.key),
		)
		if (object?.customMetadata?.kodyUpload === item.upload.nonce)
			await withDeadline(
				{ label: 'files.upload.delete', timeoutMs: outboundTimeoutMs.r2 },
				() => this.bucket.delete(item.key),
			)
		else
			await withDeadline(
				{ label: 'files.upload.abort', timeoutMs: outboundTimeoutMs.r2 },
				() =>
					this.bucket
						.resumeMultipartUpload(item.key, item.upload.uploadId)
						.abort(),
			)
		await this.storage.transaction((tx) => this.clear(tx, item.writeId))
	}
	async cancel(ref: UploadIdentity) {
		const item = await this.storage.get<PendingObject>('pending:' + ref.writeId)
		if (matches(item, ref)) await this.discard(item)
	}
	async cleanup(fileId?: string) {
		let next = Infinity
		let discarded = 0
		for (const item of (
			await this.storage.list<PendingObject>({ prefix: 'pending:' })
		).values()) {
			if (!item.upload) continue
			if (
				fileId !== undefined
					? item.fileId === fileId
					: item.upload.expiresAt <= Date.now() && discarded < 4
			) {
				await this.discard({ ...item, upload: item.upload })
				discarded++
			} else next = Math.min(next, item.upload.expiresAt)
		}
		if (Number.isFinite(next))
			await scheduleFileAlarm(this.storage, Math.max(Date.now() + 1000, next))
	}
}
