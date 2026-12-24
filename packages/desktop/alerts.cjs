// Only trusted shell windows reach this controller. Package apps have their
// own permission grants and keep their contribution to the launcher badge.
function createAlerts({ origin, Notification, setBadge, open, idleSeconds }) {
	const accounts = new Map()
	const notices = new Map()
	let packages = 0
	function refresh() {
		const counts = new Map()
		for (const { person, count } of accounts.values()) counts.set(person, count)
		setBadge([...counts.values()].reduce((a, b) => a + b, packages))
	}
	function forget(window) {
		if (!accounts.delete(window)) return
		for (const [key, item] of notices)
			if (item.window === window) {
				notices.delete(key)
				item.notice.close()
			}
		refresh()
	}
	function badge(window, person, count) {
		if (person === null) return forget(window)
		if (
			!/^[a-f0-9]{64}$/.test(person) ||
			!Number.isSafeInteger(count) ||
			count < 0
		)
			return
		if (accounts.get(window)?.person !== person) forget(window)
		accounts.delete(window)
		accounts.set(window, { person, count })
		refresh()
	}
	function show(window, input) {
		const { person, id, url, title, body, allowIdle, sound } = input
		if (
			accounts.get(window)?.person !== person ||
			!person ||
			typeof id !== 'string' ||
			id.length > 128 ||
			typeof title !== 'string' ||
			typeof body !== 'string' ||
			typeof url !== 'string'
		)
			return 'unavailable'
		const target = new URL(url, origin)
		if (
			target.origin !== origin ||
			target.username ||
			target.password ||
			target.pathname.startsWith('//') ||
			target.searchParams.get('authuser') !== person
		)
			return 'unavailable'
		if (!allowIdle && idleSeconds() >= 60) return 'away'
		if (window.isFocused() && window.isVisible() && !window.isMinimized())
			return 'foreground'
		if (!Notification.isSupported()) return 'unavailable'
		const key = person + ':' + id
		const previous = notices.get(key)
		if (previous) return previous.result
		const notice = new Notification({
			title: title.slice(0, 120),
			body: body.slice(0, 300),
			silent: !sound,
		})
		const result = new Promise((resolve) => {
			const timer = setTimeout(() => resolve('unavailable'), 1800)
			const finish = (value) => {
				clearTimeout(timer)
				resolve(value)
			}
			const remove = () => {
				if (notices.get(key)?.notice === notice) notices.delete(key)
			}
			notice.once('show', () => finish('shown'))
			notice.once('failed', () => {
				remove()
				finish('unavailable')
			})
			notice.once('close', remove)
			notice.once('click', () => {
				remove()
				if (accounts.get(window)?.person === person)
					open(window, target.pathname + target.search + target.hash)
			})
		})
		if (notices.size >= 100) {
			const [oldest, entry] = notices.entries().next().value
			notices.delete(oldest)
			entry.notice.close()
		}
		notices.set(key, { notice, window, result })
		notice.show()
		return result
	}
	return {
		badge,
		forget,
		show,
		packageBadge(count) {
			packages = count
			refresh()
		},
	}
}
module.exports = { createAlerts }
