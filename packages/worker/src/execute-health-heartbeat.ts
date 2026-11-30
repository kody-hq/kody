import { reportHandledError } from '#worker/outbound/typed-failure.ts'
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

export async function recordFleetExecuteLastSuccess(input: {
	kv?: FleetExecuteHeartbeatKv | null
	now?: number
	coalesceMs?: number
	memory?: FleetExecuteHeartbeatMemory
}): Promise<void> {
	try {
		const kv = input.kv
		if (!kv) return
		const now = input.now ?? Date.now()
		const coalesceMs = input.coalesceMs ?? fleetExecuteHeartbeatCoalesceMs
		const memory = input.memory ?? isolateMemory
		if (now - memory.lastWriteAt < coalesceMs) return
		const reservedAt = memory.lastWriteAt
		// Reserve before the first await so concurrent isolate calls cannot
		// all pass the coalesce check and each write KV.
		memory.lastWriteAt = now
		try {
			const existing = await readFleetExecuteLastSuccess({ kv })
			if (existing && now - existing.at < coalesceMs) {
				memory.lastWriteAt = existing.at
				return
			}
			await kv.put(
				fleetExecuteLastSuccessKvKey,
				JSON.stringify({ at: now } satisfies FleetExecuteLastSuccess),
			)
		} catch (error) {
			memory.lastWriteAt = reservedAt
			throw error
		}
	} catch (error) {
		console.warn(
			'fleet-execute-heartbeat-failed',
			error instanceof Error ? error.message : String(error),
		)
	}
}

export async function readFleetExecuteLastSuccess(input: {
	kv?: FleetExecuteHeartbeatKv | null
}): Promise<FleetExecuteLastSuccess | null> {
	try {
		const raw = await input.kv?.get(fleetExecuteLastSuccessKvKey)
		if (!raw) return null
		const parsed = JSON.parse(raw) as Partial<FleetExecuteLastSuccess>
		if (
			typeof parsed.at !== 'number' ||
			!Number.isFinite(parsed.at) ||
			Number.isNaN(new Date(parsed.at).getTime())
		) {
			return null
		}
		return { at: parsed.at }
	} catch (error) {
		reportHandledError('read-fleet-execute-last-success', error)
		return null
	}
}

export async function scheduleFleetExecuteLastSuccess(input: {
	waitUntil?: ((promise: Promise<unknown>) => void) | undefined
	kv?: FleetExecuteHeartbeatKv | null
	now?: number
	memory?: FleetExecuteHeartbeatMemory
}): Promise<void> {
	const work = recordFleetExecuteLastSuccess({
		kv: input.kv,
		now: input.now,
		memory: input.memory,
	})
	try {
		if (input.waitUntil) {
			input.waitUntil(work)
			return
		}
		// No Durable Object waitUntil: finish the fail-open write before the
		// execute handler returns so the isolate cannot drop it.
		await work
	} catch (error) {
		console.warn(
			'fleet-execute-heartbeat-schedule-failed',
			error instanceof Error ? error.message : String(error),
		)
	}
}
