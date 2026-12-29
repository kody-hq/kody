import { env } from 'cloudflare:workers'
import type { ErrorEvent } from '@sentry/core'
import { expect, test } from 'vitest'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { filterSentryEvent } from '#worker/sentry-options.ts'
import { RetryableInboundStorageError } from './email-raw-mime-store.ts'
import { classifyInboundStorageFailure } from './inbound-storage-retry.ts'
import { createForwardableEmailMessage } from './test-fixtures.ts'

const causeMessage = 'D1_ERROR: internal error; reference = abc123'

function buildMessage(messageId: string, hop: string) {
	return createForwardableEmailMessage({
		from: 'sender@example.net',
		to: 'team@kody.example.com',
		raw: `Received: ${hop}\r\nMessage-ID: <${messageId}>\r\n\r\nBody`,
	})
}

function sentryResult(error: Error) {
	const event: ErrorEvent = {
		type: undefined,
		exception: {
			values: [
				{ type: 'Error', value: causeMessage },
				{ type: error.name, value: error.message },
			],
		},
	}
	return filterSentryEvent(event, { originalException: error })
}

test('the first deferral is only logged and a redelivery that fails again reaches Sentry', async () => {
	consoleWarn.mockImplementation(() => {})
	const messageId = `${crypto.randomUUID()}@example.net`
	const fail = (hop: string) =>
		classifyInboundStorageFailure({
			kv: env.BUNDLE_ARTIFACTS_KV,
			message: buildMessage(messageId, hop),
			error: new RetryableInboundStorageError(
				'Failed to commit inbound email message.',
				new Error(causeMessage),
			),
		})

	const first = await fail('first hop')
	expect(first).toBeInstanceOf(RetryableInboundStorageError)
	expect(sentryResult(first)).toBeNull()
	expect(consoleWarn).toHaveBeenLastCalledWith(
		'inbound-email-storage-deferred',
		{ firstDeferral: true, error: expect.stringContaining(causeMessage) },
	)

	const repeated = await fail('second hop')
	expect(repeated.message).toContain(causeMessage)
	expect(sentryResult(repeated)).not.toBeNull()
})

test('a deferral whose marker cannot be stored reaches Sentry', async () => {
	consoleWarn.mockImplementation(() => {})
	const kv = {
		get: async () => {
			throw new Error('simulated KV outage')
		},
	} as unknown as KVNamespace
	const error = await classifyInboundStorageFailure({
		kv,
		message: buildMessage(`${crypto.randomUUID()}@example.net`, 'hop'),
		error: new RetryableInboundStorageError('Failed.', new Error(causeMessage)),
	})
	expect(sentryResult(error)).not.toBeNull()
})
