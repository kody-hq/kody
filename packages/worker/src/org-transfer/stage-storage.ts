import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { storageRunnerTransferStub } from '#worker/storage-runner.ts'
import type { TransferReleaseReview } from '#worker/package-transfer/release-plan.ts'
import type {
	OrgTransferStorageCursor,
	OrgTransferStoragePage,
} from '#worker/storage-runner-object.ts'
import {
	countOwnerStorageSqlRows,
	type StorageCopyResult,
} from './storage-copy.ts'
import type { OrgTransferJobUndo } from './staging-journal.ts'
import { OrgTransferStagingError } from './staging-error.ts'
import {
	orgTransferSqlRowsPerPage,
	type StorageSqlCursor,
} from '#worker/storage-runner-sql-dump.ts'

export type OrgTransferStorageManifest = {
	from: OwnerId
	to: OwnerId
	fingerprint: string
	storageIds: Array<string>
}

export type OrgTransferStorageApply =
	| {
			phase: 'stage'
			start(
				manifest: OrgTransferStorageManifest,
				review?: TransferReleaseReview,
			): Promise<void>
	  }
	| {
			phase: 'commit'
			manifest: OrgTransferStorageManifest
			stagedArtifacts?: true
			verify(): Promise<Array<StorageCopyResult>>
			statements(): Array<D1PreparedStatement>
			committed(): Promise<boolean>
			recordJobUndo?(jobs: ReadonlyArray<OrgTransferJobUndo>): Promise<string>
	  }

type Bucket = {
	env: Pick<Env, 'STORAGE_RUNNER'>
	transferId: string
	from: OwnerId
	to: OwnerId
	storageId: string
}

const storagePagesPerCheckpoint = 8

export async function projectedMinimumOrgTransferStorageSteps(input: {
	env: Bucket['env']
	from: OwnerId
	storageIds: ReadonlyArray<string>
	availableSteps: number
}) {
	let steps = 0
	for (const storageId of input.storageIds) {
		const counts = await countOwnerStorageSqlRows({
			env: input.env,
			userId: input.from,
			storageId,
		})
		const sqlPages = Object.values(counts).reduce(
			(total, rows) => total + Math.ceil(rows / orgTransferSqlRowsPerPage),
			0,
		)
		steps += 1 + Math.max(1, Math.ceil(sqlPages / storagePagesPerCheckpoint))
		if (steps > input.availableSteps) break
	}
	return steps
}

export class StagedStorageTargetNotEmptyError extends Error {
	readonly storageId: string

	constructor(storageId: string) {
		super(`Target storage ${storageId} is not empty.`)
		this.storageId = storageId
	}
}

export async function stageOrgTransferStorage(
	input: Omit<Bucket, 'storageId'> & {
		storageIds: ReadonlyArray<string>
		expiresAt: number
		checkpoint: (
			name: string,
			work: () => Promise<OrgTransferStorageCursor | null>,
		) => Promise<OrgTransferStorageCursor | null>
	},
) {
	for (const [index, storageId] of input.storageIds.entries()) {
		const bucket = { ...input, storageId }
		const label = `Stage storage bucket ${index + 1}`
		let cursor = await input.checkpoint(`${label} hold`, () =>
			reserveOrgTransferBucket(bucket),
		)
		if (!cursor) throw new StagedStorageTargetNotEmptyError(storageId)
		while (cursor.page === 0 || cursor.next !== null) {
			const page = cursor
			cursor = await input.checkpoint(
				`${label} page ${page.page + 1}`,
				async () => {
					let next = page
					const endPage = page.page + storagePagesPerCheckpoint
					do {
						const advanced = await stageOrgTransferBucketPage(bucket, next)
						if (advanced.page <= next.page)
							throw new OrgTransferStagingError('staged_storage_changed')
						next = advanced
					} while (next.next !== null && next.page < endPage)
					return next
				},
			)
			if (!cursor || cursor.page <= page.page)
				throw new OrgTransferStagingError('staged_storage_changed')
		}
	}
}

export async function verifyStagedOrgTransferStorage(
	input: Omit<Bucket, 'storageId'> & { storageIds: ReadonlyArray<string> },
): Promise<Array<StorageCopyResult>> {
	const storage: Array<StorageCopyResult> = []
	for (const storageId of input.storageIds) {
		const { source, target } = bucketStubs({ ...input, storageId })
		const { transferId } = input
		const [original, copy] = await Promise.all([
			source.inspectOrgTransferStorage({ transferId, role: 'source' }),
			target.inspectOrgTransferStorage({ transferId, role: 'target' }),
		])
		if (
			copy.cursor.page === 0 ||
			copy.cursor.next !== null ||
			original.kvEntries !== copy.kvEntries ||
			Object.keys(original.sqlRows).length !==
				Object.keys(copy.sqlRows).length ||
			Object.entries(original.sqlRows).some(
				([table, count]) => copy.sqlRows[table] !== count,
			)
		)
			throw new Error(
				`Staged storage did not match the source for ${storageId}.`,
			)
		const checkPage = async (
			request: Parameters<typeof source.hashOrgTransferPage>[0]['request'],
		) => {
			const [left, right] = await Promise.all([
				source.hashOrgTransferPage({ transferId, role: 'source', request }),
				target.hashOrgTransferPage({ transferId, role: 'target', request }),
			])
			if (left.hash !== right.hash)
				throw new Error(
					`Staged storage did not match the source for ${storageId}.`,
				)
			return left
		}
		const schema = await checkPage({ kind: 'schema' })
		if (schema.kind !== 'schema')
			throw new Error('Unable to verify storage SQL schema.')
		let kvCursor: string | null = null
		do {
			const page = await checkPage({ kind: 'kv', cursor: kvCursor })
			if (page.kind !== 'kv')
				throw new Error('Unable to verify storage KV page.')
			kvCursor = page.next
		} while (kvCursor !== null)
		for (const table of schema.tables) {
			let cursor: StorageSqlCursor = null
			do {
				const page = await checkPage({ kind: 'sql', table, cursor })
				if (page.kind !== 'sql')
					throw new Error('Unable to verify storage SQL page.')
				cursor = page.next
			} while (cursor !== null)
		}
		storage.push({
			storageId,
			kvEntries: copy.kvEntries,
			sqlRows: copy.sqlRows,
		})
	}
	return storage
}

