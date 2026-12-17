import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	storageRunnerTransferStub,
	type StorageRunnerTransferStub,
} from '#worker/storage-runner.ts'
import type {
	StorageSqlCursor,
	StorageSqlRowsPage,
	StorageSqlSchemaObject,
	StorageSqlStagedTable,
} from '#worker/storage-runner-sql-dump.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

type StorageEnv = Pick<Env, 'STORAGE_RUNNER'>

export type StorageCopyResult = {
	storageId: string
	kvEntries: number
	sqlRows: Record<string, number>
}

const kvPageSize = 16
const maxKvPageBytes = 2 * 1024 * 1024
const sqlPageSize = 8

async function isEmpty(stub: StorageRunnerTransferStub) {
	return await withDeadline(
		{
			label: 'stub.is_empty_for_transfer',
			timeoutMs: outboundTimeoutMs.durableObjectLongWork,
		},
		() => stub.isEmptyForTransfer(),
	)
}

/** Thrown before any write, so the caller must not clear the target. */
export class OrgTransferStorageNotEmptyError extends Error {
	override readonly name = 'OrgTransferStorageNotEmptyError'
}

export async function isOwnerStorageEmpty(input: {
	env: StorageEnv
	userId: OwnerId
	storageId: string
}) {
	return await isEmpty(storageRunnerTransferStub(input))
}

