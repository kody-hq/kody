/* oxlint-disable no-undef -- service worker served from public/;
   the lint config's browser env does not apply here. */
// Kody web push service worker. It only shows notifications Kody sends and
// opens the linked page on click; it does not intercept requests.
const chatActions = {
	review: { title: 'Review approval', icon: '/push-review.png' },
	answer: { title: 'Answer question', icon: '/push-question.png' },
	reply: { title: 'Reply in Chat', icon: '/push-reply.png' },
	open: { title: 'Open chat', icon: '/push-chat.png' },
	invite: { title: 'View invitation', icon: '/push-invite.png' },
}
const manageNotifications = {
	action: 'manage',
	title: 'Manage notifications',
	icon: '/push-bell.png',
}

self.addEventListener('push', (event) => {
	let data = {}
	try {
		data = event.data?.json() ?? {}
	} catch {
		data = { body: event.data.text() }
	}
	const title =
		typeof data.title === 'string' && data.title ? data.title : 'Kody'
	const url = typeof data.url === 'string' ? data.url : '/'
	const primary =
		typeof data.action === 'string' && Object.hasOwn(chatActions, data.action)
			? { action: data.action, ...chatActions[data.action] }
			: undefined
	event.waitUntil(
		Promise.all([
			self.registration.showNotification(title, {
				body: typeof data.body === 'string' ? data.body : '',
				tag: typeof data.tag === 'string' ? data.tag : undefined,
				icon: primary?.icon ?? '/android-chrome-192x192.png',
				badge: primary ? '/push-chat.png' : '/favicon-32x32.png',
				data: { url, action: primary?.action },
				...(primary && {
					actions: [primary, manageNotifications].slice(
						0,
						self.Notification?.maxActions ?? 2,
					),
				}),
			}),
			primary ? refreshChatWindows() : undefined,
		]),
	)
})

// Signal only that the directory is stale. Each tab fetches counts with its
// own credentials. Never broadcast a room URL, account hint or message text.
async function refreshChatWindows() {
	try {
		const clients = await self.clients.matchAll({
			type: 'window',
			includeUncontrolled: true,
		})
		for (const client of clients) {
			if (/^\/@[\w-]+\/-\/chat$/.test(new URL(client.url).pathname))
				client.postMessage({ type: 'chat-notifications-changed' })
		}
	} catch {
		// A closing tab must not prevent notification delivery.
	}
}

function notificationTarget(data, action) {
	let target
	try {
		target = new URL(data?.url || '/', self.location.origin)
	} catch {
		return
	}
	if (
		target.origin !== self.location.origin ||
		target.username ||
		target.password ||
		!['https:', 'http:'].includes(target.protocol)
	)
		return
	if (!data?.action) return action ? undefined : target
	// The primary button and default click both open Chat. Decisions, replies
	// and preference changes require the signed-in page and a further action.
	if (
		!Object.hasOwn(chatActions, data.action) ||
		!/^\/@[\w-]+\/-\/chat$/.test(target.pathname) ||
		!target.searchParams.get('room') ||
		target.searchParams.getAll('room').length !== 1 ||
		target.searchParams.getAll('authuser').length > 1
	)
		return
	if (!action || action === data.action) return target
	if (action !== manageNotifications.action) return
	const settings = new URL('/account/notifications', self.location.origin)
	const hint = target.searchParams.get('authuser')
	if (hint) settings.searchParams.set('authuser', hint)
	return settings
}

self.addEventListener('notificationclick', (event) => {
	event.notification.close()
	const target = notificationTarget(event.notification.data, event.action)
	if (!target) return
	const clean = new URL(target)
	const hinted = clean.searchParams.has('authuser')
	if (hinted) {
		const search = clean.search
			.slice(1)
			.split('&')
			.filter((pair) => {
				const name = pair.split('=', 1)[0]
				return new URLSearchParams(`name=${name}`).get('name') !== 'authuser'
			})
			.join('&')
		clean.search = search ? `?${search}` : ''
	}
	event.waitUntil(
		self.clients
			.matchAll({ type: 'window', includeUncontrolled: true })
			.then(async (windows) => {
				for (const client of windows) {
					if (!hinted && client.url === target.href && 'focus' in client) {
						return client.focus()
					}
					if (
						(client.url === clean.href || client.url === target.href) &&
						'navigate' in client
					) {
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
