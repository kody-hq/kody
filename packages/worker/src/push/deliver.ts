import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { withAccountHint } from '#universal/authuser-link.ts'
import type { NotificationKind } from '#universal/notification-catalog.ts'
import { isNotificationEnabled } from '#worker/notifications/preferences.ts'
import { loadEnabledAppPushDevices } from './app-devices.ts'
import { appPushConfigured, sendAppPush, type AppPushEnv } from './app-push.ts'
import { loadEnabledBrowserPushSubscriptions } from './subscriptions.ts'
import { loadVapidKeys, sendWebPush } from './web-push.ts'

export type PushEnv = AppPushEnv & {
	APP_DB: D1Database
	DESKTOP_ALERTS?: Env['DESKTOP_ALERTS']
	VAPID_PRIVATE_KEY?: string
	VAPID_SUBJECT?: string
}

type PushNotification = {
	kind: NotificationKind
	title: string
	body: string
	/** Same-origin path or absolute URL opened when the notification is clicked. */
	url?: string
	/** The service worker owns labels and icons. Every primary action just opens the link. */
	action?: 'review' | 'answer' | 'reply' | 'open' | 'invite'
	/** Only redeliveries in this scope should replace each other for this person. */
	tagScope?: ReadonlyArray<string | number>
	/** Groups related alerts on a phone, such as one conversation's. */
	threadId?: string
}

const defaultVapidSubject = 'mailto:support@kody.codes'

type PushDelivery = PushNotification & {
	userId: string
	fetchImpl?: typeof fetch
}

/** Whether any push channel is set up on this server. */
export function pushConfigured(env: Omit<PushEnv, 'APP_DB'>): boolean {
	return (
		Boolean(env.DESKTOP_ALERTS || env.VAPID_PRIVATE_KEY?.trim()) ||
		appPushConfigured(env)
	)
}

/**
 * Sends to the person's browsers and phones, each under its own channel
 * preference. Never throws: push is a courtesy next to email.
 */
export async function deliverPushNotification(
	env: PushEnv,
	input: PushDelivery,
): Promise<{ sent: number; removed: number }> {
	// A focused or recently used Mac can take a Chat alert. A sleeping,
	// disconnected or idle Mac must never swallow the phone or web push.
	// Keep independent delivery for security and other non-Chat notices.
	const delivery = offerDesktop(env, input, !input.action)
	const desktop = input.action ? await delivery : 'unavailable'
	if (input.action && desktop === 'shown') return { sent: 1, removed: 0 }
	const [browser, app] = await Promise.all([
		deliverBrowserNotification(env, input),
		deliverAppNotification(env, input),
		delivery,
	])
	const sent = browser.sent + app.sent
	const fallback =
		!sent &&
		desktop === 'away' &&
		(await offerDesktop(env, input, true)) === 'shown'
	return {
		sent: sent + Number(fallback),
		removed: browser.removed + app.removed,
	}
}

async function offerDesktop(
	env: PushEnv,
	input: PushDelivery,
	allowIdle: boolean,
) {
	if (!env.DESKTOP_ALERTS) return 'unavailable'
	try {
		if (
			!(await isNotificationEnabled(env.APP_DB, {
				userId: input.userId,
				kind: input.kind,
				channel: 'app',
			}))
		)
			return 'unavailable'
		const url = withAccountHint(input.url ?? '/', input.userId)
		const stub = env.DESKTOP_ALERTS.getByName(input.userId)
		const alert = {
			id: input.action
				? await sha256Hex(JSON.stringify([input.userId, url, input.tagScope]))
				: crypto.randomUUID(),
			title: input.title,
			body: input.body,
			url,
		}
		if (!input.action) {
			await withDeadline({ label: 'desktop-notify', timeoutMs: 1000 }, () =>
				stub.notify(alert),
			)
			return 'unavailable'
		}
		return await withDeadline({ label: 'desktop-offer', timeoutMs: 7000 }, () =>
			stub.offer(alert, allowIdle),
		)
	} catch (error) {
		console.warn('desktop-alert-delivery-failed', error)
		return 'unavailable'
	}
}

async function notificationTag(input: PushDelivery) {
	return input.tagScope
		? `${input.kind}:${await sha256Hex(JSON.stringify([input.userId, ...input.tagScope]))}`
		: input.kind
}

/** Sends to every enabled phone when the kind has the App channel on. */
async function deliverAppNotification(env: PushEnv, input: PushDelivery) {
	const outcome = { sent: 0, removed: 0 }
	try {
		if (!appPushConfigured(env)) return outcome
		const devices = await loadEnabledAppPushDevices(env.APP_DB, input.userId)
		if (devices.length === 0) return outcome
		const enabled = await isNotificationEnabled(env.APP_DB, {
			userId: input.userId,
			kind: input.kind,
			channel: 'app',
		})
		if (!enabled) return outcome
		const message = {
			title: input.title,
			body: input.body,
			// The app may be signed in to several accounts. Open the right one.
			url: withAccountHint(input.url ?? '/', input.userId),
			// Apple caps this id at 64 bytes, exactly one SHA-256 in hex.
			collapseId: await sha256Hex(await notificationTag(input)),
			threadId: input.threadId,
			channel: input.action ? ('chat' as const) : ('account' as const),
		}
		const now = new Date().toISOString()
		for (const device of devices) {
			try {
				const result = await sendAppPush({
					env,
					device,
					message,
					fetchImpl: input.fetchImpl,
				})
				if (!result) continue
				if (result.ok) {
					outcome.sent += 1
					await env.APP_DB.prepare(
						`UPDATE app_push_devices SET last_used_at = ? WHERE id = ? AND person_id = ?`,
					)
						.bind(now, device.id, input.userId)
						.run()
				} else if (result.gone) {
					const deleted = await env.APP_DB.prepare(
						`DELETE FROM app_push_devices WHERE id = ? AND person_id = ?`,
					)
						.bind(device.id, input.userId)
						.run()
					outcome.removed += deleted.meta.changes ?? 0
				} else {
					console.warn('app-push-send-failed', {
						platform: device.platform,
						status: result.status,
					})
				}
			} catch (error) {
				console.warn('app-push-send-failed', error)
			}
		}
	} catch (error) {
		console.warn('app-push-delivery-failed', error)
	}
	return outcome
}

/**
 * Sends a web push to every enabled browser of one person when the kind has
 * the Browser channel on.
 */
async function deliverBrowserNotification(env: PushEnv, input: PushDelivery) {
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
			tag: await notificationTag(input),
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
