import { isolateCollection } from '@kody-internal/shared/isolate-state.ts'
import type { RunPersistence } from '#worker/run-records/types.ts'
import type { ExecuteProgress } from './workload-tail.ts'
import { startExecuteWorkload } from './workload-trace.ts'

// Only timestamps live across requests. Bound the estimate even when a
// canceled invocation never runs its finally block.
const active = isolateCollection(new Set<{ started: number }>())
const maxActive = 256
const maxAgeMs = 180_000

function bounded(value: unknown) {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
		? Math.min(value, 2_147_483_647)
		: undefined
}

export type ExecuteRequestTrace = NonNullable<
	ReturnType<typeof startExecuteRequest>
>

/** Passed explicitly to the top-level HTTP run only, never to nested calls. */
export function startExecuteRequest(request: Request) {
	const send = startExecuteWorkload(request)
	if (!send) return
	const slot = { started: Date.now() }
	for (const oldest of active) {
		if (active.size < maxActive && slot.started - oldest.started < maxAgeMs)
			break
		active.delete(oldest)
	}
	active.add(slot)
	const progress: ExecuteProgress = {
		executePhase: 'access',
		executePhaseMs: 0,
		executeActiveStart: active.size,
		executeActiveMax: active.size,
	}
	let remaining = 24
	let finished = false
	const elapsed = () => bounded(Date.now() - slot.started) ?? 0
	const publish = (final = false) => {
		if (finished || (!final && remaining <= 0)) return
		remaining--
		progress.executeActiveMax = Math.max(progress.executeActiveMax, active.size)
		send({ ...progress })
	}
	function phase(value: ExecuteProgress['executePhase']) {
		if (finished || progress.executeReply) return
		progress.executePhase = value
		progress.executePhaseMs = elapsed()
		publish()
	}
	publish()
	return {
		phase,
		parse(bytes: number) {
			progress.requestBytes = bounded(bytes)
			phase('parse')
		},
		preflight(chars: number) {
			progress.sourceChars = bounded(chars)
			phase('preflight')
		},
		run(kind: NonNullable<ExecuteProgress['executeRun']>) {
			if (finished || progress.executeReply) return
			progress.executeRun = kind
			progress.executeRunMs = elapsed()
			publish()
		},
		recorded(
			status: NonNullable<ExecuteProgress['executeRecorded']>,
			wrote: boolean,
			persistence: RunPersistence | undefined,
		) {
			// An on-failure run can return true without writing on success.
			if (
				!wrote ||
				persistence !== 'eager' ||
				finished ||
				progress.executeReply
			)
				return
			progress.executeRecorded = status
			progress.executeRecordedMs = elapsed()
			// Errors can exit before formatting. Success uses the next checkpoint
			// to leave room for both output limits and serialization.
			if (status === 'error') publish()
		},
		dispatch(moduleChars: number, paramsChars: number) {
			// Retries share the first dispatch checkpoint and leave room for the reply.
			if (
				finished ||
				progress.executeReply ||
				progress.executeDispatchMs !== undefined
			)
				return
			progress.moduleChars = bounded(moduleChars)
			progress.paramsChars = bounded(paramsChars)
			progress.executeDispatchMs = elapsed()
			phase('dispatch')
		},
		limit(bytes: number, stringChars: number | undefined) {
			if (finished || progress.executeReply) return
			progress.executeLimitBytes = bounded(bytes)
			progress.executeStringChars = bounded(stringChars)
			phase('limit')
		},
		limited(bytes: number, truncated: boolean, contentLimitBytes?: number) {
			if (finished || progress.executeReply) return
			progress.executeResultBytes = bounded(bytes)
			progress.executeTruncated = truncated
			if (contentLimitBytes !== undefined)
				progress.executeContentLimitBytes = bounded(contentLimitBytes)
			phase('limited')
		},
		reply(kind: NonNullable<ExecuteProgress['executeReply']>, bytes: unknown) {
			// The handler can return a follow response with work still in flight.
			// Freeze the last work phase independently of response preparation.
			if (finished || progress.executeReply) return
			progress.executeReply = kind
			if (kind === 'result') progress.executeResultBytes ??= bounded(bytes)
			publish()
		},
		serialize() {
			progress.executeSerializeMs = elapsed()
			publish()
		},
		finish(responseReady: boolean) {
			if (finished) return
			if (responseReady) progress.executeResponseMs = elapsed()
			publish(true)
			finished = true
			active.delete(slot)
		},
	}
}