type PageRequest =
	| { phase: 'kv'; cursor: string | null }
	| { phase: 'tables' }
	| { phase: 'sql'; tableIndex: number; cursor: StorageSqlCursor }
	| { phase: 'finish' }

function bucketStubs(bucket: Bucket) {
	const { env, storageId } = bucket
	return {
		source: storageRunnerTransferStub({ env, storageId, userId: bucket.from }),
		target: storageRunnerTransferStub({ env, storageId, userId: bucket.to }),
	}
}

export async function finishStagedOrgTransferStorage(
	input: Omit<Bucket, 'storageId'> & { storageIds: ReadonlyArray<string> },
) {
	for (const storageId of input.storageIds) {
		const { source, target } = bucketStubs({ ...input, storageId })
		const { transferId } = input
		const finished = await Promise.all([
			source.finishOrgTransferHold({ transferId }),
			target.finishOrgTransferHold({ transferId }),
		])
		if (finished.includes(false))
			throw new Error('Storage transfer cleanup requires a terminal decision.')
	}
}

async function reserveOrgTransferBucket(
	bucket: Bucket & { expiresAt: number },
) {
	const { source, target } = bucketStubs(bucket)
	const { transferId, storageId, expiresAt } = bucket
	await source.holdForOrgTransfer({
		transferId,
		storageId,
		expiresAt,
		role: 'source',
		ownerId: bucket.from,
	})
	return await target.holdForOrgTransfer({
		transferId,
		storageId,
		expiresAt,
		role: 'target',
		ownerId: bucket.to,
	})
}

async function stageOrgTransferBucketPage(
	bucket: Bucket,
	cursor: OrgTransferStorageCursor,
): Promise<OrgTransferStorageCursor> {
	const { source, target } = bucketStubs(bucket)
	const { transferId } = bucket
	const current = await target.verifyOrgTransferHold({
		transferId,
		role: 'target',
	})
	if (cursor.page < current.page) return current
	if (cursor.page !== current.page || cursor.next !== current.next)
		throw new OrgTransferStagingError('staged_storage_changed')
	if (cursor.page > 0 && cursor.next === null) return current

	const request =
		cursor.next === null
			? ({ phase: 'kv', cursor: null } as const)
			: (JSON.parse(cursor.next) as PageRequest)
	let payload: OrgTransferStoragePage
	let next: PageRequest | null
	if (request.phase === 'kv') {
		const page = await source.readOrgTransferPage({
			transferId,
			request: { kind: 'kv', cursor: request.cursor },
		})
		if (page.kind !== 'kv')
			throw new Error('Unable to read storage transfer KV page.')
		payload = { kind: 'kv', entries: page.entries }
		next =
			page.next === null
				? { phase: 'tables' }
				: { phase: 'kv', cursor: page.next }
	} else {
		const schema = await source.readOrgTransferPage({
			transferId,
			request: { kind: 'schema' },
		})
		if (schema.kind !== 'schema')
			throw new Error('Unable to read storage transfer schema.')
		const tables = schema.objects.filter(({ type }) => type === 'table')
		if (request.phase === 'sql') {
			const table = tables[request.tableIndex]?.name
			if (table === undefined)
				throw new OrgTransferStagingError('staged_storage_changed')
			const page = await source.readOrgTransferPage({
				transferId,
				request: { kind: 'sql', table, cursor: request.cursor },
			})
			if (page.kind !== 'sql')
				throw new Error('Unable to read storage transfer SQL page.')
			payload = {
				kind: 'sql',
				table,
				columns: page.columns,
				rows: page.rows,
				rowids: page.rowids,
			}
			next =
				page.nextCursor !== null
					? { ...request, cursor: page.nextCursor }
					: request.tableIndex + 1 < tables.length
						? { phase: 'sql', tableIndex: request.tableIndex + 1, cursor: null }
						: { phase: 'finish' }
		} else {
			payload = {
				kind: 'schema',
				objects: schema.objects,
				phase: request.phase,
			}
			next =
				request.phase !== 'tables'
					? null
					: tables.length > 0
						? { phase: 'sql', tableIndex: 0, cursor: null }
						: schema.objects.length > 0
							? { phase: 'finish' }
							: null
		}
	}
	return await target.writeOrgTransferPage({
		transferId,
		page: cursor.page,
		next: next === null ? null : JSON.stringify(next),
		payload,
	})
}
