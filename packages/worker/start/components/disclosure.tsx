/** @jsxImportSource @emotion/react */
import type { ComponentProps, ReactNode } from 'react'
import { disclosureCss } from '#universal/styles/style-primitives.ts'
import { colors, typography } from '#universal/styles/tokens.ts'
import { stackCss, type SpaceToken } from './layout.tsx'

export type DisclosureProps = Omit<
	ComponentProps<'details'>,
	'children' | 'title'
> & {
	/** The always-visible label. Say what opening it reveals. */
	summary: ReactNode
	children: ReactNode
	/** `muted` for secondary detail such as "How this works". */
	tone?: 'primary' | 'muted'
	/** Gap between the revealed children. Default `md`. */
	gap?: SpaceToken
}

/**
 * Progressive disclosure on a native `details`: the label stays in view and
 * the content opens below it. Works before hydration and with find-in-page.
 * Use it for secondary forms, long explanations, and rarely used settings;
 * keep the main action of a panel outside it.
 */
export function Disclosure({
	summary,
	children,
	tone = 'primary',
	gap = 'md',
	...detailsProps
}: DisclosureProps) {
	return (
		<details
			css={[
				disclosureCss,
				tone === 'muted' && {
					'& > summary': {
						color: colors.textMuted,
						fontSize: typography.fontSize.sm,
					},
				},
			]}
			{...detailsProps}
		>
			<summary>{summary}</summary>
			<div css={stackCss(gap)}>{children}</div>
		</details>
	)
}
