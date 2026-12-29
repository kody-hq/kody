import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256HexOfStream } from '#worker/dr/sha256.ts'
import { uploadPartBytes } from '#universal/file-uploads.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { reportConsumerWarning } from '#worker/outbound/consumer-errors.ts'
import type {
	FileStorageConfig,
	FileStorageMigrationStatus,
} from '#universal/file-storage.ts'
import type { FileMetadata, FileRevision } from '#universal/files.ts'
import { scheduleFileAlarm } from './alarms.ts'
import type { FileCatalog, RevisionCursor } from './catalog.ts'
import { fileBlobKey } from './object-keys.ts'
import { type FileObjectStore, providerObjectStore } from './object-storage.ts'
import { allStorageRows } from './storage-pages.ts'

const migrationKey = 'storage-migration'
const cleanupPrefix = 'migration-cleanup:'
const copyPrefix = 'migration-copy:'
const batchSize = 8
const batchBytes = 8 * 1024 * 1024
const retryMs = 60_000
const copyGraceMs = 120_000
const connectionChanged =
	'Active storage connection changed before migration completed.'
type Migration = Omit<
	FileStorageMigrationStatus,
	'remainingRevisions' | 'remainingBytes' | 'targetStorageId'
> & {
	targetStorageId: string
	runId: string
	cursor: RevisionCursor | null
}
type StagedCopy = RevisionCursor & {
	key: string
	checkpoint: boolean
	storageId: string
	settlesAt: number
}
type IncludedCleanup = { keys: Array<string>; settlesAt: number }

class VerificationError extends Error {}

function copyKeys(copy: Pick<StagedCopy, 'key' | 'checkpoint'>) {
	return copy.checkpoint ? [copy.key, `${copy.key}/yjs`] : [copy.key]
}

async function verifyObject(
	object: Awaited<ReturnType<FileObjectStore['get']>>,
	size: number,
	hash: string | undefined,
	error: string,
) {
	if (!object || object.size !== size) throw new VerificationError(error)
	const bytes = new Uint8Array(await object.arrayBuffer())
	if (bytes.byteLength !== size || (hash && (await sha256Hex(bytes)) !== hash))
		throw new VerificationError(error)
	return bytes
}

export class FileStorageMigration {
	active = false
	startDelayMs = 50
	stepDelayMs = 100
	private readonly storage: DurableObjectStorage
	private readonly env: Env
	private readonly catalog: FileCatalog<FileMetadata>
	private readonly serial: <T>(operation: () => Promise<T>) => Promise<T>
	private readonly provider: (id: string) => Promise<FileStorageConfig>

	constructor(
		storage: DurableObjectStorage,
		env: Env,
		catalog: FileCatalog<FileMetadata>,
		serial: <T>(operation: () => Promise<T>) => Promise<T>,
		provider: (id: string) => Promise<FileStorageConfig>,
	) {
		this.storage = storage
		this.env = env
		this.catalog = catalog
		this.serial = serial
		this.provider = provider
	}

	private current() {
		return this.storage.get<Migration>(migrationKey)
	}

	async status(): Promise<FileStorageMigrationStatus | null> {
		const current = await this.current()
		return current ? this.publicStatus(current) : null
	}

	private publicStatus({ runId: _run, cursor: _cursor, ...state }: Migration) {
		const remaining = this.catalog.includedStorageSummary()
		return {
			...state,
			totalRevisions:
				state.state === 'running'
					? state.migratedRevisions + remaining.revisionCount
					: state.totalRevisions,
			totalBytes:
				state.state === 'running'
					? state.migratedBytes + remaining.bytes
					: state.totalBytes,
			remainingRevisions: remaining.revisionCount,
			remainingBytes: remaining.bytes,
		}
	}

	async updateConnection(tx: DurableObjectTransaction, target: string | null) {
		const current = await tx.get<Migration>(migrationKey)
		if (current?.state === 'running' && current.targetStorageId !== target)
			await tx.put(migrationKey, {
				...current,
				state: 'failed',
				lastError: connectionChanged,
				updatedAt: new Date().toISOString(),
			} satisfies Migration)
	}

