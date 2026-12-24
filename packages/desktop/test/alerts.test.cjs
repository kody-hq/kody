const assert = require('node:assert/strict')
const { test } = require('node:test')
const { EventEmitter } = require('node:events')
const { createAlerts } = require('../alerts.cjs')

function setup() {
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
				this.emit('show')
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
