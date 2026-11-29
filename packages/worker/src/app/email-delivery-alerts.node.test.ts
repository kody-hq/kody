import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { expect, test, vi } from 'vitest'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { emailDeliveryBurstTopic } from './email-delivery-burst-subscription-event.ts'
import type * as emailDeliveryBurstPackageSubscriptions from './email-delivery-burst-package-subscriptions.ts'

const dispatchEmailDeliveryBurstSubscriptionEvent = vi.fn<
	typeof emailDeliveryBurstPackageSubscriptions.dispatchEmailDeliveryBurstSubscriptionEvent
>(() => Effect.succeed([]))

vi.mock('./email-delivery-burst-package-subscriptions.ts', () => ({
	dispatchEmailDeliveryBurstSubscriptionEvent: (
		...args: Parameters<
			typeof emailDeliveryBurstPackageSubscriptions.dispatchEmailDeliveryBurstSubscriptionEvent
		>
	) => dispatchEmailDeliveryBurstSubscriptionEvent(...args),
}))

const {
	emailDeliveryAlertKvKey,
	checkEmailDeliveryBurstAndNotify,
	shouldRunEmailDeliveryAlertCron,
} = await import('#app/email-delivery-alerts.ts')

function createDb(count: number) {
	return {
		prepare(query: string) {
			const normalized = query.replace(/\s+/g, ' ').trim().toLowerCase()
			return {
				bind(..._params: Array<unknown>) {
					return this
				},
				async first<T>() {
					if (normalized.includes('from email_delivery_alert_events')) {
						return { count } as T
					}
					return null
				},
				async run() {
					return { meta: { changes: 0 } }
				},
			}
		},
	} as unknown as D1Database
}

test('thin delivery alert signals notify once per cooldown window', async () => {
	expect(
		shouldRunEmailDeliveryAlertCron(new Date('2026-07-25T12:00:00.000Z')),
	).toBe(true)
	expect(
		shouldRunEmailDeliveryAlertCron(new Date('2026-07-25T12:05:00.000Z')),
	).toBe(false)
	dispatchEmailDeliveryBurstSubscriptionEvent.mockClear()
	const quiet = await runEdge(
		checkEmailDeliveryBurstAndNotify({
			env: { APP_DB: createDb(10), APP_BASE_URL: 'https://heykody.dev' },
			threshold: 20,
		}),
	)
	expect(quiet).toEqual({ status: 'below_threshold', count: 10 })
	expect(dispatchEmailDeliveryBurstSubscriptionEvent).not.toHaveBeenCalled()

	consoleWarn.mockImplementation(() => {})
	const kvStore = new Map<string, string>()
	const kv = {
		async get(key: string) {
			return kvStore.get(key) ?? null
		},
		async put(key: string, value: string) {
			kvStore.set(key, value)
		},
	} as unknown as KVNamespace
	const env = {
		APP_DB: createDb(35),
		APP_BASE_URL: 'https://heykody.dev/',
		BUNDLE_ARTIFACTS_KV: kv,
	}
	const now = new Date('2026-07-25T12:00:00.000Z')
	try {
		await expect(
			runEdge(checkEmailDeliveryBurstAndNotify({ env, now, threshold: 20 })),
		).resolves.toEqual({ status: 'notified', count: 35 })
		expect(dispatchEmailDeliveryBurstSubscriptionEvent).toHaveBeenCalledWith({
			env,
			event: expect.objectContaining({
				event: emailDeliveryBurstTopic,
				count: 35,
				threshold: 20,
				window_minutes: 60,
				insights_url: 'https://heykody.dev/admin/insights',
			}),
		})
		expect(kvStore.get(emailDeliveryAlertKvKey)).toBe(String(now.getTime()))
		await expect(
			runEdge(
				checkEmailDeliveryBurstAndNotify({
					env,
					now: new Date(now.getTime() + 60_000),
					threshold: 20,
				}),
			),
		).resolves.toEqual({ status: 'cooldown', count: 35 })
		expect(dispatchEmailDeliveryBurstSubscriptionEvent).toHaveBeenCalledTimes(1)
	} finally {
		consoleWarn.mockReset()
	}
})
