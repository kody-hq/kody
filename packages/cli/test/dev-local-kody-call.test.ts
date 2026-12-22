import assert from 'node:assert/strict'
import { test } from 'node:test'
import { callLocalDevOperation } from '../src/dev/local-kody-session.js'
test('mock dispatch uses each capability’s package reference without minting or approving a webhook', async () => {
	const calls: Array<unknown> = []
	const local = {
		packageId: () => 'studio',
		call: async (operation: string, args: Record<string, unknown>) => {
			calls.push({ operation, args })
		},
	}
	await callLocalDevOperation(local, 'webhookSyntheticDispatch', {
		webhookName: 'ingest',
	})
	await callLocalDevOperation(local, 'packageSubscriptionDispatch', {
		topic: 'chat.media',
	})
	await callLocalDevOperation(local, 'jobList', {})
	assert.deepEqual(calls, [
		{
			operation: 'webhookSyntheticDispatch',
			args: { webhookName: 'ingest', packageId: 'studio' },
		},
		{
			operation: 'packageSubscriptionDispatch',
			args: { topic: 'chat.media', package_id: 'studio' },
		},
		{ operation: 'jobList', args: {} },
	])
})
