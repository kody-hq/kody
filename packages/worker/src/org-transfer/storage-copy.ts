import * as Effect from 'effect/Effect'
import {
	durableObject,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	storageRunnerTransferStub,
	type StorageRunnerTransferStub,
} from '#worker/storage-runner.ts'

type StorageEnv = Pick<Env, 'STORAGE_RUNNER'>

export type StorageCopyResult = {
	storageId: string
	kvEntries: number
	sqlRows: Record<string, number>
}

const pageSize = 200

const countKvEntries = Effect.fn('org-transfer/storage-copy.countKvEntries')(
	function* (stub: StorageRunnerTransferStub) {
		let count = 0
		let startAfter: string | null = null
		do {
			const page = yield* durableObject(
				'org-transfer/storage-copy.countKvEntries.exportStorage',
				() => stub.exportStorage({ pageSize, startAfter }),
			).pipe(Effect.mapError(outboundCause))
			count += page.entries.length
			startAfter = page.nextStartAfter
		} while (startAfter)
		return count
	},
)

const isEmpty = Effect.fn('org-transfer/storage-copy.isEmpty')(function* (
	stub: StorageRunnerTransferStub,
) {
	const [kv, schema] = yield* Effect.all(
		[
			durableObject('org-transfer/storage-copy.isEmpty.exportStorage', () =>
				stub.exportStorage({ pageSize: 1, startAfter: null }),
			).pipe(Effect.mapError(outboundCause)),
			durableObject('org-transfer/storage-copy.isEmpty.exportSqlSchema', () =>
				stub.exportSqlSchema(),
			).pipe(Effect.mapError(outboundCause)),
		],
		{ concurrency: 'unbounded' },
	)
	return kv.entries.length === 0 && schema.length === 0
})

/** Thrown before any write, so the caller must not clear the target. */
export class OrgTransferStorageNotEmptyError extends Error {
	override readonly name = 'OrgTransferStorageNotEmptyError'
}

export const isOwnerStorageEmpty = Effect.fn(
	'org-transfer/storage-copy.isOwnerStorageEmpty',
)(function* (input: { env: StorageEnv; userId: OwnerId; storageId: string }) {
	return yield* isEmpty(storageRunnerTransferStub(input))
})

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
export const copyOwnerStorage = Effect.fn(
	'org-transfer/storage-copy.copyOwnerStorage',
)(function* (input: {
	env: StorageEnv
	fromUserId: OwnerId
	toUserId: OwnerId
	storageId: string
}): Effect.fn.Return<StorageCopyResult, unknown> {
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
	if (!(yield* isEmpty(target))) {
		return yield* Effect.fail(
			new OrgTransferStorageNotEmptyError(
				`Target storage ${input.storageId} is not empty.`,
			),
		)
	}

	// KV first: the first replace page clears the whole object, SQL included.
	let kvEntries = 0
	let startAfter: string | null = null
	do {
		const page = yield* durableObject(
			'org-transfer/storage-copy.copyOwnerStorage.exportStorage',
			() => source.exportStorage({ pageSize, startAfter }),
		).pipe(Effect.mapError(outboundCause))
		if (page.entries.length > 0) {
			yield* durableObject(
				'org-transfer/storage-copy.copyOwnerStorage.importStorageValues',
				() =>
					target.importStorageValues({
						replacePage: kvEntries === 0 ? 'first' : 'continue',
						entries: page.entries,
					}),
			).pipe(Effect.mapError(outboundCause))
			kvEntries += page.entries.length
		}
		startAfter = page.nextStartAfter
	} while (startAfter)

	const schema = yield* durableObject(
		'org-transfer/storage-copy.copyOwnerStorage.exportSqlSchema',
		() => source.exportSqlSchema(),
	).pipe(Effect.mapError(outboundCause))
	if (schema.length > 0) {
		yield* durableObject(
			'org-transfer/storage-copy.copyOwnerStorage.importSqlSchema',
			() => target.importSqlSchema({ objects: schema, phase: 'tables' }),
		).pipe(Effect.mapError(outboundCause))
		for (const object of schema) {
			if (object.type !== 'table') continue
			let cursor: number | null = null
			do {
				const page = yield* durableObject(
					'org-transfer/storage-copy.copyOwnerStorage.exportSqlRows',
					() =>
						source.exportSqlRows({
							table: object.name,
							cursor,
							pageSize,
						}),
				).pipe(Effect.mapError(outboundCause))
				if (page.rows.length > 0) {
					yield* durableObject(
						'org-transfer/storage-copy.copyOwnerStorage.importSqlRows',
						() =>
							target.importSqlRows({
								table: object.name,
								columns: page.columns,
								rows: page.rows,
							}),
					).pipe(Effect.mapError(outboundCause))
				}
				cursor = page.nextCursor
			} while (cursor !== null)
		}
		yield* durableObject(
			'org-transfer/storage-copy.copyOwnerStorage.importSqlSchema',
			() => target.importSqlSchema({ objects: schema, phase: 'finish' }),
		).pipe(Effect.mapError(outboundCause))
	}

	const [sourceRows, targetRows, targetKv] = yield* Effect.all(
		[
			durableObject(
				'org-transfer/storage-copy.copyOwnerStorage.countSqlRows',
				() => source.countSqlRows(),
			).pipe(Effect.mapError(outboundCause)),
			durableObject(
				'org-transfer/storage-copy.copyOwnerStorage.countSqlRows',
				() => target.countSqlRows(),
			).pipe(Effect.mapError(outboundCause)),
			countKvEntries(target),
		],
		{ concurrency: 'unbounded' },
	)
	if (targetKv !== kvEntries || !sameCounts(sourceRows, targetRows)) {
		return yield* Effect.fail(
			new Error(`Storage ${input.storageId} copy did not verify.`),
		)
	}
	return { storageId: input.storageId, kvEntries, sqlRows: targetRows }
})

export const clearOwnerStorage = Effect.fn(
	'org-transfer/storage-copy.clearOwnerStorage',
)(function* (input: { env: StorageEnv; userId: OwnerId; storageId: string }) {
	yield* durableObject(
		'org-transfer/storage-copy.clearOwnerStorage.clearStorage',
		() => storageRunnerTransferStub(input).clearStorage(),
	).pipe(Effect.mapError(outboundCause))
})
