import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { describeDeadLetterBody } from '#worker/dead-letter/metadata.ts'
import { parkDeadLetterMessage } from '#worker/dead-letter/store.ts'
import { reportConsumerError } from '#worker/outbound/consumer-errors.ts'
import {
	clampQueueRetryDelaySeconds,
	type SettleableQueueMessage,
} from '#worker/outbound/queue-settlement.ts'
import { readPreExecutionPackageInvocationInfrastructureCode } from './infrastructure-codes.ts'

const continuationKind = 'package-invocation-continuation'
const continuationMaxHops = 3

export type PackageInvocationContinuation = {
	kind: typeof continuationKind
	hops: number
	body: unknown
}

export function readPackageInvocationContinuation(
	body: unknown,
): PackageInvocationContinuation | null {
	if (
		!body ||
		typeof body !== 'object' ||
		!('kind' in body) ||
		body.kind !== continuationKind
	)
		return null
	if (
		!('hops' in body) ||
		typeof body.hops !== 'number' ||
		!Number.isSafeInteger(body.hops) ||
		body.hops < 1 ||
		body.hops > continuationMaxHops ||
		!('body' in body)
	)
		return null
	return { kind: continuationKind, hops: body.hops, body: body.body }
}

export async function continueDeferredPackageInvocation(input: {
	error: unknown
	message: Message<unknown>
	continuation: PackageInvocationContinuation | null
	queue: Queue
	sourceQueue: string
	deadLetterQueue: string
	db: D1Database
	body?: unknown
}) {
	const { continuation, message, error: deferral } = input
	if (!(deferral instanceof InvocationReclaimDeferred)) return false
	if (continuation && continuation.hops >= continuationMaxHops) {
		const error = new Error(
			'Package invocation still in progress after the maximum number of reclaim deferrals.',
		)
		const { bodyJson, metadata } = describeDeadLetterBody({
			...continuation,
			cause: error.message,
		})
		await withDeadline(
			{
				label: 'park package invocation continuation',
				timeoutMs: outboundTimeoutMs.d1,
			},
			() =>
				parkDeadLetterMessage(input.db, {
					deadLetterQueue: input.deadLetterQueue,
					sourceQueue: input.sourceQueue,
					messageId: message.id,
					bodyJson,
					metadata,
					attempts: message.attempts,
					enqueuedAtMs: message.timestamp.getTime(),
					parkedAtMs: Date.now(),
				}),
		)
		message.ack()
		reportConsumerError('package-invocation-deferrals-exhausted', {
			queue: input.sourceQueue,
			queueMessageId: message.id,
			error,
		})
		return true
	}
	const next: PackageInvocationContinuation = {
		kind: continuationKind,
		hops: (continuation?.hops ?? 0) + 1,
		body: input.body ?? (continuation ? continuation.body : message.body),
	}
	await withDeadline(
		{
			label: 'send package invocation continuation',
			timeoutMs: outboundTimeoutMs.queue,
		},
		() => input.queue.send(next, { delaySeconds: deferral.delaySeconds }),
	)
	message.ack()
	return true
}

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
