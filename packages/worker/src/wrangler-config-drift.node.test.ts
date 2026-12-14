import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { parseJsonc } from '../../../tools/ci/resource-utils.ts'
import {
	deadLetterConsumerMaxRetries,
	deadLetterParkRetryDelaySeconds,
} from './dead-letter/consumer.ts'
import { deadLetterQueueNames } from './dead-letter/queues.ts'
import { emailDeliveryMaxRetries } from './email/delivery-queue.ts'
import { emailDeliveryQueueName } from './email/delivery-queue-names.ts'
import { packageEventsDispatchMaxRetries } from './package-events/dispatch-queue.ts'
import { packageEventsDispatchQueueName } from './package-events/dispatch-queue-names.ts'
import { packageAppWriteRateLimit } from './package-runtime/package-app-default-rate-limit.ts'
import { webhookDispatchMaxRetries } from './webhooks/dispatch-queue.ts'
import { webhookDispatchQueueName } from './webhooks/dispatch-queue-names.ts'

function readWrangler<Environment>(relativePath: string) {
	return parseJsonc<{ env: Record<string, Environment> }>(
		readFileSync(new URL(relativePath, import.meta.url), 'utf8'),
	).env
}

test.each(['production', 'preview'])(
	'the %s package-app write rate limiter matches the source default',
	(environment) => {
		const env = readWrangler<{
			ratelimits: Array<{
				name: string
				simple: { limit: number; period: number }
			}>
		}>('../../runtime-worker/wrangler.jsonc')
		const limiter = env[environment]?.ratelimits.find(
			(binding) => binding.name === 'PACKAGE_APP_RATE_LIMITER',
		)
		expect(limiter?.simple).toEqual({
			limit: packageAppWriteRateLimit.maxRequests,
			period: packageAppWriteRateLimit.windowSeconds,
		})
	},
)

type QueueConsumer = {
	queue: string
	max_retries?: number
	retry_delay?: number
}

function originQueueConsumers() {
	return readWrangler<{ queues?: { consumers: Array<QueueConsumer> } }>(
		'../wrangler.jsonc',
	)
}

test.each(deadLetterQueueNames)(
	'%s matches the parking retry count and initial delay',
	(queue) => {
		const consumers = originQueueConsumers().production?.queues?.consumers
		expect(consumers?.find((entry) => entry.queue === queue)).toMatchObject({
			max_retries: deadLetterConsumerMaxRetries,
			retry_delay: deadLetterParkRetryDelaySeconds(1),
		})
	},
)

test.each([
	[emailDeliveryQueueName, emailDeliveryMaxRetries, ['production']],
	[
		packageEventsDispatchQueueName,
		packageEventsDispatchMaxRetries,
		['production'],
	],
	[
		webhookDispatchQueueName,
		webhookDispatchMaxRetries,
		['production', 'preview', 'test'],
	],
] as const)(
	'%s matches the source retry count in every deployed config',
	(queue, retries, environments) => {
		const env = originQueueConsumers()
		expect(
			environments.map((environment) => {
				const name =
					environment === 'production'
						? queue
						: queue.replace('kody-', `kody-${environment}-`)
				return env[environment]?.queues?.consumers.find(
					(entry) => entry.queue === name,
				)?.max_retries
			}),
		).toEqual(environments.map(() => retries))
	},
)
