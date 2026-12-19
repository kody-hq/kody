/** @jsxImportSource @emotion/react */
import { tokenami, tokenamiProps } from './tokenami.ts'
import type { ReactNode, CSSProperties, Ref } from 'react'
import { spacing } from '#universal/styles/tokens.ts'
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
		<div ref={ref} {...tokenami(authLayoutCss)}>
			{renderLoginVisualPanel(visitor)}
			<div {...tokenami(authPanelCss)}>
				{renderMobileBrand()}
				<div {...tokenami(authCardCss)}>
					<header
						data-rise
						{...tokenamiProps(authHeadCss, {
							style: { '--rise': '0' } as CSSProperties,
						})}
					>
						<h1>{title}</h1>
						{description && <p>{description}</p>}
					</header>
					{children}
				</div>
				<div {...tokenami(authCornerCss)}>
					<SiteLink href="/">&larr; Back to Kody</SiteLink>
				</div>
			</div>
		</div>
	)
}
const authLayoutCss = {
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr) minmax(0, 1fr)',
	'--width': '100%',
	'--auth_grid-template-columns': '1fr',
} as const

const authPanelCss = {
	'--display': 'flex',
	'--flex-direction': 'column',
	'--justify-content': 'center',
	'--gap': 'var(--spacing_xl)',
	'--padding': `clamp(${spacing.lg}, 4vw, ${spacing['2xl']})`,
	'--position': 'relative',
	'--background-color': 'var(--color_surface)',
	'--auth_justify-content': 'flex-start',
	/* Was clamp(4.5rem, 12vw, 6rem) to clear the absolutely positioned
		   corner. The corner is hidden at this breakpoint now, so the panel only
		   needs its own breathing room. */
	'--auth_padding-top': `clamp(${spacing.xl}, 6vw, ${spacing['2xl']})`,
} as const

const authCardCss = {
	'--width': 'min(100%, 400px)',
	'--margin-inline': 'auto',
	'--display': 'flex',
	'--flex-direction': 'column',
	'--gap': 'var(--spacing_lg)',
} as const

const authHeadCss = {
	'--heading_margin': '0',
	'--heading_font-size': 'clamp(1.9rem, 3vw, 2.3rem)',
	'--heading_font-weight': '760',
	'--heading_letter-spacing': '-0.025em',
	'--heading_line-height': '1.05',
	'--paragraph_margin': `${spacing.sm} 0 0`,
	'--paragraph_color': 'var(--color_textMuted)',
	/* Centred on phones to sit under the centred brand mark; the two-panel
	   desktop layout keeps the heading left-aligned with the form below it. */
	'--auth_text-align': 'center',
} as const

const authCornerCss = {
	'--position': 'absolute',
	'--top': 'clamp(1rem, 2.5vw, 1.8rem)',
	'--right': 'clamp(1rem, 2.5vw, 1.8rem)',
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--spacing_md)',
	'--font-size': '0.92rem',
	'--child-link_color': 'var(--color_textMuted)',
	'--child-link_text-decoration': 'none',
	'--child-link-hover_color': 'var(--color_text)',
	/*
	 * Gone on phones, where this floated over the top of the card and crowded
	 * the brand. The "back" link is redundant there because `authBrandMobileCss`
	 * puts a real link home inside the card at this breakpoint - which is also
	 * why the corner has to stay on wider screens, where that in-card brand is
	 * `display: none` and the only other one is inside the `aria-hidden` visual
	 * panel at `tabIndex={-1}`. Hiding it there would leave no reachable way
	 * home.
	 */
	'--auth_display': 'none',
} as const
