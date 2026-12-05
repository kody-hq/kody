import * as Sentry from '@sentry/cloudflare'
import { env } from 'cloudflare:test'
import { expect, test } from 'vitest'

// Instrumented Durable Object handlers create a Sentry client per invocation.
// A client left on the isolate's default scope records spans that code outside
// the invocation (another Durable Object, or a test) starts, and the owning
// invocation's flush then waits on a promise settled from that other context.
test('instrumented Durable Object invocations keep their Sentry client off the default scope', async () => {
	const stub = env.EXECUTION_CONTEXT_SESSION.get(
		env.EXECUTION_CONTEXT_SESSION.idFromName('ec_sentry_scope'),
	)
	expect(Sentry.getClient()).toBeUndefined()

	await stub.getStatus()
	expect(Sentry.getClient()).toBeUndefined()

	const response = await stub.fetch('https://session.test/connect')
	await response.body?.cancel()
	expect(Sentry.getClient()).toBeUndefined()
})
