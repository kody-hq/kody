import path from 'node:path'
import { expect, test } from 'vitest'
import {
	checkQueueConsumers,
	findUnhandledQueueConsumers,
} from './check-queue-consumers.ts'

test('every declared consumer queue in the repo maps to a queue handler', async () => {
	expect(
		await checkQueueConsumers(path.resolve(import.meta.dirname, '..')),
	).toEqual([])
})

test('a consumer with no handler is reported with its config scope', () => {
	expect(
		findUnhandledQueueConsumers({
			configPath: 'wrangler.jsonc',
			config: {
				queues: { consumers: [{ queue: 'kody-webhook-dispatch' }] },
				env: {
					production: {
						queues: {
							consumers: [
								{ queue: 'kody-email-delivery' },
								{ queue: 'kody-webhook-dispatch-dlq' },
								{ queue: 'kody-new-thing' },
							],
						},
					},
					preview: {
						queues: {
							consumers: [
								{ queue: 'kody-pr-42-platform-feedback-dispatch' },
								{ queue: 'kody-preview-orphan' },
							],
						},
					},
				},
			},
		}),
	).toEqual([
		{
			configPath: 'wrangler.jsonc',
			scope: 'env.production',
			queue: 'kody-new-thing',
		},
		{
			configPath: 'wrangler.jsonc',
			scope: 'env.preview',
			queue: 'kody-preview-orphan',
		},
	])
})

test('a known queue declared on a worker with no queue handler is reported', () => {
	expect(
		findUnhandledQueueConsumers({
			configPath: 'packages/platform-worker/wrangler.jsonc',
			hasQueueHandler: false,
			config: { queues: { consumers: [{ queue: 'kody-webhook-dispatch' }] } },
		}),
	).toEqual([
		{
			configPath: 'packages/platform-worker/wrangler.jsonc',
			scope: 'top-level',
			queue: 'kody-webhook-dispatch',
		},
	])
})
