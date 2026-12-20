import { css } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import {
	descriptionCss,
	pageEyebrowCss,
	pageTitleCss,
} from '#universal/styles/style-primitives.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { renderIcon } from '../components/icon.tsx'
import { KodyMark } from '../components/kody-mark.tsx'
import { SiteLink } from '../components/site-link.tsx'

export type GuestConnection = {
	redirectTo: string
	claimUrl: string
	expiresAt: string
}

/** `Nov 4, 11:24 PM MT` in Kody's home time zone. */
function formatGuestDeadline(iso: string) {
	const formatted = new Intl.DateTimeFormat('en-US', {
		timeZone: 'America/Denver',
		month: 'short',
		day: 'numeric',
		hour: 'numeric',
		minute: '2-digit',
	}).format(new Date(iso))
	return `${formatted} MT`
}

function displayClaimUrl(url: string) {
	return url.replace(/^https?:\/\//, '')
}

export function OAuthAuthorizeConnectionHeader(props: {
	clientLabel: string
	heading?: string
}) {
	const initial = props.clientLabel.trim().charAt(0).toUpperCase() || '?'
	return (
		<header {...css(headerCss)}>
			<div {...css(iconRowCss)} data-testid="oauth-authorize-icons">
				<span {...clientIconProps} aria-hidden="true">
					{initial}
				</span>
				<span {...css(linkGlyphCss)} aria-hidden="true">
					{renderIcon('link', { size: '1.1rem' })}
				</span>
				<SiteLink href="/" {...kodyIconProps} aria-label="Kody home">
					<KodyMark size={30} title="" />
				</SiteLink>
			</div>
			<span {...css(pageEyebrowCss)}>Kody secure connection</span>
			<h1 {...titleProps}>
				{props.heading ??
					`${props.clientLabel} wants to connect to your Kody account`}
			</h1>
		</header>
	)
}

export function OAuthAuthorizeSignedOutChoices(props: {
	clientLabel: string
	loginHref: string
	signupHref: string
	disabled: boolean
	tryingOut: boolean
	onTryItOut?: (() => void) | undefined
}) {
	return (
		<section {...css(choicesCss)} data-testid="oauth-authorize-choices">
			<Button
				href={props.loginHref}
				variant="primary"
				size="md"
				{...css(fullWidthLinkCss)}
				data-testid="oauth-authorize-login"
			>
				Log in
			</Button>
			<Button
				href={props.signupHref}
				variant="secondary"
				size="md"
				{...css(fullWidthLinkCss)}
				data-testid="oauth-authorize-signup"
			>
				Sign up
			</Button>
			{props.onTryItOut ? (
				<>
					<div role="separator" {...css(dividerCss)}>
						<span>or</span>
					</div>
					<div {...css(tryBoxCss)}>
						<Button
							type="button"
							data-testid="oauth-authorize-try-it-out"
							disabled={props.disabled}
							onClick={props.onTryItOut}
							variant="secondary"
							size="md"
							{...css(tryButtonCss)}
						>
							{props.tryingOut ? 'Setting up...' : 'Try it out'}
						</Button>
						<p {...css(tryLineCss)}>
							No account needed. Full access for 24 hours, then claim it to keep
							everything.
						</p>
					</div>
					<p className={mutedLineClass}>
						<span {...css(inlineIconCss)}>{renderIcon('message')}</span>
						<span>
							When you're ready to keep it, just tell {props.clientLabel} to
							claim your account.
						</span>
					</p>
				</>
			) : null}
		</section>
	)
}

export function OAuthAuthorizeGuestConnected(props: {
	clientLabel: string
	connection: GuestConnection
}) {
	const deadline = formatGuestDeadline(props.connection.expiresAt)
	return (
		<section
			{...css(connectedCss)}
			data-testid="oauth-authorize-guest-connected"
		>
			<span {...css(checkBadgeCss)} aria-hidden="true">
				{renderIcon('check', { size: '1.6rem' })}
			</span>
			<h1 {...titleProps}>You're connected</h1>
			<Button
				href={props.connection.redirectTo}
				variant="primary"
				size="md"
				reloadDocument
				{...css(fullWidthLinkCss)}
				data-testid="oauth-authorize-guest-return"
			>
				Return to {props.clientLabel}
			</Button>
			<div {...css(claimBoxCss)} data-guest-claim-link="">
				<span {...css(claimLabelCss)}>Your claim link</span>
				<div {...css(claimRowCss)}>
					<code
						{...css(claimUrlCss)}
						data-testid="oauth-authorize-guest-claim-url"
					>
						{displayClaimUrl(props.connection.claimUrl)}
					</code>
					<CopyTextButton
						value={props.connection.claimUrl}
						variant="secondary"
						size="sm"
						idleLabel="Copy"
						ariaLabel="Copy claim link"
					/>
				</div>
				<p {...css(deadlineCss)}>Full access until {deadline}</p>
				<p className={mutedLineClass}>
					<span {...css(inlineIconCss)}>{renderIcon('message')}</span>
					<span>
						Or just tell {props.clientLabel} when you're ready to claim your
						account.
					</span>
				</p>
			</div>
			<ul {...css(checkListCss)}>
				<li className={checkItemClass}>
					<span {...checkItemIconProps}>{renderIcon('check')}</span>
					<span>Claim before {deadline} to keep everything you make.</span>
				</li>
				<li className={checkItemClass}>
					<span {...checkItemIconProps}>{renderIcon('check')}</span>
					<span>
						Claiming keeps this same connection. No need to reconnect or log in
						again.
					</span>
				</li>
			</ul>
		</section>
	)
}

export function OAuthAuthorizeDisconnectFooter(props: { clientLabel: string }) {
	return (
		<p {...footerProps} data-testid="oauth-authorize-footer">
			You can disconnect {props.clientLabel} anytime from your Kody account.
		</p>
	)
}

const headerCss = {
	'--display': 'grid',
	'--justify-items': 'center',
	'--gap': spacing.sm,
	'--text-align': 'center',
}
const iconRowCss = {
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--margin-bottom': spacing.xs,
}
const iconWellCss = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--width': '3rem',
	'--height': '3rem',
	'--border-radius': radius.lg,
	'--border': `1px solid ${colors.border}`,
	'--background-color': colors.surface,
	'--color': colors.text,
}
const clientIconProps = css(iconWellCss, {
	'--font-weight': typography.fontWeight.semibold,
	'--font-size': typography.fontSize.lg,
})
const kodyIconProps = css(iconWellCss, {
	'--text-decoration': 'none',
	'--hover_text-decoration': 'none',
	'--hover_border-color': colors.primary,
})
const linkGlyphCss = { '--display': 'inline-flex', '--color': colors.textMuted }
const titleProps = css(pageTitleCss, { '--text-align': 'center' })
const choicesCss = { '--display': 'grid', '--gap': spacing.sm }
const fullWidthLinkCss = { '--width': '100%' }
const dividerCss = {
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--color': colors.textMuted,
	'--font-size': typography.fontSize.sm,
	'--{&::before,&::after}_content': '""',
	'--{&::before,&::after}_flex': 1,
	'--{&::before,&::after}_border-top': `1px solid ${colors.border}`,
}
const tryBoxCss = {
	'--display': 'grid',
	'--gap': spacing.sm,
	'--padding': spacing.md,
	'--border-radius': radius.lg,
	'--border': `1px solid ${colors.primarySoft}`,
	'--background-color': colors.primarySoftest,
}
const tryButtonCss = { '--width': '100%' }
const tryLineCss = {
	'--margin': 0,
	'--color': colors.text,
	'--font-size': typography.fontSize.sm,
	'--text-align': 'center',
}
const [mutedLineClass] = css.compose({
	'--margin': 0,
	'--display': 'flex',
	'--align-items': 'flex-start',
	'--justify-content': 'center',
	'--gap': 'var(--space_xs)',
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
})()
const inlineIconCss = {
	'--display': 'inline-flex',
	'--flex-shrink': 0,
	'--margin-top': spacing.xs,
}
const connectedCss = {
	'--display': 'grid',
	'--justify-items': 'center',
	'--gap': spacing.md,
	'--text-align': 'center',
}
const checkBadgeCss = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--width': '3rem',
	'--height': '3rem',
	'--border-radius': '999px',
	'--background-color': colors.primarySoft,
	'--color': colors.primary,
}
const claimBoxCss = {
	'--width': '100%',
	'--display': 'grid',
	'--gap': spacing.sm,
	'--padding': spacing.md,
	'--border-radius': radius.lg,
	'--border': `1px solid ${colors.border}`,
	'--background-color': colors.surface,
	'--text-align': 'left',
}
const claimLabelCss = {
	'--font-size': typography.fontSize.sm,
	'--font-weight': typography.fontWeight.medium,
	'--color': colors.text,
}
const claimRowCss = {
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--min-width': '0',
}
const claimUrlCss = {
	'--flex': 1,
	'--min-width': '0',
	'--padding': `${spacing.xs} ${spacing.sm}`,
	'--border-radius': radius.md,
	'--border': `1px solid ${colors.border}`,
	'--font-family': typography.fontFamilyMono,
	'--font-size': typography.fontSize.sm,
	'--overflow-wrap': 'anywhere',
}
const deadlineCss = {
	'--margin': 0,
	'--font-size': typography.fontSize.sm,
	'--font-weight': typography.fontWeight.medium,
	'--color': colors.text,
}
const checkListCss = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': spacing.xs,
	'--width': '100%',
	'--text-align': 'left',
}
const [checkItemClass] = css.compose({
	'--display': 'flex',
	'--gap': 'var(--space_sm)',
	'--align-items': 'flex-start',
	'--color': 'var(--color_text)',
	'--font-size': 'var(--size_sm)',
})()
const checkItemIconProps = css(inlineIconCss, { '--color': colors.primary })
const footerProps = css(descriptionCss, {
	'--margin': 0,
	'--text-align': 'center',
	'--color': colors.textMuted,
	'--font-size': typography.fontSize.sm,
})
