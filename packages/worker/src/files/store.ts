// effect-edge: Durable Object RPC and lifecycle callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	durableObject,
	outboundCause,
	r2,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import type { FileAssetSettings } from '#universal/file-assets.ts'
import { allStorageRows } from './storage-pages.ts'
import { providerObjectStore, storageEndpoint } from './object-storage.ts'
import {
	type FileStorageConfig,
	fileStorageConfigSchema,
	fileStorageQuotaError,
} from '#universal/file-storage.ts'
import { readFileStorageQuota } from './quota.ts'
import { FileCatalog } from './catalog.ts'
import { fileRoomRpc } from './room.ts'
import { fileBlobPrefix, fileBlobKey as blobKey } from './object-keys.ts'
export { fileBlobPrefix } from './object-keys.ts'
import {
	isWorkspaceContainer,
	workspaceDirectoryMediaType,
	readWorkspacePage,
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

type StoredFile = FileMetadata & {
	lastOperationFingerprint?: string
	lastOperationId?: string
	trashBatch?: string
	createdBy: string
	createdProfileId: string | null
}
type PendingObject = {
	storageId?: string
	key: string
	bytes: number
	fileId: string
	writeId: string
	sha256: string
	checkpointBytes?: number
}
export type FileStoreRpc = Pick<
	FileStore,
	| 'objectProvider'
	| 'storageStatus'
	| 'storageUsage'
	| 'configureStorage'
	| 'history'
	| 'revision'
	| 'directoryPage'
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
	| 'list'
	| 'metadata'
	| 'read'
	| 'write'
	| 'remove'
	| 'inventory'
	| 'purge'
	| 'exportMetadata'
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
	private catalogIndex?: FileCatalog<StoredFile>
	private catalog() {
		return (this.catalogIndex ??= new FileCatalog<StoredFile>(this.ctx.storage))
	}
	private serial<T>(operation: Effect.Effect<T, unknown>) {
		return durableObject('files.serializeFileStoreOperation', () =>
			this.ctx.blockConcurrencyWhile(() => runEdge(Effect.exit(operation))),
		).pipe(
			Effect.mapError(outboundCause),
			Effect.flatMap(
				Exit.match({
					onSuccess: Effect.succeed,
					onFailure: (cause) => {
						const error = Cause.squash(cause)
						return Effect.fail(
							new Error(
								error instanceof Error
									? error.message
									: 'File operation failed.',
							),
						)
					},
				}),
			),
		)
	}
	private scope = Effect.fn('files.store.scope')(
		{ self: this },
		function* (ownerId: OwnerId) {
			const stored = yield* durableObject('files.store.scope.get', () =>
				this.ctx.storage.get<string>('owner'),
			).pipe(Effect.mapError(outboundCause))
			if (stored && stored !== ownerId)
				return yield* Effect.fail(new Error('File storage owner mismatch.'))
			if (!stored)
				yield* durableObject('files.store.scope.put', () =>
					this.ctx.storage.put('owner', ownerId),
				).pipe(Effect.mapError(outboundCause))
			yield* this.catalog().initialize()
		},
	)
	private files() {
		return Effect.try({
			try: () => this.catalog().all(),
			catch: (error) => error,
		})
	}
	history(ownerId: OwnerId, fileId: string, cursor?: string) {
		return runEdge(this.historyEffect(ownerId, fileId, cursor))
	}
	private historyEffect = Effect.fn('files.store.history')(
		{ self: this },
		function* (ownerId: OwnerId, fileId: string, cursor?: string) {
			yield* this.scope(ownerId)
			if (!this.catalog().get(fileId))
				return yield* Effect.fail(new Error('File not found.'))
			return yield* Effect.try({
				try: () => this.catalog().history(fileId, cursor),
				catch: (error) => error,
			})
		},
	)
	revision(ownerId: OwnerId, fileId: string, revisionId: string) {
		return runEdge(this.revisionEffect(ownerId, fileId, revisionId))
	}
	private revisionEffect = Effect.fn('files.store.revision')(
		{ self: this },
		function* (ownerId: OwnerId, fileId: string, revisionId: string) {
			yield* this.scope(ownerId)
			return this.catalog().revision(fileId, revisionId) ?? null
		},
	)
	directoryPage(
		ownerId: OwnerId,
		parentId: string | null,
		cursor?: string,
		includeTrash = false,
	) {
		return runEdge(
			this.directoryPageEffect(ownerId, parentId, cursor, includeTrash),
		)
	}
	private directoryPageEffect = Effect.fn('files.store.directoryPage')(
		{ self: this },
		function* (
			ownerId: OwnerId,
			parentId: string | null,
			cursor?: string,
			includeTrash = false,
		) {
			yield* this.scope(ownerId)
			return yield* Effect.try({
				try: () => this.catalog().page(parentId, cursor, includeTrash),
				catch: (error) => error,
			})
		},
	)
	private provider = Effect.fn('files.store.provider')(
		{ self: this },
		function* (id?: string) {
			if (!id) return null
			const config = yield* durableObject('files.store.provider.get', () =>
				this.ctx.storage.get<FileStorageConfig>(`provider:${id}`),
			).pipe(Effect.mapError(outboundCause))
			if (!config)
				return yield* Effect.fail(
					new Error('The file storage connection is missing.'),
				)
			return config
		},
	)
	private objects = Effect.fn('files.store.objects')(
		{ self: this },
		function* (ownerId: OwnerId, id?: string) {
			const config = yield* this.provider(id)
			return yield* legacy('files.store.providerObjectStore', () =>
				providerObjectStore(this.env, ownerId, config),
			)
		},
	)
	storageUsage(ownerId: OwnerId) {
		return runEdge(this.storageUsageEffect(ownerId))
	}
	private storageUsageEffect = Effect.fn('files.store.storageUsage')(
		{ self: this },
		function* (ownerId: OwnerId) {
			yield* this.scope(ownerId)
			const { includedBytes } = yield* readFileStorageQuota(
				this.env.APP_DB,
				Number(this.env.FILES_INCLUDED_BYTES ?? 0),
				ownerId,
			)
			return {
				includedBytes,
				usedBytes: this.catalog().usedBytes(),
				external: Boolean(
					yield* durableObject('files.store.storageUsage.get', () =>
						this.ctx.storage.get('active-provider'),
					).pipe(Effect.mapError(outboundCause)),
				),
			}
		},
	)
	storageStatus(ownerId: OwnerId) {
		return runEdge(this.storageStatusEffect(ownerId))
	}
	private storageStatusEffect = Effect.fn('files.store.storageStatus')(
		{ self: this },
		function* (ownerId: OwnerId) {
			yield* this.scope(ownerId)
			const providers = Array.from(
				(yield* allStorageRows<FileStorageConfig>(
					this.ctx.storage,
					'provider:',
				)).values(),
			)
			const activeId = yield* durableObject(
				'files.store.storageStatus.get',
				() => this.ctx.storage.get<string>('active-provider'),
			).pipe(Effect.mapError(outboundCause))
			return { active: yield* this.provider(activeId), providers }
		},
	)
	configureStorage(ownerId: OwnerId, config: FileStorageConfig | null) {
		return runEdge(this.configureStorageEffect(ownerId, config))
	}
	private configureStorageEffect = Effect.fn('files.store.configureStorage')(
		{ self: this },
		function* (ownerId: OwnerId, config: FileStorageConfig | null) {
			return yield* this.serial(
				Effect.gen({ self: this }, function* () {
					yield* this.scope(ownerId)
					if (!config) {
						yield* durableObject('files.store.configureStorage.delete', () =>
							this.ctx.storage.delete('active-provider'),
						).pipe(Effect.mapError(outboundCause))
						return yield* this.storageStatusEffect(ownerId)
					}
					const parsed = fileStorageConfigSchema.parse(config)
					const existing = yield* durableObject(
						'files.store.configureStorage.get',
						() =>
							this.ctx.storage.get<FileStorageConfig>(`provider:${parsed.id}`),
					).pipe(Effect.mapError(outboundCause))
					parsed.endpoint = storageEndpoint(parsed.endpoint).origin
					if (
						existing &&
						(new URL(existing.endpoint).origin !== parsed.endpoint ||
							existing.bucket !== parsed.bucket ||
							existing.region !== parsed.region)
					)
						return yield* Effect.fail(
							new Error(
								'An existing storage connection cannot change its bucket or endpoint. Create a new connection.',
							),
						)

					const store = yield* legacy(
						'files.store.configureStorage.providerObjectStore',
						() => providerObjectStore(this.env, ownerId, parsed),
					)
					const key = `${fileBlobPrefix(ownerId)}connection-check/${parsed.id}`
					const bytes = new TextEncoder().encode(parsed.id)
					yield* durableObject('files.store.configureStorage.put', () =>
						this.ctx.storage.put({
							[`provider-probe-config:${parsed.id}`]: parsed,
							[`provider-probe:${parsed.id}`]: true,
						}),
					).pipe(Effect.mapError(outboundCause))
					const verification = yield* Effect.exit(
						Effect.gen({ self: this }, function* () {
							yield* r2('files.store.configureStorage.put', () =>
								store.put(key, bytes),
							).pipe(Effect.mapError(outboundCause))
							const result = yield* r2('files.store.configureStorage.get', () =>
								store.get(key),
							).pipe(Effect.mapError(outboundCause))
							const actual = result
								? yield* r2('files.store.configureStorage.arrayBuffer', () =>
										result.arrayBuffer(),
									).pipe(Effect.mapError(outboundCause))
								: null
							if (
								!actual ||
								(yield* legacy('files.store.configureStorage.sha256Hex', () =>
									sha256Hex(actual),
								)) !==
									(yield* legacy('files.store.configureStorage.sha256Hex', () =>
										sha256Hex(bytes),
									))
							)
								return yield* Effect.fail(
									new Error('Storage verification failed.'),
								)
						}),
					)

					yield* Effect.gen({ self: this }, function* () {
						yield* r2('files.store.configureStorage.delete', () =>
							store.delete(key),
						).pipe(Effect.mapError(outboundCause))
						yield* durableObject('files.store.configureStorage.delete', () =>
							this.ctx.storage.delete([
								`provider-probe:${parsed.id}`,
								`provider-probe-config:${parsed.id}`,
							]),
						).pipe(Effect.mapError(outboundCause))
					}).pipe(
						Effect.catchCause((cause) =>
							Effect.gen({ self: this }, function* () {
								const error = Cause.squash(cause)
								const retryAt = (yield* Clock.currentTimeMillis) + 5000
								yield* durableObject(
									'files.store.configureStorage.setAlarm',
									() => this.ctx.storage.setAlarm(retryAt),
								).pipe(Effect.mapError(outboundCause))
								return yield* Effect.fail(error)
							}),
						),
					)

					yield* Exit.match(verification, {
						onSuccess: Effect.succeed,
						onFailure: Effect.failCause,
					})
					yield* durableObject('files.store.configureStorage.put', () =>
						this.ctx.storage.put({
							[`provider:${parsed.id}`]: parsed,
							'active-provider': parsed.id,
						}),
					).pipe(Effect.mapError(outboundCause))
					return yield* this.storageStatusEffect(ownerId)
				}),
			)
		},
	)
	objectProvider(ownerId: OwnerId, key: string) {
		return runEdge(this.objectProviderEffect(ownerId, key))
	}
	private objectProviderEffect = Effect.fn('files.store.objectProvider')(
		{ self: this },
		function* (ownerId: OwnerId, key: string) {
			yield* this.scope(ownerId)
			const prefix = fileBlobPrefix(ownerId)
			if (!key.startsWith(prefix))
				return yield* Effect.fail(new Error('File storage owner mismatch.'))
			const [fileId, revisionId, suffix, ...extra] = key
				.slice(prefix.length)
				.split('/')
			if (
				!fileId ||
				!revisionId ||
				extra.length ||
				(suffix && suffix !== 'yjs')
			)
				return yield* Effect.fail(new Error('Invalid file object key.'))
			const revision = this.catalog().revision(fileId, revisionId)
			const pending = revision
				? undefined
				: yield* durableObject('files.store.objectProvider.get', () =>
						this.ctx.storage.get<PendingObject>(`pending:${revisionId}`),
					).pipe(Effect.mapError(outboundCause))
			if (!revision && (!pending || pending.fileId !== fileId))
				return yield* Effect.fail(new Error('File revision not found.'))
			return yield* this.provider(revision?.storageId ?? pending?.storageId)
		},
	)
	assetSettings(ownerId: OwnerId, fileId: string) {
		return runEdge(this.assetSettingsEffect(ownerId, fileId))
	}
	private assetSettingsEffect = Effect.fn('files.store.assetSettings')(
		{ self: this },
		function* (ownerId: OwnerId, fileId: string) {
			yield* this.scope(ownerId)
			return (
				(yield* durableObject('files.store.assetSettings.get', () =>
					this.ctx.storage.get<FileAssetSettings>(`asset-settings:${fileId}`),
				).pipe(Effect.mapError(outboundCause))) ?? null
			)
		},
	)

	setAssetSettings(
		ownerId: OwnerId,
		fileId: string,
		settings: FileAssetSettings,
	) {
		return runEdge(this.setAssetSettingsEffect(ownerId, fileId, settings))
	}
	private setAssetSettingsEffect = Effect.fn('files.store.setAssetSettings')(
		{ self: this },
		function* (ownerId: OwnerId, fileId: string, settings: FileAssetSettings) {
			return yield* this.serial(
				Effect.gen({ self: this }, function* () {
					yield* this.scope(ownerId)
					const file = yield* this.metadataEffect(ownerId, fileId)
					if (!file || file.trashedAt)
						return yield* Effect.fail(new Error('File not found.'))
					yield* durableObject('files.store.setAssetSettings.put', () =>
						this.ctx.storage.put(`asset-settings:${fileId}`, settings),
					).pipe(Effect.mapError(outboundCause))
				}),
			)
		},
	)

	setPublicLink(
		ownerId: OwnerId,
		fileId: string,
		tokenHash: string | null,
		sealedToken?: string,
	) {
		return runEdge(
			this.setPublicLinkEffect(ownerId, fileId, tokenHash, sealedToken),
		)
	}
	private setPublicLinkEffect = Effect.fn('files.store.setPublicLink')(
		{ self: this },
		function* (
			ownerId: OwnerId,
			fileId: string,
			tokenHash: string | null,
			sealedToken?: string,
		) {
			return yield* this.serial(
				Effect.gen({ self: this }, function* () {
					yield* this.scope(ownerId)
					const file = yield* this.metadataEffect(ownerId, fileId)
					if (!file || file.trashedAt)
						return yield* Effect.fail(new Error('File not found.'))
					if (tokenHash)
						yield* durableObject('files.store.setPublicLink.put', () =>
							this.ctx.storage.put(
								`public:${fileId}`,
								sealedToken ? { hash: tokenHash, sealedToken } : tokenHash,
							),
						).pipe(Effect.mapError(outboundCause))
					else
						yield* durableObject('files.store.setPublicLink.delete', () =>
							this.ctx.storage.delete(`public:${fileId}`),
						).pipe(Effect.mapError(outboundCause))
				}),
			)
		},
	)
	publicLinkMatches(ownerId: OwnerId, fileId: string, tokenHash: string) {
		return runEdge(this.publicLinkMatchesEffect(ownerId, fileId, tokenHash))
	}
	private publicLinkMatchesEffect = Effect.fn('files.store.publicLinkMatches')(
		{ self: this },
		function* (ownerId: OwnerId, fileId: string, tokenHash: string) {
			yield* this.scope(ownerId)
			const expected = yield* durableObject(
				'files.store.publicLinkMatches.get',
				() =>
					this.ctx.storage.get<string | { hash: string; sealedToken: string }>(
						`public:${fileId}`,
					),
			).pipe(Effect.mapError(outboundCause))
			return (
				!!expected &&
				(typeof expected === 'string' ? expected : expected.hash) === tokenHash
			)
		},
	)
	publicLinkSecret(ownerId: OwnerId, fileId: string) {
		return runEdge(this.publicLinkSecretEffect(ownerId, fileId))
	}
	private publicLinkSecretEffect = Effect.fn('files.store.publicLinkSecret')(
		{ self: this },
		function* (ownerId: OwnerId, fileId: string) {
			yield* this.scope(ownerId)
			const record = yield* durableObject(
				'files.store.publicLinkSecret.get',
				() =>
					this.ctx.storage.get<string | { hash: string; sealedToken: string }>(
						`public:${fileId}`,
					),
			).pipe(Effect.mapError(outboundCause))
			return record && typeof record !== 'string' ? record.sealedToken : null
		},
	)

	hasPublicLink(ownerId: OwnerId, fileId: string) {
		return runEdge(this.hasPublicLinkEffect(ownerId, fileId))
	}
	private hasPublicLinkEffect = Effect.fn('files.store.hasPublicLink')(
		{ self: this },
		function* (ownerId: OwnerId, fileId: string) {
			yield* this.scope(ownerId)
			return !!(yield* durableObject('files.store.hasPublicLink.get', () =>
				this.ctx.storage.get<string>(`public:${fileId}`),
			).pipe(Effect.mapError(outboundCause)))
		},
	)

	readCollaborationCheckpoint(ownerId: OwnerId, fileId: string) {
		return runEdge(this.readCollaborationCheckpointEffect(ownerId, fileId))
	}
	private readCollaborationCheckpointEffect = Effect.fn(
		'files.store.readCollaborationCheckpoint',
	)({ self: this }, function* (ownerId: OwnerId, fileId: string) {
		yield* this.scope(ownerId)
		const file = yield* this.metadataEffect(ownerId, fileId)
		const revision = file?.revisionId
			? this.catalog().revision(fileId, file.revisionId)
			: undefined
		if (!revision?.collaborationSha256) return null
		const objects = yield* this.objects(ownerId, revision.storageId)
		const object = yield* r2(
			'files.store.readCollaborationCheckpoint.get',
			() => objects.get(`${blobKey(ownerId, fileId, revision.id)}/yjs`),
		).pipe(Effect.mapError(outboundCause))
		if (!object)
			return yield* Effect.fail(new Error('Shared checkpoint is missing.'))
		const bytes = new Uint8Array(
			yield* r2('files.store.readCollaborationCheckpoint.arrayBuffer', () =>
				object.arrayBuffer(),
			).pipe(Effect.mapError(outboundCause)),
		)
		if (
			(yield* legacy('files.store.readCollaborationCheckpoint.sha256Hex', () =>
				sha256Hex(bytes),
			)) !== revision.collaborationSha256
		)
			return yield* Effect.fail(
				new Error('Shared checkpoint integrity check failed.'),
			)
		return bytes
	})

	activateCollaboration(ownerId: OwnerId, fileId: string) {
		return runEdge(this.activateCollaborationEffect(ownerId, fileId))
	}
	private activateCollaborationEffect = Effect.fn(
		'files.store.activateCollaboration',
	)({ self: this }, function* (ownerId: OwnerId, fileId: string) {
		return yield* this.serial(
			Effect.gen({ self: this }, function* () {
				yield* this.scope(ownerId)
				const file = this.catalog().get(fileId)
				if (!file || file.trashedAt)
					return yield* Effect.fail(new Error('File not found.'))
				if (!file.collaboration)
					yield* durableObject(
						'files.store.activateCollaboration.transaction',
						() =>
							this.ctx.storage.transaction((tx) =>
								runEdge(
									Effect.gen({ self: this }, function* () {
										this.catalog().put({ ...file, collaboration: true })
										yield* durableObject(
											'files.store.activateCollaboration.put',
											() => tx.put(`room:${fileId}`, true),
										).pipe(Effect.mapError(outboundCause))
									}),
								),
							),
					).pipe(Effect.mapError(outboundCause))
			}),
		)
	})

	reserveCollaboration(input: {
		ownerId: OwnerId
		fileId: string
		bytes: number
		maxBytes: number
	}) {
		return runEdge(this.reserveCollaborationEffect(input))
	}
	private reserveCollaborationEffect = Effect.fn(
		'files.store.reserveCollaboration',
	)(
		{ self: this },
		function* (input: {
			ownerId: OwnerId
			fileId: string
			bytes: number
			maxBytes: number
		}) {
			return yield* this.serial(
				Effect.gen({ self: this }, function* () {
					yield* this.scope(input.ownerId)
					const external = yield* durableObject(
						'files.store.reserveCollaboration.get',
						() => this.ctx.storage.get<string>('active-provider'),
					).pipe(Effect.mapError(outboundCause))
					if (external) {
						yield* durableObject(
							'files.store.reserveCollaboration.delete',
							() => this.ctx.storage.delete(`reservation:${input.fileId}`),
						).pipe(Effect.mapError(outboundCause))
						yield* durableObject('files.store.reserveCollaboration.put', () =>
							this.ctx.storage.put(
								`reservation-provider:${input.fileId}`,
								external,
							),
						).pipe(Effect.mapError(outboundCause))
						return
					}
					const reservations = yield* durableObject(
						'files.store.reserveCollaboration.list',
						() =>
							this.ctx.storage.list<number>({
								prefix: 'reservation:',
							}),
					).pipe(Effect.mapError(outboundCause))
					const used = this.catalog().usedBytes()
					const pending = yield* durableObject(
						'files.store.reserveCollaboration.list',
						() =>
							this.ctx.storage.list<PendingObject>({
								prefix: 'pending:',
							}),
					).pipe(Effect.mapError(outboundCause))
					const pendingBytes = Array.from(pending.values()).reduce(
						(sum, item) => sum + (item.storageId ? 0 : item.bytes),
						0,
					)
					const other = Array.from(reservations.entries()).reduce(
						(total, [key, bytes]) =>
							total + (key === `reservation:${input.fileId}` ? 0 : bytes),
						0,
					)
					const { includedBytes } = yield* readFileStorageQuota(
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
						return yield* Effect.fail(new Error(fileStorageQuotaError))
					yield* durableObject('files.store.reserveCollaboration.put', () =>
						this.ctx.storage.put({
							[`reservation:${input.fileId}`]: input.bytes,
							[`reservation-provider:${input.fileId}`]: null,
						}),
					).pipe(Effect.mapError(outboundCause))
				}),
			)
		},
	)
	releaseCollaboration(ownerId: OwnerId, fileId: string) {
		return runEdge(this.releaseCollaborationEffect(ownerId, fileId))
	}
	private releaseCollaborationEffect = Effect.fn(
		'files.store.releaseCollaboration',
	)({ self: this }, function* (ownerId: OwnerId, fileId: string) {
		yield* this.scope(ownerId)
		yield* durableObject('files.store.releaseCollaboration.delete', () =>
			this.ctx.storage.delete([
				`reservation:${fileId}`,
				`reservation-provider:${fileId}`,
			]),
		).pipe(Effect.mapError(outboundCause))
	})

	list(ownerId: OwnerId, includeTrash = false) {
		return runEdge(this.listEffect(ownerId, includeTrash))
	}
	private listEffect = Effect.fn('files.store.list')(
		{ self: this },
		function* (ownerId: OwnerId, includeTrash = false) {
			yield* this.scope(ownerId)
			return (yield* this.files())
				.filter(
					(file) =>
						file.revisionId !== null && (includeTrash || !file.trashedAt),
				)
				.map(publicMetadata)
				.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
		},
	)
	metadata(ownerId: OwnerId, fileId: string) {
		return runEdge(this.metadataEffect(ownerId, fileId))
	}
	private metadataEffect = Effect.fn('files.store.metadata')(
		{ self: this },
		function* (ownerId: OwnerId, fileId: string) {
			yield* this.scope(ownerId)
			const file = this.catalog().get(fileId)
			return file ? publicMetadata(file) : null
		},
	)
	read(ownerId: OwnerId, fileId: string, revisionId?: string) {
		return runEdge(this.readEffect(ownerId, fileId, revisionId))
	}
	private readEffect = Effect.fn('files.store.read')(
		{ self: this },
		function* (ownerId: OwnerId, fileId: string, revisionId?: string) {
			yield* this.scope(ownerId)
			const file = this.catalog().get(fileId)
			if (!file?.revisionId || file.trashedAt)
				return yield* Effect.fail(new Error('File not found.'))
			const revision = this.catalog().revision(
				fileId,
				revisionId ?? file.revisionId,
			)
			if (!revision)
				return yield* Effect.fail(new Error('File revision not found.'))
			const objects = yield* this.objects(ownerId, revision.storageId)
			const object = yield* r2('files.store.read.get', () =>
				objects.get(blobKey(ownerId, fileId, revision.id)),
			).pipe(Effect.mapError(outboundCause))
			if (!object)
				return yield* Effect.fail(
					new Error(
						'File contents are unavailable. Your file history has been preserved.',
					),
				)
			const data = yield* r2('files.store.read.arrayBuffer', () =>
				object.arrayBuffer(),
			).pipe(Effect.mapError(outboundCause))
			const content =
				file.encoding === 'base64'
					? bytesToBase64(new Uint8Array(data))
					: new TextDecoder('utf-8', { ignoreBOM: true }).decode(data)
			if (
				(yield* legacy('files.store.read.sha256Hex', () => sha256Hex(data))) !==
				revision.sha256
			)
				return yield* Effect.fail(new Error('File integrity check failed.'))
			return {
				...publicMetadata(file),
				revisions: file.revisions.some((r) => r.id === revision.id)
					? file.revisions
					: [revision, ...file.revisions],
				revisionId: revision.id,
				content,
			}
		},
	)
	write(input: {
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
		return runEdge(this.writeEffect(input))
	}
	private writeEffect = Effect.fn('files.store.write')(
		{ self: this },
		function* (input: {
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
			return yield* this.serial(
				Effect.gen({ self: this }, function* () {
					yield* this.scope(input.ownerId)
					fileIdSchema.parse(input.fileId)
					fileIdSchema.parse(input.writeId)
					if (
						yield* durableObject('files.store.write.get', () =>
							this.ctx.storage.get(`deleted:${input.fileId}`),
						).pipe(Effect.mapError(outboundCause))
					)
						return yield* Effect.fail(
							new Error('This file has been deleted. Create a new file id.'),
						)
					if (input.create) {
						input.create.name = fileNameSchema.parse(input.create.name)
						fileMetadataSchema.shape.mediaType.parse(input.create.mediaType)
					}
					let file = this.catalog().get(input.fileId)
					const encoding =
						file?.encoding ??
						(file ? 'utf8' : (input.create?.encoding ?? 'utf8'))
					if (file?.trashedAt)
						return yield* Effect.fail(
							new Error('This file is in trash. Restore it before editing.'),
						)
					if (input.create && (input.create.encoding ?? 'utf8') !== encoding)
						return yield* Effect.fail(
							new Error('This file id is already in use.'),
						)
					const content =
						encoding === 'base64'
							? filePayloadSchema.parse(input.content)
							: fileContentSchema.parse(input.content)
					const mediaType = file?.mediaType ?? input.create?.mediaType
					if (
						mediaType === workspacePageMediaType &&
						(encoding !== 'utf8' || !readWorkspacePage(content))
					)
						return yield* Effect.fail(
							new Error('Invalid workspace page contents.'),
						)
					if (
						mediaType === workspaceDirectoryMediaType &&
						(encoding !== 'utf8' || content !== '')
					)
						return yield* Effect.fail(
							new Error(
								'Invalid directory contents. Directories contain items, not document text.',
							),
						)
					if (!file && input.create?.parentId) {
						const parentId = fileIdSchema.parse(input.create.parentId)
						const parent = this.catalog().get(parentId)
						if (
							!parent?.revisionId ||
							parent.trashedAt ||
							!isWorkspaceContainer(parent.mediaType)
						)
							return yield* Effect.fail(
								new Error('Parent page or directory not found.'),
							)
					}
					const payload = yield* Effect.try({
						try: () =>
							encoding === 'base64'
								? new Uint8Array(base64ToBytes(content))
								: new TextEncoder().encode(content),
						catch: () => new Error('File contents must be valid base64.'),
					})
					const bytes = payload.byteLength
					if (bytes > fileByteLimit)
						return yield* Effect.fail(
							new Error('Files may contain at most 16 MiB.'),
						)
					const hash = yield* legacy('files.store.write.sha256Hex', () =>
						sha256Hex(payload),
					)
					if (
						input.create &&
						file &&
						(file.createdBy !== input.actorId ||
							file.createdProfileId !== input.profileId ||
							file.parentId !== input.create.parentId ||
							file.mediaType !== input.create.mediaType)
					)
						return yield* Effect.fail(
							new Error('This file id is already in use.'),
						)
					const existing = this.catalog().revision(input.fileId, input.writeId)
					const collaborationState = input.collaborationState
					if (existing) {
						if (
							existing.sha256 !== hash ||
							existing.collaborationSha256 !==
								(collaborationState
									? yield* legacy('files.store.write.sha256Hex', () =>
											sha256Hex(new Uint8Array(collaborationState)),
										)
									: undefined)
						)
							return yield* Effect.fail(
								new Error(
									'This write id was already used for different content.',
								),
							)
						return {
							ok: true as const,
							file: yield* this.readEffect(
								input.ownerId,
								input.fileId,
								input.writeId,
							),
						}
					}
					if (
						input.create &&
						file &&
						(file.revisionId !== null ||
							file.createdBy !== input.actorId ||
							file.createdProfileId !== input.profileId)
					)
						return yield* Effect.fail(
							new Error('This file id is already in use.'),
						)
					if (!file && !input.create)
						return yield* Effect.fail(new Error('File not found.'))
					if (file && file.revisionId !== input.baseRevisionId) {
						const current = yield* this.readEffect(input.ownerId, input.fileId)
						return {
							ok: false as const,
							code: 'revision_conflict' as const,
							current_revision_id: current.revisionId,
							current: current.content,
							proposed: content,
						}
					}

					const pending = yield* durableObject('files.store.write.list', () =>
						this.ctx.storage.list<PendingObject>({
							prefix: 'pending:',
						}),
					).pipe(Effect.mapError(outboundCause))
					const checkpointBytes = input.collaborationState?.byteLength ?? 0
					if (checkpointBytes > 1024 * 1024)
						return yield* Effect.fail(
							new Error('Shared checkpoint is too large.'),
						)
					const retainedBytes = bytes + checkpointBytes
					const intent = pending.get(`pending:${input.writeId}`)
					const reservedProvider = input.collaborationState
						? yield* durableObject('files.store.write.get', () =>
								this.ctx.storage.get<string | null>(
									`reservation-provider:${input.fileId}`,
								),
							).pipe(Effect.mapError(outboundCause))
						: undefined
					const storageId = intent
						? intent.storageId
						: reservedProvider === undefined
							? yield* durableObject('files.store.write.get', () =>
									this.ctx.storage.get<string>('active-provider'),
								).pipe(Effect.mapError(outboundCause))
							: (reservedProvider ?? undefined)
					if (
						intent &&
						(intent.fileId !== input.fileId ||
							intent.bytes !== retainedBytes ||
							intent.sha256 !== hash)
					)
						return yield* Effect.fail(
							new Error('This write id belongs to another upload.'),
						)
					if (!intent && pending.size >= 64)
						return yield* Effect.fail(
							new Error(
								'Too many incomplete uploads. Retry an existing upload or delete its file.',
							),
						)
					if (!storageId && !intent) {
						const reservations = yield* durableObject(
							'files.store.write.list',
							() =>
								this.ctx.storage.list<number>({
									prefix: 'reservation:',
								}),
						).pipe(Effect.mapError(outboundCause))
						const reservationKey = `reservation:${input.fileId}`
						const checkpointReserved =
							input.collaborationState &&
							reservedProvider === null &&
							(reservations.get(reservationKey) ?? 0) >= retainedBytes
						if (!checkpointReserved) {
							const { includedBytes } = yield* readFileStorageQuota(
								this.env.APP_DB,
								input.maxBytes,
								input.ownerId,
							)
							const used =
								this.catalog().usedBytes() +
								Array.from(reservations.values()).reduce(
									(total, bytes) => total + bytes,
									0,
								) +
								Array.from(pending.values()).reduce(
									(total, item) => total + (item.storageId ? 0 : item.bytes),
									0,
								)
							if (includedBytes <= 0 || used + retainedBytes > includedBytes)
								return yield* Effect.fail(new Error(fileStorageQuotaError))
						}
					}
					const now = new Date(yield* Clock.currentTimeMillis).toISOString()
					file ??= {
						id: input.fileId,
						name: input.create!.name,
						mediaType: input.create!.mediaType,
						...(input.create!.parentId
							? { parentId: input.create!.parentId }
							: {}),
						...(encoding === 'base64' ? { encoding } : {}),
						revisionId: null,
						revisions: [],
						createdAt: now,
						updatedAt: now,
						createdBy: input.actorId,
						createdProfileId: input.profileId,
					}
					const key = blobKey(input.ownerId, input.fileId, input.writeId)
					this.catalog().put(file)
					yield* durableObject('files.store.write.put', () =>
						this.ctx.storage.put({
							[`pending:${input.writeId}`]: {
								key,
								storageId,
								bytes: retainedBytes,
								checkpointBytes,
								fileId: input.fileId,
								writeId: input.writeId,
								sha256: hash,
							} satisfies PendingObject,
						}),
					).pipe(Effect.mapError(outboundCause))
					const destination = yield* this.objects(input.ownerId, storageId)
					yield* r2('files.store.write.put', () =>
						destination.put(key, payload, {
							httpMetadata: { contentType: `${file.mediaType}` },
						}),
					).pipe(Effect.mapError(outboundCause))
					const uploaded = yield* r2('files.store.write.get', () =>
						destination.get(key),
					).pipe(Effect.mapError(outboundCause))
					const uploadedBytes = uploaded
						? yield* r2('files.store.write.arrayBuffer', () =>
								uploaded.arrayBuffer(),
							).pipe(Effect.mapError(outboundCause))
						: null
					if (
						!uploadedBytes ||
						(yield* legacy('files.store.write.sha256Hex', () =>
							sha256Hex(uploadedBytes),
						)) !== hash
					)
						return yield* Effect.fail(
							new Error(
								'File upload could not be verified. Retry with the same write id.',
							),
						)
					let checkpointHash: string | undefined
					if (collaborationState) {
						checkpointHash = yield* legacy('files.store.write.sha256Hex', () =>
							sha256Hex(new Uint8Array(collaborationState)),
						)
						const checkpointKey = `${key}/yjs`
						yield* r2('files.store.write.put', () =>
							destination.put(checkpointKey, collaborationState, {
								httpMetadata: { contentType: 'application/octet-stream' },
							}),
						).pipe(Effect.mapError(outboundCause))
						const checkpoint = yield* r2('files.store.write.get', () =>
							destination.get(checkpointKey),
						).pipe(Effect.mapError(outboundCause))
						const actual = checkpoint
							? yield* r2('files.store.write.arrayBuffer', () =>
									checkpoint.arrayBuffer(),
								).pipe(Effect.mapError(outboundCause))
							: null
						if (
							!actual ||
							(yield* legacy('files.store.write.sha256Hex', () =>
								sha256Hex(actual),
							)) !== checkpointHash
						)
							return yield* Effect.fail(
								new Error('Shared checkpoint could not be verified.'),
							)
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
					yield* durableObject('files.store.write.transaction', () =>
						this.ctx.storage.transaction((transaction) =>
							runEdge(
								Effect.gen({ self: this }, function* () {
									this.catalog().put(next)
									yield* durableObject('files.store.write.delete', () =>
										transaction.delete(`pending:${input.writeId}`),
									).pipe(Effect.mapError(outboundCause))
								}),
							),
						),
					).pipe(Effect.mapError(outboundCause))
					return {
						ok: true as const,
						file: {
							...publicMetadata(this.catalog().get(input.fileId)!),
							content: encoding === 'base64' ? bytesToBase64(payload) : content,
						},
					}
				}),
			)
		},
	)
	manage(input: {
		ownerId: OwnerId
		fileId: string
		operationId: string
		expectedVersion: number
		action: 'rename' | 'move' | 'trash' | 'restore' | 'access'
		name?: string
		parentId?: string | null
		accessMode?: 'inherit' | 'restricted'
		allowedIds: string[]
		writableParents: string[]
		canCreate: boolean
	}) {
		return runEdge(this.manageEffect(input))
	}
	private manageEffect = Effect.fn('files.store.manage')(
		{ self: this },
		function* (input: {
			ownerId: OwnerId
			fileId: string
			operationId: string
			expectedVersion: number
			action: 'rename' | 'move' | 'trash' | 'restore' | 'access'
			name?: string
			parentId?: string | null
			accessMode?: 'inherit' | 'restricted'
			allowedIds: string[]
			writableParents: string[]
			canCreate: boolean
		}) {
			return yield* this.serial(
				Effect.gen({ self: this }, function* () {
					yield* this.scope(input.ownerId)
					fileIdSchema.parse(input.operationId)
					const files = yield* this.files()
					const byId = new Map(files.map((file) => [file.id, file]))
					const file = byId.get(input.fileId)
					if (!file?.revisionId)
						return yield* Effect.fail(new Error('File not found.'))
					const fingerprint = JSON.stringify([
						input.action,
						input.expectedVersion,
						input.name ?? null,
						input.parentId ?? null,
						input.accessMode ?? null,
					])
					if (file.lastOperationId === input.operationId) {
						if (file.lastOperationFingerprint !== fingerprint)
							return yield* Effect.fail(
								new Error(
									'This file operation ID was used for a different change.',
								),
							)
						return publicMetadata(file)
					}
					if ((file.metadataVersion ?? 0) !== input.expectedVersion)
						return yield* Effect.fail(
							new Error('This file changed. Refresh before trying again.'),
						)
					const allowed = new Set(input.allowedIds)
					if (!allowed.has(file.id))
						return yield* Effect.fail(
							new Error('This file operation is not permitted.'),
						)
					const descendants = new Set([file.id])
					for (let pass = 0; pass < files.length; pass++) {
						const before = descendants.size
						for (const item of files)
							if (item.parentId && descendants.has(item.parentId))
								descendants.add(item.id)
						if (before === descendants.size) break
					}
					const now = new Date(yield* Clock.currentTimeMillis).toISOString()
					const updates: Record<string, StoredFile> = {}
					const update = (item: StoredFile) => {
						const next = {
							...item,
							metadataVersion: (item.metadataVersion ?? 0) + 1,
							lastOperationId: input.operationId,
							lastOperationFingerprint: fingerprint,
							updatedAt: now,
						}
						updates['file:' + item.id] = next
						return next
					}
					if (input.action === 'access') {
						if (!input.accessMode)
							return yield* Effect.fail(new Error('Choose an access policy.'))
						update(file).accessMode = input.accessMode
					} else if (input.action === 'rename' || input.action === 'move') {
						if (file.trashedAt)
							return yield* Effect.fail(
								new Error('This file is in trash. Restore it first.'),
							)
						if (input.action === 'rename')
							update(file).name = fileNameSchema.parse(input.name)
						else {
							const parent = input.parentId
								? byId.get(input.parentId)
								: undefined
							if (
								input.parentId &&
								(!parent?.revisionId ||
									parent.trashedAt ||
									!isWorkspaceContainer(parent.mediaType))
							)
								return yield* Effect.fail(
									new Error('Parent page or directory not found.'),
								)
							if (input.parentId && descendants.has(input.parentId))
								return yield* Effect.fail(
									new Error(
										'This file cannot move into itself or its descendants.',
									),
								)
							if (
								file.parentId &&
								!input.writableParents.includes(file.parentId)
							)
								return yield* Effect.fail(
									new Error(
										'This file cannot be moved out of its current parent.',
									),
								)
							if (
								input.parentId
									? !input.writableParents.includes(input.parentId)
									: !input.canCreate
							)
								return yield* Effect.fail(
									new Error('This file cannot be moved to that destination.'),
								)
							const next = update(file)
							if (input.parentId) next.parentId = input.parentId
							else delete next.parentId
						}
					} else {
						if (input.action === 'restore' && !file.trashedAt)
							return publicMetadata(file)
						if (input.action === 'trash' && file.trashedAt)
							return publicMetadata(file)
						const affected = files.filter(
							(item) =>
								descendants.has(item.id) &&
								(input.action === 'trash'
									? !item.trashedAt
									: item.trashBatch === file.trashBatch),
						)
						if (affected.some((item) => !allowed.has(item.id)))
							return yield* Effect.fail(
								new Error(
									'This file contains items you cannot manage. Nothing was changed.',
								),
							)
						for (const item of affected) {
							const next = update(item)
							if (input.action === 'trash') {
								next.trashedAt = now
								next.trashBatch = input.operationId
							} else {
								delete next.trashedAt
								delete next.trashBatch
							}
						}
						if (input.action === 'restore' && file.parentId) {
							const parent = byId.get(file.parentId)
							if (
								parent &&
								!parent.trashedAt &&
								!input.writableParents.includes(parent.id)
							)
								return yield* Effect.fail(
									new Error(
										'This file cannot be restored into its original parent.',
									),
								)
							if (!parent || parent.trashedAt) {
								if (!input.canCreate)
									return yield* Effect.fail(
										new Error(
											'This file requires workspace create permission to restore at the root.',
										),
									)
								delete updates['file:' + file.id]!.parentId
							}
						}
					}
					yield* durableObject('files.store.manage.transaction', () =>
						this.ctx.storage.transaction(() =>
							runEdge(
								Effect.try({
									try: () => {
										for (const next of Object.values(updates))
											this.catalog().put(next)
									},
									catch: (error) => error,
								}),
							),
						),
					).pipe(Effect.mapError(outboundCause))
					return publicMetadata(updates['file:' + file.id] ?? file)
				}),
			)
		},
	)

	remove(ownerId: OwnerId, fileId: string) {
		return runEdge(this.removeEffect(ownerId, fileId))
	}
	private removeEffect = Effect.fn('files.store.remove')(
		{ self: this },
		function* (ownerId: OwnerId, fileId: string) {
			const result = yield* this.serial(
				Effect.gen({ self: this }, function* () {
					yield* this.scope(ownerId)
					const file = this.catalog().get(fileId)
					if (!file) return { removed: false, collaboration: false }
					if ((yield* this.files()).some((child) => child.parentId === fileId))
						return yield* Effect.fail(
							new Error(
								'This file contains other items. Remove its contents first.',
							),
						)
					yield* this.deleteExternalObjects(ownerId, fileId)
					yield* this.deletePrefix(fileBlobPrefix(ownerId, fileId))
					const pending = yield* durableObject('files.store.remove.list', () =>
						this.ctx.storage.list<PendingObject>({
							prefix: 'pending:',
						}),
					).pipe(Effect.mapError(outboundCause))
					for (const [key, object] of pending)
						if (object.fileId === fileId)
							yield* durableObject('files.store.remove.delete', () =>
								this.ctx.storage.delete(key),
							).pipe(Effect.mapError(outboundCause))
					yield* durableObject('files.store.remove.put', () =>
						this.ctx.storage.put({
							[`deleted:${fileId}`]: true,
							[`delete-room:${fileId}`]: true,
						}),
					).pipe(Effect.mapError(outboundCause))
					this.catalog().remove(fileId)
					yield* durableObject('files.store.remove.delete', () =>
						this.ctx.storage.delete([
							`public:${fileId}`,
							`asset-settings:${fileId}`,
						]),
					).pipe(Effect.mapError(outboundCause))
					return { removed: true, collaboration: !!file.collaboration }
				}),
			)
			if (result.removed) {
				yield* Effect.gen({ self: this }, function* () {
					yield* durableObject('files.store.remove.purge', () =>
						fileRoomRpc(this.env, ownerId, fileId).purge(ownerId, fileId),
					).pipe(Effect.mapError(outboundCause))
					yield* durableObject('files.store.remove.delete', () =>
						this.ctx.storage.delete([
							`delete-room:${fileId}`,
							`room:${fileId}`,
						]),
					).pipe(Effect.mapError(outboundCause))
				}).pipe(
					Effect.catchCause(() =>
						Effect.gen({ self: this }, function* () {
							const retryAt = (yield* Clock.currentTimeMillis) + 5000
							yield* durableObject('files.store.remove.setAlarm', () =>
								this.ctx.storage.setAlarm(retryAt),
							).pipe(Effect.mapError(outboundCause))
						}),
					),
				)
			}
			return result.removed
		},
	)
	private deleteExternalObjects = Effect.fn(
		'files.store.deleteExternalObjects',
	)({ self: this }, function* (ownerId: OwnerId, fileId?: string) {
		if (!fileId) yield* this.cleanupStorageProbes(ownerId)

		const refs = this.catalog()
			.allRevisions()
			.filter(
				(row) => (!fileId || row.fileId === fileId) && row.revision.storageId,
			)
			.map((row) => ({
				key: blobKey(ownerId, row.fileId, row.revision.id),
				storageId: row.revision.storageId!,
				checkpoint: !!row.revision.collaborationBytes,
			}))
		const pending = yield* durableObject(
			'files.store.deleteExternalObjects.list',
			() =>
				this.ctx.storage.list<PendingObject>({
					prefix: 'pending:',
				}),
		).pipe(Effect.mapError(outboundCause))
		for (const item of pending.values())
			if (item.storageId && (!fileId || item.fileId === fileId))
				refs.push({
					key: item.key,
					storageId: item.storageId,
					checkpoint: !!item.checkpointBytes,
				})
		for (const ref of refs) {
			const receipt = `external-deleted:${ref.key}`
			if (
				yield* durableObject('files.store.deleteExternalObjects.get', () =>
					this.ctx.storage.get(receipt),
				).pipe(Effect.mapError(outboundCause))
			)
				continue
			const store = yield* this.objects(ownerId, ref.storageId)
			yield* r2('files.store.deleteExternalObjects.delete', () =>
				store.delete(ref.checkpoint ? [ref.key, `${ref.key}/yjs`] : ref.key),
			).pipe(Effect.mapError(outboundCause))
			yield* durableObject('files.store.deleteExternalObjects.put', () =>
				this.ctx.storage.put(receipt, true),
			).pipe(Effect.mapError(outboundCause))
		}
	})
	private deletePrefix = Effect.fn('files.store.deletePrefix')(
		{ self: this },
		function* (prefix: string) {
			let cursor: string | undefined
			do {
				const page = yield* r2('files.store.deletePrefix.list', () =>
					this.env.FILE_BLOBS!.list({
						prefix,
						limit: 500,
						...(cursor ? { cursor } : {}),
					}),
				).pipe(Effect.mapError(outboundCause))
				if (page.objects.length)
					yield* r2('files.store.deletePrefix.delete', () =>
						this.env.FILE_BLOBS!.delete(
							page.objects.map((object) => object.key),
						),
					).pipe(Effect.mapError(outboundCause))
				cursor = page.truncated ? page.cursor : undefined
			} while (cursor)
		},
	)
	inventory(ownerId: OwnerId) {
		return runEdge(this.inventoryEffect(ownerId))
	}
	private inventoryEffect = Effect.fn('files.store.inventory')(
		{ self: this },
		function* (ownerId: OwnerId) {
			yield* this.scope(ownerId)
			const pending = yield* durableObject('files.store.inventory.list', () =>
				this.ctx.storage.list<PendingObject>({
					prefix: 'pending:',
				}),
			).pipe(Effect.mapError(outboundCause))
			return Array.from(
				new Set([
					...this.catalog()
						.allRevisions()
						.flatMap(({ fileId, revision }) => {
							const key = blobKey(ownerId, fileId, revision.id)
							return revision.collaborationBytes ? [key, `${key}/yjs`] : [key]
						}),
					...Array.from(pending.values()).flatMap((object) =>
						object.checkpointBytes
							? [object.key, `${object.key}/yjs`]
							: [object.key],
					),
				]),
			).sort()
		},
	)
	exportMetadata(ownerId: OwnerId) {
		return runEdge(this.exportMetadataEffect(ownerId))
	}
	private exportMetadataEffect = Effect.fn('files.store.exportMetadata')(
		{ self: this },
		function* (ownerId: OwnerId) {
			yield* this.scope(ownerId)
			const history = this.catalog().allRevisions()
			const files = (yield* this.files()).map((file) => ({
				...publicMetadata(file),
				revisions: history
					.filter((row) => row.fileId === file.id)
					.map((row) => row.revision),
			}))
			const collaboration = yield* Effect.forEach(
				files.filter((file) => file.collaboration),
				(file) =>
					durableObject('files.exportRoomMetadata', () =>
						fileRoomRpc(this.env, ownerId, file.id).exportMetadata(
							ownerId,
							file.id,
						),
					).pipe(Effect.mapError(outboundCause)),
				{ concurrency: 'unbounded' },
			)
			const publicLinks = Array.from(
				yield* durableObject('files.store.exportMetadata.list', () =>
					this.ctx.storage.list<string | { hash: string; sealedToken: string }>(
						{ prefix: 'public:' },
					),
				).pipe(Effect.mapError(outboundCause)),
			)
			const storage = yield* this.storageStatusEffect(ownerId)
			return {
				files,
				...(storage.providers.length ? { storage } : {}),
				...(publicLinks.length ? { publicLinks } : {}),
				...(collaboration.length ? { collaboration } : {}),
			}
		},
	)
	private cleanupStorageProbes = Effect.fn('files.store.cleanupStorageProbes')(
		{ self: this },
		function* (ownerId: OwnerId) {
			const probes = yield* allStorageRows<boolean>(
				this.ctx.storage,
				'provider-probe:',
			)
			for (const key of probes.keys()) {
				const id = key.slice('provider-probe:'.length)
				const candidate = yield* durableObject(
					'files.store.cleanupStorageProbes.get',
					() =>
						this.ctx.storage.get<FileStorageConfig>(
							`provider-probe-config:${id}`,
						),
				).pipe(Effect.mapError(outboundCause))
				const store = candidate
					? yield* legacy(
							'files.store.cleanupStorageProbes.providerObjectStore',
							() => providerObjectStore(this.env, ownerId, candidate),
						)
					: yield* this.objects(ownerId, id)
				yield* r2('files.store.cleanupStorageProbes.delete', () =>
					store.delete(`${fileBlobPrefix(ownerId)}connection-check/${id}`),
				).pipe(Effect.mapError(outboundCause))
				yield* durableObject('files.store.cleanupStorageProbes.delete', () =>
					this.ctx.storage.delete([key, `provider-probe-config:${id}`]),
				).pipe(Effect.mapError(outboundCause))
			}
		},
	)
	alarm() {
		return runEdge(this.alarmEffect())
	}
	private alarmEffect = Effect.fn('files.store.alarm')(
		{ self: this },
		function* () {
			const owner = yield* durableObject('files.store.alarm.get', () =>
				this.ctx.storage.get<OwnerId>('owner'),
			).pipe(Effect.mapError(outboundCause))
			if (!owner) return
			yield* Effect.gen({ self: this }, function* () {
				yield* this.cleanupStorageProbes(owner)
			}).pipe(
				Effect.catchCause(() =>
					Effect.gen({ self: this }, function* () {
						const retryAt = (yield* Clock.currentTimeMillis) + 5000
						yield* durableObject('files.store.alarm.setAlarm', () =>
							this.ctx.storage.setAlarm(retryAt),
						).pipe(Effect.mapError(outboundCause))
					}),
				),
			)
			const pending = yield* durableObject('files.store.alarm.list', () =>
				this.ctx.storage.list<boolean>({
					prefix: 'delete-room:',
				}),
			).pipe(Effect.mapError(outboundCause))
			for (const key of pending.keys()) {
				const fileId = key.slice('delete-room:'.length)
				yield* Effect.gen({ self: this }, function* () {
					yield* durableObject('files.store.alarm.purge', () =>
						fileRoomRpc(this.env, owner, fileId).purge(owner, fileId),
					).pipe(Effect.mapError(outboundCause))
					yield* durableObject('files.store.alarm.delete', () =>
						this.ctx.storage.delete([key, `room:${fileId}`]),
					).pipe(Effect.mapError(outboundCause))
				}).pipe(
					Effect.catchCause(() =>
						Effect.gen({ self: this }, function* () {
							const retryAt = (yield* Clock.currentTimeMillis) + 5000
							yield* durableObject('files.store.alarm.setAlarm', () =>
								this.ctx.storage.setAlarm(retryAt),
							).pipe(Effect.mapError(outboundCause))
						}),
					),
				)
			}
		},
	)
	purge(ownerId: OwnerId) {
		return runEdge(this.purgeEffect(ownerId))
	}
	private purgeEffect = Effect.fn('files.store.purge')(
		{ self: this },
		function* (ownerId: OwnerId) {
			yield* this.scope(ownerId)
			const rooms = yield* durableObject('files.store.purge.list', () =>
				this.ctx.storage.list<boolean>({ prefix: 'room:' }),
			).pipe(Effect.mapError(outboundCause))
			const pending = yield* durableObject('files.store.purge.list', () =>
				this.ctx.storage.list<boolean>({
					prefix: 'delete-room:',
				}),
			).pipe(Effect.mapError(outboundCause))
			const ids = new Set([
				...(yield* this.files()).map((file) => file.id),
				...Array.from(rooms.keys(), (key) => key.slice(5)),
				...Array.from(pending.keys(), (key) =>
					key.slice('delete-room:'.length),
				),
			])
			// Keep the recovery index until every room has been purged. Never hold the
			// catalog lock while a room may still be awaiting its catalog checkpoint.
			for (const fileId of ids)
				yield* durableObject('files.store.purge.purge', () =>
					fileRoomRpc(this.env, ownerId, fileId).purge(ownerId, fileId),
				).pipe(Effect.mapError(outboundCause))
			return yield* this.serial(
				Effect.gen({ self: this }, function* () {
					yield* this.deleteExternalObjects(ownerId)
					yield* this.deletePrefix(fileBlobPrefix(ownerId))
					yield* durableObject('files.store.purge.deleteAll', () =>
						this.ctx.storage.deleteAll(),
					).pipe(Effect.mapError(outboundCause))
					this.catalogIndex = undefined
					return { purged: true }
				}),
			)
		},
	)
}
