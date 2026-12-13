const assert = require('node:assert/strict')
const { test } = require('node:test')
const { publisherMatches } = require('../scripts/verify-windows-publisher.cjs')

test('matches common names and full distinguished names as the installed updater does', () => {
	const subject = 'CN=Kody, O=Kody LLC, L=Denver, C=US'
	assert.equal(publisherMatches('Kody', subject), true)
	assert.equal(publisherMatches('O=Kody LLC, C=US, CN=Kody', subject), true)
})

test('rejects incomplete or mismatched publisher identities', () => {
	for (const [publisher, subject] of [
		['CN=Kody, O=Other LLC', 'CN=Kody, O=Kody LLC'],
		['Other', 'CN=Kody, O=Kody LLC'],
		[undefined, undefined],
		['', 'CN=Kody'],
		['Kody', ''],
	]) {
		assert.equal(publisherMatches(publisher, subject), false)
	}
})

test('handles quoted certificate names without shell interpolation', () => {
	const subject = 'CN="Kody, Inc.", O=Kody LLC'
	assert.equal(publisherMatches('Kody, Inc.', subject), true)
	assert.equal(publisherMatches('O=Kody LLC, CN="Kody, Inc."', subject), true)
})
