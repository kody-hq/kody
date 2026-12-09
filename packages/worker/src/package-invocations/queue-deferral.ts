import {
	clampQueueRetryDelaySeconds,
	type SettleableQueueMessage,
} from '#worker/outbound/queue-settlement.ts'
import { readPreExecutionPackageInvocationInfrastructureCode } from './infrastructure-codes.ts'

export class InvocationReclaimDeferred extends Error {
	readonly reclaimAtMs: number

	constructor(reclaimAtMs: number) {
		super('Package invocation is still in progress.')
		this.reclaimAtMs = reclaimAtMs
	}

	get delaySeconds() {
		return clampQueueRetryDelaySeconds(
			Math.max(1, Math.floor((this.reclaimAtMs - Date.now()) / 1000) + 1),
		)
	}
}

export function readInvocationReclaimDeferral(response: {
	status: number
	body: Record<string, unknown>
}) {
	if (
		readPreExecutionPackageInvocationInfrastructureCode(response) !==
		'invocation_in_progress'
	)
		return null
	const error = response.body['error'] as Record<string, unknown>
	const details = error['details']
	if (!details || typeof details !== 'object') return null
	const reclaimAtMs = (details as Record<string, unknown>)['reclaimAtMs']
	return typeof reclaimAtMs === 'number' && Number.isFinite(reclaimAtMs)
		? new InvocationReclaimDeferred(reclaimAtMs)
		: null
}

export function latestInvocationReclaimDeferral(
	deferrals: ReadonlyArray<InvocationReclaimDeferred>,
) {
	return deferrals.reduce<InvocationReclaimDeferred | null>(
		(latest, next) =>
			!latest || next.reclaimAtMs > latest.reclaimAtMs ? next : latest,
		null,
	)
}

export function deferPackageInvocationQueueMessage(
	message: SettleableQueueMessage,
	error: unknown,
) {
	if (!(error instanceof InvocationReclaimDeferred)) return false
	message.retry({ delaySeconds: error.delaySeconds })
	return true
}
