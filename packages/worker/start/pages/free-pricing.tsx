/* oxlint-disable kody-custom/prefer-spacing-tokens -- faithful port of the approved Free pricing design, whose spacing is viewport-relative. */
/** @jsxImportSource @emotion/react */
import { Global, type CSSObject } from '@emotion/react'
import { SiteLink } from '../components/site-link.tsx'
import { publicAsset } from '../public-assets.ts'
import { kodyLogoOutlinedSvgMarkup } from '../brand/kody-logo.ts'

/**
 * Free pricing page, built from Astra's approved design (Dec 28, 2026).
 * A sky with clouds, a huge bold "Free" with an orange asterisk, one line on
 * who it is for, unlimited organizations and members, one Get started action,
 * and the limits note at the bottom. No plan cards, no enterprise CTA.
 */

const ink = '#182f46'
const star = '#fb632e'
const display = "'Bricolage Grotesque', Arial, sans-serif"
const body = "'Wix Madefor Text', Arial, sans-serif"

/* The site header, footer, and mobile app tabs belong to the old shell. */
const hideSiteChromeCss: CSSObject = {
	'[data-app-frame]:has([data-free-pricing]) > .site-header, [data-app-frame]:has([data-free-pricing]) > [data-site-footer], [data-app-frame]:has([data-free-pricing]) [data-app-tabs]':
		{ display: 'none' },
}

const pageCss: CSSObject = {
	margin: 0,
	background: '#fffdf7',
	color: ink,
	colorScheme: 'light',
	font: `500 16px/1.5 ${body}`,
	minHeight: '100svh',
	display: 'flex',
	flexDirection: 'column',
	position: 'relative',
	isolation: 'isolate',
	'& a': { color: 'inherit', textDecoration: 'none', fontWeight: 700 },
	'& a:focus-visible': {
		outline: '3px solid #1655b3',
		outlineOffset: 6,
	},
}

const skyCss: CSSObject = {
	position: 'absolute',
	inset: 0,
	overflow: 'hidden',
	zIndex: -1,
	background: 'linear-gradient(#b5dffa, #d8efff 44%, #fffdf7 89%)',
}

const cloudCss: CSSObject = {
	position: 'absolute',
	width: 'min(36vw, 64vh)',
	height: 'auto',
}

const cloudLeftCss: CSSObject = { ...cloudCss, left: '-4%', top: '26%' }
const cloudRightCss: CSSObject = {
	...cloudCss,
	right: '-6%',
	top: '13%',
	transform: 'scaleX(-1)',
}

const birdsCss: CSSObject = {
	position: 'absolute',
	left: '14%',
	top: '28%',
	width: 'clamp(60px, 7vw, 130px)',
	color: '#486b84',
}

const headerCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	justifyContent: 'space-between',
	padding: 'clamp(22px, 3.9vh, 48px) 5vw',
	'& .logo svg': { display: 'block', width: 116, height: 'auto' },
	'& .login': { padding: '10px 6px' },
	'& .login:hover': { textDecoration: 'underline', textUnderlineOffset: 4 },
}

const mainCss: CSSObject = {
	textAlign: 'center',
	flex: 1,
	display: 'flex',
	flexDirection: 'column',
	justifyContent: 'center',
	alignItems: 'center',
	padding: '36px 14px 6vh',
}

const headingCss: CSSObject = {
	margin: 0,
	font: `800 min(26vw, 40vh, 430px)/.84 ${display}`,
	letterSpacing: '-.028em',
	position: 'relative',
	left: '-.04em',
	marginBottom: '.06em',
	color: ink,
	'& .star': {
		position: 'absolute',
		width: '.255em',
		height: '.255em',
		left: '101%',
		top: '.055em',
		transform: 'rotate(13deg)',
	},
}

const starCss: CSSObject = { color: star, display: 'block' }

const whoCss: CSSObject = {
	margin: 0,
	font: `700 clamp(24px, 2.5vw, 42px)/1.14 ${display}`,
	letterSpacing: '-.032em',
	textWrap: 'balance',
}

const includesCss: CSSObject = {
	margin: 0,
	fontSize: 'clamp(17px, 1.48vw, 24px)',
	letterSpacing: '-.025em',
	marginTop: 9,
	color: '#334f66',
}

const startCss: CSSObject = {
	display: 'inline-flex',
	alignItems: 'center',
	justifyContent: 'center',
	gap: 16,
	borderRadius: 40,
	background: ink,
	color: 'white',
	padding: '16px 27px',
	marginTop: 'clamp(25px, 3.7vh, 44px)',
	fontSize: 17,
	letterSpacing: '-.02em',
	'&&': { color: 'white' },
	'&:hover': { background: '#295378' },
}