	async start() {
		if (await this.storage.get('purging'))
			throw new McpCallerError('File storage is being deleted.')
		const targetStorageId = await this.storage.get<string>('active-provider')
		if (!targetStorageId)
			throw new McpCallerError(
				'Connect external storage before starting a migration.',
			)
		const current = await this.current()
		if (
			current?.state === 'running' &&
			current.targetStorageId === targetStorageId
		)
			return this.publicStatus(current)
		const { revisionCount, bytes } = this.catalog.includedStorageSummary()
		const cleanupPending =
			(await this.storage.list({ prefix: cleanupPrefix, limit: 1 })).size > 0
		if (
			!revisionCount &&
			!cleanupPending &&
			current?.state === 'completed' &&
			current.targetStorageId === targetStorageId
		)
			return this.publicStatus(current)
		const now = new Date().toISOString()
		const running = revisionCount > 0 || cleanupPending
		const migration: Migration = {
			state: running ? 'running' : 'completed',
			targetStorageId,
			runId: crypto.randomUUID(),
			cursor: null,
			totalRevisions: revisionCount,
			totalBytes: bytes,
			migratedRevisions: 0,
			migratedBytes: 0,
			failedRevisions: 0,
			failures: [],
			lastError: null,
			startedAt: now,
			updatedAt: now,
			completedAt: running ? null : now,
		}
		await this.storage.transaction(async (tx) => {
			await tx.put(migrationKey, migration)
			if (running) await scheduleFileAlarm(tx, Date.now() + this.startDelayMs)
		})
		return this.publicStatus(migration)
	}

	private async copy(
		owner: OwnerId,
		target: FileObjectStore,
		stageKey: string,
		staged: StagedCopy,
		revision: FileRevision,
	) {
		const source = await providerObjectStore(this.env, owner)
		const objects = [
			{
				key: staged.key,
				size: revision.bytes,
				hash: revision.sha256,
			},
		]
		if (revision.collaborationBytes !== undefined)
			objects.push({
				key: `${staged.key}/yjs`,
				size: revision.collaborationBytes,
				hash: revision.collaborationSha256 ?? '',
			})
		for (const { key, size, hash } of objects) {
			const object = await withDeadline(
				{
					label: 'files.read_migration_source',
					timeoutMs: outboundTimeoutMs.r2,
				},
				() => source.get(key),
			)
			if (size > uploadPartBytes && hash) {
				if (!object || object.size !== size)
					throw new VerificationError(
						'The included object is missing or failed verification.',
					)
				await this.storage.put(stageKey, {
					...staged,
					settlesAt: Date.now() + copyGraceMs,
				})
				await target.put(key, object.body, {
					httpMetadata: object.httpMetadata,
					sha256: hash,
				})
				const copy = await target.get(key)
				if (
					!copy ||
					copy.size !== size ||
					(await sha256HexOfStream(copy.body)) !== hash
				)
					throw new VerificationError('The copied object failed verification.')
				continue
			}
			const bytes = await verifyObject(
				object,
				size,
				hash,
				'The included object is missing or failed verification.',
			)
			const expectedHash = hash || (await sha256Hex(bytes))
			await this.storage.put(stageKey, {
				...staged,
				settlesAt: Date.now() + copyGraceMs,
			})
			await target.put(key, bytes, { httpMetadata: object?.httpMetadata })
			await verifyObject(
				await target.get(key),
				size,
				expectedHash,
				'The copied object failed verification.',
			)
		}
	}

	private async canContinue(runId: string) {
		const current = await this.current()
		if (
			current?.state !== 'running' ||
			current.runId !== runId ||
			(await this.storage.get('active-provider')) !== current.targetStorageId ||
			(await this.storage.get('purging'))
		)
			return
		if (await this.storage.get('transfer-fence')) {
			await scheduleFileAlarm(this.storage, Date.now() + retryMs)
			return
		}
		return current
	}

