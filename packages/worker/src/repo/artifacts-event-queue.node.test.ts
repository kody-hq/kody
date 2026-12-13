import { expect, test, vi } from 'vitest'
import { InvocationReclaimDeferred } from '#worker/package-invocations/queue-deferral.ts'
import {
	consoleError,
	consoleWarn,
} from '#worker/test-support/console-spies.ts'

const mocks = vi.hoisted(() => ({
	processCloudflareArtifactsRepoEvent: vi.fn(),
	parkDeadLetterMessage: vi.fn(),
}))

vi.mock('#worker/dead-letter/store.ts', () => ({
	parkDeadLetterMessage: mocks.parkDeadLetterMessage,
}))

vi.mock('./package-subscriptions.ts', () => ({
	processCloudflareArtifactsRepoEvent:
		mocks.processCloudflareArtifactsRepoEvent,
}))

const { handleArtifactsRepoEventsQueue } =
	await import('./artifacts-event-queue.ts')

function createQueueMessage(id: string, body: unknown) {
	return {
		id,
		timestamp: new Date('2026-05-18T20:00:00.000Z'),
		body,
		attempts: 1,
		ack: vi.fn(),
		retry: vi.fn(),
	}
}

test('artifacts repo events queue acks terminal outcomes and retries unmatched creates', async () => {
	consoleWarn.mockImplementation(() => {})
	consoleError.mockImplementation(() => {})
	const dispatched = createQueueMessage('q-dispatched', { kind: 'dispatched' })
	const ignored = createQueueMessage('q-ignored', { kind: 'ignored' })
	const invalid = createQueueMessage('q-invalid', { kind: 'invalid' })
	const unmatchedPush = createQueueMessage('q-unmatched-push', {
		kind: 'unmatched-push',
	})
	const unmatchedDeleted = createQueueMessage('q-unmatched-deleted', {
		kind: 'unmatched-deleted',
	})
	const failed = createQueueMessage('q-failed', { kind: 'failed' })

	mocks.processCloudflareArtifactsRepoEvent.mockImplementation(
		async (input) => {
			const kind = (input.body as { kind: string }).kind
			switch (kind) {
				case 'dispatched':
					return {
						outcome: 'dispatched',
						providerEvent: { type: 'cf.artifacts.repo.pushed' },
						source: {},
					}
				case 'ignored':
					return {
						outcome: 'ignored',
						providerEvent: { type: 'cf.artifacts.repo.pushed' },
					}
				case 'invalid':
					return { outcome: 'invalid', providerEvent: null }
				case 'unmatched-push':
					return {
						outcome: 'unmatched',
						providerEvent: {
							type: 'cf.artifacts.repo.pushed',
							source: { repoName: 'repo-1', namespace: 'production' },
						},
					}
				case 'unmatched-deleted':
					return {
						outcome: 'unmatched',
						providerEvent: {
							type: 'cf.artifacts.repo.deleted',
							source: { repoName: 'repo-1', namespace: 'production' },
						},
					}
				case 'failed':
					throw new Error('boom')
				default:
					throw new Error(`unexpected ${kind}`)
			}
		},
	)

	await handleArtifactsRepoEventsQueue(
		{
			queue: 'kody-artifacts-repo-events',
			messages: [
				dispatched,
				ignored,
				invalid,
				unmatchedPush,
				unmatchedDeleted,
				failed,
			],
			ackAll: vi.fn(),
			retryAll: vi.fn(),
		} as unknown as MessageBatch<unknown>,
		{} as Env,
		{ waitUntil: vi.fn() } as unknown as ExecutionContext,
	)

	expect(dispatched.ack).toHaveBeenCalledTimes(1)
	expect(ignored.ack).toHaveBeenCalledTimes(1)
	expect(invalid.ack).toHaveBeenCalledTimes(1)
	expect(unmatchedPush.retry).toHaveBeenCalledWith({ delaySeconds: 30 })
	expect(unmatchedDeleted.ack).toHaveBeenCalledTimes(1)
	expect(failed.retry).toHaveBeenCalledWith({ delaySeconds: 30 })
})

test('a busy subscription defers the queue delivery and later acks its replay', async () => {
	const message = createQueueMessage('q-busy', {})
	const batch = { messages: [message] } as unknown as MessageBatch<unknown>
	const ctx = { waitUntil: vi.fn() } as unknown as ExecutionContext
	mocks.processCloudflareArtifactsRepoEvent
		.mockRejectedValueOnce(
			new InvocationReclaimDeferred(Date.now() + 14 * 60_000 + 500),
		)
		.mockResolvedValueOnce({ outcome: 'dispatched' })

	const send = vi.fn<
		(body: unknown, options: QueueSendOptions) => Promise<void>
	>(async () => {
		expect(message.ack).not.toHaveBeenCalled()
	})
	const env = { ARTIFACTS_REPO_EVENTS_QUEUE: { send } } as unknown as Env
	await handleArtifactsRepoEventsQueue(batch, env, ctx)
	expect(send).toHaveBeenCalledExactlyOnceWith(
		{
			kind: 'package-invocation-continuation',
			hops: 1,
			body: message.body,
		},
		{ delaySeconds: 841 },
	)
	expect(consoleError).not.toHaveBeenCalled()
	expect(message.ack).toHaveBeenCalledOnce()
	expect(message.retry).not.toHaveBeenCalled()

	const replay = createQueueMessage('q-replay', send.mock.calls[0]?.[0])
	await handleArtifactsRepoEventsQueue(
		{ messages: [replay] } as unknown as MessageBatch<unknown>,
		env,
		ctx,
	)
	expect(mocks.processCloudflareArtifactsRepoEvent).toHaveBeenLastCalledWith(
		expect.objectContaining({
			body: message.body,
			subscriptionOnly: true,
		}),
	)
	expect(replay.ack).toHaveBeenCalledOnce()
	expect(replay.retry).not.toHaveBeenCalled()
})

test('an exhausted subscription continuation parks with a clear cause', async () => {
	consoleError.mockImplementation(() => {})
	const message = createQueueMessage('q-exhausted', {
		kind: 'package-invocation-continuation',
		hops: 3,
		body: {},
	})
	const send = vi.fn()
	const env = {
		APP_DB: {},
		ARTIFACTS_REPO_EVENTS_QUEUE: { send },
	} as unknown as Env
	mocks.processCloudflareArtifactsRepoEvent.mockRejectedValueOnce(
		new InvocationReclaimDeferred(Date.now() + 1000),
	)
	await handleArtifactsRepoEventsQueue(
		{ messages: [message] } as unknown as MessageBatch<unknown>,
		env,
		{ waitUntil: vi.fn() } as unknown as ExecutionContext,
	)
	expect(mocks.parkDeadLetterMessage).toHaveBeenCalledExactlyOnceWith(
		env.APP_DB,
		expect.objectContaining({
			deadLetterQueue: 'kody-artifacts-repo-events-dlq',
			messageId: message.id,
			bodyJson: expect.stringContaining(
				'Package invocation still in progress after the maximum number of reclaim deferrals.',
			),
		}),
	)
	expect(message.ack).toHaveBeenCalledOnce()
	expect(message.retry).not.toHaveBeenCalled()
	expect(send).not.toHaveBeenCalled()
	expect(consoleError).toHaveBeenCalledExactlyOnceWith(
		'package-invocation-deferrals-exhausted',
		expect.objectContaining({ queueMessageId: message.id }),
	)
})
