const { test } = require('node:test')
const assert = require('node:assert/strict')
const { trayChromeIsDark } = require('../tray-icon.cjs')

test('macOS prefers system chrome and Windows follows the live app theme', () => {
	for (const [
		platform,
		shouldUseDarkColors,
		shouldUseDarkColorsForSystemIntegratedUI,
		expected,
	] of [
		['darwin', false, true, true],
		['darwin', true, false, false],
		['darwin', true, undefined, true],
		['win32', true, false, true],
		['win32', false, true, false],
	]) {
		const theme = {
			shouldUseDarkColors,
			shouldUseDarkColorsForSystemIntegratedUI,
		}
		assert.equal(trayChromeIsDark(theme, { platform }), expected, platform)
	}
})
