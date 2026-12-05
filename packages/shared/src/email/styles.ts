export const colors = {
	canvas: '#eef1f0',
	card: '#ffffff',
	border: '#dfe4e2',
	text: '#22262b',
	muted: '#5c6570',
	accent: '#12813f',
	accentText: '#ffffff',
}

export const fontStack =
	"'Wix Madefor Text', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
export const displayFontStack =
	"'Bricolage Grotesque', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
export const monoFontStack =
	'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

export const bodyStyle = `margin: 0 0 16px; font-family: ${fontStack}; font-size: 16px; line-height: 1.6; color: ${colors.text};`
export const quoteStyle = `margin: 0 0 16px; padding: 12px 16px; border-left: 3px solid ${colors.accent}; font-family: ${fontStack}; font-size: 16px; line-height: 1.6; color: ${colors.text};`
export const codeStyle = `margin: 0 0 16px; padding: 12px 16px; border: 1px solid ${colors.border}; border-radius: 8px; font-family: ${monoFontStack}; font-size: 13px; line-height: 1.5; color: ${colors.text}; white-space: pre-wrap; word-break: break-word;`
