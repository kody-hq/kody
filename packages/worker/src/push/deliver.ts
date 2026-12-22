import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { withAccountHint } from '#universal/authuser-link.ts'
import type { NotificationKind } from '#universal/notification-catalog.ts'
import { isNotificationEnabled } from '#worker/notifications/preferences.ts'
import { loadEnabledBrowserPushSubscriptions } from './subscriptions.ts'
import { loadVapidKeys, sendWebPush } from './web-push.ts'

export type BrowserPushEnv = {
	APP_DB: D1Database
	VAPID_PRIVATE_KEY?: string
	VAPID_SUBJECT?: string
}

export type BrowserNotification = {
	kind: NotificationKind
	title: string
	body: string
	/** Same-origin path or absolute URL opened when the notification is clicked. */
	url?: string
	/** The service worker owns labels and icons. Every primary action just opens the link. */
	action?: 'review' | 'answer' | 'reply' | 'open' | 'invite'
	/** Only redeliveries in this scope should replace each other for this person. */
	tagScope?: ReadonlyArray<string | number>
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
		const url = input.url ?? '/'
		const payload = {
			title: input.title,
			body: input.body,
			url: input.action ? withAccountHint(url, input.userId) : url,
			tag: input.tagScope
				? `${input.kind}:${await sha256Hex(JSON.stringify([input.userId, ...input.tagScope]))}`
				: input.kind,
			...(input.action && { action: input.action }),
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
						`UPDATE browser_push_subscriptions SET last_used_at = ? WHERE id = ? AND user_id = ?`,
					)
						.bind(now, subscription.id, input.userId)
						.run()
				} else if (result.gone) {
					const deleted = await env.APP_DB.prepare(
						`DELETE FROM browser_push_subscriptions WHERE id = ? AND user_id = ?`,
					)
						.bind(subscription.id, input.userId)
						.run()
					outcome.removed += deleted.meta.changes ?? 0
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
