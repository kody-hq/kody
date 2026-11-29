// effect-edge: ExecutionContext waitUntil accepts a Promise
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Clock from 'effect/Clock'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Cause from 'effect/Cause'
import * as Result from 'effect/Result'
/**
 * Best-effort coalesced fleet last-success heartbeat for MCP execute.
 *
 * Writes a timestamp only — no user identities, code, results, or credentials.
 * Isolate memory plus a short KV compare keep this off the hot D1 writer.
 * Failures are swallowed so customer execute never depends on the heartbeat.
 */

export const fleetExecuteLastSuccessKvKey = 'fleet-execute-last-success:v1'
export const fleetExecuteHeartbeatCoalesceMs = 45_000

export type FleetExecuteLastSuccess = {
	at: number
}

export type FleetExecuteHeartbeatMemory = {
	lastWriteAt: number
}

const isolateMemory: FleetExecuteHeartbeatMemory = { lastWriteAt: 0 }

export type FleetExecuteHeartbeatKv = Pick<KVNamespace, 'get' | 'put'>

export const recordFleetExecuteLastSuccess = Effect.fn(
	'executeHealth.recordLastSuccess',
)(
	function* (input: {
		kv?: FleetExecuteHeartbeatKv | null
		now?: number
		coalesceMs?: number
		memory?: FleetExecuteHeartbeatMemory
	}) {
		const kv = input.kv
		if (!kv) return
		const now = input.now ?? (yield* Clock.currentTimeMillis)
		const coalesceMs = input.coalesceMs ?? fleetExecuteHeartbeatCoalesceMs
		const memory = input.memory ?? isolateMemory
		if (now - memory.lastWriteAt < coalesceMs) return
		const reservedAt = memory.lastWriteAt
		// Reserve before I/O so isolate calls cannot each write KV.
		memory.lastWriteAt = now
		const existing = yield* readFleetExecuteLastSuccess({ kv })
		if (existing && now - existing.at < coalesceMs) {
			memory.lastWriteAt = existing.at
			return
		}
		yield* outbound(
			'executeHealth.putLastSuccess',
			() =>
				kv.put(
					fleetExecuteLastSuccessKvKey,
					JSON.stringify({ at: now } satisfies FleetExecuteLastSuccess),
				),
			{ timeout: Duration.infinity },
		).pipe(
			Effect.mapError(outboundCause),
			Effect.tapError(() =>
				Effect.sync(() => {
					memory.lastWriteAt = reservedAt
				}),
			),
		)
	},
	Effect.catchCause((cause) =>
		Effect.sync(() =>
			warnHeartbeat('fleet-execute-heartbeat-failed', Cause.squash(cause)),
		),
	),
)

export const readFleetExecuteLastSuccess = Effect.fn(
	'executeHealth.readLastSuccess',
)(function* (input: { kv?: FleetExecuteHeartbeatKv | null }) {
	const kv = input.kv
	if (!kv) return null
	const raw = yield* outbound(
		'executeHealth.getLastSuccess',
		() => kv.get(fleetExecuteLastSuccessKvKey),
		{ timeout: Duration.infinity },
	).pipe(Effect.orElseSucceed(() => null))
	if (!raw) return null
	const parsed = Result.getOrElse(
		Result.try({
			try: () => JSON.parse(raw) as Partial<FleetExecuteLastSuccess> | null,
			catch: () => null,
		}),
		() => null,
	)
	if (
		typeof parsed?.at !== 'number' ||
		!Number.isFinite(parsed.at) ||
		Number.isNaN(new Date(parsed.at).getTime())
	)
		return null
	return { at: parsed.at }
})

export const scheduleFleetExecuteLastSuccess = Effect.fn(
	'executeHealth.scheduleLastSuccess',
)(function* (input: {
	waitUntil?: ((promise: Promise<unknown>) => void) | undefined
	kv?: FleetExecuteHeartbeatKv | null
	now?: number
	memory?: FleetExecuteHeartbeatMemory
}) {
	const work = recordFleetExecuteLastSuccess({
		kv: input.kv,
		now: input.now,
		memory: input.memory,
	})
	if (!input.waitUntil) return yield* work
	const result = Result.try({
		try: () => input.waitUntil!(runEdge(work)),
		catch: (error) => error,
	})
	if (Result.isFailure(result))
		warnHeartbeat('fleet-execute-heartbeat-schedule-failed', result.failure)
})

function warnHeartbeat(event: string, error: unknown) {
	console.warn(event, error instanceof Error ? error.message : String(error))
}