export async function countOwnerStorageSqlRows(input: {
	env: StorageEnv
	userId: OwnerId
	storageId: string
}) {
	const source = storageRunnerTransferStub(input)
	return withDeadline(
		{
			label: 'source.count_sql_rows',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() => source.countSqlRows(),
	)
}

function sameCounts(
	left: Record<string, number>,
	right: Record<string, number>,
) {
	const keys = new Set([...Object.keys(left), ...Object.keys(right)])
	return [...keys].every((key) => left[key] === right[key])
}

/**
 * Copy one StorageRunner (KV entries and SQL tables) from the source owner's
 * object to the target owner's, then verify entry and row counts. Refuses a
 * target that already holds data, so a retry never merges two stores.
 */
export async function copyOwnerStorage(input: {
	env: StorageEnv
	fromUserId: OwnerId
	toUserId: OwnerId
	storageId: string
}): Promise<StorageCopyResult> {
	const source = storageRunnerTransferStub({
		env: input.env,
		userId: input.fromUserId,
		storageId: input.storageId,
	})
	const target = storageRunnerTransferStub({
		env: input.env,
		userId: input.toUserId,
		storageId: input.storageId,
	})
	if (!(await isEmpty(target))) {
		throw new OrgTransferStorageNotEmptyError(
			`Target storage ${input.storageId} is not empty.`,
		)
	}

	// Read (and validate) the SQL schema before writing anything to the target.
	let schema = await withDeadline(
		{
			label: 'source.export_sql_schema',
			timeoutMs: outboundTimeoutMs.durableObjectLongWork,
		},
		() => source.exportSqlSchema(),
	)

	// KV first: the first replace page clears the whole object, SQL included.
	let kvEntries = 0
	let startAfter: string | null = null
	do {
		const page = await withDeadline(
			{
				label: 'source.export_storage',
				timeoutMs: outboundTimeoutMs.durableObjectLongWork,
			},
			() =>
				source.exportStorage({
					pageSize: kvPageSize,
					startAfter,
					maxBytes: maxKvPageBytes,
				}),
		)
		if (page.entries.length > 0) {
			await withDeadline(
				{
					label: 'target.import_storage_values',
					timeoutMs: outboundTimeoutMs.durableObjectLongWork,
				},
				() =>
					target.importStorageValues({
						replacePage: kvEntries === 0 ? 'first' : 'continue',
						entries: page.entries,
					}),
			)
			kvEntries += page.entries.length
		}
		startAfter = page.nextStartAfter
	} while (startAfter)

	// The source stays writable, so pick up DDL that ran during the KV copy.
	schema = await withDeadline(
		{
			label: 'source.export_sql_schema',
			timeoutMs: outboundTimeoutMs.durableObjectLongWork,
		},
		() => source.exportSqlSchema(),
	)

	if (schema.length > 0) {
		const stagingPrefix = `kody_sql_transfer_${crypto.randomUUID()}_`
		const tables: Array<StorageSqlStagedTable> = []
		for (const object of schema) {
			if (object.type !== 'table') continue
			let staged: StorageSqlStagedTable | undefined
			let cursor: StorageSqlCursor = null
			do {
				const page = normalizeLegacyRowsPage(
					object,
					await withDeadline(
						{
							label: 'source.export_sql_rows',
							timeoutMs: outboundTimeoutMs.durableObjectLongWork,
						},
						() =>
							source.exportSqlRows({
								table: object.name,
								cursor,
								pageSize: sqlPageSize,
							}),
					),
				)
				if (page.rows.length > 0) {
					const hasRowids = page.rowids !== null
					if (!staged) {
						staged = {
							table: object.name,
							stagingTable: `${stagingPrefix}${tables.length}`,
							columns: page.columns,
							hasRowids,
						}
						tables.push(staged)
					} else if (
						staged.hasRowids !== hasRowids ||
						staged.columns.length !== page.columns.length ||
						staged.columns.some(
							(column, index) => column !== page.columns[index],
						)
					) {
						throw new Error(
							`Storage SQL columns changed during copy of ${object.name}.`,
						)
					}
					const stagedTable = staged
					const imported = await withDeadline(
						{
							label: 'target.stage_sql_rows',
							timeoutMs: outboundTimeoutMs.durableObjectLongWork,
						},
						() =>
							target.stageSqlRows({
								...stagedTable,
								rows: page.rows,
								rowids: page.rowids,
							}),
					)
					// Older peers send no rowids and acknowledge none.
					if ((imported.rowidsStaged ?? 0) !== (page.rowids?.length ?? 0)) {
						throw new Error(
							`Storage ${input.storageId} target dropped rowids for ${object.name}.`,
						)
					}
				}
				cursor = page.nextCursor
			} while (cursor !== null)
		}
		const finished = await withDeadline(
			{
				label: 'target.finish_sql_import',
				timeoutMs: outboundTimeoutMs.durableObjectLongWork,
			},
			() => target.finishSqlImport({ objects: schema, tables }),
		)
		const sequences = schema.filter(
			(object) => object.sequence !== undefined,
		).length
		if ((finished.sequencesWritten ?? 0) !== sequences) {
			throw new Error(
				`Storage ${input.storageId} target dropped AUTOINCREMENT sequences.`,
			)
		}
	}

	const [sourceRows, targetRows, targetKv] = await Promise.all([
		withDeadline(
			{
				label: 'source.count_sql_rows',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() => source.countSqlRows(),
		),
		withDeadline(
			{
				label: 'target.count_sql_rows',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() => target.countSqlRows(),
		),
		withDeadline(
			{
				label: 'target.count_kv_entries_for_transfer',
				timeoutMs: outboundTimeoutMs.durableObjectLongWork,
			},
			() => target.countKvEntriesForTransfer(),
		),
	])
	if (targetKv !== kvEntries || !sameCounts(sourceRows, targetRows)) {
		throw new Error(`Storage ${input.storageId} copy did not verify.`)
	}
	return { storageId: input.storageId, kvEntries, sqlRows: targetRows }
}

export async function clearOwnerStorage(input: {
	env: StorageEnv
	userId: OwnerId
	storageId: string
}) {
	await withDeadline(
		{
			label: 'storage_runner_transfer.clear_storage',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() => storageRunnerTransferStub(input).clearStorageForTransfer(),
	)
}

/**
 * Older source peers fold the rowid into `columns` and drop shadowed user
 * columns and sequences, so their rowid-table pages cannot be copied faithfully.
 */
function normalizeLegacyRowsPage(
	object: StorageSqlSchemaObject,
	page: StorageSqlRowsPage,
): StorageSqlRowsPage {
	if (Array.isArray(page.rowids)) return page
	// Even an empty page: the older source also dropped the AUTOINCREMENT mark.
	if (!object.withoutRowid) {
		throw new Error(
			`Source storage sent ${object.name} rows without rowids; retry once both storage runners are updated.`,
		)
	}
	return { ...page, rowids: null }
}
