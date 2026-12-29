import {
	meterNamedWrites,
	withWriteAttribution,
} from '#worker/usage/write-scope.ts'
import {
	readWorkspacePresentation,
	workspacePresentationMediaType,
} from '#universal/workspace-presentation.ts'
import {
	readWorkspaceWorkbook,
	workspaceWorkbookMediaType,
} from '#universal/workspace-workbook.ts'
import {
	isMcpCallerError,
	McpCallerError,
} from '#worker/errors/caller-error.ts'
import {
	openFileShareValue,
	sealFileShareValue,
} from '#worker/secrets/crypto.ts'
import { reportConsumerWarning } from '#worker/outbound/consumer-errors.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { FileAssetSettings } from '#universal/file-assets.ts'
import { allStorageRows } from './storage-pages.ts'
import { scheduleFileAlarm } from './alarms.ts'
import { providerObjectStore, storageEndpoint } from './object-storage.ts'
import {
	type FileStorageConfig,
	fileStorageConfigSchema,
	fileStorageQuotaError,
} from '#universal/file-storage.ts'
import { readFileStorageQuota } from './quota.ts'
import { purgeRoomPage } from './purge.ts'
import {
	FileCatalog,
	type CatalogQuery,
	type RevisionCursor,
} from './catalog.ts'
import { fileTreePermission, type FileTreeEntry } from './tree-access.ts'
import type { EffectivePermissions } from '#worker/authorization/authorize.ts'
import { FileRetention } from './retention.ts'
import {
	admitFileOperation,
	checkCatalogCapacity,
	type FileTraffic,
} from './operation-limits.ts'
import {
	ManagedUploads,
	type MultipartSession,
	type UploadIdentity,
	type UploadRequest,
} from './uploads.ts'
import { FileStorageMigration } from './storage-migration.ts'
import {
	filesTransferState,
	readFilesTransferAttempt,
	type FilesTransferFence,
} from './transfer-fence.ts'
import { fileRoomRpc } from './room-client.ts'
import { fileStoreRpc } from './client.ts'
import {
	textFileLimitMessageFor,
	validateFileInput,
} from './input-validation.ts'
import { fileBlobPrefix, fileBlobKey as blobKey } from './object-keys.ts'
import {
	isWorkspaceContainer,
	workspaceDirectoryMediaType,
	readWorkspacePage,
	workspacePageFileReferences,
	workspacePageMediaType,
} from '#universal/workspace-page.ts'
import { DurableObject } from 'cloudflare:workers'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { base64ToBytes, bytesToBase64 } from '@kody-internal/shared/base64.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import {
	type FileMetadata,
	type FileRevision,
	fileByteLimit,
	fileContentSchema,
	filePayloadSchema,
	fileIdSchema,
	fileNameSchema,
	fileMetadataSchema,
} from '#universal/files.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

export type StoredFile = FileMetadata & {
	lastOperationFingerprint?: string
	lastOperationId?: string
	trashBatch?: string
	createdBy: string
	createdProfileId: string | null
}
type StoredPublicLink = string | { hash: string; sealedToken: string }
export type PendingObject = {
	upload?: MultipartSession
	storageId?: string
	key: string
	bytes: number
	fileId: string
	writeId: string
	sha256: string
	checkpointBytes?: number
	checkpointSha256?: string
	// Older in-flight uploads have no timestamp. Start their grace period
	// when deletion first observes them.
	settlesAt?: number
}
type ExternalBlob = { key: string; storageId: string; checkpoint: boolean }
type DeletedFileBlob = {
	fileId: string
	external?: ExternalBlob
	settlesAt?: number
	retryAfter?: number
}
const deletedBlobPrefix = 'delete-blob:'
const deletedBlobCursor = 'delete-blob-cursor'
const deletedBlobBatchSize = 8
const deletedBlobRetryMs = 60_000
const uploadGraceMs = 120_000
const retriedUploadPrefix = 'retried-upload:'

type TransferObject = {
	fileId: string
	revisionId: string
	key: string
	retryAfter: number
}

const transferObjectPrefix = (id: string) => `transfer-object:${id}:`
const transferGcPrefix = 'transfer-gc:'
export type FileStoreRpc = Pick<
	FileStore,
	| 'objectProvider'
	| 'storageStatus'
	| 'setAutomaticCleanup'
	| 'storageUsage'
	| 'configureStorage'
	| 'startStorageMigration'
	| 'storageMigrationStatus'
	| 'history'
	| 'revision'
	| 'directoryPage'
	| 'previewPath'
	| 'catalogPage'
	| 'admitAutomation'
	| 'beginUpload'
	| 'uploadPart'
	| 'acknowledgePart'
	| 'completeUpload'
	| 'commitUpload'
	| 'cancelUpload'
	| 'pageBacklinks'
	| 'setPublicLink'
	| 'assetSettings'
	| 'setAssetSettings'
	| 'publicLinkMatches'
	| 'hasPublicLink'
	| 'publicLinkSecret'
	| 'readCollaborationCheckpoint'
	| 'activateCollaboration'
	| 'reserveCollaboration'
	| 'releaseCollaboration'
	| 'manage'
	| 'metadata'
	| 'ancestors'
	| 'read'
	| 'write'
	| 'remove'
	| 'inventory'
	| 'exportCounts'
	| 'purge'
	| 'exportMetadata'
	| 'transferItemPage'
	| 'transferCollisionIds'
	| 'transferCopyObject'
	| 'transferDiscardObjects'
	| 'transferQuota'
	| 'transferPendingFileIds'
	| 'transferRevisionPage'
	| 'transferExportItem'
	| 'transferStageItem'
	| 'transferStageRevision'
	| 'transferAcquireFence'
	| 'transferPrepareItem'
	| 'transferDiscardItem'
	| 'transferReleaseFence'
>

function publicMetadata(file: StoredFile): FileMetadata {
	const {
		createdBy: _creator,
		createdProfileId: _profile,
		lastOperationId: _operation,
		lastOperationFingerprint: _fingerprint,
		trashBatch: _batch,
		...metadata
	} = file
	return metadata
}

