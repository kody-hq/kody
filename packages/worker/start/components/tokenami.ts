import { createCss } from '@tokenami/css'
import type { CSSProperties } from 'react'

export const css = createCss(null, { escapeSpecialChars: false })

type TokenamiStyle = Parameters<typeof css>[0]

export function tokenami(...styles: Array<TokenamiStyle>) {
	const result = css(...styles)
	return { ...result, style: result.style as CSSProperties }
}

export function tokenamiProps(
	styles: TokenamiStyle,
	{ className, style }: { className?: string; style?: CSSProperties },
) {
	const result = tokenami(styles)
	return {
		style: { ...result.style, ...style },
		className:
			[result.className, className].filter(Boolean).join(' ') || undefined,
	}
}

export function reactStyle(style?: CSSProperties): TokenamiStyle {
	return style as TokenamiStyle
}
