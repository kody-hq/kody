/** Browser side of Kody web push: permission, service worker, subscription. */

export const browserPushWorkerPath = '/push-sw.js'

export type BrowserPushKeys = {
	endpoint: string
	p256dh: string
	auth: string
}

export type BrowserPushSupport = 'supported' | 'unsupported' | 'denied'

export function browserPushSupport(): BrowserPushSupport {
	if (
		typeof window === 'undefined' ||
		!('serviceWorker' in navigator) ||
		!('PushManager' in window) ||
		!('Notification' in window)
	) {
		return 'unsupported'
	}
	return Notification.permission === 'denied' ? 'denied' : 'supported'
}

function applicationServerKey(base64Url: string) {
	const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/')
	const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4))
	return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

/** The endpoint this browser is subscribed with, if any. */
export async function currentBrowserPushEndpoint(): Promise<string | null> {
	if (browserPushSupport() === 'unsupported') return null
	const registration = await navigator.serviceWorker.getRegistration(
		browserPushWorkerPath,
	)
	const subscription = await registration?.pushManager.getSubscription()
	return subscription?.endpoint ?? null
}

/**
 * Asks for notification permission, then subscribes this browser with
 * Kody's application server key. Throws a readable error when the person
 * blocks notifications or the browser cannot receive push.
 */
export async function subscribeThisBrowser(
	vapidPublicKey: string,
): Promise<BrowserPushKeys> {
	if (browserPushSupport() === 'unsupported') {
		throw new Error('This browser cannot receive web push notifications.')
	}
	const permission = await Notification.requestPermission()
	if (permission !== 'granted') {
		throw new Error(
			permission === 'denied'
				? 'Notifications are blocked for this site. Allow them in your browser settings, then try again.'
				: 'Allow notifications in the browser prompt to turn on this browser.',
		)
	}
	const registration = await navigator.serviceWorker.register(
		browserPushWorkerPath,
		{ scope: '/' },
	)
	await navigator.serviceWorker.ready
	const key = applicationServerKey(vapidPublicKey)
	let subscription = await registration.pushManager.getSubscription()
	if (subscription && !sameKey(subscription, key)) {
		await subscription.unsubscribe()
		subscription = null
	}
	subscription ??= await registration.pushManager.subscribe({
		userVisibleOnly: true,
		applicationServerKey: key,
	})
	const json = subscription.toJSON()
	if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) {
		throw new Error('This browser returned an incomplete push subscription.')
	}
	return {
		endpoint: json.endpoint,
		p256dh: json.keys.p256dh,
		auth: json.keys.auth,
	}
}

function sameKey(subscription: PushSubscription, key: Uint8Array) {
	const current = subscription.options.applicationServerKey
	if (!current) return false
	const bytes = new Uint8Array(current)
	return (
		bytes.length === key.length && bytes.every((byte, i) => byte === key[i])
	)
}
