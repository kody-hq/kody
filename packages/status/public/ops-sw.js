/* oxlint-disable no-undef -- service worker globals */

/**
 * @typedef {{data?: {json(): {title?: string, body?: string, tag?: string, url?: string}}, waitUntil(promise: Promise<unknown>): void}} StatusPushEvent
 * @typedef {{notification: Notification, waitUntil(promise: Promise<unknown>): void}} StatusNotificationClickEvent
 * @typedef {{
 * addEventListener<K extends 'push' | 'notificationclick'>(name: K, handler: (event: K extends 'push' ? StatusPushEvent : StatusNotificationClickEvent) => void): void,
 * registration: ServiceWorkerRegistration,
 * location: Location,
 * clients: {openWindow(url: string): Promise<unknown>}
 * }} StatusServiceWorker
 */
const worker = /** @type {StatusServiceWorker} */ (
	/** @type {unknown} */ (globalThis)
)

worker.addEventListener('push', (event) => {
	let page
	try {
		page = event.data?.json()
	} catch {
		return
	}
	if (!page || typeof page.title !== 'string') return
	event.waitUntil(
		worker.registration.showNotification(page.title, {
			body: typeof page.body === 'string' ? page.body : '',
			tag: typeof page.tag === 'string' ? page.tag : undefined,
			icon: '/favicon-operational.png',
			data: { url: typeof page.url === 'string' ? page.url : '/' },
		}),
	)
})

worker.addEventListener('notificationclick', (event) => {
	event.notification.close()
	const origin = worker.location.origin
	let target = new URL('/', origin)
	try {
		const url = new URL(event.notification.data?.url ?? '/', origin)
		if (
			url.origin === origin ||
			(url.protocol === 'https:' &&
				/(^|\.)sentry\.io$/.test(url.hostname) &&
				!url.username &&
				!url.password &&
				!url.port)
		) {
			target = url
		}
	} catch {
		// Open the status page when the link cannot be parsed.
	}
	event.waitUntil(worker.clients.openWindow(target.href))
})
