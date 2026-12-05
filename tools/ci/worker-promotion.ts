import { setTimeout as wait } from 'node:timers/promises'
import { releaseWorkers, type ReleaseWorker } from './worker-release-bundles.ts'

export type VersionTuple = Record<ReleaseWorker, string>

export type PromotionOperations = {
	readLive: () => Promise<VersionTuple>
	upload: (worker: ReleaseWorker, liveVersion: string) => Promise<string>
	probe: (phase: 'before' | 'after', tuple: VersionTuple) => Promise<void>
	promote: (worker: ReleaseWorker, version: string) => Promise<void>
	freeze: () => Promise<void>
	record?: (tuple: VersionTuple, starting: VersionTuple) => Promise<void>
	pause?: () => Promise<void>
}

export async function runWorkerPromotion(operations: PromotionOperations) {
	const pause = operations.pause ?? (() => wait(2_000))
	const starting = await operations.readLive()
	const uploads = await Promise.allSettled(
		releaseWorkers.map((worker) => operations.upload(worker, starting[worker])),
	)
	const candidate = { ...starting }
	for (const [index, worker] of releaseWorkers.entries()) {
		const upload = uploads[index]
		if (!upload || upload.status === 'rejected') {
			throw new Error(`Could not prepare candidate Worker: ${worker}`, {
				cause: upload?.status === 'rejected' ? upload.reason : undefined,
			})
		}
		candidate[worker] = upload.value
	}
	await operations.probe('before', candidate)
	const attempted: Array<ReleaseWorker> = []
	try {
		for (const worker of releaseWorkers) {
			if (starting[worker] === candidate[worker]) continue
			if (attempted.length > 0) await pause()
			attempted.push(worker)
			await operations.promote(worker, candidate[worker])
		}
		try {
			await operations.probe('after', candidate)
		} catch {
			console.log('First post-promotion package probe failed; retrying.')
			await pause()
			await operations.probe('after', candidate)
			console.log('Post-promotion package probe passed on retry.')
		}
	} catch (error) {
		const repairs: Array<unknown> = []
		try {
			await operations.freeze()
		} catch (freezeError) {
			repairs.push(freezeError)
		}
		let restoring = false
		for (const worker of releaseWorkers) {
			if (!attempted.includes(worker)) continue
			try {
				if (restoring) await pause()
				restoring = true
				await operations.promote(worker, starting[worker])
			} catch (rollbackError) {
				repairs.push(rollbackError)
			}
		}
		throw new AggregateError(
			[error, ...repairs],
			'Worker promotion did not pass; freeze and rollback attempted.',
		)
	}
	await operations.record?.(candidate, starting)
	return candidate
}
