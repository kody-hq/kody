/** @jsxImportSource @emotion/react */
import type { ComponentProps } from 'react'
import type { CSSObject } from '@emotion/react'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { renderIcon } from './icon.tsx'
import { SiteLink } from './site-link.tsx'

export type BackLinkProps = ComponentProps<typeof SiteLink>

/**
 * The "← Parent" link above a detail page's title. Name the place it goes
 * ("Repositories", "Back to credentials"); the arrow is added for you.
 */
export function BackLink({ children, ...props }: BackLinkProps) {
	return (
		<SiteLink {...props} css={backLinkCss}>
			{renderIcon('arrow-left', { size: '1em' })}
			{children}
		</SiteLink>
	)
}

const backLinkCss = {
	display: 'inline-flex',
	alignItems: 'center',
	gap: spacing.xs,
	width: 'fit-content',
	minHeight: '1.5rem',
	fontSize: typography.fontSize.sm,
	fontWeight: typography.fontWeight.medium,
	color: colors.primaryText,
	textDecoration: 'none',
	'&:hover': { color: colors.text },
} satisfies CSSObject
