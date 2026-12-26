/* oxlint-disable no-undef -- runs inside the app's web view, not a module. */
// Defines window.kodyMobile, the one thing the Kody website knows about the
// phone app. Both apps inject this file at document start, on Kody's own main
// frame only, after replacing __KODY_APP__ with
// { origin, platform, push, pushEnvironment, device }.
// packages/worker/start/mobile-shell.ts types it; keep the two in step, and
// keep old names working: the website updates long before installed apps do.
;(() => {
	const app = __KODY_APP__
	if (window.top !== window || location.origin !== app.origin) return
	const call = (plugin, method, options = {}) =>
		window.Capacitor.nativePromise(plugin, method, options)
	const listen = (plugin, event, callback) =>
		window.Capacitor.addListener(plugin, event, callback)

	/** Hands a link to the page, or loads it when the page isn't ready yet. */
	function open(href) {
		let url
		try {
			url = new URL(href, app.origin)
		} catch {
			return
		}
		if (url.origin !== app.origin) return
		const event = new CustomEvent('kody:open', {
			detail: { url: url.href },
			cancelable: true,
		})
		if (window.dispatchEvent(event)) location.assign(url.href)
	}

	const push = {
		permission: async () => {
			const { receive } = await call('PushNotifications', 'checkPermissions')
			return receive === 'granted' || receive === 'denied' ? receive : 'prompt'
		},
		register: async () => {
			const { receive } = await call('PushNotifications', 'requestPermissions')
			if (receive !== 'granted') throw new Error('Notifications are off.')
			const token = await new Promise((resolve, reject) => {
				const listeners = [
					listen('PushNotifications', 'registration', ({ value }) =>
						finish(resolve, value),
					),
					listen('PushNotifications', 'registrationError', ({ error }) =>
						finish(reject, new Error(error)),
					),
				]
				const timer = setTimeout(
					() => finish(reject, new Error('This phone could not register.')),
					20_000,
				)
				function finish(settle, value) {
					clearTimeout(timer)
					for (const listener of listeners) void listener.remove()
					settle(value)
				}
				call('PushNotifications', 'register').catch((error) =>
					finish(reject, error),
				)
			})
			return {
				app: app.id,
				platform: app.platform,
				environment: app.pushEnvironment,
				token,
				label: app.device,
			}
		},
		openSettings: () => call('KodyShell', 'openSettings'),
		setBadge: (count) => call('KodyShell', 'setBadge', { count }),
	}

	Object.defineProperty(window, 'kodyMobile', {
		value: Object.freeze({
			version: 1,
			platform: app.platform,
			// Permanent: Android WebView can use a legacy Java interface that
			// only has postMessage. Only the WebMessageListener checks the frame.
			embeddedApps:
				app.platform === 'ios' ||
				(app.platform === 'android' &&
					typeof window.androidBridge?.addEventListener === 'function'),
			openAppInBrowser: (path) =>
				call('KodyShell', 'openAppInBrowser', { path }),
			authentication: Object.freeze({
				signIn: (mode, adding) =>
					call('KodyAuth', 'signIn', { mode, adding: adding === true }),
				cancel: () => call('KodyAuth', 'cancel'),
				supportsCliLogin: false,
			}),
			...(app.push && { push: Object.freeze(push) }),
			// Who is signed in, so the widget never shows anyone else's work.
			setAccount: (id) => call('KodyShell', 'setAccount', { id }),
			haptics: Object.freeze({ tap: () => call('KodyShell', 'tap') }),
		}),
	})

	if (app.push) {
		listen('PushNotifications', 'pushNotificationReceived', (notification) => {
			const { id, title, body, data } = notification
			window.dispatchEvent(
				new CustomEvent('kody:notification', {
					detail: { id, title, body, url: data?.url },
				}),
			)
		})
		listen('PushNotifications', 'pushNotificationActionPerformed', (action) => {
			const url = action?.notification?.data?.url
			if (typeof url === 'string') open(url)
		})
	}
	// Links to Kody from other apps. Sign-in's own callback is another scheme.
	listen('App', 'appUrlOpen', ({ url }) => open(url))
})()
