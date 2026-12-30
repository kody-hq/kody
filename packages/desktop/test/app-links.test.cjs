const { test } = require('node:test')
const assert = require('node:assert/strict')
const { appLinkPath, openInBrowser } = require('../app-links.cjs')

const origin = 'https://kody.codes'

test('app links keep path, query, and hash only for the exact Kody origin', () => {
	assert.equal(
		appLinkPath('https://kody.codes/@kent/pkg?tab=files#readme', origin),
		'/@kent/pkg?tab=files#readme',
	)
	for (const value of [
		'http://kody.codes/account',
		'https://www.kody.codes/account',
		'https://kody.codes.evil.example/account',
		'https://user:pass@kody.codes/account',
		'https://app.kody.run/account',
		'kody://account',
		'not a url',
		undefined,
	])
		assert.equal(appLinkPath(value, origin), null, String(value))
})

test('Open in browser targets the default browser on macOS', async () => {
	const runs = []
	const opened = []
	const deps = {
		app: {
			getApplicationInfoForProtocol: async () => ({
				path: '/Applications/Google Chrome.app',
			}),
		},
		shell: { openExternal: async (url) => opened.push(url) },
		platform: 'darwin',
		run: (command, args, done) => {
			runs.push([command, ...args])
			done(null)
		},
	}
	await openInBrowser('https://kody.codes/account', deps)
	assert.deepEqual(runs, [
		[
			'open',
			'-a',
			'/Applications/Google Chrome.app',
			'https://kody.codes/account',
		],
	])
	assert.deepEqual(opened, [])
	deps.app.getApplicationInfoForProtocol = async () => {
		throw new Error('none')
	}
	await openInBrowser('https://kody.codes/account', deps)
	await openInBrowser('https://kody.codes/docs', { ...deps, platform: 'win32' })
	assert.deepEqual(opened, [
		'https://kody.codes/account',
		'https://kody.codes/docs',
	])
	assert.equal(runs.length, 1)
})

test('the web handoff only opens eligible Kody pages', () => {
	const { desktopPageUrl } = require('../app-links.cjs')
	for (const link of [
		'kody://app/kent/weather',
		'kody://user@open/account',
		'kody://open//example.org/account',
		'kody://open/docs',
		'kody://open/account/export.json',
		'kody://open/@kent/-/auth/start',
		'kody://open/@kent/pkg/raw/main/file',
		'kody://open/account/../login',
		'https://open/account',
	])
		assert.equal(desktopPageUrl(link, origin), null, link)
})

test('long workspace paths still honor browser exclusions and exact routes', () => {
	const { isDesktopPage } = require('../app-link-routes.mjs')
	const path = '/@kent/pkg' + '/dir'.repeat(25000)
	assert.equal(isDesktopPage(path), true)
	assert.equal(isDesktopPage(path + '/raw/main/file'), false)
	assert.equal(isDesktopPage('/account/export.json'), false)
	assert.equal(isDesktopPage('/account/export.json/details'), true)
	assert.equal(isDesktopPage('/accounting'), false)
})
