import { AsyncLocalStorage } from 'node:async_hooks'
import { runWithHostedAccountTiming } from '#worker/account/deletion-state.ts'
import {
	pushServerTiming,
	type ServerTimingEntry,
} from '#worker/server-timing.ts'

const activeCall = new AsyncLocalStorage<Array<ServerTimingEntry>>()

export function timeCloudDispatch<T>(run: () => Promise<T>): Promise<T> {
	const timing = activeCall.getStore()
	return timing ? pushServerTiming(timing, 'dispatch', run) : run()
}

type Call = {
	accountState: number
	writeLease: number
	operation: number
	dispatch: number
}

export function createCloudCallTiming() {
	const samples: Array<Call> = []
	const totals: Call = {
		accountState: 0,
		writeLease: 0,
		operation: 0,
		dispatch: 0,
	}
	const fields = [
		'accountState',
		'writeLease',
		'operation',
		'dispatch',
	] as const
	let count = 0
	let failed = 0
	let pending = 0
	return {
		async measure<T>(run: () => Promise<T>): Promise<T> {
			const timing: Array<ServerTimingEntry> = []
			const start = Date.now()
			let succeeded = false
			pending++
			try {
				const result = await activeCall.run(timing, () =>
					runWithHostedAccountTiming(timing, run),
				)
				succeeded = true
				return result
			} catch (error) {
				failed++
				throw error
			} finally {
				pending--
				count++
				const sum = (name: string) =>
					timing.reduce(
						(total, phase) =>
							total + (phase.name === name ? phase.durationMs : 0),
						0,
					)
				const operation = Date.now() - start
				const sample: Call = {
					operation,
					dispatch: timing.some(({ name }) => name === 'dispatch')
						? sum('dispatch')
						: succeeded
							? operation
							: 0,
					accountState: sum('accountState'),
					writeLease: sum('write_lease'),
				}
				for (const field of fields) totals[field] += sample[field]
				if (samples.length < 2000) samples.push(sample)
			}
		},
		summary(executeMs?: number) {
			const p50 = (field: keyof Call) => {
				const values = samples
					.map((sample) => sample[field])
					.sort((a, b) => a - b)
				return values[Math.ceil(values.length / 2) - 1]
			}
			return {
				executeMs,
				callCount: count,
				pendingCallCount: pending,
				hopFailedCount: failed,
				hopSamplesDropped: count - samples.length,
				hopAccountStateMs: totals.accountState,
				hopWriteLeaseMs: totals.writeLease,
				hopOperationMs: totals.operation,
				hopDispatchMs: totals.dispatch,
				hopAccountStateP50Ms: p50('accountState'),
				hopWriteLeaseP50Ms: p50('writeLease'),
				hopOperationP50Ms: p50('operation'),
				hopDispatchP50Ms: p50('dispatch'),
			}
		},
	}
}