/** One org's catalog and quota coordinator. Contents are immutable R2 objects. */
export class FileStore extends DurableObject<Env> {
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env)
		this.ctx = meterNamedWrites(this.ctx, env, 'FileStore')
	}

	private catalogIndex?: FileCatalog<StoredFile>
	private storageMigration?: FileStorageMigration
	private readonly activeCleanupKeys = new Set<string>()
	private catalog() {
		return (this.catalogIndex ??= new FileCatalog<StoredFile>(this.ctx.storage))
	}
	private migration() {
		return (this.storageMigration ??= new FileStorageMigration(
			this.ctx.storage,
			this.env,
			this.catalog(),
			(operation) => this.serial(operation),
			(id) => this.requireProvider(id),
		))
	}
	private async serial<T>(operation: () => Promise<T>): Promise<T> {
		const result = await this.ctx.blockConcurrencyWhile(async () => {
			try {
				return { ok: true as const, value: await operation() }
			} catch (error) {
				return {
					ok: false as const,
					message:
						error instanceof Error ? error.message : 'File operation failed.',
					caller: isMcpCallerError(error),
				}
			}
		})
		if (!result.ok) {
			throw result.caller
				? new McpCallerError(result.message)
				: new Error(result.message)
		}
		return result.value
	}
	private async scope(ownerId: OwnerId) {
		const stored = await this.ctx.storage.get<string>('owner')
		if (stored && stored !== ownerId)
			throw new Error('File storage owner mismatch.')
		if (!stored) await this.ctx.storage.put('owner', ownerId)
		await this.catalog().initialize()
		const fence =
			await this.ctx.storage.get<FilesTransferFence>('transfer-fence')
		if (
			fence &&
			(await filesTransferState(this.env.APP_DB, ownerId, fence)) ===
				'committed'
		)
			await this.ctx.storage.transaction(async (tx) => {
				const current = await tx.get<FilesTransferFence>('transfer-fence')
				if (current?.id !== fence.id) return
				const catalog = this.catalog()
				if (fence.role === 'source') {
					for (const prefix of ['reservation:', 'reservation-provider:']) {
						const entries = await tx.list({ prefix })
						const keys = [...entries.keys()].filter((key) =>
							catalog.transferOwnsItem(key.slice(prefix.length), fence.id),
						)
						for (let i = 0; i < keys.length; i += 128)
							await tx.delete(keys.slice(i, i + 128))
					}
				}
				catalog.concludeTransfer(fence.id, fence.role === 'source')
				await tx.delete('transfer-fence')
				await this.queueTransferObjectCleanup(tx, fence)
			})
	}
	private async writable(ownerId: OwnerId, purging = false) {
		await this.scope(ownerId)
		if (!purging && (await this.ctx.storage.get('purging')))
			throw new McpCallerError('This workspace is being deleted.')
		await this.recoverExpiredTransfer(ownerId)
		if (await this.ctx.storage.get('transfer-fence'))
			throw new McpCallerError(
				'Files are temporarily read-only during transfer.',
			)
	}
	private async recoverExpiredTransfer(ownerId: OwnerId) {
		const fence =
			await this.ctx.storage.get<FilesTransferFence>('transfer-fence')
		if (!fence) return
		const attempt = await readFilesTransferAttempt(
			this.env.APP_DB,
			ownerId,
			fence,
		)
		if (attempt.state === 'staging') return attempt.expiresAt
		if (!attempt.expired || attempt.state !== 'aborted') return
		const catalog = this.catalog()
		if (fence.role === 'target') {
			for (;;) {
				const ids = catalog.stagedItemIds(fence.id, 16)
				if (!ids.length) break
				await this.ctx.storage.transaction(async (tx) => {
					for (const id of ids) catalog.removeStagedItem(id, fence.id)
					await tx.delete(
						ids.flatMap((id) => [
							`public:${id}`,
							`asset-settings:${id}`,
							`room:${id}`,
							`transfer-item:${fence.id}:${id}`,
							`reservation:${id}`,
							`reservation-provider:${id}`,
						]),
					)
				})
			}
			for (;;) {
				const entries = await this.ctx.storage.list({
					prefix: `transfer-item:${fence.id}:`,
					limit: 32,
				})
				if (!entries.size) break
				await this.ctx.storage.delete([...entries.keys()])
			}
		}
		await this.clearTransferFence(fence)
	}
	private async assertTransferFence(
		ownerId: OwnerId,
		fence: FilesTransferFence,
	) {
		const current =
			await this.ctx.storage.get<FilesTransferFence>('transfer-fence')
		if (current?.id !== fence.id || current.role !== fence.role)
			throw new Error('The Files transfer does not hold this workspace fence.')
		return filesTransferState(this.env.APP_DB, ownerId, fence)
	}
	async transferAcquireFence(ownerId: OwnerId, fence: FilesTransferFence) {
		return this.serial(async () => {
			await this.scope(ownerId)
			await this.recoverExpiredTransfer(ownerId)
			const attempt = await readFilesTransferAttempt(
				this.env.APP_DB,
				ownerId,
				fence,
			)
			if (attempt.state !== 'staging') return false
			const current =
				await this.ctx.storage.get<FilesTransferFence>('transfer-fence')
			if (current) return current.id === fence.id && current.role === fence.role
			if (await this.ctx.storage.get('purging')) return false
			if (new FileRetention(this.ctx.storage.sql).pending().length) return false
			await this.ctx.storage.transaction(async (tx) => {
				await tx.put('transfer-fence', fence)
				await scheduleFileAlarm(tx, attempt.expiresAt * 1000)
			})
			return true
		})
	}
	async transferDiscardObjects(
		ownerId: OwnerId,
		fence: FilesTransferFence,
		fileId: string,
		revisionId: string,
		collaboration: boolean,
	) {
		return this.serial(async () => {
			await this.scope(ownerId)
			if (
				fence.role !== 'target' ||
				(await filesTransferState(this.env.APP_DB, ownerId, fence)) !==
					'aborted'
			)
				return
			const key = blobKey(ownerId, fileId, revisionId)
			const current =
				await this.ctx.storage.get<FilesTransferFence>('transfer-fence')
			for (const objectKey of collaboration ? [key, key + '/yjs'] : [key]) {
				const entry = transferObjectPrefix(fence.id) + objectKey
				const object = await this.ctx.storage.get<TransferObject>(entry)
				if (object)
					await this.discardTransferObject(fence.id, entry, object, current)
			}
		})
	}
	private async discardTransferObject(
		attemptId: string,
		entry: string,
		object: TransferObject,
		current?: FilesTransferFence,
	) {
		if (
			object.retryAfter > Date.now() ||
			(current?.role === 'target' && current.id !== attemptId)
		)
			return
		const catalog = this.catalog()
		const referenced =
			catalog.revision(object.fileId, object.revisionId, true) &&
			!(
				current?.id === attemptId &&
				catalog.transferOwnsItem(object.fileId, attemptId)
			)
		const pending = await this.ctx.storage.get<PendingObject>(
			`pending:${object.revisionId}`,
		)
		if (
			!referenced &&
			(pending?.fileId !== object.fileId || pending.storageId)
		) {
			const metadata = await withDeadline(
				{
					label: 'files.transfer.head_staged_blob',
					timeoutMs: outboundTimeoutMs.r2,
				},
				() => this.env.FILE_BLOBS.head(object.key),
			)
			if (metadata?.customMetadata?.filesTransferId === attemptId)
				await withDeadline(
					{
						label: 'files.transfer.discard_staged_blob',
						timeoutMs: outboundTimeoutMs.r2,
					},
					() => this.env.FILE_BLOBS.delete(object.key),
				)
		}
		await this.ctx.storage.delete(entry)
	}
	private async queueTransferObjectCleanup(
		tx: DurableObjectTransaction,
		fence: FilesTransferFence,
	) {
		if (fence.role !== 'target') return
		if (
			!(await tx.list({ prefix: transferObjectPrefix(fence.id), limit: 1 }))
				.size
		)
			return
		await tx.put(transferGcPrefix + fence.id, true)
		await scheduleFileAlarm(tx, Date.now())
	}
	private async cleanTransferObjects(ownerId: OwnerId) {
		await this.serial(async () => {
			await this.scope(ownerId)
			const storage = this.ctx.storage
			const cursor = await storage.get<string>('transfer-gc-cursor')
			const next = async (startAfter?: string) =>
				(await storage.list({ prefix: transferGcPrefix, limit: 1, startAfter }))
					.keys()
					.next().value
			const marker = (await next(cursor)) ?? (cursor ? await next() : undefined)
			if (!marker) {
				if (cursor) await storage.delete('transfer-gc-cursor')
				return
			}
			await storage.put('transfer-gc-cursor', marker)
			await scheduleFileAlarm(storage)
			const id = marker.slice(transferGcPrefix.length)
			const current =
				await this.ctx.storage.get<FilesTransferFence>('transfer-fence')
			const attempt = await filesTransferState(this.env.APP_DB, ownerId, {
				id,
				role: 'target',
			})
			const objects = await this.ctx.storage.list<TransferObject>({
				prefix: transferObjectPrefix(id),
				limit: 8,
			})
			if (objects.size === 0) await this.ctx.storage.delete(marker)
			else if (attempt === 'committed')
				await this.ctx.storage.delete([...objects.keys()])
			else if (attempt === 'aborted') {
				const outcomes = await Promise.allSettled(
					[...objects].map(([entry, object]) =>
						this.discardTransferObject(id, entry, object, current),
					),
				)
				for (const outcome of outcomes)
					if (outcome.status === 'rejected') throw outcome.reason
			}
		})
	}
	async transferCopyObject(input: {
		ownerId: OwnerId
		fence: FilesTransferFence
		source: OwnerId
		fileId: string
		revision: FileRevision
		object: 'content' | 'collaboration'
	}) {
		const { entry, object } = await this.serial(async () => {
			await this.scope(input.ownerId)
			if (
				input.fence.role !== 'target' ||
				(await this.assertTransferFence(input.ownerId, input.fence)) !==
					'staging'
			)
				throw new Error('The Files transfer is not staging.')
			const key =
				blobKey(input.ownerId, input.fileId, input.revision.id) +
				(input.object === 'collaboration' ? '/yjs' : '')
			const entry = transferObjectPrefix(input.fence.id) + key
			const object = {
				fileId: input.fileId,
				revisionId: input.revision.id,
				key,
				retryAfter: Date.now() + uploadGraceMs,
			}
			await this.ctx.storage.put(entry, object)
			return { entry, object }
		})
		const { copyManagedFileRevisionObject } =
			await import('#worker/org-transfer/files-blob-copy.ts')
		const copied = await copyManagedFileRevisionObject({
			bucket: this.env.FILE_BLOBS,
			from: input.source,
			to: input.ownerId,
			transferId: input.fence.id,
			fileId: input.fileId,
			revision: input.revision,
			object: input.object,
		})
		return this.serial(async () => {
			if (
				(await this.assertTransferFence(input.ownerId, input.fence)) !==
				'staging'
			)
				throw new Error('The Files transfer is not staging.')
			await this.ctx.storage.put(entry, { ...object, retryAfter: 0 })
			return copied
		})
	}
	async transferPrepareItem(
		ownerId: OwnerId,
		fence: FilesTransferFence,
		fileId: string,
		checkpointBytes = 0,
	) {
		return this.serial(async () => {
			await this.scope(ownerId)
			if ((await this.assertTransferFence(ownerId, fence)) !== 'staging')
				throw new Error('The Files transfer is not staging.')
			const catalog = this.catalog()
			if (catalog.transferOwnsItem(fileId, fence.id)) return
			if (fence.role === 'source') {
				if (!catalog.transferMetadata(fileId))
					throw new Error('The source file no longer matches the transfer.')
				catalog.setTransferVisibility(fileId, fence.id, false)
			} else {
				const staged = await this.ctx.storage.get<{
					item: Omit<StoredFile, 'revisions'>
					publicLink?: StoredPublicLink
					assetSettings: FileAssetSettings | null
				}>(`transfer-item:${fence.id}:${fileId}`)
				if (!staged || catalog.transferMetadata(fileId, true))
					throw new Error('The target file cannot be staged.')
				await this.ctx.storage.transaction(async (tx) => {
					catalog.setTransferVisibility(fileId, fence.id, true)
					catalog.put({ ...staged.item, revisions: [] })
					if (staged.publicLink)
						await tx.put(`public:${fileId}`, staged.publicLink)
					if (staged.assetSettings)
						await tx.put(`asset-settings:${fileId}`, staged.assetSettings)
					if (staged.item.collaboration) await tx.put(`room:${fileId}`, true)
					if (checkpointBytes)
						await tx.put({
							[`reservation:${fileId}`]: checkpointBytes,
							[`reservation-provider:${fileId}`]: null,
						})
				})
			}
		})
	}
	async transferDiscardItem(
		ownerId: OwnerId,
		fence: FilesTransferFence,
		fileId: string,
	) {
		return this.serial(async () => {
			await this.scope(ownerId)
			const state = await filesTransferState(this.env.APP_DB, ownerId, fence)
			const catalog = this.catalog()
			if (state === 'staging')
				throw new Error('Files transfer is still staging.')
			if (fence.role !== 'target') return
			if (state === 'aborted' && catalog.transferOwnsItem(fileId, fence.id)) {
				await this.ctx.storage.transaction(async (tx) => {
					catalog.removeStagedItem(fileId, fence.id)
					await tx.delete([
						`public:${fileId}`,
						`asset-settings:${fileId}`,
						`room:${fileId}`,
						`reservation:${fileId}`,
						`reservation-provider:${fileId}`,
					])
				})
			}
			await this.ctx.storage.delete(`transfer-item:${fence.id}:${fileId}`)
		})
	}
	async transferReleaseFence(ownerId: OwnerId, fence: FilesTransferFence) {
		return this.serial(async () => {
			await this.scope(ownerId)
			const current =
				await this.ctx.storage.get<FilesTransferFence>('transfer-fence')
			if (current?.id !== fence.id) return
			if ((await this.assertTransferFence(ownerId, fence)) !== 'aborted')
				throw new Error('Cannot release an active Files transfer fence.')
			if (fence.role === 'target' && this.catalog().hasStagedItems(fence.id))
				throw new Error('Files transfer staging cleanup is incomplete.')
			await this.clearTransferFence(fence)
		})
	}
	private async clearTransferFence(fence: FilesTransferFence) {
		await this.ctx.storage.transaction(async (tx) => {
			this.catalog().concludeTransfer(fence.id, false)
			await tx.delete('transfer-fence')
			await this.queueTransferObjectCleanup(tx, fence)
		})
	}
	/** Compatibility for the previous origin and runtime during a rolling deploy.
	 * Current readers use catalogPage, directoryPage or ancestors.
	 * Remove when: the prior origin and runtime builds no longer serve requests. */
	async list(ownerId: OwnerId, includeTrash = false) {
		await this.scope(ownerId)
		return this.catalog()
			.all()
			.filter(
				(file) => file.revisionId !== null && (includeTrash || !file.trashedAt),
			)
			.map(publicMetadata)
			.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
	}
	async history(ownerId: OwnerId, fileId: string, cursor?: string) {
		await this.scope(ownerId)
		if (!this.catalog().header(fileId))
			throw new McpCallerError('File not found.')
		return this.catalog().history(fileId, cursor)
	}
	async revision(ownerId: OwnerId, fileId: string, revisionId: string) {
		await this.scope(ownerId)
		return this.catalog().revision(fileId, revisionId) ?? null
	}
	async transferItemPage(ownerId: OwnerId, after: string | null) {
		await this.scope(ownerId)
		const page = this.catalog().transferItemPage(after)
		return {
			nextCursor: page.nextCursor,
			items: await Promise.all(
				page.items.map(async (item) => {
					const { publicLink, digest } = await this.transferItemRecord(item)
					const {
						id,
						name,
						parentId,
						mediaType,
						trashedAt,
						accessMode,
						collaboration,
						revisionId,
					} = item
					return {
						id,
						name,
						parentId,
						mediaType,
						trashedAt,
						accessMode,
						collaboration,
						revisionId,
						publicLink: !!publicLink,
						digest,
					}
				}),
			),
		}
	}
	async transferCollisionIds(
		ownerId: OwnerId,
		fileIds: Array<string>,
		transferId?: string,
	) {
		return this.serial(async () => {
			await this.scope(ownerId)
			if (!transferId) await this.recoverExpiredTransfer(ownerId)
			if (
				transferId &&
				(await this.assertTransferFence(ownerId, {
					id: transferId,
					role: 'target',
				})) !== 'staging'
			)
				throw new Error('The Files transfer is not staging.')
			const deleted = await this.ctx.storage.get(
				fileIds.map((id) => `deleted:${id}`),
			)
			return fileIds.filter((id) =>
				this.hasTransferCollision(id, deleted.get(`deleted:${id}`), transferId),
			)
		})
	}
	private hasTransferCollision(
		fileId: string,
		deleted: unknown,
		transferId?: string,
	) {
		const catalog = this.catalog()
		return (
			!!deleted ||
			(catalog.hasTransferItem(fileId) &&
				(!transferId || !catalog.transferOwnsItem(fileId, transferId)))
		)
	}
	private async transferItemRecord(item: Omit<StoredFile, 'revisions'>) {
		const [publicLink, assetSettings] = await Promise.all([
			this.ctx.storage.get<StoredPublicLink>(`public:${item.id}`),
			this.ctx.storage.get<FileAssetSettings>(`asset-settings:${item.id}`),
		])
		return {
			item,
			publicLink,
			assetSettings: assetSettings ?? null,
			digest: await sha256Hex(
				JSON.stringify([item, publicLink, assetSettings ?? null]),
			),
		}
	}
	async transferExportItem(ownerId: OwnerId, fileId: string) {
		await this.scope(ownerId)
		const item = this.catalog().transferMetadata(fileId)
		if (!item) throw new McpCallerError('File not found.')
		return this.transferItemRecord(item)
	}
	async transferStageItem(input: {
		ownerId: OwnerId
		source: OwnerId
		transferId: string
		fileId: string
		expectedDigest: string
		detachFromParent: boolean
	}) {
		const { ownerId, source, transferId, fileId, expectedDigest } = input
		if (source === ownerId)
			throw new Error('Files transfer owners must differ.')
		const record = await withDeadline(
			{
				label: 'file_store.transfer_export_item',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() => fileStoreRpc(this.env, source).transferExportItem(source, fileId),
		)
		if (record.digest !== expectedDigest)
			return {
				ok: false as const,
				reason: 'The source file changed after review.',
			}
		let publicLink = record.publicLink
		if (typeof publicLink === 'object') {
			const token = await openFileShareValue(
				this.env,
				'public-link',
				`${source}:${fileId}`,
				publicLink.sealedToken,
			)
			if ((await sha256Hex(token)) !== publicLink.hash)
				throw new Error(
					'The source public link does not match its review evidence.',
				)
			publicLink = {
				hash: publicLink.hash,
				sealedToken: await sealFileShareValue(
					this.env,
					'public-link',
					`${ownerId}:${fileId}`,
					token,
				),
			}
		}
		return this.serial(async () => {
			await this.scope(ownerId)
			if (
				(await this.assertTransferFence(ownerId, {
					id: transferId,
					role: 'target',
				})) !== 'staging'
			)
				throw new Error('The Files transfer is not staging.')
			if (
				this.hasTransferCollision(
					fileId,
					await this.ctx.storage.get(`deleted:${fileId}`),
					transferId,
				)
			)
				throw new Error('The target already contains this file ID.')
			const key = `transfer-item:${transferId}:${fileId}`
			const previous = await this.ctx.storage.get<{
				digest: string
				detachFromParent: boolean
			}>(key)
			if (
				previous &&
				(previous.digest !== expectedDigest ||
					previous.detachFromParent !== input.detachFromParent)
			)
				throw new Error('The staged file does not match this transfer.')
			if (!previous) {
				const { parentId, ...root } = record.item
				await this.ctx.storage.put(key, {
					...record,
					item: input.detachFromParent ? root : record.item,
					publicLink,
					detachFromParent: input.detachFromParent,
				})
			}
			return { ok: true as const, fileId, digest: expectedDigest }
		})
	}
	async transferStageRevision(input: {
		ownerId: OwnerId
		transferId: string
		fileId: string
		revision: FileRevision
	}) {
		const { ownerId, transferId, fileId, revision } = input
		if (revision.storageId)
			throw new Error('Files transfer only stages managed revisions.')
		return this.serial(async () => {
			await this.scope(ownerId)
			if (
				!(await this.ctx.storage.get(
					`transfer-item:${transferId}:${fileId}`,
				)) ||
				this.catalog().transferMetadata(fileId)
			)
				throw new Error('The target file is not privately staged.')
			const serialized = JSON.stringify(revision)
			if (
				(await this.assertTransferFence(ownerId, {
					id: transferId,
					role: 'target',
				})) !== 'staging' ||
				!this.catalog().transferOwnsItem(fileId, transferId)
			)
				throw new Error('The target file is not privately staged.')
			this.catalog().checkRevisionId(fileId, revision.id)
			const previous = this.catalog().revision(fileId, revision.id, true)
			if (previous && JSON.stringify(previous) !== serialized)
				throw new Error('The staged revision does not match this transfer.')
			if (!previous) this.catalog().putRevision(fileId, revision)
			return {
				fileId,
				revisionId: revision.id,
				digest: await sha256Hex(serialized),
			}
		})
	}
	async transferRevisionPage(
		ownerId: OwnerId,
		after: { fileId: string; revisionId: string } | null,
	) {
		await this.scope(ownerId)
		return this.catalog().transferRevisionPage(after)
	}
	async previewPath(
		ownerId: OwnerId,
		parentId: string | null,
		names: Array<string>,
	) {
		await this.scope(ownerId)
		if (!names.length || names.length > 64) return []
		return this.catalog()
			.previewPath(parentId, names, workspaceDirectoryMediaType)
			.map(publicMetadata)
	}
	async directoryPage(
		ownerId: OwnerId,
		parentId: string | null,
		cursor?: string | { id: string; name: string },
		includeTrash = false,
		publicOnly = false,
	) {
		await this.scope(ownerId)
		const page = this.catalog().page(parentId, cursor, includeTrash, publicOnly)
		return { ...page, files: page.files.map(publicMetadata) }
	}
	private async provider(id?: string) {
		return id ? this.requireProvider(id) : null
	}
	private async requireProvider(id: string) {
		const config = await this.ctx.storage.get<FileStorageConfig>(
			`provider:${id}`,
		)
		if (!config) throw new Error('The file storage connection is missing.')
		return config
	}
	private async objects(ownerId: OwnerId, id?: string) {
		return providerObjectStore(this.env, ownerId, await this.provider(id))
	}
	async storageUsage(ownerId: OwnerId) {
		await this.scope(ownerId)
		const [{ includedBytes }, activeProvider] = await Promise.all([
			readFileStorageQuota(
				this.env.APP_DB,
				Number(this.env.FILES_INCLUDED_BYTES ?? 0),
				ownerId,
			),
			this.ctx.storage.get('active-provider'),
		])
		return {
			includedBytes,
			usedBytes: this.catalog().usedBytes(),
			external: Boolean(activeProvider),
		}
	}
	async transferQuota(ownerId: OwnerId, stagedTransferId?: string) {
		return this.serial(() => this.availableStorage(ownerId, stagedTransferId))
	}
	private async availableStorage(ownerId: OwnerId, stagedTransferId?: string) {
		const { includedBytes, usedBytes } = await this.storageUsage(ownerId)
		const fence = stagedTransferId
			? await this.ctx.storage.get<FilesTransferFence>('transfer-fence')
			: undefined
		const [reservations, pending] = await Promise.all([
			this.ctx.storage.list<number>({ prefix: 'reservation:' }),
			this.ctx.storage.list<PendingObject>({ prefix: 'pending:' }),
		])
		const committedBytes =
			usedBytes +
			Array.from(reservations).reduce(
				(sum, [key, bytes]) =>
					fence?.role === 'target' &&
					fence.id === stagedTransferId &&
					this.catalog().transferOwnsItem(
						key.slice('reservation:'.length),
						fence.id,
					)
						? sum
						: sum + bytes,
				0,
			) +
			Array.from(pending.values()).reduce(
				(sum, item) => sum + (item.storageId ? 0 : item.bytes),
				0,
			)
		return {
			includedBytes,
			availableBytes: Math.max(0, includedBytes - committedBytes),
		}
	}
	async transferPendingFileIds(ownerId: OwnerId) {
		return this.serial(async () => {
			await this.scope(ownerId)
			const pending = await this.ctx.storage.list<PendingObject>({
				prefix: 'pending:',
			})
			return [...new Set([...pending.values()].map(({ fileId }) => fileId))]
		})
	}
	async setAutomaticCleanup(ownerId: OwnerId, enabled: boolean) {
		return this.serial(async () => {
			await this.writable(ownerId)
			await this.ctx.storage.transaction(async (tx) => {
				new FileRetention(this.ctx.storage.sql).setEnabled(enabled)
				if (enabled) await scheduleFileAlarm(tx)
			})
			return this.storageStatus(ownerId)
		})
	}
	async storageStatus(ownerId: OwnerId) {
		await this.scope(ownerId)
		const providers = Array.from(
			(
				await allStorageRows<FileStorageConfig>(this.ctx.storage, 'provider:')
			).values(),
		)
		const activeId = await this.ctx.storage.get<string>('active-provider')
		return {
			automaticCleanup: !!new FileRetention(this.ctx.storage.sql).policy(),
			active: await this.provider(activeId),
			providers,
			includedStorage: this.catalog().includedStorageSummary(),
			migration: await this.migration().status(),
		}
	}
	async storageMigrationStatus(ownerId: OwnerId) {
		await this.scope(ownerId)
		return this.migration().status()
	}
	async startStorageMigration(ownerId: OwnerId) {
		return this.serial(async () => {
			await this.writable(ownerId)
			return this.migration().start()
		})
	}
	async configureStorage(ownerId: OwnerId, config: FileStorageConfig | null) {
		return this.serial(async () => {
			await this.writable(ownerId)
			if (!config) {
				await this.ctx.storage.transaction(async (tx) => {
					await tx.delete('active-provider')
					await this.migration().updateConnection(tx, null)
				})
				return this.storageStatus(ownerId)
			}
			const parsed = fileStorageConfigSchema.parse(config)
			const existing = await this.ctx.storage.get<FileStorageConfig>(
				`provider:${parsed.id}`,
			)
			parsed.endpoint = storageEndpoint(parsed.endpoint).origin
			if (
				existing &&
				(new URL(existing.endpoint).origin !== parsed.endpoint ||
					existing.bucket !== parsed.bucket ||
					existing.region !== parsed.region)
			)
				throw new Error(
					'An existing storage connection cannot change its bucket or endpoint. Create a new connection.',
				)

			const store = await providerObjectStore(this.env, ownerId, parsed)
			const key = `${fileBlobPrefix(ownerId)}connection-check/${parsed.id}`
			const bytes = new TextEncoder().encode(parsed.id)
			await this.ctx.storage.put({
				[`provider-probe-config:${parsed.id}`]: parsed,
				[`provider-probe:${parsed.id}`]: true,
			})
			try {
				await store.put(key, bytes)
				const result = await store.get(key)
				if (
					!result ||
					(await sha256Hex(await result.arrayBuffer())) !==
						(await sha256Hex(bytes))
				)
					throw new Error('Storage verification failed.')
			} finally {
				try {
					await store.delete(key)
					await this.ctx.storage.delete([
						`provider-probe:${parsed.id}`,
						`provider-probe-config:${parsed.id}`,
					])
				} catch (error) {
					await scheduleFileAlarm(this.ctx.storage)
					throw error
				}
			}
			await this.ctx.storage.transaction(async (tx) => {
				await tx.put({
					[`provider:${parsed.id}`]: parsed,
					'active-provider': parsed.id,
				})
				await this.migration().updateConnection(tx, parsed.id)
			})
			return this.storageStatus(ownerId)
		})
	}
	async objectProvider(ownerId: OwnerId, key: string) {
		await this.scope(ownerId)
		const prefix = fileBlobPrefix(ownerId)
		if (!key.startsWith(prefix)) throw new Error('File storage owner mismatch.')
		const [fileId, revisionId, suffix, ...extra] = key
			.slice(prefix.length)
			.split('/')
		if (!fileId || !revisionId || extra.length || (suffix && suffix !== 'yjs'))
			throw new Error('Invalid file object key.')
		const revision = this.catalog().revision(fileId, revisionId)
		const pending = revision
			? undefined
			: await this.ctx.storage.get<PendingObject>(`pending:${revisionId}`)
		if (!revision && (!pending || pending.fileId !== fileId))
			// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- the id comes from a stored row, not from the caller
			throw new Error('File revision not found.')
		return this.provider(revision?.storageId ?? pending?.storageId)
	}
	async assetSettings(ownerId: OwnerId, fileId: string) {
		await this.scope(ownerId)
		if (!this.catalog().transferMetadata(fileId)) return null
		return (
			(await this.ctx.storage.get<FileAssetSettings>(
				`asset-settings:${fileId}`,
			)) ?? null
		)
	}

	async setAssetSettings(
		ownerId: OwnerId,
		fileId: string,
		settings: FileAssetSettings,
	) {
		return this.serial(async () => {
			await this.writable(ownerId)
			const file = await this.metadata(ownerId, fileId)
			if (!file || file.trashedAt) throw new McpCallerError('File not found.')
			await this.ctx.storage.put(`asset-settings:${fileId}`, settings)
		})
	}

	async setPublicLink(
		ownerId: OwnerId,
		fileId: string,
		tokenHash: string | null,
		sealedToken?: string,
	) {
		return this.serial(async () => {
			await this.writable(ownerId)
			const file = await this.metadata(ownerId, fileId)
			if (!file || file.trashedAt) return { ok: false as const }
			if (tokenHash)
				await this.ctx.storage.put(
					`public:${fileId}`,
					sealedToken ? { hash: tokenHash, sealedToken } : tokenHash,
				)
			else await this.ctx.storage.delete(`public:${fileId}`)
			return { ok: true as const }
		})
	}
	async publicLinkMatches(ownerId: OwnerId, fileId: string, tokenHash: string) {
		await this.scope(ownerId)
		if (!this.catalog().transferMetadata(fileId)) return false
		const expected = await this.ctx.storage.get<
			string | { hash: string; sealedToken: string }
		>(`public:${fileId}`)
		const matches =
			!!expected &&
			(typeof expected === 'string' ? expected : expected.hash) === tokenHash
		if (matches) admitFileOperation(this.ctx.storage.sql, 'public')
		return matches
	}
	async publicLinkSecret(ownerId: OwnerId, fileId: string) {
		await this.scope(ownerId)
		if (!this.catalog().transferMetadata(fileId)) return null
		const record = await this.ctx.storage.get<
			string | { hash: string; sealedToken: string }
		>(`public:${fileId}`)
		return record && typeof record !== 'string' ? record.sealedToken : null
	}

	async hasPublicLink(ownerId: OwnerId, fileId: string) {
		await this.scope(ownerId)
		if (!this.catalog().transferMetadata(fileId)) return false
		return !!(await this.ctx.storage.get<string>(`public:${fileId}`))
	}

	async readCollaborationCheckpoint(ownerId: OwnerId, fileId: string) {
		await this.scope(ownerId)
		const file = await this.metadata(ownerId, fileId)
		const revision = file?.revisionId
			? this.catalog().revision(fileId, file.revisionId)
			: undefined
		if (!revision?.collaborationSha256) return null
		const object = await this.readRevisionObject(
			ownerId,
			fileId,
			revision,
			'/yjs',
		)
		if (!object) throw new Error('Shared checkpoint is missing.')
		const bytes = new Uint8Array(await object.arrayBuffer())
		if ((await sha256Hex(bytes)) !== revision.collaborationSha256)
			throw new Error('Shared checkpoint integrity check failed.')
		return bytes
	}

	async activateCollaboration(ownerId: OwnerId, fileId: string) {
		return this.serial(async () => {
			await this.writable(ownerId)
			const file = this.catalog().get(fileId)
			if (!file || file.trashedAt) throw new McpCallerError('File not found.')
			if (!file.collaboration)
				await this.ctx.storage.transaction(async (tx) => {
					this.catalog().putMetadata({ ...file, collaboration: true })
					await tx.put(`room:${fileId}`, true)
				})
		})
	}

	async reserveCollaboration(input: {
		ownerId: OwnerId
		fileId: string
		bytes: number
		maxBytes: number
	}) {
		return this.serial(async () => {
			await this.writable(input.ownerId)
			checkCatalogCapacity(this.ctx.storage.sql)
			// A room may still be finishing an edit while remove() is waiting
			// for cleanup. Its late reservation could never be checkpointed.
			if (await this.ctx.storage.get(`deleted:${input.fileId}`))
				throw new McpCallerError('File not found.')
			const external = await this.ctx.storage.get<string>('active-provider')
			if (external) {
				await this.ctx.storage.delete(`reservation:${input.fileId}`)
				await this.ctx.storage.put(
					`reservation-provider:${input.fileId}`,
					external,
				)
				return
			}
			const reservations = await this.ctx.storage.list<number>({
				prefix: 'reservation:',
			})
			const used = this.catalog().usedBytes()
			const pending = await this.ctx.storage.list<PendingObject>({
				prefix: 'pending:',
			})
			const pendingBytes = Array.from(pending.values()).reduce(
				(sum, item) => sum + (item.storageId ? 0 : item.bytes),
				0,
			)
			const other = Array.from(reservations.entries()).reduce(
				(total, [key, bytes]) =>
					total + (key === `reservation:${input.fileId}` ? 0 : bytes),
				0,
			)
			const { includedBytes } = await readFileStorageQuota(
				this.env.APP_DB,
				input.maxBytes,
				input.ownerId,
			)
			if (
				!Number.isSafeInteger(input.bytes) ||
				input.bytes < 0 ||
				includedBytes <= 0 ||
				used + other + pendingBytes + input.bytes > includedBytes
			)
				throw new Error(fileStorageQuotaError)
			await this.ctx.storage.put({
				[`reservation:${input.fileId}`]: input.bytes,
				[`reservation-provider:${input.fileId}`]: null,
			})
		})
	}
	async releaseCollaboration(ownerId: OwnerId, fileId: string) {
		return this.serial(async () => {
			await this.writable(ownerId)
			await this.ctx.storage.delete([
				`reservation:${fileId}`,
				`reservation-provider:${fileId}`,
			])
		})
	}

	async admitAutomation(
		ownerId: OwnerId,
		kind: FileTraffic,
		actorUserId?: string,
	) {
		return withWriteAttribution({ actorUserId }, async () => {
			await this.scope(ownerId)
			admitFileOperation(this.ctx.storage.sql, kind)
		})
	}
	async catalogPage(ownerId: OwnerId, query: CatalogQuery, focusId?: string) {
		await this.scope(ownerId)
		const catalog = this.catalog()
		const page = catalog.recent(query)
		const files = page.files.map(publicMetadata)
		const seen = new Set(files.map((file) => file.id))
		const context: Array<FileMetadata> = []
		// Parents provide the permission chain, even when they fall outside the page.
		for (let id of [focusId, ...files.map((file) => file.parentId)]) {
			while (id && !seen.has(id)) {
				seen.add(id)
				const parent = catalog.header(id)
				if (!parent) break
				context.push(publicMetadata(parent))
				id = parent.parentId
			}
		}
		return { files, context, nextCursor: page.nextCursor }
	}
	async pageBacklinks(
		ownerId: OwnerId,
		targetId: string,
		paths: Array<string>,
		allowedIds: Array<string>,
		cursor?: string,
	) {
		return this.serial(async () => {
			await this.scope(ownerId)
			const catalog = this.catalog()
			const pending = catalog.pagesMissingLinks(
				workspacePageMediaType,
				allowedIds,
				13,
				cursor,
			)
			for (const { id, revision_id } of pending.slice(0, 12)) {
				const file = await this.read(ownerId, id, revision_id)
				const page = readWorkspacePage(file.content)
				if (!page) throw new Error('A Page could not be indexed.')
				await this.ctx.storage.transaction(async () => {
					catalog.setPageLinks(
						id,
						revision_id,
						workspacePageFileReferences(page.blocks),
					)
				})
			}
			return {
				sourceIds: catalog.referencingPages(targetId, paths, allowedIds),
				nextCursor: pending.length > 12 ? pending[11]!.id : null,
			}
		})
	}

	async metadata(ownerId: OwnerId, fileId: string) {
		await this.scope(ownerId)
		const file = this.catalog().get(fileId)
		return file ? publicMetadata(file) : null
	}
	async ancestors(ownerId: OwnerId, fileId: string) {
		await this.scope(ownerId)
		const files: Array<FileMetadata> = []
		const seen = new Set<string>()
		let cursor: string | undefined = fileId
		while (cursor && !seen.has(cursor)) {
			seen.add(cursor)
			const file: StoredFile | null | undefined =
				cursor === fileId
					? this.catalog().get(cursor)
					: this.catalog().header(cursor)
			if (!file) break
			files.push(publicMetadata(file))
			cursor = file.parentId
		}
		return files
	}
	private async readRevisionObject(
		ownerId: OwnerId,
		fileId: string,
		revision: FileRevision,
		suffix = '',
	) {
		const key = blobKey(ownerId, fileId, revision.id) + suffix
		const object = await (
			await this.objects(ownerId, revision.storageId)
		).get(key)
		if (object || revision.storageId) return object
		const current = this.catalog().revision(fileId, revision.id)
		return current?.storageId
			? (await this.objects(ownerId, current.storageId)).get(key)
			: null
	}
	async read(ownerId: OwnerId, fileId: string, revisionId?: string) {
		await this.scope(ownerId)
		const file = this.catalog().get(fileId)
		if (!file?.revisionId || file.trashedAt)
			throw new McpCallerError('File not found.')
		const revision = this.catalog().revision(
			fileId,
			revisionId ?? file.revisionId,
		)
		if (!revision) throw new McpCallerError('File revision not found.')
		if (revision.bytes > fileByteLimit)
			throw new McpCallerError(
				'This file is too large for an inline read. Use the download link in Files.',
			)
		const object = await this.readRevisionObject(ownerId, fileId, revision)
		if (!object)
			throw new Error(
				'File contents are unavailable. Your file history has been preserved.',
			)
		const data = await object.arrayBuffer()
		const content =
			file.encoding === 'base64'
				? bytesToBase64(new Uint8Array(data))
				: new TextDecoder('utf-8', { ignoreBOM: true }).decode(data)
		if ((await sha256Hex(data)) !== revision.sha256)
			throw new Error('File integrity check failed.')
		return {
			...publicMetadata(file),
			revisions: file.revisions.some((r) => r.id === revision.id)
				? file.revisions
				: [revision, ...file.revisions],
			revisionId: revision.id,
			content,
		}
	}
	private uploads() {
		return new ManagedUploads(
			this.ctx.storage,
			this.env.FILE_BLOBS,
			this.catalog(),
		)
	}
	#uploadWrite<T>(
		{ ownerId, actorId }: Pick<UploadIdentity, 'ownerId' | 'actorId'>,
		write: (uploads: ManagedUploads) => Promise<T>,
	) {
		return this.serial(() =>
			withWriteAttribution({ actorUserId: actorId }, async () => {
				await this.writable(ownerId)
				return write(this.uploads())
			}),
		)
	}
	async beginUpload(input: UploadRequest) {
		return this.#uploadWrite(input, async (uploads) => {
			const result = await uploads.begin(input, async () => {
				checkCatalogCapacity(this.ctx.storage.sql)
				return (await this.availableStorage(input.ownerId)).availableBytes
			})
			return result.state === 'committed'
				? { state: result.state, file: publicMetadata(result.file) }
				: result
		})
	}
	async uploadPart(ref: UploadIdentity, part: number, bytes: number) {
		await this.writable(ref.ownerId)
		return this.uploads().part(ref, part, bytes)
	}
	async acknowledgePart(
		ref: UploadIdentity,
		uploadId: string,
		part: R2UploadedPart,
	) {
		return this.#uploadWrite(ref, (uploads) =>
			uploads.acknowledge(ref, uploadId, part),
		)
	}
	async completeUpload(input: UploadRequest) {
		return this.#uploadWrite(input, async (uploads) => {
			const result = await uploads.complete(input)
			return result.state === 'committed'
				? { state: result.state, file: publicMetadata(result.file) }
				: result
		})
	}
	async commitUpload(input: UploadRequest, nonce: string, sha256: string) {
		return this.#uploadWrite(input, async (uploads) =>
			publicMetadata(await uploads.commit(input, nonce, sha256)),
		)
	}
	async cancelUpload(ref: UploadIdentity) {
		return this.#uploadWrite(ref, (uploads) => uploads.cancel(ref))
	}
	async write(input: {
		ownerId: OwnerId
		fileId: string
		writeId: string
		baseRevisionId: string | null
		content: string
		collaborationState?: Uint8Array
		actorId: string
		profileId: string | null
		author: string
		maxBytes: number
		create?: {
			name: string
			mediaType: FileMetadata['mediaType']
			encoding?: FileMetadata['encoding']
			parentId?: string
		}
	}) {
		return withWriteAttribution({ actorUserId: input.actorId }, () =>
			this.#write(input),
		)
	}

	#write(input: Parameters<FileStore['write']>[0]) {
		return this.serial(async () => {
			await this.writable(input.ownerId)
			validateFileInput(
				() => fileIdSchema.parse(input.fileId),
				'File ID must be a UUID.',
			)
			validateFileInput(
				() => fileIdSchema.parse(input.writeId),
				'Write ID must be a UUID.',
			)
			if (await this.ctx.storage.get(`deleted:${input.fileId}`))
				throw new Error('This file has been deleted. Create a new file id.')
			const create = input.create
			if (create) {
				create.name = validateFileInput(
					() => fileNameSchema.parse(create.name),
					'File name must have between 1 and 200 characters.',
				)
				validateFileInput(
					() => fileMetadataSchema.shape.mediaType.parse(create.mediaType),
					'Use a valid file media type, such as text/plain.',
				)
			}
			let file = this.catalog().get(input.fileId)
			if (!file && this.catalog().transferMetadata(input.fileId, true))
				throw new McpCallerError('File not found.')
			const encoding =
				file?.encoding ?? (file ? 'utf8' : (input.create?.encoding ?? 'utf8'))
			if (file?.trashedAt)
				throw new Error('This file is in trash. Restore it before editing.')
			if (input.create && (input.create.encoding ?? 'utf8') !== encoding)
				throw new Error('This file id is already in use.')
			const mediaType = file?.mediaType ?? input.create?.mediaType
			const content =
				encoding === 'base64'
					? validateFileInput(
							() => filePayloadSchema.parse(input.content),
							'Supply base64 content for a file of at most 16 MiB.',
						)
					: validateFileInput(
							() => fileContentSchema.parse(input.content),
							textFileLimitMessageFor(mediaType),
						)
			const page =
				mediaType === workspacePageMediaType && encoding === 'utf8'
					? readWorkspacePage(content)
					: null
			if (mediaType === workspacePageMediaType && !page)
				throw new Error('Invalid workspace page contents.')
			if (mediaType === workspacePresentationMediaType) {
				if (encoding !== 'utf8')
					throw new McpCallerError('Presentations must use UTF-8 encoding.')
				validateFileInput(
					() => readWorkspacePresentation(content),
					'Invalid workspace presentation contents. Supply valid presentation JSON.',
				)
			}
			if (mediaType === workspaceWorkbookMediaType) {
				if (encoding !== 'utf8')
					throw new McpCallerError('Workbooks must use UTF-8 encoding.')
				validateFileInput(
					() => readWorkspaceWorkbook(content),
					'Invalid workspace workbook contents. Supply valid workbook JSON.',
				)
			}
			if (
				mediaType === workspaceDirectoryMediaType &&
				(encoding !== 'utf8' || content !== '')
			)
				throw new Error(
					'Invalid directory contents. Directories contain items, not document text.',
				)
			if (!file && create?.parentId) {
				const parentId = validateFileInput(
					() => fileIdSchema.parse(create.parentId),
					'Parent ID must be a UUID.',
				)
				const parent = this.catalog().get(parentId)
				if (
					!parent?.revisionId ||
					parent.trashedAt ||
					!isWorkspaceContainer(parent.mediaType)
				)
					throw new McpCallerError('Parent page or directory not found.')
			}
			let payload: Uint8Array<ArrayBuffer>
			try {
				payload =
					encoding === 'base64'
						? new Uint8Array(base64ToBytes(content))
						: new TextEncoder().encode(content)
			} catch {
				throw new Error('File contents must be valid base64.')
			}
			const bytes = payload.byteLength
			if (bytes > fileByteLimit)
				throw new Error('Files may contain at most 16 MiB.')
			const checkpointBytes = input.collaborationState?.byteLength ?? 0
			if (checkpointBytes > 1024 * 1024)
				throw new Error('Shared checkpoint is too large.')
			const hash = await sha256Hex(payload)
			const checkpointHash = input.collaborationState
				? await sha256Hex(new Uint8Array(input.collaborationState))
				: undefined
			if (
				input.create &&
				file &&
				(file.createdBy !== input.actorId ||
					file.createdProfileId !== input.profileId ||
					file.parentId !== input.create.parentId ||
					file.mediaType !== input.create.mediaType)
			)
				throw new Error('This file id is already in use.')
			this.catalog().checkRevisionId(input.fileId, input.writeId)
			const existing = this.catalog().revision(input.fileId, input.writeId)
			if (existing) {
				if (
					existing.sha256 !== hash ||
					existing.collaborationSha256 !== checkpointHash
				)
					throw new Error(
						'This write id was already used for different content.',
					)
				return {
					ok: true as const,
					file: await this.read(input.ownerId, input.fileId, input.writeId),
				}
			}
			if (
				input.create &&
				file &&
				(file.revisionId !== null ||
					file.createdBy !== input.actorId ||
					file.createdProfileId !== input.profileId)
			)
				throw new Error('This file id is already in use.')
			if (!file && !input.create) throw new McpCallerError('File not found.')
			if (file && file.revisionId !== input.baseRevisionId) {
				const current = await this.read(input.ownerId, input.fileId)
				return {
					ok: false as const,
					code: 'revision_conflict' as const,
					current_revision_id: current.revisionId,
					current: current.content,
					proposed: content,
				}
			}

			if (!input.collaborationState) checkCatalogCapacity(this.ctx.storage.sql)
			const pending = await this.ctx.storage.list<PendingObject>({
				prefix: 'pending:',
			})
			const retainedBytes = bytes + checkpointBytes
			const pendingKey = `pending:${input.writeId}`
			const intent = pending.get(pendingKey)
			if (intent?.upload)
				throw new McpCallerError('This write id belongs to another upload.')
			if (intent) {
				const hadCheckpoint =
					!!intent.checkpointSha256 ||
					(intent.checkpointBytes ?? intent.bytes - bytes) > 0
				if (
					intent.fileId !== input.fileId ||
					intent.sha256 !== hash ||
					hadCheckpoint !== !!checkpointHash ||
					(!hadCheckpoint && intent.bytes !== retainedBytes)
				)
					throw new Error('This write id belongs to another upload.')
				// A reconstructed room can encode the same edit with different
				// Yjs client IDs. An old PUT must settle before replacing its
				// checkpoint, even if the encoded lengths are identical.
				if (intent.checkpointSha256 !== checkpointHash) {
					const now = Date.now()
					if (intent.settlesAt === undefined)
						await this.ctx.storage.put(pendingKey, {
							...intent,
							settlesAt: now + uploadGraceMs,
						})
					if (intent.settlesAt === undefined || intent.settlesAt > now)
						throw new Error(
							'A previous checkpoint may still be uploading. Retry shortly.',
						)
				}
			}
			const reservedProvider = input.collaborationState
				? await this.ctx.storage.get<string | null>(
						`reservation-provider:${input.fileId}`,
					)
				: undefined
			const storageId = intent
				? intent.storageId
				: reservedProvider === undefined
					? await this.ctx.storage.get<string>('active-provider')
					: (reservedProvider ?? undefined)
			if (!intent && pending.size >= 64)
				throw new Error(
					'Too many incomplete uploads. Retry an existing upload or delete its file.',
				)
			if (!storageId && (!intent || retainedBytes > intent.bytes)) {
				const reservations = await this.ctx.storage.list<number>({
					prefix: 'reservation:',
				})
				const reservationKey = `reservation:${input.fileId}`
				const checkpointReserved =
					input.collaborationState &&
					reservedProvider === null &&
					(reservations.get(reservationKey) ?? 0) >= retainedBytes
				if (!checkpointReserved) {
					const { includedBytes } = await readFileStorageQuota(
						this.env.APP_DB,
						input.maxBytes,
						input.ownerId,
					)
					// The successful checkpoint consumes both its prior pending
					// upload and the room's reservation. Charge its new size once.
					const used =
						this.catalog().usedBytes() +
						Array.from(reservations).reduce(
							(total, [key, reserved]) =>
								total +
								(input.collaborationState && key === reservationKey
									? 0
									: reserved),
							0,
						) +
						Array.from(pending.values()).reduce(
							(total, item) =>
								total + (item.storageId || item === intent ? 0 : item.bytes),
							0,
						)
					if (includedBytes <= 0 || used + retainedBytes > includedBytes)
						throw new Error(fileStorageQuotaError)
				}
			}
			const now = new Date().toISOString()
			file ??= {
				id: input.fileId,
				name: input.create!.name,
				mediaType: input.create!.mediaType,
				...(input.create!.parentId ? { parentId: input.create!.parentId } : {}),
				...(encoding === 'base64' ? { encoding } : {}),
				revisionId: null,
				revisions: [],
				createdAt: now,
				updatedAt: now,
				createdBy: input.actorId,
				createdProfileId: input.profileId,
			}
			const key = blobKey(input.ownerId, input.fileId, input.writeId)
			const destination = await this.objects(input.ownerId, storageId)
			const recordIntent = () =>
				this.ctx.storage.put(pendingKey, {
					key,
					storageId,
					bytes: Math.max(retainedBytes, intent?.bytes ?? 0),
					checkpointBytes,
					checkpointSha256: checkpointHash,
					fileId: input.fileId,
					writeId: input.writeId,
					sha256: hash,
					settlesAt: Date.now() + uploadGraceMs,
				} satisfies PendingObject)
			const upload = async (
				path: string,
				body: Uint8Array,
				contentType: string,
			) => {
				// Provider resolution and verification can each take time. Persist
				// a fresh deadline before each PUT in case the isolate resets.
				await recordIntent()
				try {
					await destination.put(path, body, { httpMetadata: { contentType } })
				} catch (error) {
					// If we saw a timeout, allow the full window from that response.
					await recordIntent()
					throw error
				}
			}
			if (!file.revisionId) this.catalog().putMetadata(file)
			await upload(key, payload, file.mediaType)
			const uploaded = await destination.get(key)
			if (!uploaded || (await sha256Hex(await uploaded.arrayBuffer())) !== hash)
				throw new Error(
					'File upload could not be verified. Retry with the same write id.',
				)
			if (input.collaborationState) {
				const checkpointKey = `${key}/yjs`
				await upload(
					checkpointKey,
					input.collaborationState,
					'application/octet-stream',
				)
				const checkpoint = await destination.get(checkpointKey)
				if (
					!checkpoint ||
					(await sha256Hex(await checkpoint.arrayBuffer())) !== checkpointHash
				)
					throw new Error('Shared checkpoint could not be verified.')
			}
			const revision: FileRevision = {
				id: input.writeId,
				...(storageId ? { storageId } : {}),
				...(checkpointHash
					? {
							collaborationBytes: checkpointBytes,
							collaborationSha256: checkpointHash,
						}
					: {}),
				bytes,
				sha256: hash,
				createdAt: now,
				author: input.author,
			}
			const next = {
				...file,
				revisionId: input.writeId,
				updatedAt: now,
				revisions: [...file.revisions, revision],
			}
			await this.ctx.storage.transaction(async (transaction) => {
				this.catalog().putMetadata(next)
				this.catalog().putRevision(next.id, revision)
				// The original PUT may still land after a successful retry.
				// Keep the guard even when this commit retires the pending row.
				if (intent)
					await transaction.put(
						retriedUploadPrefix + input.fileId,
						Date.now() + uploadGraceMs,
					)
				if (page)
					this.catalog().setPageLinks(
						next.id,
						input.writeId,
						workspacePageFileReferences(page.blocks),
					)
				await transaction.delete(
					input.collaborationState
						? [
								pendingKey,
								`reservation:${input.fileId}`,
								`reservation-provider:${input.fileId}`,
							]
						: [pendingKey],
				)
			})
			return {
				ok: true as const,
				file: {
					...publicMetadata(this.catalog().get(input.fileId)!),
					content: encoding === 'base64' ? bytesToBase64(payload) : content,
				},
			}
		})
	}
	async manage(input: {
		ownerId: OwnerId
		fileId: string
		operationId: string
		expectedVersion: number
		action: 'rename' | 'move' | 'trash' | 'restore' | 'access'
		name?: string
		parentId?: string | null
		accessMode?: 'inherit' | 'restricted'
		allowedIds: Array<string>
		subtreeAccess?: EffectivePermissions
		writableParents: Array<string>
		canCreate: boolean
	}) {
		return this.serial(async () => {
			await this.writable(input.ownerId)
			validateFileInput(
				() => fileIdSchema.parse(input.operationId),
				'Operation ID must be a UUID.',
			)
			const catalog = this.catalog()
			const file = catalog.header(input.fileId)
			if (!file?.revisionId) throw new McpCallerError('File not found.')
			const fingerprint = JSON.stringify([
				input.action,
				input.expectedVersion,
				input.name ?? null,
				input.parentId ?? null,
				input.accessMode ?? null,
			])
			if (file.lastOperationId === input.operationId) {
				if (file.lastOperationFingerprint !== fingerprint)
					throw new Error(
						'This file operation ID was used for a different change.',
					)
				return publicMetadata(file)
			}
			if ((file.metadataVersion ?? 0) !== input.expectedVersion)
				throw new Error('This file changed. Refresh before trying again.')
			const allowed = new Set(input.allowedIds)
			if (!allowed.has(file.id))
				throw new Error('This file operation is not permitted.')
			const now = new Date().toISOString()
			const next = {
				...file,
				metadataVersion: (file.metadataVersion ?? 0) + 1,
				lastOperationId: input.operationId,
				lastOperationFingerprint: fingerprint,
				updatedAt: now,
			}
			if (input.action === 'access') {
				if (!input.accessMode) throw new Error('Choose an access policy.')
				next.accessMode = input.accessMode
			} else if (input.action === 'rename' || input.action === 'move') {
				if (file.trashedAt)
					throw new Error('This file is in trash. Restore it first.')
				if (input.action === 'rename')
					next.name = validateFileInput(
						() => fileNameSchema.parse(input.name),
						'File name must have between 1 and 200 characters.',
					)
				else {
					const parent = input.parentId
						? catalog.header(input.parentId)
						: undefined
					if (
						input.parentId &&
						(!parent?.revisionId ||
							parent.trashedAt ||
							!isWorkspaceContainer(parent.mediaType))
					)
						throw new McpCallerError('Parent page or directory not found.')
					const seen = new Set([file.id])
					let ancestor = parent
					while (ancestor) {
						if (seen.has(ancestor.id))
							throw new Error(
								'This file cannot move into itself or its descendants.',
							)
						seen.add(ancestor.id)
						ancestor = ancestor.parentId
							? catalog.header(ancestor.parentId)
							: undefined
					}
					if (file.parentId && !input.writableParents.includes(file.parentId))
						throw new Error(
							'This file cannot be moved out of its current parent.',
						)
					if (
						input.parentId
							? !input.writableParents.includes(input.parentId)
							: !input.canCreate
					)
						throw new Error('This file cannot be moved to that destination.')
					if (input.parentId) next.parentId = input.parentId
					else delete next.parentId
				}
			} else {
				if (input.action === 'restore' && !file.trashedAt)
					return publicMetadata(file)
				if (input.action === 'trash' && file.trashedAt)
					return publicMetadata(file)
				let detach = false
				if (input.action === 'restore' && file.parentId) {
					const parent = catalog.header(file.parentId)
					detach = !parent || !!parent.trashedAt
					if (parent && !detach && !input.writableParents.includes(parent.id))
						throw new Error(
							'This file cannot be restored into its original parent.',
						)
					if (detach && !input.canCreate)
						throw new Error(
							'This file requires workspace create permission to restore at the root.',
						)
				}
				const action = input.action
				const access = input.subtreeAccess
				const byId = new Map<string, FileTreeEntry>()
				return this.ctx.storage.transactionSync(() => {
					catalog.changeTrash(
						{
							id: file.id,
							action,
							batch: file.trashBatch,
							operationId: input.operationId,
							fingerprint,
							now,
						},
						(item) => {
							if (!access) return allowed.has(item.id)
							// Reuse parent paths across siblings without retaining every folder in the tree.
							if (byId.size > 256) byId.clear()
							const cached = byId.has(item.id)
							byId.set(item.id, item)
							let id = item.parentId
							while (id && !byId.has(id)) {
								const parent = catalog.header(id)
								if (!parent) break
								byId.set(id, parent)
								id = parent.parentId
							}
							const permitted =
								fileTreePermission(access, byId, 'file:read', item.id) &&
								fileTreePermission(access, byId, 'file:delete', item.id)
							if (!cached) byId.delete(item.id)
							return permitted
						},
					)
					const updated = catalog.header(file.id)!
					if (detach) {
						delete updated.parentId
						catalog.putMetadata(updated)
					}
					return publicMetadata(updated)
				})
			}
			catalog.putMetadata(next)
			return publicMetadata(next)
		})
	}

	async remove(
		ownerId: OwnerId,
		fileId: string,
		trashedVersion?: number,
		cleanupSince?: number,
	) {
		const result = await this.serial(async () => {
			await this.writable(ownerId)
			const file = this.catalog().get(fileId)
			if (!file) return { removed: false, collaboration: false }
			if (
				cleanupSince !== undefined &&
				(!new FileRetention(this.ctx.storage.sql).canRemove(
					fileId,
					cleanupSince,
				) ||
					(file.metadataVersion ?? 0) !== trashedVersion)
			)
				return { removed: false, collaboration: false }
			if (
				trashedVersion !== undefined &&
				(!file.trashedAt || (file.metadataVersion ?? 0) !== trashedVersion)
			)
				throw new McpCallerError(
					'This file changed or was restored. Refresh Trash before trying again.',
				)
			if (this.catalog().hasChildren(fileId))
				throw new Error(
					'This file contains other items. Remove its contents first.',
				)
			const pending = await this.ctx.storage.list<PendingObject>({
				prefix: 'pending:',
			})
			if (
				cleanupSince !== undefined &&
				[...pending.values()].some((item) => item.fileId === fileId)
			)
				return { removed: false, collaboration: false }
			if (
				[...pending.values()].some(
					(item) => item.upload && item.fileId === fileId,
				)
			)
				await this.uploads().cleanup(fileId)
			const external = this.externalObjects(ownerId, pending, fileId)
			const settling = retriedUploadPrefix + fileId
			let settlesAt = (await this.ctx.storage.get<number>(settling)) ?? 0
			for (const item of pending.values())
				if (item.fileId === fileId)
					settlesAt = Math.max(
						settlesAt,
						item.settlesAt ?? Date.now() + uploadGraceMs,
					)
			const prefix = `${deletedBlobPrefix}${fileId}:`
			await this.ctx.storage.transaction(async (tx) => {
				await tx.put({
					[`deleted:${fileId}`]: true,
					[`delete-room:${fileId}`]: true,
					[`${prefix}0`]: { fileId, settlesAt } satisfies DeletedFileBlob,
				})
				// External providers cannot list by prefix. Retain each locator
				// before removing the history and any unfinished uploads.
				for (let i = 0; i < external.length; i += 100) {
					const page: Record<string, DeletedFileBlob> = {}
					for (const ref of external.slice(i, i + 100)) {
						page[prefix + ref.key] = { fileId, external: ref, settlesAt }
					}
					await tx.put(page)
				}
				// A reset before either cleanup starts must leave a wake-up.
				await scheduleFileAlarm(tx)
				this.catalog().remove(fileId)
				await tx.delete([
					`public:${fileId}`,
					`asset-settings:${fileId}`,
					`reservation:${fileId}`,
					`reservation-provider:${fileId}`,
					settling,
					...Array.from(pending).flatMap(([key, object]) =>
						object.fileId === fileId ? [key] : [],
					),
				])
			})
			return { removed: true, collaboration: !!file.collaboration }
		})
		if (result.removed) {
			// Never delete bytes until the catalog transaction has committed.
			try {
				await this.cleanDeletedBlobs(ownerId, fileId)
			} catch (error) {
				reportHandledError('file-store-remove-cleanup-blobs', error)
			}
			try {
				await withDeadline(
					{
						label: 'file_room.purge',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => fileRoomRpc(this.env, ownerId, fileId).purge(ownerId, fileId),
				)
				await this.ctx.storage.delete([
					`delete-room:${fileId}`,
					`room:${fileId}`,
				])
			} catch (error) {
				reportHandledError('file-store-remove-purge-room', error)
				await scheduleFileAlarm(this.ctx.storage)
			}
		}
		return result.removed
	}
	private externalObjects(
		ownerId: OwnerId,
		pending: Map<string, PendingObject>,
		fileId: string,
	) {
		const refs = this.catalog()
			.externalRevisions(fileId)
			.map((row) => ({
				key: blobKey(ownerId, row.file_id, row.id),
				storageId: row.storage_id,
				checkpoint: !!row.checkpoint_bytes,
			}))
		for (const item of pending.values())
			if (item.storageId && item.fileId === fileId)
				refs.push({
					key: item.key,
					storageId: item.storageId,
					checkpoint: !!item.checkpointBytes,
				})
		return refs
	}
	private async deleteExternalObject(ownerId: OwnerId, ref: ExternalBlob) {
		const receipt = `external-deleted:${ref.key}`
		if (await this.ctx.storage.get(receipt)) return
		const store = await this.objects(ownerId, ref.storageId)
		await store.delete(ref.checkpoint ? [ref.key, `${ref.key}/yjs`] : ref.key)
		await this.ctx.storage.put(receipt, true)
	}
	private async deleteExternalObjects(ownerId: OwnerId) {
		await this.cleanupStorageProbes(ownerId)
		const pending = await this.ctx.storage.list<PendingObject>({
			prefix: 'pending:',
		})
		// Account purge must finish detached external deletes before clearing
		// provider settings. Its owner-wide R2 sweep covers built-in objects.
		const detached = await this.ctx.storage.list<DeletedFileBlob>({
			prefix: deletedBlobPrefix,
			limit: 8,
		})
		// A successful DELETE of an absent object says nothing about a PUT
		// still in flight. Preserve locators and avoid issuing final receipts
		// until the same grace period used for transfer copies has elapsed.
		const retried = await this.ctx.storage.list<number>({
			prefix: retriedUploadPrefix,
			limit: 100,
		})
		const now = Date.now()
		let settling = false
		for (const [key, item] of pending) {
			if (item.settlesAt === undefined) {
				await this.ctx.storage.put(key, {
					...item,
					settlesAt: now + uploadGraceMs,
				})
				settling = true
			} else if (item.settlesAt > now) settling = true
		}
		if (
			settling ||
			Array.from(retried.values()).some((at) => at > now) ||
			Array.from(detached.values()).some((task) => (task.settlesAt ?? 0) > now)
		)
			throw new Error('File uploads may still be in progress. Retry the purge.')
		if (retried.size) await this.ctx.storage.delete([...retried.keys()])
		if (retried.size === 100) return false
		for (const [key, { external }] of detached) {
			if (external) await this.deleteExternalObject(ownerId, external)
			await this.ctx.storage.delete(key)
		}
		if (detached.size === 8) return false
		for (const [key, item] of Array.from(pending).slice(0, 4)) {
			if (item.upload)
				await this.uploads().cancel({
					...item.upload,
					fileId: item.fileId,
					writeId: item.writeId,
				})
			else {
				if (item.storageId)
					await this.deleteExternalObject(ownerId, {
						key: item.key,
						storageId: item.storageId,
						checkpoint: !!item.checkpointBytes,
					})
				await this.ctx.storage.delete(key)
			}
		}
		if (pending.size > 4) return false
		const position = 'purge-external-after'
		const after = await this.ctx.storage.get<RevisionCursor | null>(position)
		if (after === null) return true
		const page = this.catalog().externalRevisions(undefined, after, 4)
		for (const row of page)
			await this.deleteExternalObject(ownerId, {
				key: blobKey(ownerId, row.file_id, row.id),
				storageId: row.storage_id,
				checkpoint: !!row.checkpoint_bytes,
			})
		const last = page.at(-1)
		await this.ctx.storage.put(
			position,
			page.length === 4 && last
				? { fileId: last.file_id, revisionId: last.id }
				: null,
		)
		return page.length < 4
	}
	private async claimDeletedBlobs(ownerId: OwnerId, fileId?: string) {
		const storage = this.ctx.storage
		// Purge may have completed between committing remove() and claiming.
		if ((await storage.get('owner')) !== ownerId) return []
		await this.catalog().initialize()
		const cursor = fileId
			? undefined
			: await storage.get<string>(deletedBlobCursor)
		const tasks = await storage.list<DeletedFileBlob>({
			prefix: fileId ? `${deletedBlobPrefix}${fileId}:` : deletedBlobPrefix,
			startAfter: cursor,
			limit: deletedBlobBatchSize + 1,
		})
		const more = tasks.size > deletedBlobBatchSize
		const page = Array.from(tasks).slice(0, deletedBlobBatchSize)
		if (!fileId) {
			// Advance before external I/O so a failing provider cannot starve
			// other deletions. Wrap to catch skipped and newly queued keys.
			if (more) await storage.put(deletedBlobCursor, page.at(-1)![0])
			else if (cursor) await storage.delete(deletedBlobCursor)
		}
		// Look ahead one key. A full final page of unavailable objects must
		// back off rather than continuously cycling through an empty tail.
		if (more) await scheduleFileAlarm(storage)
		else if (tasks.size || cursor)
			await scheduleFileAlarm(storage, Date.now() + deletedBlobRetryMs)
		const claimed: Array<[string, DeletedFileBlob]> = []
		for (const [key, task] of page) {
			if (this.activeCleanupKeys.has(key)) continue
			const readyAt = Math.max(task.settlesAt ?? 0, task.retryAfter ?? 0)
			if (readyAt > Date.now()) {
				await scheduleFileAlarm(storage, readyAt)
				continue
			}
			// The permanent tombstone excludes both writes and incoming
			// transfers. Check hidden transfer rows before releasing the gate.
			if (
				(await storage.get(`deleted:${task.fileId}`)) &&
				!this.catalog().hasTransferItem(task.fileId)
			)
				claimed.push([key, task])
			else await storage.delete(key)
		}
		for (const [key] of claimed) this.activeCleanupKeys.add(key)
		return claimed
	}
	private async cleanDeletedBlobs(ownerId: OwnerId, fileId?: string) {
		const tasks = await this.serial(() =>
			this.claimDeletedBlobs(ownerId, fileId),
		)
		// Provider calls can outlast blockConcurrencyWhile. Start the whole
		// bounded page so a slow first provider cannot starve later tasks.
		await Promise.all(
			tasks.map(async ([key, task]) => {
				try {
					if (task.external)
						await this.deleteExternalObject(ownerId, task.external)
					else if (
						await this.deletePrefixPage(fileBlobPrefix(ownerId, task.fileId))
					) {
						await scheduleFileAlarm(this.ctx.storage)
						return
					}
					await this.ctx.storage.delete(key)
				} catch (error) {
					reportConsumerWarning('file-store-blob-cleanup-failed', {
						fileId: task.fileId,
						error,
					})
					// Another task sharing the alarm may wake us sooner.
					if (task.external)
						await this.ctx.storage.put(key, {
							...task,
							retryAfter: Date.now() + deletedBlobRetryMs,
						})
				} finally {
					this.activeCleanupKeys.delete(key)
				}
			}),
		)
	}
	private async deletePrefixPage(prefix: string, cursor?: string) {
		const page = await withDeadline(
			{ label: 'files.list_deleted_blobs', timeoutMs: outboundTimeoutMs.r2 },
			() =>
				this.env.FILE_BLOBS.list({
					prefix,
					limit: 500,
					...(cursor ? { cursor } : {}),
				}),
		)
		if (page.objects.length)
			await withDeadline(
				{ label: 'files.delete_blobs', timeoutMs: outboundTimeoutMs.r2 },
				() =>
					this.env.FILE_BLOBS.delete(page.objects.map((object) => object.key)),
			)
		return page.truncated ? page.cursor : undefined
	}
	async exportCounts(ownerId: OwnerId) {
		await this.scope(ownerId)
		const counts = this.catalog().exportCounts()
		for (const item of (
			await this.ctx.storage.list<PendingObject>({ prefix: 'pending:' })
		).values())
			counts.objects += item.checkpointBytes ? 2 : 1
		return counts
	}
	async inventory(
		ownerId: OwnerId,
		options?: { after?: string | null; limit?: number; exact?: string },
	) {
		await this.scope(ownerId)
		const pending = await this.ctx.storage.list<PendingObject>({
			prefix: 'pending:',
		})
		const prefix = fileBlobPrefix(ownerId)
		const position = options?.exact ?? options?.after
		if (position && !position.startsWith(prefix)) return []
		const [file = '', revision = ''] =
			position?.slice(prefix.length).split('/') ?? []
		const limit = options?.exact ? 1 : options?.limit
		const keys = this.catalog()
			.objectKeys(file, revision, limit ? limit + 1 : -1)
			.flatMap((row) => {
				const key = blobKey(ownerId, row.file_id, row.id)
				return row.checkpoint ? [key, key + '/yjs'] : [key]
			})
		for (const object of pending.values()) {
			keys.push(object.key)
			if (object.checkpointBytes) keys.push(object.key + '/yjs')
		}
		return [...new Set(keys)]
			.sort()
			.filter((key) =>
				options?.exact ? key === options.exact : !position || key > position,
			)
			.slice(0, limit)
	}
	async exportMetadata(
		ownerId: OwnerId,
		page?: { after: string; limit: number },
	) {
		await this.scope(ownerId)
		const after = page?.after ?? ''
		const headers = this.catalog().all(after, page?.limit)
		const history = this.catalog().exportHistory(
			after,
			headers.at(-1)?.id ?? after,
		)
		const files = headers.map((file) => ({
			...publicMetadata(file),
			revisions: history.get(file.id) ?? [],
		}))
		const collaboration = await Promise.all(
			files
				.filter((file) => file.collaboration)
				.map((file) =>
					withDeadline(
						{
							label: 'file_room.export_metadata',
							timeoutMs: outboundTimeoutMs.durableObject,
						},
						() =>
							fileRoomRpc(this.env, ownerId, file.id).exportMetadata(
								ownerId,
								file.id,
							),
					),
				),
		)
		const publicLinks: Array<[string, StoredPublicLink]> = []
		for (let offset = 0; offset < files.length; offset += 128) {
			const keys = files
				.slice(offset, offset + 128)
				.map((file) => 'public:' + file.id)
			publicLinks.push(...(await this.ctx.storage.get<StoredPublicLink>(keys)))
		}
		const storage = await this.storageStatus(ownerId)
		return {
			files,
			...(storage.providers.length ? { storage } : {}),
			...(publicLinks.length ? { publicLinks } : {}),
			...(collaboration.length ? { collaboration } : {}),
		}
	}
	private async cleanupStorageProbes(ownerId: OwnerId) {
		const probes = await allStorageRows<boolean>(
			this.ctx.storage,
			'provider-probe:',
		)
		for (const key of probes.keys()) {
			const id = key.slice('provider-probe:'.length)
			const candidate = await this.ctx.storage.get<FileStorageConfig>(
				`provider-probe-config:${id}`,
			)
			const store = candidate
				? await providerObjectStore(this.env, ownerId, candidate)
				: await this.objects(ownerId, id)
			await store.delete(`${fileBlobPrefix(ownerId)}connection-check/${id}`)
			await this.ctx.storage.delete([key, `provider-probe-config:${id}`])
		}
	}
	private async runRetention(ownerId: OwnerId) {
		const storage = this.ctx.storage
		const retention = new FileRetention(storage.sql)
		if (!retention.policy() && !retention.pending().length) return
		const pass = await this.serial(async () => {
			if (await storage.get('purging')) return
			if (
				(await storage.get('transfer-fence')) ||
				(await this.migration().status())?.state === 'running'
			) {
				await scheduleFileAlarm(storage, Date.now() + 60_000)
				return
			}
			return storage.transaction(async (tx) => {
				const result = retention.advance()
				if (result) await scheduleFileAlarm(tx, result.next)
				if (retention.pending().length) await scheduleFileAlarm(tx)
				return result
			})
		})
		// R2 and room cleanup can run outside the lock. The immutable revision
		// tombstones and the transfer fence prevent key reuse during retries.
		await retention.deleteBlobs(ownerId, this.env.FILE_BLOBS)
		if (pass)
			for (const item of pass.trash)
				await this.remove(ownerId, item.id, item.version, pass.enabledAt)
	}
	async alarm() {
		const owner = await this.ctx.storage.get<OwnerId>('owner')
		if (!owner) return
		try {
			await this.serial(async () => {
				await this.scope(owner)
				const expiresAt = await this.recoverExpiredTransfer(owner)
				if (expiresAt !== undefined)
					await scheduleFileAlarm(this.ctx.storage, expiresAt * 1000)
			})
			await this.cleanTransferObjects(owner)
		} catch (error) {
			reportConsumerWarning('file-store-alarm-transfer-cleanup-failed', {
				error,
			})
			await scheduleFileAlarm(this.ctx.storage)
		}
		try {
			await this.cleanDeletedBlobs(owner)
		} catch (error) {
			reportConsumerWarning('file-store-alarm-blob-cleanup-failed', { error })
			await scheduleFileAlarm(this.ctx.storage)
		}
		try {
			await this.cleanupStorageProbes(owner)
		} catch (error) {
			reportConsumerWarning('file-store-alarm-probe-cleanup-failed', { error })
			await scheduleFileAlarm(this.ctx.storage)
		}
		await this.catalog().initialize()
		try {
			await this.serial(() => this.uploads().cleanup())
		} catch (error) {
			reportConsumerWarning('file-store-upload-cleanup-failed', { error })
			await scheduleFileAlarm(this.ctx.storage, Date.now() + 60_000)
		}
		await this.migration().alarm(owner)
		try {
			await this.runRetention(owner)
		} catch (error) {
			reportConsumerWarning('file-store-retention-failed', { error })
			await scheduleFileAlarm(this.ctx.storage, Date.now() + 60_000)
		}
		const pending = await this.ctx.storage.list<boolean>({
			prefix: 'delete-room:',
		})
		for (const key of pending.keys()) {
			const fileId = key.slice('delete-room:'.length)
			try {
				await withDeadline(
					{
						label: 'file_room.purge',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => fileRoomRpc(this.env, owner, fileId).purge(owner, fileId),
				)
				await this.ctx.storage.delete([key, `room:${fileId}`])
			} catch (error) {
				reportConsumerWarning('file-store-alarm-room-purge-failed', {
					fileId,
					error,
				})
				await scheduleFileAlarm(this.ctx.storage)
			}
		}
	}
	async purge(ownerId: OwnerId, paged = false) {
		// Older callers expect the original one-call contract. Account deletion
		// drains bounded pages and can resume after a timeout or a provider error.
		do {
			if (await this.purgePage(ownerId)) return { purged: true }
		} while (!paged)
		return { purged: false }
	}
	private async purgePage(ownerId: OwnerId) {
		await this.serial(async () => {
			await this.writable(ownerId, true)
			await this.ctx.storage.put('purging', true)
		})
		// A room may still be awaiting its catalog checkpoint. Never wait on
		// that room while holding the catalog lock.
		if (
			!(await purgeRoomPage(
				this.env,
				ownerId,
				this.ctx.storage,
				this.catalog(),
			))
		)
			return false
		return this.serial(async () => {
			await this.writable(ownerId, true)
			// An out-of-gate delete still owns its marker and provider config.
			// Never clear them or allow a late receipt to recreate purged state.
			if (this.activeCleanupKeys.size)
				throw new Error('File deletion is still in progress. Retry the purge.')
			await this.migration().purge(ownerId)
			if (!(await this.deleteExternalObjects(ownerId))) return false
			// R2 lists are strongly consistent. Removing the first page makes
			// the next page recoverable without a separately persisted cursor.
			if (await this.deletePrefixPage(fileBlobPrefix(ownerId))) return false
			await this.ctx.storage.deleteAll()
			this.catalogIndex = undefined
			this.storageMigration = undefined
			return true
		})
	}
}
