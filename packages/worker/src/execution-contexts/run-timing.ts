import {
	boundHopAttribution,
	ecpHopOperationLimit,
	ecpHopOpMaxLength,
	ecpSlowHopLimit,
	packageGraphCacheMissReasons,
	type EcpHopOperation,
	type EcpRunTiming,
	type EcpSlowHop,
} from '@kody-internal/shared/execution-context-protocol/index.ts'

/** Daemon-reported phases (daemon clock) plus what Kody measured around them. */
export type ExecutionContextRunTiming = EcpRunTiming & {
	/** run.commit sent until the result arrived, on Kody's clock. */
	serverMs: number
	/** serverMs minus daemonMs: dispatch and return on the wire. */
	transitMs: number
}

const timingFields = [
	'queueMs',
	'setupMs',
	'packageGraphMs',
	'executeMs',
	'hopCount',
	'hopMs',
	'hopP50Ms',
	'hopP95Ms',
	'hopMaxMs',
	'hopNewConnections',
	'hopConnectMs',
	'hopServerP50Ms',
	'hopWireP50Ms',
	'hopLeaseP50Ms',
	'hopLeaseSessionP50Ms',
	'hopAccessP50Ms',
	'hopAccountP50Ms',
	'hopAccountStateP50Ms',
	'hopWriteLeaseP50Ms',
	'hopOperationP50Ms',
	'hopDispatchP50Ms',
	'hopServerMs',
	'hopWireMs',
	'hopAccountStateMs',
	'hopWriteLeaseMs',
	'hopOperationMs',
	'hopDispatchMs',
	'hopLeaseMs',
	'hopReadCount',
	'hopWriteCount',
	'hopFailedCount',
	'hopSamplesDropped',
	'daemonMs',
] as const

const ms = (value: unknown) =>
	typeof value === 'number' && Number.isFinite(value) && value >= 0
		? Math.round(value)
		: undefined

function hopRows<T>(
	value: unknown,
	limit: number,
	read: (row: Record<string, unknown>, op: string) => T,
): Array<T> {
	if (!Array.isArray(value)) return []
	return value.slice(0, limit).flatMap((row: unknown) => {
		if (
			!row ||
			typeof row !== 'object' ||
			!('op' in row) ||
			typeof row.op !== 'string'
		)
			return []
		const op = row.op.slice(0, ecpHopOpMaxLength)
		if (!op || !/^[\w%./:@\x2D]+$/.test(op)) return []
		return [read(row as Record<string, unknown>, op)]
	})
}

export function runTiming(
	reported: unknown,
	committedAt: number | null,
	now: number,
): ExecutionContextRunTiming | undefined {
	if (!reported || typeof reported !== 'object' || committedAt === null) {
		return undefined
	}
	const body = reported as Record<string, unknown>
	const daemonMs = ms(body.daemonMs)
	if (daemonMs === undefined) return undefined
	const timing: Record<string, unknown> = {}
	for (const field of timingFields) {
		const value = ms(body[field])
		if (value !== undefined) timing[field] = value
	}
	if (typeof body.packageGraphCached === 'boolean') {
		timing.packageGraphCached = body.packageGraphCached
	}
	const miss = packageGraphCacheMissReasons.find(
		(reason) => reason === body.packageGraphCacheMiss,
	)
	if (miss) timing.packageGraphCacheMiss = miss
	if (Array.isArray(body.hopOps) || Array.isArray(body.hopSlowest)) {
		const hopOps = hopRows(
			body.hopOps,
			ecpHopOperationLimit + 1,
			(row, op): EcpHopOperation => ({
				op,
				count: ms(row.count) ?? 0,
				totalMs: ms(row.totalMs) ?? 0,
				p50Ms: ms(row.p50Ms) ?? 0,
				p95Ms: ms(row.p95Ms) ?? 0,
				maxMs: ms(row.maxMs) ?? 0,
				serverMs: ms(row.serverMs) ?? 0,
				accountStateMs: ms(row.accountStateMs) ?? 0,
				writeLeaseMs: ms(row.writeLeaseMs) ?? 0,
				dispatchMs: ms(row.dispatchMs) ?? 0,
				failed: ms(row.failed) ?? 0,
			}),
		)
		const hopSlowest = hopRows(
			body.hopSlowest,
			ecpSlowHopLimit,
			(row, op): EcpSlowHop => ({
				op,
				ms: ms(row.ms) ?? 0,
				atMs: ms(row.atMs) ?? 0,
				serverMs: ms(row.serverMs),
				accountStateMs: ms(row.accountStateMs),
				writeLeaseMs: ms(row.writeLeaseMs),
				dispatchMs: ms(row.dispatchMs),
				leaseMs: ms(row.leaseMs),
				newConnection:
					typeof row.newConnection === 'boolean'
						? row.newConnection
						: undefined,
				failed: row.failed === true,
			}),
		)
		Object.assign(timing, boundHopAttribution(hopOps, hopSlowest))
	}
	const serverMs = Math.max(0, now - committedAt)
	return {
		queueMs: 0,
		setupMs: 0,
		executeMs: 0,
		...timing,
		daemonMs,
		serverMs,
		transitMs: Math.max(0, serverMs - daemonMs),
	} as ExecutionContextRunTiming
}
