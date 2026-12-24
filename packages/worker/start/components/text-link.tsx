/** @jsxImportSource @emotion/react */
import type { ComponentProps } from 'react'
import { colors, radius, typography } from '#universal/styles/tokens.ts'
import { SiteLink } from './site-link.tsx'

type TextLinkTone = 'primary' | 'muted' | 'prose' | 'inherit'

export type TextLinkProps = ComponentProps<typeof SiteLink> & {
	tone?: TextLinkTone
}

const baseCss = {
	textDecoration: 'none',
	borderRadius: radius.sm,
	'&:hover': { textDecoration: 'underline' },
	'&:focus-visible': {
		outline: `2px solid ${colors.primary}`,
		outlineOffset: '2px',
	},
	// A line of link text is about 20px tall. On touch, an invisible box
	// above and below takes the tap; the layout does not move.
	'@media (pointer: coarse)': {
		position: 'relative' as const,
		'&::after': {
			content: '""',
			position: 'absolute' as const,
			inset: '-0.45rem 0',
		},
	},
}

const toneCss = {
	primary: {
		color: colors.primaryText,
		fontWeight: typography.fontWeight.medium,
	},
	muted: {
		color: colors.textMuted,
		fontSize: typography.fontSize.sm,
	},
	prose: {
		color: colors.primaryText,
		textDecoration: 'underline',
		textDecorationThickness: '1.5px',
		textUnderlineOffset: '3px',
		'&:hover': { color: colors.text },
	},
	/** Takes the surrounding color and weight, for links that are headings. */
	inherit: {
		color: 'inherit',
		// A faint line keeps it recognizable as a link without the color.
		textDecoration: 'underline',
		textDecorationColor: colors.border,
		textDecorationThickness: '1px',
		textUnderlineOffset: '3px',
		'&:hover': { textDecorationColor: 'currentColor' },
	},
} satisfies Record<TextLinkTone, object>

/**
 * An inline text link. Routes through `SiteLink`, so app paths navigate
 * client side and everything else is a plain anchor.
 */
export function TextLink({ tone = 'primary', ...props }: TextLinkProps) {
	return <SiteLink {...props} css={textLinkCss(tone)} />
}

/** The text-link look, for a `<button>` that has to read as a link. */
export function textLinkCss(tone: TextLinkTone = 'primary') {
	return [baseCss, toneCss[tone]]
}
