const titleBarStyles = new Set(['default', 'hidden', 'hiddenInset'])
const menuRoles = new Set([
	'undo',
	'redo',
	'cut',
	'copy',
	'paste',
	'selectAll',
	'reload',
	'togglefullscreen',
])

function displayText(value, limit = 100) {
	if (typeof value !== 'string') return null
	const text = value.trim()
	return text && text.length <= limit && !/\p{Cc}/u.test(text) ? text : null
}

function fallbackName(slug) {
	return slug
		.replace(/(?:^|-)([a-z0-9])/g, (_, initial) => ` ${initial.toUpperCase()}`)
		.trim()
}

function packageIdentifierName(name, slug) {
	return !name || name === slug || /^@[^/]+\//.test(name)
}

function parseDesktopSettings(value) {
	if (!value || typeof value !== 'object') return null
	const settings = {}
	if (value.window && typeof value.window === 'object') {
		const input = value.window
		const window = {}
		for (const [field, min, max] of [
			['width', 320, 2400],
			['height', 240, 1600],
			['minWidth', 320, 2400],
			['minHeight', 240, 1600],
		]) {
			const size = input[field]
			if (Number.isInteger(size) && size >= min && size <= max)
				window[field] = size
		}
		if (typeof input.resizable === 'boolean') window.resizable = input.resizable
		if (titleBarStyles.has(input.titleBarStyle))
			window.titleBarStyle = input.titleBarStyle
		settings.window = window
	}
	if (
		typeof value.backgroundColor === 'string' &&
		/^#[0-9a-f]{6}$/i.test(value.backgroundColor)
	)
		settings.backgroundColor = value.backgroundColor
	if (Array.isArray(value.menu)) {
		settings.menu = value.menu.slice(0, 20).flatMap((item) => {
			if (item?.type === 'separator') return [{ type: 'separator' }]
			if (menuRoles.has(item?.role)) return [{ role: item.role }]
			const label = displayText(item?.label, 80)
			const path = item?.path
			return label &&
				typeof path === 'string' &&
				path.length <= 512 &&
				/^\/(?!\/)[^\s\\\p{Cc}]*$/u.test(path) &&
				!/(?:^|\/)(?:\.|%2e){1,2}(?=\/|$)/i.test(path.split(/[?#]/)[0])
				? [{ label, path }]
				: []
		})
	}
	return settings
}

function packageWindowOptions(app, extra, screen, platform) {
	const settings = parseDesktopSettings(app.desktop)
	const window = settings?.window ?? {}
	const bounds = extra?.size ?? app.bounds
	const display = (
		Number.isFinite(bounds?.x) && Number.isFinite(bounds?.y)
			? screen?.getDisplayMatching?.(bounds)
			: screen?.getPrimaryDisplay?.()
	)?.workArea
	const maxWidth = Math.min(display?.width ?? 2400, 2400)
	const maxHeight = Math.min(display?.height ?? 1600, 1600)
	const minWidth = Math.min(window.minWidth ?? 360, maxWidth)
	const minHeight = Math.min(window.minHeight ?? 280, maxHeight)
	const clamp = (value, min, max) =>
		Math.min(Math.max(Math.round(value), min), max)
	const width = clamp(
		bounds?.width ?? window.width ?? 1100,
		extra?.size && window.minWidth === undefined
			? Math.min(240, maxWidth)
			: minWidth,
		maxWidth,
	)
	const height = clamp(
		bounds?.height ?? window.height ?? 760,
		extra?.size && window.minHeight === undefined
			? Math.min(200, maxHeight)
			: minHeight,
		maxHeight,
	)
	const result = {
		width,
		height,
		minWidth,
		minHeight,
		backgroundColor: settings?.backgroundColor ?? '#ffffff',
	}
	if (window.resizable !== undefined) result.resizable = window.resizable
	if (
		window.titleBarStyle &&
		(window.titleBarStyle !== 'hiddenInset' || platform === 'darwin')
	)
		result.titleBarStyle = window.titleBarStyle
	if (display && Number.isFinite(bounds?.x) && Number.isFinite(bounds?.y)) {
		result.x = clamp(bounds.x, display.x, display.x + display.width - width)
		result.y = clamp(bounds.y, display.y, display.y + display.height - height)
	}
	return result
}

async function readWebManifestName(contents, origin) {
	const document = await contents.executeJavaScriptInIsolatedWorld(1001, [
		{
			code: `({
			origin: location.origin,
			href: document.querySelector('link[rel~="manifest"]')?.href,
		})`,
		},
	])
	if (document?.origin !== origin || !document.href) return null
	const url = new URL(document.href)
	if (url.origin !== origin || url.username || url.password) return null
	const response = await contents.session.fetch(url.href, {
		redirect: 'error',
		credentials: 'include',
		signal: AbortSignal.timeout(5_000),
	})
	if (!response.ok || Number(response.headers.get('content-length')) > 65_536) {
		await response.body?.cancel()
		return null
	}
	let size = 0
	const body = []
	for await (const chunk of response.body ?? []) {
		size += chunk.byteLength
		if (size > 65_536) return null
		body.push(Buffer.from(chunk))
	}
	const manifest = JSON.parse(Buffer.concat(body).toString('utf8'))
	return displayText(manifest?.name) ?? displayText(manifest?.short_name)
}

module.exports = {
	displayText,
	fallbackName,
	packageIdentifierName,
	parseDesktopSettings,
	packageWindowOptions,
	readWebManifestName,
}
