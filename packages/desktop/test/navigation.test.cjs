const assert = require('node:assert/strict')
const { test } = require('node:test')
const {
	isAppUrl,
	isBrowserAppLaunch,
	isExternalUrl,
} = require('../navigation.cjs')

test('keeps only the exact production origin inside the app', () => {
	assert.equal(isAppUrl('https://kody.codes/account'), true)
	for (const url of [
		'http://kody.codes',
		'https://kody.codes.evil.test',
		'https://evil.test@kody.codes',
		'file:///etc/passwd',
		'javascript:alert(1)',
		'https://foo.kody.codes',
		'https://kody.codes:8443',
	]) {
		assert.equal(isAppUrl(url), false, url)
	}
})
test('sends only clean Kody app launches to the system browser', () => {
	const path = '/@my-team/packages/shopping-list/open'
	assert.equal(isBrowserAppLaunch('https://kody.codes' + path), true)
	const named = 'https://kody.codes/@my-team/packages/shopping-list%40'
	assert.equal(isBrowserAppLaunch(named + 'weekly-plan/open'), true)
	assert.equal(isBrowserAppLaunch(named + 'a'.repeat(32) + '/open'), true)
	assert.equal(
		isBrowserAppLaunch('http://localhost:5288' + path, 'http://localhost:5288'),
		true,
	)
	for (const url of [
		named + 'a'.repeat(33) + '/open',
		named + 'weekly--plan/open',
		named + 'weekly%40another/open',
		named + 'weekly/open?__kody_embed=1',
		named + '/open',
		'https://kody.codes' + path + '?__kody_embed=1',
		'https://kody.codes' + path + '#account',
		'https://kody.codes' + path + '/approve',
		'https://kody.codes/account',
		'https://other.test' + path,
		'https://username@kody.codes' + path,
		'not a URL',
	])
		assert.equal(isBrowserAppLaunch(url), false, url)
})
test('external links cannot launch arbitrary OS protocols', () => {
	assert.equal(isExternalUrl('https://example.com/docs'), true)
	assert.equal(isExternalUrl('mailto:hello@example.com'), true)
	for (const url of [
		'file:///tmp/app',
		'javascript:alert(1)',
		'kody://run',
		'https://a:b@example.com',
		'not a URL',
	]) {
		assert.equal(isExternalUrl(url), false, url)
	}
})

test('social sign-in can return to the same cookie session without allowing arbitrary navigation', () => {
	const { isNavigationUrl } = require('../navigation.cjs')
	assert.equal(
		isNavigationUrl('https://github.com/login/oauth/authorize'),
		true,
	)
	assert.equal(
		isNavigationUrl('https://accounts.google.com/o/oauth2/v2/auth'),
		true,
	)
	for (const url of [
		'https://accounts.google.com.evil.test',
		'http://github.com/login',
		'https://user@github.com/login',
		'https://example.com',
	])
		assert.equal(isNavigationUrl(url), false)
})
