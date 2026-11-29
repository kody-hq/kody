import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'

export function readMonotonicTimeMs(): number {
	return (
		Number(
			Context.get(Context.empty(), Clock.Clock).monotonicTimeNanosUnsafe(),
		) / 1_000_000
	)
}

export type ToolTiming = {
	startedAt: string
	endedAt: string
	durationMs: number
}

type ToolTimingStart = {
	startedAt: string
	startedAtMs: number
}

export function startToolTiming(): ToolTimingStart {
	return {
		startedAt: new Date(
			Context.get(Context.empty(), Clock.Clock).currentTimeMillisUnsafe(),
		).toISOString(),
		startedAtMs: readMonotonicTimeMs(),
	}
}

export function finishToolTiming(start: ToolTimingStart): ToolTiming {
	const durationMs = Math.max(
		0,
		Math.round(readMonotonicTimeMs() - start.startedAtMs),
	)
	return {
		startedAt: start.startedAt,
		endedAt: new Date(Date.parse(start.startedAt) + durationMs).toISOString(),
		durationMs,
	}
}
