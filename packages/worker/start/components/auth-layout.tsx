import { css, type TokenamiProperties } from '@tokenami/css'
import type { ReactNode, CSSProperties, Ref } from 'react'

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
		<div ref={ref} className={authLayoutClass}>
			{renderLoginVisualPanel(visitor)}
			<div className={authPanelClass}>
				{renderMobileBrand()}
				<div className={authCardClass}>
					<header
						data-rise
						{...css(authHeadCss, { '--rise': '0' } as CSSProperties)}
					>
						<h1>{title}</h1>
						{description && <p>{description}</p>}
					</header>
					{children}
				</div>
				<div className={authCornerClass}>
					<SiteLink href="/">&larr; Back to Kody</SiteLink>
				</div>
			</div>
		</div>
	)
}
const [authLayoutClass] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr) minmax(0, 1fr)',
	'--width': '100%',
	'--max-900_grid-template-columns': '1fr',
})()

const [authPanelClass] = css.compose({
	'--display': 'flex',
	'--flex-direction': 'column',
	'--justify-content': 'center',
	'--gap': 'var(--space_xl)',
	'--padding': 'clamp(var(--space_lg), 4vw, var(--space_2xl))',
	'--position': 'relative',
	'--background-color': 'var(--color_surface)',
	'--max-900_justify-content': 'flex-start',
	/* Was clamp(4.5rem, 12vw, 6rem) to clear the absolutely positioned
		   corner. The corner is hidden at this breakpoint now, so the panel only
		   needs its own breathing room. */
	'--max-900_padding-top': 'clamp(var(--space_xl), 6vw, var(--space_2xl))',
})()

const [authCardClass] = css.compose({
	'--width': 'min(100%, 400px)',
	'--margin-inline': 'auto',
	'--display': 'flex',
	'--flex-direction': 'column',
	'--gap': 'var(--space_lg)',
})()

const authHeadCss: TokenamiProperties = {
	'--{&_h1}_margin': 0,
	'--{&_h1}_font-size': 'clamp(1.9rem, 3vw, 2.3rem)',
	'--{&_h1}_font-weight': 760,
	'--{&_h1}_letter-spacing': '-0.025em',
	'--{&_h1}_line-height': 1.05,
	'--{&_p}_margin': `${spacing.sm} 0 0`,
	'--{&_p}_color': colors.textMuted,

	/* Centred on phones to sit under the centred brand mark; the two-panel
	   desktop layout keeps the heading left-aligned with the form below it. */
	'--max-900_text-align': 'center',
}

const [authCornerClass] = css.compose({
	'--position': 'absolute',
	'--top': 'clamp(1rem, 2.5vw, 1.8rem)',
	'--right': 'clamp(1rem, 2.5vw, 1.8rem)',
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_md)',
	'--font-size': '0.92rem',
	'--{&>a}_color': 'var(--color_text-muted)',
	'--{&>a}_text-decoration': 'none',
	'--{&>a:hover}_color': 'var(--color_text)',
	/*
	 * Gone on phones, where this floated over the top of the card and crowded
	 * the brand. The "back" link is redundant there because `authBrandMobileCss`
	 * puts a real link home inside the card at this breakpoint — which is also
	 * why the corner has to stay on wider screens, where that in-card brand is
	 * `display: none` and the only other one is inside the `aria-hidden` visual
	 * panel at `tabIndex={-1}`. Hiding it there would leave no reachable way
	 * home.
	 */
	'--max-900_display': 'none',
})()
