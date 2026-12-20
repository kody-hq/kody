import { css, type TokenamiProperties } from '@tokenami/css'
import type { ComponentProps } from 'react'
import { SiteLink } from './site-link.tsx'

type TextLinkTone = 'primary' | 'muted' | 'prose'

export type TextLinkProps = ComponentProps<typeof SiteLink> & {
	tone?: TextLinkTone
}

const toneCss = {
	primary: {
		'--color': 'var(--color_primary-text)',
		'--font-weight': 'var(--weight_medium)',
	},
	muted: {
		'--color': 'var(--color_text-muted)',
		'--font-size': 'var(--size_sm)',
	},
	prose: {
		'--color': 'var(--color_primary-text)',
		'--text-decoration': 'underline',
		'--text-decoration-thickness': '1.5px',
		'--text-underline-offset': '3px',
		'--hover_color': 'var(--color_text)',
	},
} satisfies Record<TextLinkTone, TokenamiProperties>

const textLink = css.compose({
	'--text-decoration': 'none',
	'--border-radius': 'var(--radius_sm)',
	'--hover_text-decoration': 'underline',
	'--focus-visible_outline': '2px solid var(--color_primary)',
	'--focus-visible_outline-offset': '2px',
	variants: { tone: toneCss },
})

/**
 * An inline text link. Routes through `SiteLink`, so app paths navigate
 * client side and everything else is a plain anchor.
 */
export function TextLink({ tone = 'primary', ...props }: TextLinkProps) {
	const [className, style] = textLink({ tone }, props)
	return <SiteLink {...props} className={className} style={style} />
}

/** The text-link look, for a `<button>` that has to read as a link. */
export function textLinkCss(
	tone: TextLinkTone = 'primary',
): TokenamiProperties {
	return textLink({ tone })[1]
}
