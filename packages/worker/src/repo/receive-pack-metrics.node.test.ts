import {
	repoPushQueueOutcomeHeader,
	repoPushQueuePositionHeader,
} from '@kody-internal/shared/repo-push-queue-protocol.ts'
import { expect, test } from 'vitest'
import {
	classifyReceivePackResponse,
	measureReceivePack,
} from './receive-pack-metrics.ts'

function response(status: number, headers: Record<string, string> = {}) {
	return new Response(null, { status, headers })
}

test('classifies receive-pack responses into ok, busy, timeout, and error', () => {
	expect(classifyReceivePackResponse(response(200))).toEqual({
		kind: 'ok',
		errorName: null,
	})
	expect(
		classifyReceivePackResponse(
			response(503, { [repoPushQueueOutcomeHeader]: 'timeout' }),
		),
	).toEqual({ kind: 'timeout', errorName: 'timeout' })
	expect(
		classifyReceivePackResponse(
			response(503, { [repoPushQueueOutcomeHeader]: 'full' }),
		),
	).toEqual({ kind: 'busy', errorName: 'busy' })
	expect(
		classifyReceivePackResponse(
			response(503, { [repoPushQueueOutcomeHeader]: 'unavailable' }),
		),
	).toEqual({ kind: 'error', errorName: 'queue_unavailable' })
	expect(classifyReceivePackResponse(response(503))).toEqual({
		kind: 'error',
		errorName: 'upstream_5xx',
	})
	expect(classifyReceivePackResponse(response(413))).toEqual({
		kind: 'error',
		errorName: 'too_large',
	})
	expect(classifyReceivePackResponse(response(408))).toEqual({
		kind: 'error',
		errorName: 'body_timeout',
	})
	expect(classifyReceivePackResponse(response(401))).toEqual({
		kind: 'error',
		errorName: 'upstream_4xx',
	})
	expect(classifyReceivePackResponse(null)).toEqual({
		kind: 'error',
		errorName: 'proxy_error',
	})
})

test('queued metrics fall back to origin wall time and position for older queue workers', () => {
	const metrics = measureReceivePack({
		response: response(200, { [repoPushQueuePositionHeader]: '2' }),
		startedAt: 1_000,
		endedAt: 1_750,
	})
	expect(metrics).toMatchObject({
		durationMs: 750,
		waitMs: 0,
		queueDepth: 2,
		attempts: 0,
	})
})
