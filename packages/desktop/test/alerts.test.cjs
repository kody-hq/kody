const assert = require('node:assert/strict')
const { test } = require('node:test')
const { EventEmitter } = require('node:events')
const { createAlerts } = require('../alerts.cjs')

function setup({ defer = false } = {}) {
	const badges = [],
		opened = [],
		shown = []
	const person = 'a'.repeat(64)
	const window = {
		isFocused: () => false,
		isVisible: () => true,
		isMinimized: () => false,
	}
	const url =
		'/@team/-/chat?room=one&focus=thread-1-message-2&authuser=' + person
	const input = {
		person,
		id: '1',
		deadline: Date.now() + 3000,
		title: 'Kody Chat',
		body: 'New message',
		sound: true,
		url,
	}
	const alerts = createAlerts({
		origin: 'https://kody.codes',
		setBadge: (n) => badges.push(n),
		open: (w, path) => opened.push([w, path]),
		idleSeconds: () => 0,
		Notification: class extends EventEmitter {
			static isSupported() {
				return true
			}
			constructor(data) {
				super()
				this.data = data
			}
			close() {
				this.emit('close')
			}
			show() {
				shown.push(this)
				if (!defer) this.emit('show')
			}
		},
	})
	alerts.badge(window, person, 3)
	return { badges, opened, shown, alerts, window, input }
}
test('notifications focus the original window and keep the account and thread target', async () => {
	const { shown, opened, alerts, window, input } = setup()
	assert.equal(await alerts.show(window, input), 'shown')
	assert.equal(await alerts.show(window, input), 'shown')
	assert.equal(shown.length, 1)
	assert.equal(shown[0].data.silent, false)
	shown[0].emit('click')
	assert.deepEqual(opened, [[window, input.url]])
})
test('the foreground toast owns focus, unsafe links and stale accounts never open', async () => {
	const { shown, opened, alerts, window, input } = setup()
	assert.equal(
		await alerts.show(window, {
			...input,
			url: 'https://example.com' + input.url,
		}),
		'unavailable',
	)
	assert.equal(
		await alerts.show(window, { ...input, url: '/account' }),
		'unavailable',
	)
	window.isFocused = () => true
	assert.equal(await alerts.show(window, input), 'foreground')
	assert.equal(shown.length, 0)
	window.isVisible = () => false
	await alerts.show(window, { ...input, sound: false })
	assert.equal(shown[0].data.silent, true)
	alerts.forget(window)
	shown[0].emit('click')
	assert.deepEqual(opened, [])
})
test('Dock badge counts each person once alongside installed apps', () => {
	const { badges, alerts, window, input } = setup()
	const other = {}
	alerts.packageBadge(4)
	alerts.badge(other, input.person, 3)
	assert.equal(badges.at(-1), 7)
	alerts.badge(window, input.person, 1)
	assert.equal(badges.at(-1), 5)
	alerts.badge(other, 'b'.repeat(64), 2)
	assert.equal(badges.at(-1), 7)
	alerts.forget(window)
	assert.equal(badges.at(-1), 6)
	alerts.forget(other)
	assert.equal(badges.at(-1), 4)
})
test('closing the latest window cannot restore a stale unread count', () => {
	const { alerts, badges, window, input } = setup()
	const second = {}
	alerts.badge(second, input.person, 0)
	alerts.forget(second)
	assert.equal(badges.at(-1), 0)
	alerts.badge(window, input.person, 2)
	assert.equal(badges.at(-1), 2)
})
test('expired alerts never display and same-account links keep other notices', async () => {
	const { alerts, window, input, shown, opened } = setup()
	assert.equal(
		await alerts.show(window, { ...input, deadline: Date.now() - 1 }),
		'unavailable',
	)
	assert.equal(shown.length, 0)
	await alerts.show(window, input)
	alerts.navigate(window, input.url)
	shown[0].emit('click')
	assert.equal(opened.length, 1)
	await alerts.show(window, { ...input, id: '2' })
	alerts.navigate(window, '/login')
	shown[1].emit('click')
	assert.equal(opened.length, 1)
})

test('an unconfirmed native banner closes before push fallback', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
	const { alerts, shown, window, input } = setup({ defer: true })
	const result = alerts.show(window, { ...input, deadline: 1200 })
	const close = t.mock.method(shown[0], 'close')
	t.mock.timers.tick(200)
	assert.equal(await result, 'unavailable')
	assert.equal(close.mock.callCount(), 1)
	shown[0].emit('show')
	assert.equal(close.mock.callCount(), 2)
})
