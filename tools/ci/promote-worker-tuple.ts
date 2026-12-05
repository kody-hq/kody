import type { WorkerTuple } from '../rollback-workers.ts'

const promotionOrder = [
	'kody-platform',
	'kody-runtime',
	'kody-production',
] as const
type Worker = (typeof promotionOrder)[number]

function sameTuple(left: WorkerTuple, right: WorkerTuple) {
	return promotionOrder.every((worker) => left[worker] === right[worker])
}

type PromotionOperations = {
	readLive: () => Promise<WorkerTuple>
	verifyStaged: (previous: WorkerTuple, staged: WorkerTuple) => Promise<void>
	verifySchema: (previous: WorkerTuple, staged: WorkerTuple) => Promise<void>
	rehearseCanaries: (staged: WorkerTuple) => Promise<void>
	promote: (worker: Worker, version: string) => Promise<void>
	verifyLiveCanaries: (tuple: WorkerTuple) => Promise<void>
	restore: (worker: Worker, version: string) => Promise<void>
	recordVerified: (tuple: WorkerTuple) => Promise<void>
}

export async function promoteWorkerTuple(
	staged: WorkerTuple,
	ops: PromotionOperations,
) {
	const previous = await ops.readLive()
	await ops.verifyStaged(previous, staged)
	await ops.verifySchema(previous, staged)
	await ops.rehearseCanaries(staged)
	if (!sameTuple(previous, await ops.readLive())) {
		throw new Error('The live tuple changed during the promotion gates.')
	}

	const attempted: Array<Worker> = []
	const expected = { ...previous }
	try {
		for (const worker of promotionOrder) {
			if (staged[worker] === previous[worker]) continue
			attempted.push(worker)
			await ops.promote(worker, staged[worker])
			expected[worker] = staged[worker]
			if (!sameTuple(expected, await ops.readLive())) {
				throw new Error(`Unexpected live tuple after promoting ${worker}.`)
			}
		}
		await ops.verifyLiveCanaries(staged)
		if (!sameTuple(staged, await ops.readLive())) {
			throw new Error('The live tuple changed during post-promotion canaries.')
		}
		await ops.recordVerified(staged)
	} catch (error) {
		if (attempted.length === 0) throw error
		try {
			for (const worker of attempted.reverse()) {
				const actual = await ops.readLive()
				if (actual[worker] === previous[worker]) continue
				if (actual[worker] !== staged[worker]) {
					throw new Error(
						`Refusing to replace an unrelated version of ${worker}.`,
					)
				}
				await ops.restore(worker, previous[worker])
			}
			if (!sameTuple(previous, await ops.readLive())) {
				throw new Error(
					'Automatic rollback did not restore the original tuple.',
				)
			}
			await ops.verifyLiveCanaries(previous)
		} catch (rollbackError) {
			throw new AggregateError(
				[error, rollbackError],
				'Fleet promotion and automatic rollback failed; use the manual runbook.',
			)
		}
		throw new Error(
			'Fleet promotion failed; the previous tuple was restored and verified.',
			{
				cause: error,
			},
		)
	}
}
