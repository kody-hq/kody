import type { NotificationKind } from '#universal/notification-catalog.ts'
import { isNotificationEnabled } from '#worker/notifications/preferences.ts'
import { loadEnabledBrowserPushSubscriptions } from './subscriptions.ts'
import { loadVapidKeys, sendWebPush } from './web-push.ts'

export type BrowserPushEnv = {
	APP_DB: D1Database
	COOKIE_SECRET?: string
	VAPID_PRIVATE_KEY?: string
	VAPID_SUBJECT?: string
}

export type BrowserNotification = {
	kind: NotificationKind
	title: string
	body: string
	/** Same-origin path or absolute URL opened when the notification is clicked. */
	url?: string
}

const defaultVapidSubject = 'mailto:support@kody.codes'

/**
 * Sends a web push to every enabled browser of one person when the kind has
 * the Browser channel on. Never throws: push is a courtesy next to email.
 */
export async function deliverBrowserNotification(
	env: BrowserPushEnv,
	input: BrowserNotification & { userId: string; fetchImpl?: typeof fetch },
): Promise<{ sent: number; removed: number }> {
	const outcome = { sent: 0, removed: 0 }
	try {
		const enabled = await isNotificationEnabled(env.APP_DB, {
			userId: input.userId,
			kind: input.kind,
			channel: 'browser',
		})
		if (!enabled) return outcome
		const subscriptions = await loadEnabledBrowserPushSubscriptions(
			env.APP_DB,
			input.userId,
		)
		if (subscriptions.length === 0) return outcome
		const keys = await loadVapidKeys(env)
		if (!keys) return outcome
		const subject = env.VAPID_SUBJECT?.trim() || defaultVapidSubject
		const payload = {
			title: input.title,
			body: input.body,
			url: input.url ?? '/',
			tag: input.kind,
		}
		const now = new Date().toISOString()
		for (const subscription of subscriptions) {
			try {
				const result = await sendWebPush({
					subscription,
					payload,
					keys,
					subject,
					fetchImpl: input.fetchImpl,
				})
				if (result.ok) {
					outcome.sent += 1
					await env.APP_DB.prepare(
						`UPDATE browser_push_subscriptions SET last_used_at = ? WHERE id = ?`,
					)
						.bind(now, subscription.id)
						.run()
				} else if (result.gone) {
					outcome.removed += 1
					await env.APP_DB.prepare(
						`DELETE FROM browser_push_subscriptions WHERE id = ?`,
					)
						.bind(subscription.id)
						.run()
				} else {
					console.warn('browser-push-send-failed', { status: result.status })
				}
			} catch (error) {
				console.warn('browser-push-send-failed', error)
			}
		}
	} catch (error) {
		console.warn('browser-push-delivery-failed', error)
	}
	return outcome
}
