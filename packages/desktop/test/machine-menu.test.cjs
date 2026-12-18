const assert = require('node:assert/strict')
const { test } = require('node:test')
const {
	createMachineMenuQueue,
	isMachinePanelOpen,
} = require('../machine-menu.cjs')

test('machine commands preserve panel filters and fragments on the same route', () => {
	const origin = 'https://kody.example'
	const path = '/@jane/-/execution-contexts'
	const open = (url) => isMachinePanelOpen(url, origin, path)
	assert.equal(open(origin + path), true)
	assert.equal(open(origin + path + '?status=online#machine'), true)
	assert.equal(open(origin + path + '#machine'), true)
	assert.equal(open(origin + path + '/ec_mac'), false)
	assert.equal(open(origin + '/@acme/-/execution-contexts'), false)
	assert.equal(open('https://other.example' + path), false)
	assert.equal(open(''), false)
})

test('native menu commands stay in order and never transfer to another registration', () => {
	const menu = createMachineMenuQueue()
	menu.push('ec_old', 'pause')
	menu.push('ec_mac', 'resume')
	menu.push('ec_mac', 'logs')
	assert.equal(menu.take('ec_mac'), 'resume')
	assert.equal(menu.take('ec_mac'), 'logs')
	assert.equal(menu.take('ec_mac'), null)
	assert.equal(menu.take('ec_old'), null)
})
