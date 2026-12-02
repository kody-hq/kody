/** @jsxImportSource @emotion/react */
import type { ReactNode, CSSProperties, Ref } from 'react'
import type { CSSObject } from '@emotion/react'
import { colors, spacing } from '#universal/styles/tokens.ts'
import {
	renderLoginVisualPanel,
	renderMobileBrand,
	type AuthVisitor,
} from '../pages/login-sections.tsx'
import { SiteLink } from './site-link.tsx'
export function AuthLayout({
	title,
	description,
	children,
	ref,
	visitor,
}: {
	title: string
	description?: string
	children: ReactNode
	ref?: Ref<HTMLDivElement>
	visitor?: AuthVisitor
}) {
	return (
		<div ref={ref} css={authLayoutCss}>
			{renderLoginVisualPanel(visitor)}
			<div css={authPanelCss}>
				{renderMobileBrand()}
				<div css={authCardCss}>
					<header
						data-rise
						style={{ '--rise': '0' } as CSSProperties}
						css={authHeadCss}
					>
						<h1>{title}</h1>
						{description && <p>{description}</p>}
					</header>
					{children}
				</div>
				<div css={authCornerCss}>
					<SiteLink href="/">&larr; Back to Kody</SiteLink>
				</div>
			</div>
		</div>
	)
}
const mobileMq = '@media (max-width: 900px)'
const authLayoutCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
	width: '100%',
	[mobileMq]: {
		gridTemplateColumns: '1fr',
	},
}

const authPanelCss: CSSObject = {
	display: 'flex',
	flexDirection: 'column' as const,
	justifyContent: 'center',
	gap: spacing.xl,
	padding: `clamp(${spacing.lg}, 4vw, ${spacing['2xl']})`,
	position: 'relative' as const,
	backgroundColor: colors.surface,
	[mobileMq]: {
		justifyContent: 'flex-start',
		/* Was clamp(4.5rem, 12vw, 6rem) to clear the absolutely positioned
		   corner. The corner is hidden at this breakpoint now, so the panel only
		   needs its own breathing room. */
		paddingTop: `clamp(${spacing.xl}, 6vw, ${spacing['2xl']})`,
	},
}

const authCardCss: CSSObject = {
	width: 'min(100%, 400px)',
	marginInline: 'auto',
	display: 'flex',
	flexDirection: 'column' as const,
	gap: spacing.lg,
}

const authHeadCss: CSSObject = {
	'& h1': {
		margin: 0,
		fontSize: 'clamp(1.9rem, 3vw, 2.3rem)',
		fontWeight: 760,
		letterSpacing: '-0.025em',
		lineHeight: 1.05,
	},
	'& p': {
		margin: `${spacing.sm} 0 0`,
		color: colors.textMuted,
	},
	/* Centred on phones to sit under the centred brand mark; the two-panel
	   desktop layout keeps the heading left-aligned with the form below it. */
	[mobileMq]: {
		textAlign: 'center' as const,
	},
}

const authCornerCss: CSSObject = {
	position: 'absolute' as const,
	top: 'clamp(1rem, 2.5vw, 1.8rem)',
	right: 'clamp(1rem, 2.5vw, 1.8rem)',
	display: 'flex',
	alignItems: 'center',
	gap: spacing.md,
	fontSize: '0.92rem',
	'& > a': {
		color: colors.textMuted,
		textDecoration: 'none',
	},
	'& > a:hover': { color: colors.text },
	/*
	 * Gone on phones, where this floated over the top of the card and crowded
	 * the brand. The "back" link is redundant there because `authBrandMobileCss`
	 * puts a real link home inside the card at this breakpoint — which is also
	 * why the corner has to stay on wider screens, where that in-card brand is
	 * `display: none` and the only other one is inside the `aria-hidden` visual
	 * panel at `tabIndex={-1}`. Hiding it there would leave no reachable way
	 * home.
	 */
	[mobileMq]: { display: 'none' },
}
