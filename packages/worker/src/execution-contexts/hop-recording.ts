import {
	ecpHopOpMaxLength,
	ecpHopRecordingChunkSize,
	ecpHopSampleTimingFields,
	ecpStorageInventoryRegionPattern,
	type EcpHopSample,
} from '@kody-internal/shared/execution-context-protocol/index.ts'
import * as Sentry from '@sentry/cloudflare'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

export const hopRecordingWindowMs = 24 * 60 * 60 * 1000
export const hopRecordingRetentionMs = 24 * 60 * 60 * 1000
export const hopRecordingPrefix = 'execution-context-hops/'

export function hopRecordingContextPrefix(contextId: string) {
	return `${hopRecordingPrefix}${encodeURIComponent(contextId)}/`
}

export function hopRecordingKey(
	contextId: string,
	ownerId: string,
	runId: string,
) {
	return `${hopRecordingContextPrefix(contextId)}${encodeURIComponent(ownerId)}/${encodeURIComponent(runId)}.json`
}

export function ownedHopRecordingKey(
	metadata: Record<string, unknown>,
	ownerId: string,
	now = Date.now(),
) {
	const context = metadata.executionContext
	if (
		!context ||
		typeof context !== 'object' ||
		!('id' in context) ||
		typeof context.id !== 'string' ||
		!('hopRecording' in context)
	)
		return null
	const pointer = context.hopRecording
	if (
		!pointer ||
		typeof pointer !== 'object' ||
		!('key' in pointer) ||
		!('expiresAt' in pointer) ||
		typeof pointer.expiresAt !== 'number' ||
		pointer.expiresAt <= now ||
		typeof pointer.key !== 'string' ||
		!pointer.key.startsWith(
			`${hopRecordingContextPrefix(context.id)}${encodeURIComponent(ownerId)}/`,
		)
	)
		return null
	return pointer.key
}

export function isHopRecordingKey(key: unknown): key is string {
	return typeof key === 'string' && key.startsWith(hopRecordingPrefix)
}

export function countHopRecordingFailure(stage: string) {
	Sentry.metrics.count('execution_context.hop_recording.failure', 1, {
		attributes: { stage },
	})
}

export function readHopRecordingChunk(
	value: unknown,
): Array<EcpHopSample> | null {
	if (!Array.isArray(value) || value.length > ecpHopRecordingChunkSize)
		return null
	const samples: Array<EcpHopSample> = []
	for (const item of value) {
		if (!item || typeof item !== 'object') return null
		const {
			op,
			atMs,
			ms,
			storageInventoryRegion,
			storageInventoryPrimary,
			storageWakeSeenBeforeWrite,
		} = item as Record<string, unknown>
		if (
			typeof op !== 'string' ||
			op.length > ecpHopOpMaxLength ||
			!/^[\w%./:@\x2D]+$/.test(op) ||
			!isTiming(atMs) ||
			!isTiming(ms)
		)
			return null
		const sample: EcpHopSample = { op, atMs, ms }
		for (const field of ecpHopSampleTimingFields) {
			const metric = item[field] as unknown
			if (isTiming(metric)) sample[field] = metric
		}
		if (
			typeof storageInventoryRegion === 'string' &&
			ecpStorageInventoryRegionPattern.test(storageInventoryRegion)
		) {
			sample.storageInventoryRegion = storageInventoryRegion
		}
		if (typeof storageInventoryPrimary === 'boolean') {
			sample.storageInventoryPrimary = storageInventoryPrimary
		}
		if (typeof storageWakeSeenBeforeWrite === 'boolean') {
			sample.storageWakeSeenBeforeWrite = storageWakeSeenBeforeWrite
		}
		samples.push(sample)
	}
	return samples
}

function isTiming(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

export async function deleteHopRecordingArtifacts(
	bucket: R2Bucket | undefined,
	keys: Array<string>,
) {
	if (!bucket) return
	const distinct = [...new Set(keys.filter(isHopRecordingKey))]
	for (let i = 0; i < distinct.length; i += 1000)
		await withDeadline(
			{ label: 'hop_recording.delete', timeoutMs: outboundTimeoutMs.r2 },
			() => bucket.delete(distinct.slice(i, i + 1000)),
		)
}

export async function deleteContextHopRecordings(
	bucket: R2Bucket | undefined,
	contextId: string,
) {
	if (!bucket) return
	const prefix = hopRecordingContextPrefix(contextId)
	let cursor: string | undefined
	do {
		const page = await withDeadline(
			{ label: 'hop_recording.list', timeoutMs: outboundTimeoutMs.r2 },
			() => bucket.list({ prefix, cursor }),
		)
		await deleteHopRecordingArtifacts(
			bucket,
			page.objects.map((object) => object.key),
		)
		cursor = page.truncated ? page.cursor : undefined
	} while (cursor)
}