	private async process(owner: OwnerId) {
		const migration = await this.current()
		if (migration?.state !== 'running') return
		if (await this.storage.get('transfer-fence')) {
			await scheduleFileAlarm(this.storage, Date.now() + retryMs)
			return
		}
		const page = this.catalog.includedRevisionsPage(migration.cursor, batchSize)
		if (!page.revisions.length) {
			await this.serial(async () => {
				const current = await this.canContinue(migration.runId)
				if (!current) return
				const remaining = this.catalog.includedStorageSummary()
				const now = new Date().toISOString()
				if (remaining.revisionCount && !current.failedRevisions) {
					await this.storage.transaction(async (tx) => {
						await tx.put(migrationKey, {
							...current,
							cursor: null,
							totalRevisions:
								current.migratedRevisions + remaining.revisionCount,
							totalBytes: current.migratedBytes + remaining.bytes,
							updatedAt: now,
						} satisfies Migration)
						await scheduleFileAlarm(tx, Date.now() + this.stepDelayMs)
					})
				} else if (
					!(await this.storage.list({ prefix: cleanupPrefix, limit: 1 })).size
				) {
					await this.storage.put(migrationKey, {
						...current,
						state: current.failedRevisions ? 'failed' : 'completed',
						totalRevisions: current.migratedRevisions + remaining.revisionCount,
						totalBytes: current.migratedBytes + remaining.bytes,
						lastError: current.failedRevisions
							? (current.failures.at(-1)?.error ?? current.lastError)
							: null,
						updatedAt: now,
						completedAt: now,
					} satisfies Migration)
				}
			})
			return
		}
		const storageId = migration.targetStorageId
		let processedBytes = 0
		let target: FileObjectStore | undefined
		for (const { fileId, revision } of page.revisions) {
			const size = revision.bytes + (revision.collaborationBytes ?? 0)
			if (processedBytes && processedBytes + size > batchBytes) break
			processedBytes += size
			const cursor = { fileId, revisionId: revision.id }
			const staged: StagedCopy = {
				...cursor,
				key: fileBlobKey(owner, fileId, revision.id),
				checkpoint: revision.collaborationBytes !== undefined,
				storageId,
				settlesAt: Date.now() + copyGraceMs,
			}
			const stageKey = `${copyPrefix}${storageId}:${staged.key}`
			await scheduleFileAlarm(this.storage, Date.now() + retryMs)
			let hasStagedCopy = false
			let failure: string | undefined
			try {
				target ??= await providerObjectStore(
					this.env,
					owner,
					await this.provider(storageId),
				)
				hasStagedCopy = await this.serial(async () => {
					if (!(await this.canContinue(migration.runId))) return false
					await this.storage.put(stageKey, {
						...staged,
						settlesAt: Date.now() + copyGraceMs,
					})
					return true
				})
				if (!hasStagedCopy) return
				await this.copy(owner, target, stageKey, staged, revision)
			} catch (error) {
				failure =
					error instanceof VerificationError
						? error.message
						: 'Could not copy or verify this revision. Check the storage connection and retry.'
				reportConsumerWarning('file-store-migration-copy-failed', { error })
			}
			await this.serial(async () => {
				const current = await this.canContinue(migration.runId)
				if (!current) return
				const latest = this.catalog.revision(fileId, revision.id)
				if (!latest || latest.storageId) failure = undefined
				await this.storage.transaction(async (tx) => {
					const migrated =
						hasStagedCopy &&
						!failure &&
						latest &&
						!latest.storageId &&
						this.catalog.setRevisionStorageId(fileId, revision.id, storageId)
					if (migrated) {
						await tx.put(cleanupPrefix + staged.key, {
							keys: copyKeys(staged),
							settlesAt:
								(await tx.get<number>(`retried-upload:${fileId}`)) ?? 0,
						} satisfies IncludedCleanup)
						await tx.delete(stageKey)
					} else if (hasStagedCopy) {
						await tx.put(stageKey, {
							...staged,
							settlesAt: Date.now() + copyGraceMs,
						})
					}
					await tx.put(migrationKey, {
						...current,
						cursor,
						updatedAt: new Date().toISOString(),
						migratedRevisions: current.migratedRevisions + (migrated ? 1 : 0),
						migratedBytes: current.migratedBytes + (migrated ? size : 0),
						failedRevisions: current.failedRevisions + (failure ? 1 : 0),
						lastError: failure ?? current.lastError,
						failures: failure
							? [...current.failures, { ...cursor, error: failure }].slice(-20)
							: current.failures,
					} satisfies Migration)
					await scheduleFileAlarm(tx, Date.now() + this.stepDelayMs)
				})
			})
		}
	}

