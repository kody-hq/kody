import { css, type TokenamiProperties } from '@tokenami/css'
import { KodyMark } from './kody-mark.tsx'
import { SiteLink } from './site-link.tsx'
import {
	colors,
	layoutMaxWidths,
	pageGutter,
	spacing,
	transitions,
} from '#universal/styles/tokens.ts'

export type SiteFooterProps = {
	loggedIn: boolean
	loginHref: string
	signupHref: string
}

/**
 * Site footer from the 2026 landing redesign: brand, the tagline voice line,
 * and footer nav. Color scheme follows the system preference.
 */
export function SiteFooter(props: SiteFooterProps) {
	return (
		<footer {...css(footerCss)}>
			<div {...css(footerInnerCss)}>
				<SiteLink href="/" className={brandClass}>
					<KodyMark size={28} />
					<span>Kody</span>
				</SiteLink>
				<p className={taglineClass}>
					{props.loggedIn ? (
						'You\u2019re home'
					) : (
						<>
							Welcome{' '}
							<SiteLink href={props.signupHref} className={taglineLinkClass}>
								home
							</SiteLink>
						</>
					)}
				</p>
				<nav aria-label="Footer" {...css(footerNavCss)}>
					<SiteLink href="/features">Features</SiteLink>
					<SiteLink href="/community">Community</SiteLink>
					<SiteLink href="/discord">Discord</SiteLink>
					<SiteLink href="/docs">Docs</SiteLink>
					<SiteLink href="/use-cases">Use cases</SiteLink>
					<SiteLink href="/pricing">Pricing</SiteLink>
					<SiteLink href="/faq">FAQ</SiteLink>
					<SiteLink href="/about">About</SiteLink>
					<SiteLink href="/brand-guide">Brand</SiteLink>
					<SiteLink href="/contact">Contact</SiteLink>
					<SiteLink href="/support">Support</SiteLink>
					<SiteLink href="/blog">Blog</SiteLink>
					<SiteLink href="/newsletter">Newsletter</SiteLink>
					<SiteLink
						href="https://github.com/kody-hq/kody"
						target="_blank"
						rel="noreferrer noopener"
					>
						GitHub
					</SiteLink>
					<SiteLink href="/privacy">Privacy</SiteLink>
					<SiteLink href="/terms">Terms</SiteLink>
					{props.loggedIn ? (
						<SiteLink href="/account">Account</SiteLink>
					) : (
						<SiteLink href={props.loginHref}>Log in</SiteLink>
					)}
					<SiteLink href="/for/business">For business</SiteLink>
				</nav>
			</div>
		</footer>
	)
}

const footerCss: TokenamiProperties = {
	'--border-top': `1px solid ${colors.border}`,
}

const footerLinkColumnMin = '7.5rem'
/* Stay stacked until the 5-column nav fits beside brand + tagline. */

const footerInnerCss: TokenamiProperties = {
	'--max-width': layoutMaxWidths.extended,
	'--margin-inline': 'auto',
	'--padding-block': spacing.xl,
	'--padding-inline': pageGutter,
	'--display': 'grid',
	'--grid-template-columns': '1fr auto 1fr',
	'--align-items': 'center',
	'--gap': `${spacing.md} ${spacing.xl}`,
	'--font-size': '0.92rem',
	'--color': colors.textMuted,
	'--max-900_grid-template-columns': '1fr',
	'--max-900_justify-items': 'center',
}

const [brandClass] = css.compose({
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--min-height': '44px',
	'--font': '700 1.25rem/1 var(--font_display)',
	'--color': 'var(--color_text)',
	'--text-decoration': 'none',
	'--letter-spacing': '-0.01em',
	'--hover_color': 'var(--color_text)',
})()

/* The tagline is the voice bit of the footer , display face. */
const [taglineClass] = css.compose({
	'--margin': 0,
	'--text-align': 'center',
	'--font-family': 'var(--font_display)',
	'--font-optical-sizing': 'auto',
})()

const [taglineLinkClass] = css.compose({
	'--color': 'var(--color_primary-text)',
	'--font-weight': 600,
	'--text-decoration-thickness': '1.5px',
	'--text-underline-offset': '3px',
	'--hover_color': 'var(--color_text)',
})()

const footerNavCss: TokenamiProperties = {
	/* Wide footer: a two-row, five-column row-major grid, not flex-wrap.
	   Wrapping left the first few links on one row and stacked the rest. */
	'--display': 'grid',
	'--grid-template-columns': 'repeat(5, max-content)',
	'--column-gap': spacing.lg,
	'--row-gap': spacing.xs,
	'--justify-self': 'end',
	'--justify-content': 'end',
	'--{&_a}_color': colors.textMuted,
	'--{&_a}_text-decoration': 'none',
	'--{&_a}_white-space': 'nowrap',

	// Same fast color ease as the header nav , one voice for nav links.
	'--{&_a}_transition': `color ${transitions.fast}`,
	'--{&_a:hover}_color': colors.text,

	/* Stacked footer: wrap into as many columns as the inner measure holds
	   instead of one 10-row ladder or a nowrap row that clips. auto-fit with
	   min(100%, …) collapses to a single column before it overflows. */
	'--max-900_display': 'grid',
	'--max-900_width': '100%',
	'--max-900_grid-template-columns': `repeat(auto-fit, minmax(min(100%, ${footerLinkColumnMin}), max-content))`,
	'--max-900_justify-self': 'center',
	'--max-900_justify-content': 'center',
	'--max-900_column-gap': spacing.lg,
	'--max-900_row-gap': spacing.xs,
	'--max-900_{&_a}_display': 'flex',
	'--max-900_{&_a}_align-items': 'center',
	'--max-900_{&_a}_min-height': '44px',
	'--max-900_{&_a}_padding': `${spacing.sm} ${spacing.md}`,
}