const footerCss: CSSObject = {
	padding: '20px 24px clamp(34px, 6vh, 88px)',
	textAlign: 'center',
	fontSize: 15,
	lineHeight: 1.55,
	color: '#455e70',
	'& .star': {
		height: 18,
		width: 18,
		margin: '0 auto 13px',
		transform: 'rotate(13deg)',
	},
	'& p': { maxWidth: 610, margin: 'auto', textWrap: 'balance' },
}

const shortDesktopCss: CSSObject = {
	'@media (min-width: 701px) and (max-height: 820px)': {
		'& header': { paddingBlock: 18 },
		'& main': { paddingBlock: '18px 30px' },
		'& footer': { paddingBlock: '12px 28px' },
	},
}

const mobileCss: CSSObject = {
	'@media (max-width: 700px)': {
		'& header': { padding: '20px 6%' },
		'& header .logo svg': { width: 96 },
		'& main': { padding: '62px 12px 40px' },
		'& h1': { fontSize: '36vw', marginBottom: '.145em', left: '-.085em' },
		'& .who': { maxWidth: '14em', fontSize: 'clamp(23px, 6.7vw, 30px)' },
		'& .includes': { fontSize: 'clamp(16px, 4.25vw, 20px)' },
		'& .start': { padding: '14px 24px', fontSize: 16 },
		'& .cloud-left': { width: '55vw', left: '-25%', top: '14%' },
		'& .cloud-right': { width: '54vw', right: '-26%', top: '37%' },
		'& .birds': { top: '13%', left: '21%', width: 58 },
		'& footer': { fontSize: 14, padding: '24px 6% 36px' },
		'& footer p': { maxWidth: '29em' },
	},
}

function Star({ className }: { className?: string }) {
	return (
		<svg
			className={className ? `star ${className}` : 'star'}
			css={starCss}
			aria-hidden="true"
			viewBox="0 0 100 100"
		>
			<path
				stroke="currentColor"
				strokeWidth="17"
				d="M50 0v100M6.7 25l86.6 50M6.7 75l86.6-50"
			/>
		</svg>
	)
}

export function FreePricingPage({ isSignedIn }: { isSignedIn: boolean }) {
	return (
		<div css={[pageCss, shortDesktopCss, mobileCss]} data-free-pricing="">
			<Global styles={hideSiteChromeCss} />
			<div className="sky" css={skyCss} aria-hidden="true">
				<img
					className="cloud-left"
					css={cloudLeftCss}
					src={publicAsset('/images/pricing/free-cloud-left.webp')}
					width={1080}
					height={1440}
					alt=""
				/>
				<img
					className="cloud-right"
					css={cloudRightCss}
					src={publicAsset('/images/pricing/free-cloud-right.webp')}
					width={1080}
					height={1440}
					alt=""
				/>
				<svg
					className="birds"
					css={birdsCss}
					viewBox="0 0 100 65"
					fill="none"
					stroke="currentColor"
					strokeWidth="2.5"
					strokeLinecap="round"
				>
					<path d="M3 32q10-1 16 6 3-10 14-13M46 9q7-1 13 5 3-8 11-10M70 50q6-2 11 2 2-7 9-9" />
				</svg>
			</div>
			<header css={headerCss}>
				<SiteLink className="logo" href="/" aria-label="Kody home">
					<span
						css={{ display: 'block' }}
						dangerouslySetInnerHTML={{
							__html: kodyLogoOutlinedSvgMarkup(ink),
						}}
					/>
				</SiteLink>
				{isSignedIn ? (
					<SiteLink className="login" href="/account">
						Account
					</SiteLink>
				) : (
					<SiteLink className="login" href="/login">
						Log in
					</SiteLink>
				)}
			</header>
			<main css={mainCss}>
				<h1 css={headingCss}>
					Free
					<Star />
				</h1>
				<p className="who" css={whoCss}>
					For individuals and most businesses.
				</p>
				<p className="includes" css={includesCss}>
					Unlimited organizations and members.
				</p>
				<SiteLink
					className="start"
					css={startCss}
					href={isSignedIn ? '/account' : '/signup'}
				>
					Get started{' '}
					<svg
						width="21"
						height="21"
						viewBox="0 0 24 24"
						aria-hidden="true"
						fill="none"
						stroke="currentColor"
						strokeWidth="2.2"
						strokeLinecap="round"
						strokeLinejoin="round"
					>
						<path d="M3 12h17m-7-7 7 7-7 7" />
					</svg>
				</SiteLink>
			</main>
			<footer css={footerCss} aria-label="Usage limits and future pricing">
				<Star />
				<p>
					Kody’s usage limits are high enough that most people won’t reach them.
					If you do, we’ll reach out. Pricing may change as Kody grows, but we
					plan to always keep a generous free tier.
				</p>
			</footer>
		</div>
	)
}
