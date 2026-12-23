/**
 * Camera and microphone for the Kody shell's own pages (Chat photos, videos,
 * voice and live broadcasts). Only the shell's top frame may ask, only for
 * audio or video capture, and on macOS the system prompt decides: a denied
 * system answer denies the page too, so Chat can say what to fix.
 */
const captureTypes = new Set(['audio', 'video'])
const systemTypes = { audio: 'microphone', video: 'camera' }

/** The capture kinds a media request asks for, or null if it is not one. */
function requestedCapture(details) {
	const types = Array.isArray(details?.mediaTypes) ? details.mediaTypes : []
	if (!types.length || !types.every((type) => captureTypes.has(type)))
		return null
	return types
}

/**
 * Resolves true when the shell page may capture. `stillShellPage` rechecks
 * the requesting page after each system prompt. `systemPreferences` is
 * Electron's; on other platforms the OS has no separate app-level prompt.
 */
async function allowShellMedia({
	details,
	isShellPage,
	stillShellPage = () => true,
	platform = process.platform,
	systemPreferences,
}) {
	const types = details?.isMainFrame && isShellPage && requestedCapture(details)
	if (!types) return false
	if (platform !== 'darwin' || !systemPreferences) return true
	for (const type of types) {
		const kind = systemTypes[type]
		const status = systemPreferences.getMediaAccessStatus(kind)
		if (status === 'granted') continue
		if (status === 'denied' || status === 'restricted') return false
		if (!(await systemPreferences.askForMediaAccess(kind))) return false
		// The page may navigate or close while macOS asks.
		if (!stillShellPage()) return false
	}
	return true
}

/**
 * Synchronous permission checks (permissions.query, device labels): granted
 * only when macOS already allows the device, so pages see the real state.
 */
function shellMediaGranted({
	mediaType,
	platform = process.platform,
	systemPreferences,
}) {
	if (platform !== 'darwin' || !systemPreferences) return true
	const kinds = systemTypes[mediaType]
		? [systemTypes[mediaType]]
		: Object.values(systemTypes)
	return kinds.some(
		(kind) => systemPreferences.getMediaAccessStatus(kind) === 'granted',
	)
}

module.exports = { allowShellMedia, requestedCapture, shellMediaGranted }
