import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { classifyExecuteFailure } from '#mcp/execute-failure.ts'
import { fleetExecuteHeartbeatCoalesceMs } from '@kody-internal/shared/execute-evidence.ts'
/**
 * Best-effort coalesced fleet evidence for live execute.
 *
 * Writes timestamps and platform failure kinds only.
 * Isolate memory plus a short KV compare keep this off the hot D1 writer.
 * Failures are swallowed so customer execute never depends on the heartbeat.
 */

export const fleetExecuteLastSuccessKvKey = 'fleet-execute-last-success:v1'
export const fleetExecuteLastPlatformFailureKvKey =
	'fleet-execute-last-platform-failure:v1'
export const syntheticMcpExecuteHealthCode =
	'/* Kody MCP execute health probe */ export default async () => 1'

export type FleetExecuteLastSuccess = {
	at: number
	live?: true
}

export type FleetExecuteHeartbeatMemory = {
	lastWriteAt: number
}

const isolateMemory: FleetExecuteHeartbeatMemory = { lastWriteAt: 0 }
const failureIsolateMemory: FleetExecuteHeartbeatMemory = { lastWriteAt: 0 }
const syntheticFailureIsolateMemory: FleetExecuteHeartbeatMemory = {
	lastWriteAt: 0,
}

type PlatformFailureKind = NonNullable<
	NonNullable<ReturnType<typeof classifyExecuteFailure>>['kind']
>

type FleetExecutePlatformFailure = FleetExecuteLastSuccess & {
	kind: PlatformFailureKind
}

export type FleetExecuteHeartbeatKv = Pick<KVNamespace, 'get' | 'put'>

type HeartbeatInput = {
	kv?: FleetExecuteHeartbeatKv | null
	now?: number
	coalesceMs?: number
	memory?: FleetExecuteHeartbeatMemory
}

export function recordFleetExecuteLastSuccess(input: HeartbeatInput) {
	return recordHeartbeat(input, fleetExecuteLastSuccessKvKey, isolateMemory)
}

async function recordHeartbeat(
	input: HeartbeatInput,
	key: string,
	defaultMemory: FleetExecuteHeartbeatMemory,
	kind?: PlatformFailureKind,
): Promise<void> {
	try {
		const kv = input.kv
		if (!kv) return
		const now = input.now ?? Date.now()
		const coalesceMs = input.coalesceMs ?? fleetExecuteHeartbeatCoalesceMs
		const memory = input.memory ?? defaultMemory
		if (now - memory.lastWriteAt < coalesceMs) return
		const reservedAt = memory.lastWriteAt
		// Reserve before the first await so concurrent isolate calls cannot
		// all pass the coalesce check and each write KV.
		memory.lastWriteAt = now
		try {
			const existing = parseHeartbeat(await kv.get(key))
			if (
				existing &&
				(kind || existing.live) &&
				now - existing.at < coalesceMs
			) {
				memory.lastWriteAt = existing.at
				return
			}
			await kv.put(
				key,
				JSON.stringify(kind ? { at: now, kind } : { at: now, live: true }),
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
		const parsed = parseHeartbeat(
			await input.kv?.get(fleetExecuteLastSuccessKvKey),
		)
		return parsed
			? { at: parsed.at, ...(parsed.live === true && { live: true }) }
			: null
	} catch (error) {
		reportHandledError('read-fleet-execute-last-success', error)
		return null
	}
}

function parseHeartbeat(raw: string | null | undefined) {
	if (!raw) return null
	let parsed: { at?: unknown; kind?: unknown; live?: unknown } | null
	try {
		parsed = JSON.parse(raw) as typeof parsed
	} catch {
		return null
	}
	if (
		typeof parsed?.at !== 'number' ||
		!Number.isFinite(new Date(parsed.at).getTime())
	) {
		return null
	}
	return { at: parsed.at, kind: parsed.kind, live: parsed.live }
}

export async function readFleetExecuteLastPlatformFailure(input: {
	kv?: FleetExecuteHeartbeatKv | null
}): Promise<FleetExecutePlatformFailure | null> {
	const raw = await input.kv?.get(fleetExecuteLastPlatformFailureKvKey)
	if (!raw) return null
	const parsed = parseHeartbeat(raw)
	if (
		parsed?.kind === 'd1_transient' ||
		parsed?.kind === 'durable_object_transient' ||
		parsed?.kind === 'artifact_preparation_failed'
	) {
		return { at: parsed.at, kind: parsed.kind }
	}
	throw new Error('Invalid fleet execute platform failure heartbeat.')
}

type ScheduleInput = HeartbeatInput & {
	waitUntil?: ((promise: Promise<unknown>) => void) | undefined
}

export function scheduleFleetExecuteLastSuccess(input: ScheduleInput) {
	return scheduleHeartbeat(
		input.waitUntil,
		recordFleetExecuteLastSuccess(input),
	)
}

export function scheduleFleetExecuteLastPlatformFailure(
	input: ScheduleInput & { kind: PlatformFailureKind; synthetic?: boolean },
) {
	return scheduleHeartbeat(
		input.waitUntil,
		recordHeartbeat(
			input,
			input.synthetic
				? 'fleet-execute-last-synthetic-platform-failure:v1'
				: fleetExecuteLastPlatformFailureKvKey,
			input.synthetic ? syntheticFailureIsolateMemory : failureIsolateMemory,
			input.kind,
		),
	)
}

async function scheduleHeartbeat(
	waitUntil: ScheduleInput['waitUntil'],
	work: Promise<void>,
) {
	try {
		if (waitUntil) {
			waitUntil(work)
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
