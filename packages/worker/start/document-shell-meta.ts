/** Shared by the rendered shell and its value-free hydration diagnostics. */
export const documentCharset = 'utf-8'
/** `cover` reaches under notches and rounded corners; global CSS pads for them. */
export const documentViewport =
	'width=device-width, initial-scale=1, viewport-fit=cover'
/** Theme-color metas use suppressHydrationWarning: extensions rewrite content. */
export const documentThemeColors = {
	light: { content: '#e6e8ea', media: '(prefers-color-scheme: light)' },
	dark: { content: '#111417', media: '(prefers-color-scheme: dark)' },
} as const
