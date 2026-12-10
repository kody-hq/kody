/* oxlint-disable no-undef -- service worker served from public/;
   the lint config's browser env does not apply here. */
// Kody web push service worker. It only shows notifications Kody sends and
// opens the linked page on click; it does not intercept requests.
self.addEventListener('push', (event) => {
	let data = {}
	try {
		data = event.data ? event.data.json() : {}
	} catch {
		data = { body: event.data ? event.data.text() : '' }
	}
	const title =
		typeof data.title === 'string' && data.title ? data.title : 'Kody'
	event.waitUntil(
		self.registration.showNotification(title, {
			body: typeof data.body === 'string' ? data.body : '',
			tag: typeof data.tag === 'string' ? data.tag : undefined,
			icon: '/android-chrome-192x192.png',
			badge: '/favicon-32x32.png',
			data: { url: typeof data.url === 'string' ? data.url : '/' },
		}),
	)
})

self.addEventListener('notificationclick', (event) => {
	event.notification.close()
	const target = new URL(
		event.notification.data?.url || '/',
		self.location.origin,
	)
	if (target.origin !== self.location.origin) return
	const clean = new URL(target)
	if (clean.searchParams.has('authuser')) {
		clean.search = `?${clean.search
			.slice(1)
			.split('&')
			.filter((pair) => {
				const name = pair.split('=', 1)[0]
				return new URLSearchParams(`name=${name}`).get('name') !== 'authuser'
			})
			.join('&')}`
	}
	event.waitUntil(
		self.clients
			.matchAll({ type: 'window', includeUncontrolled: true })
			.then(async (windows) => {
				for (const client of windows) {
					if (client.url === target.href && 'focus' in client) {
						return client.focus()
					}
					if (client.url === clean.href && 'navigate' in client) {
						const navigated = await client
							.navigate(target.href)
							.catch(() => null)
						if (navigated) return navigated.focus()
					}
				}
				return self.clients.openWindow(target.href)
			}),
	)
})
