const { join } = require('node:path')

/**
 * Choose the tray mark for current OS chrome.
 *
 * On Windows, prefer `shouldUseDarkColors`: Electron #52308 leaves
 * `shouldUseDarkColorsForSystemIntegratedUI` wrong after the first theme
 * `updated` (and it never recovers until restart), while `shouldUseDarkColors`
 * tracks live flips. That means a rare custom Apps≠taskbar mismatch can be
 * wrong until Electron fixes the property, but theme changes stay correct.
 *
 * On macOS the two properties match; prefer system-integrated when present.
 */
function trayChromeIsDark(nativeTheme, options = {}) {
	const platform = options.platform ?? process.platform
	if (platform === 'win32') {
		return Boolean(nativeTheme.shouldUseDarkColors)
	}
	if (
		typeof nativeTheme.shouldUseDarkColorsForSystemIntegratedUI === 'boolean'
	) {
		return nativeTheme.shouldUseDarkColorsForSystemIntegratedUI
	}
	return Boolean(nativeTheme.shouldUseDarkColors)
}

// macOS template images cannot express the white face under the black outline.
function createTrayIcon(nativeImage, nativeTheme) {
	const file = trayChromeIsDark(nativeTheme)
		? 'tray-dark.png'
		: 'tray-light.png'
	return nativeImage.createFromPath(join(__dirname, 'assets', file))
}

module.exports = {
	trayChromeIsDark,
	createTrayIcon,
}
