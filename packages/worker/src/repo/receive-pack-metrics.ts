/**
 * Per-push cost and outcome signals for plain-repo `git-receive-pack`.
 *
 * Every push through the smart-HTTP proxy goes through the per-repo push queue
 * and records one observe-only `git_push` usage event for the repo owner
 * (Analytics Engine in production/preview, the D1 rollup in local dev) with the
 * Durable Object's own numbers (wall time, wait, depth on arrival, attempts)
 * from response headers. Older events may carry the retired `direct` path.
 * Nothing here touches D1 in production and nothing here throws.
 */

import {
	repoPushQueueAttemptsHeader,
	repoPushQueueDepthHeader,
	repoPushQueueOutcomeHeader,
	repoPushQueuePositionHeader,
	repoPushQueueWaitMsHeader,
	repoPushQueueWallMsHeader,
} from '@kody-internal/shared/repo-push-queue-protocol.ts'
import { recordUsage, type UsageEnv } from '#worker/usage/record-usage.ts'

/**
 * `git_push` entity id. Every push is `queued`; `direct` only appears on
 * events recorded before the isolate-local proxy was removed.
 */
export type ReceivePackPath = 'queued' | 'direct'

const receivePackPath: ReceivePackPath = 'queued'

/**
 * `ok`: 2xx (git's own ref rejections included). `busy`: 503 + Retry-After
 * because the queue was full.
 * `timeout`: the queue's 90s budget expired. `error`: anything else.
 */
export type ReceivePackOutcomeKind = 'ok' | 'busy' | 'timeout' | 'error'

export type ReceivePackOutcome = {
	kind: ReceivePackOutcomeKind
	/** Closed `git_push` error name (AE blob13); null on ok. */
	errorName: string | null
}

export function classifyReceivePackResponse(
	response: Response | null,
): ReceivePackOutcome {
	if (!response) return { kind: 'error', errorName: 'proxy_error' }
	const { status } = response
	if (status >= 200 && status < 300) return { kind: 'ok', errorName: null }
	if (status === 503) {
		const outcome = response.headers.get(repoPushQueueOutcomeHeader)
		if (outcome === 'timeout') return { kind: 'timeout', errorName: 'timeout' }
		if (outcome === 'full') return { kind: 'busy', errorName: 'busy' }
		if (outcome === 'unavailable') {
			return { kind: 'error', errorName: 'queue_unavailable' }
		}
	}
	if (status === 413) return { kind: 'error', errorName: 'too_large' }
	if (status === 408) return { kind: 'error', errorName: 'body_timeout' }
	return {
		kind: 'error',
		errorName: `upstream_${Math.floor(status / 100)}xx`,
	}
}

function headerNumber(headers: Headers | undefined, name: string) {
	const raw = headers?.get(name)
	if (raw === null || raw === undefined || raw.trim() === '') return null
	const value = Number(raw)
	return Number.isFinite(value) && value >= 0 ? value : null
}

export type ReceivePackMetrics = {
	outcome: ReceivePackOutcome
	/** Durable Object wall time (proxy wall time when the queue sent none). */
	durationMs: number
	waitMs: number
	queueDepth: number
	attempts: number
}

export function measureReceivePack(input: {
	response: Response | null
	startedAt: number
	endedAt: number
}): ReceivePackMetrics {
	const elapsedMs = Math.max(0, input.endedAt - input.startedAt)
	const headers = input.response?.headers
	return {
		outcome: classifyReceivePackResponse(input.response),
		durationMs: headerNumber(headers, repoPushQueueWallMsHeader) ?? elapsedMs,
		waitMs: headerNumber(headers, repoPushQueueWaitMsHeader) ?? 0,
		queueDepth:
			headerNumber(headers, repoPushQueueDepthHeader) ??
			headerNumber(headers, repoPushQueuePositionHeader) ??
			0,
		attempts: headerNumber(headers, repoPushQueueAttemptsHeader) ?? 0,
	}
}

export async function recordReceivePackMetrics(input: {
	env: UsageEnv
	ownerId: string
	metrics: ReceivePackMetrics
}): Promise<void> {
	const { metrics } = input
	await recordUsage(input.env, {
		userId: input.ownerId,
		eventType: 'git_push',
		entityId: receivePackPath,
		durationMs: metrics.durationMs,
		outcome: metrics.outcome.kind === 'ok' ? 'success' : 'error',
		errorName: metrics.outcome.errorName,
		waitMs: metrics.waitMs,
		queueDepth: metrics.queueDepth,
		attempts: metrics.attempts,
	})
}
