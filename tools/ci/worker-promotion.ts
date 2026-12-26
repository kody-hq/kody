import { setTimeout as wait } from 'node:timers/promises'
import { SavedPackageProbeError } from './deploy-package-probe.ts'
import { releaseWorkers, type ReleaseWorker } from './worker-release-bundles.ts'

export type VersionTuple = Record<ReleaseWorker, string>

export type PromotionOperations = {
	canRestoreOrigin: boolean
	readLive: () => Promise<VersionTuple>
	upload: (worker: ReleaseWorker, liveVersion: string) => Promise<string>
	probe: (phase: 'before' | 'after', tuple: VersionTuple) => Promise<void>
	promote: (worker: ReleaseWorker, version: string) => Promise<void>
	freeze: () => Promise<void>
	record?: (tuple: VersionTuple, starting: VersionTuple) => Promise<void>
	pause?: (ms: number) => Promise<void>
}

// Uploads are inert. Drain the entire batch before promoting or cleaning up.
export async function uploadWorkerVersions(
	upload: (worker: ReleaseWorker) => Promise<string>,
) {
	const uploads = await Promise.allSettled(
		releaseWorkers.map(async (worker) => upload(worker)),
	)
	const candidate = {} as VersionTuple
	for (const [index, worker] of releaseWorkers.entries()) {
		const upload = uploads[index]
		if (!upload || upload.status === 'rejected') {
			throw new Error(`Could not prepare candidate Worker: ${worker}`, {
				cause: upload?.status === 'rejected' ? upload.reason : undefined,
			})
		}
		candidate[worker] = upload.value
	}
	return candidate
}

export async function runWorkerPromotion(operations: PromotionOperations) {
	const pause = operations.pause ?? wait
	const standardPauseMs = 2_000
	const starting = await operations.readLive()
	const candidate = await uploadWorkerVersions((worker) =>
		operations.upload(worker, starting[worker]),
	)
	await operations.probe('before', candidate)
	const attempted: Array<ReleaseWorker> = []
	try {
		for (const worker of releaseWorkers) {
			if (starting[worker] === candidate[worker]) continue
			if (attempted.length > 0) await pause(standardPauseMs)
			attempted.push(worker)
			await operations.promote(worker, candidate[worker])
		}
		try {
			await operations.probe('after', candidate)
		} catch (error) {
			console.log('First post-promotion check failed; retrying.')
			const retryDelayMs =
				error instanceof SavedPackageProbeError &&
				error.failures.length > 0 &&
				error.failures.every((failure) => failure.transientD1Overload)
					? Math.max(
							10,
							...error.failures.map(
								(failure) => failure.retryAfterSeconds ?? 0,
							),
						) * 1_000
					: standardPauseMs
			await pause(retryDelayMs)
			await operations.probe('after', candidate)
			console.log('Post-promotion check passed on retry.')
		}
	} catch (error) {
		const repairs: Array<unknown> = []
		try {
			await operations.freeze()
		} catch (freezeError) {
			repairs.push(freezeError)
		}
		// A promotion can start serving before the command reports an error.
		// Check before restoring any member of the release, to keep the
		// runtime and platform compatible with the origin left in service.
		if (attempted.includes('origin') && !operations.canRestoreOrigin) {
			throw new AggregateError(
				[error, ...repairs],
				'Freeze attempted. The previous origin cannot verify browser visits. Automatic rollback stopped. Use the forward fix in docs/contributing/rollback.md.',
			)
		}
		let restoring = false
		for (const worker of releaseWorkers) {
			if (!attempted.includes(worker)) continue
			try {
				if (restoring) await pause(standardPauseMs)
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