	private async cleanIncluded() {
		const pending = await this.storage.list<IncludedCleanup>({
			prefix: cleanupPrefix,
			limit: batchSize,
		})
		if (!pending.size) return
		const now = Date.now()
		const ready = [...pending].filter(([, cleanup]) => cleanup.settlesAt <= now)
		for (const cleanup of pending.values())
			if (cleanup.settlesAt > now)
				await scheduleFileAlarm(this.storage, cleanup.settlesAt)
		if (!ready.length) return
		await scheduleFileAlarm(this.storage, Date.now() + retryMs)
		try {
			await withDeadline(
				{
					label: 'files.delete_migrated_objects',
					timeoutMs: outboundTimeoutMs.r2,
				},
				() =>
					this.env.FILE_BLOBS.delete(
						ready.flatMap(([, cleanup]) => cleanup.keys),
					),
			)
			await this.storage.transaction(async (tx) => {
				await tx.delete(ready.map(([key]) => key))
				await scheduleFileAlarm(tx, Date.now() + this.stepDelayMs)
			})
		} catch (error) {
			await this.serial(async () => {
				const current = await this.current()
				if (current?.state === 'running')
					await this.storage.put(migrationKey, {
						...current,
						updatedAt: new Date().toISOString(),
						lastError:
							'Included storage cleanup did not finish. It will retry automatically.',
					} satisfies Migration)
			})
			throw error
		}
	}

	private async cleanStagedCopy(
		owner: OwnerId,
		copy: StagedCopy,
		purge = false,
	) {
		const latest = this.catalog.revision(copy.fileId, copy.revisionId, true)
		if (!purge && latest?.storageId) {
			if (latest.storageId === copy.storageId) return true
			return false
		}
		if (copy.settlesAt > Date.now()) {
			await scheduleFileAlarm(this.storage, copy.settlesAt)
			return false
		}
		await (
			await providerObjectStore(
				this.env,
				owner,
				await this.provider(copy.storageId),
			)
		).delete(copyKeys(copy))
		return true
	}

	private async cleanStaged(owner: OwnerId) {
		const cursorKey = 'migration-copy-cursor'
		const cursor = await this.storage.get<string>(cursorKey)
		const page = await this.storage.list<StagedCopy>({
			prefix: copyPrefix,
			startAfter: cursor,
			limit: batchSize + 1,
		})
		const rows = [...page.entries()].slice(0, batchSize)
		if (page.size > batchSize) {
			await this.storage.transaction(async (tx) => {
				await tx.put(cursorKey, rows.at(-1)![0])
				await scheduleFileAlarm(tx, Date.now() + this.stepDelayMs)
			})
		} else if (cursor) {
			await this.storage.transaction(async (tx) => {
				await tx.delete(cursorKey)
				await scheduleFileAlarm(tx, Date.now() + retryMs)
			})
		}
		for (const [key, copy] of rows) {
			try {
				if (await this.cleanStagedCopy(owner, copy))
					await this.storage.delete(key)
			} catch (error) {
				reportConsumerWarning('file-store-migration-staged-cleanup-failed', {
					error,
				})
				await scheduleFileAlarm(this.storage, Date.now() + retryMs)
			}
		}
	}

	async purge(owner: OwnerId) {
		if (this.active)
			throw new Error('File migration is still in progress. Retry the purge.')
		for (const [key, copy] of await allStorageRows<StagedCopy>(
			this.storage,
			copyPrefix,
		)) {
			if (!(await this.cleanStagedCopy(owner, copy, true)))
				throw new Error(
					'File migration uploads may still be in progress. Retry the purge.',
				)
			await this.storage.delete(key)
		}
	}

	async alarm(owner: OwnerId) {
		if (this.active) return
		this.active = true
		try {
			if (await this.storage.get('purging')) return
			for (const [phase, run] of [
				['copy', () => this.process(owner)],
				['included-cleanup', () => this.cleanIncluded()],
				['staged-cleanup', () => this.cleanStaged(owner)],
			] as const) {
				try {
					await run()
				} catch (error) {
					reportConsumerWarning(`file-store-migration-${phase}-alarm-failed`, {
						error,
					})
					await scheduleFileAlarm(this.storage, Date.now() + retryMs)
				}
			}
		} finally {
			this.active = false
		}
	}
}
