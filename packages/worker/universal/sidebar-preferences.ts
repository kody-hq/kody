export type SidebarPreferences = {
	dismissedNavigationWelcome?: Array<string>
	files?: {
		view: 'columns' | 'icons' | 'list' | 'gallery'
		/** Someone picked `view` by hand, so a phone does not swap it for its own default. */
		viewChosen?: boolean
		thumbnailSize: number
		columnWidth: number
		columnWidths: Array<number>
	}
	mode: 'compact' | 'auto' | 'show'
	explorer: { width: number; hidden: boolean }
	viewport: number
}
export const sidebarDefaults: SidebarPreferences = {
	mode: 'auto',
	explorer: { width: 232, hidden: false },
	viewport: 1440,
}
export const fileColumnWidth = { min: 180, max: 480, reset: 220 }
export function clampFileColumnWidth(value: unknown) {
	return typeof value === 'number' && Number.isFinite(value)
		? Math.max(fileColumnWidth.min, Math.min(fileColumnWidth.max, value))
		: fileColumnWidth.reset
}
export const fileColumnDepth = 16
/** Widths by column depth, like Finder: a column keeps its width as folders change in it. */
export function parseFileColumnWidths(value: unknown) {
	return Array.isArray(value)
		? value.slice(0, fileColumnDepth).map(clampFileColumnWidth)
		: []
}
export const cookieName = 'kody-sidebar'
export function parseSidebarPreferences(cookies: string): SidebarPreferences {
	try {
		const value = cookies
			.split(';')
			.map((part) => part.trim())
			.find((part) => part.startsWith(`${cookieName}=`))
			?.slice(cookieName.length + 1)
		if (!value) return sidebarDefaults
		const parsed = JSON.parse(decodeURIComponent(value))
		return {
			...(Array.isArray(parsed.dismissedNavigationWelcome)
				? {
						dismissedNavigationWelcome: parsed.dismissedNavigationWelcome
							.filter(
								(name: unknown) =>
									typeof name === 'string' && name.length <= 64,
							)
							.slice(-8),
					}
				: {}),
			...(parsed.files &&
			['columns', 'icons', 'list', 'gallery'].includes(parsed.files.view)
				? {
						files: {
							view: parsed.files.view,
							...(parsed.files.viewChosen === true ? { viewChosen: true } : {}),
							thumbnailSize:
								typeof parsed.files.thumbnailSize === 'number' &&
								Number.isFinite(parsed.files.thumbnailSize)
									? Math.max(84, Math.min(220, parsed.files.thumbnailSize))
									: 132,
							columnWidth: clampFileColumnWidth(parsed.files.columnWidth),
							columnWidths: parseFileColumnWidths(parsed.files.columnWidths),
						},
					}
				: {}),
			mode:
				parsed.mode === 'compact' || parsed.mode === 'show'
					? parsed.mode
					: 'auto',
			explorer: {
				width:
					typeof parsed.explorer?.width === 'number' &&
					Number.isFinite(parsed.explorer.width)
						? Math.max(180, Math.min(360, parsed.explorer.width))
						: 232,
				hidden: parsed.explorer?.hidden === true,
			},
			viewport:
				typeof parsed.viewport === 'number' && Number.isFinite(parsed.viewport)
					? Math.max(0, parsed.viewport)
					: 1440,
		}
	} catch {
		return sidebarDefaults
	}
}
