import { appendFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { SavedPackageProbeError } from './deploy-package-probe.ts'
import { releaseWorkers, type ReleaseWorker } from './worker-release-bundles.ts'

export type VersionTuple = Record<ReleaseWorker, string>

export const oauthDeliveryRollbackRunbookUrl =
	'https://github.com/kody-hq/kody/blob/main/docs/contributing/rollback.md#oauth-delivery-and-scope-reports'

export type PromotionOperations = {
	readLive: () => Promise<VersionTuple>
	upload: (worker: ReleaseWorker, liveVersion: string) => Promise<string>
	probe: (phase: 'before' | 'after', tuple: VersionTuple) => Promise<void>
	promote: (worker: ReleaseWorker, version: string) => Promise<void>
	freeze: () => Promise<void>
	record?: (tuple: VersionTuple, starting: VersionTuple) => Promise<void>
	pause?: (ms: number) => Promise<void>
	now?: () => Date
	summaryPath?: string
}

function formatOriginRollbackRecoveryNotice(input: {
	windowStart: Date
	windowEnd: Date
	restoredVersion: string
}) {
	return [
		`Origin rollback recovery check: candidate window ${input.windowStart.toISOString()} to ${input.windowEnd.toISOString()}, restored origin version ${input.restoredVersion}.`,
		`Older origin versions cannot resume pending device sign-in notifications; run the OAuth delivery checks in ${oauthDeliveryRollbackRunbookUrl}.`,
	].join(' ')
}

function formatOriginRollbackSummaryMarkdown(input: {
	windowStart: Date
	windowEnd: Date
	restoredVersion: string
}) {
	return [
		'### Automatic Worker rollback: check OAuth device notification delivery',
		'',
		`- Candidate origin window: \`${input.windowStart.toISOString()}\` to \`${input.windowEnd.toISOString()}\``,
		`- Restored origin version: \`${input.restoredVersion}\``,
		`- Runbook: [OAuth delivery and scope reports](${oauthDeliveryRollbackRunbookUrl})`,
		'',
		'An older origin version cannot resume pending device sign-in notifications. Run the time-sensitive OAuth delivery checks from the rollback runbook.',
		'',
	].join('\n')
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
	const now = operations.now ?? (() => new Date())
	const summaryPath =
		operations.summaryPath !== undefined
			? operations.summaryPath
			: process.env.GITHUB_STEP_SUMMARY
	const standardPauseMs = 2_000
	const starting = await operations.readLive()
	const candidate = await uploadWorkerVersions((worker) =>
		operations.upload(worker, starting[worker]),
	)
	await operations.probe('before', candidate)
	const attempted: Array<ReleaseWorker> = []
	let originPromotedAt: Date | null = null
	try {
		for (const worker of releaseWorkers) {
			if (starting[worker] === candidate[worker]) continue
			if (attempted.length > 0) await pause(standardPauseMs)
			attempted.push(worker)
			if (worker === 'origin') originPromotedAt = now()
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
		let restoring = false
		let originRestoredAt: Date | null = null
		for (const worker of releaseWorkers) {
			if (!attempted.includes(worker)) continue
			try {
				if (restoring) await pause(standardPauseMs)
				restoring = true
				await operations.promote(worker, starting[worker])
			} catch (rollbackError) {
				repairs.push(rollbackError)
			} finally {
				if (worker === 'origin') originRestoredAt = now()
			}
		}
		let message =
			'Worker promotion did not pass; freeze and rollback attempted.'
		if (originPromotedAt && originRestoredAt) {
			const recovery = {
				windowStart: originPromotedAt,
				windowEnd: originRestoredAt,
				restoredVersion: starting.origin,
			}
			const notice = formatOriginRollbackRecoveryNotice(recovery)
			message = `${message} ${notice}`
			if (summaryPath) {
				try {
					appendFileSync(
						summaryPath,
						formatOriginRollbackSummaryMarkdown(recovery),
					)
				} catch {
					// Never mask the rollback failure if step summary writing fails.
				}
			}
		}
		throw new AggregateError([error, ...repairs], message)
	}
	await operations.record?.(candidate, starting)
	return candidate
}
