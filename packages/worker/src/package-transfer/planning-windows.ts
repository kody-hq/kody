import type { DeadlineClock } from '@kody-internal/shared/with-deadline.ts'

const initialWindowMs = 10 * 60_000
const cutoverHeadroomMs = 2 * 60_000
export const transferCheckpointTimeoutMinutes = 2

export function packageTransferPlanningWindows(
	startedAt: number,
	stagingTtlMs: number,
) {
	const initialDeadline = startedAt + initialWindowMs
	const finalDeadline = startedAt + stagingTtlMs - cutoverHeadroomMs
	let deadline = initialDeadline
	let lastCheckpoint = -Infinity
	const clock: DeadlineClock = {
		setTimer(ms, onExpire) {
			let timer = setTimeout(() => {
				// Continue the same planner only if it recently completed a checkpoint.
				// Never replay or extend the lifespan of any staged artifact.
				const remaining = finalDeadline - Date.now()
				if (
					remaining > 0 &&
					lastCheckpoint >=
						initialDeadline - transferCheckpointTimeoutMinutes * 60_000 &&
					lastCheckpoint < initialDeadline
				) {
					deadline = finalDeadline
					timer = setTimeout(onExpire, remaining)
				} else {
					onExpire()
				}
			}, ms)
			return () => clearTimeout(timer)
		},
	}
	return {
		get deadline() {
			return deadline
		},
		clock,
		checkpointCompleted() {
			lastCheckpoint = Date.now()
		},
	}
}
