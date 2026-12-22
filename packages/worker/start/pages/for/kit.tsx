/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import type { CSSProperties, ReactNode } from 'react'
import { publicAsset } from '../../public-assets.ts'
import { Button } from '../../components/button.tsx'
import { CopyTextButton } from '../../components/copy-text-button.tsx'
import { SiteLink } from '../../components/site-link.tsx'
import {
	findForAudience,
	forAudienceHref,
	forAudiences,
	type ForAudienceSlug,
} from '#universal/for-audiences.ts'
import {
	layoutMaxWidths,
	pageGutter,
} from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'

/**
 * Shared frame for `/for/*` audience pages: palette, type scale, calls to
 * action, the software ledger, and the close. Everything between the hero and
 * the close belongs to the page, so each audience gets its own story.
 */

/** `[light, dark]`. Both must clear 4.5:1 as text on `--for-paper`. */
type ThemePair = readonly [light: string, dark: string]

export type ForPalette = {
	/** Links, numerals, and emphasis. */
	accent: ThemePair
	/** Page background. */
	paper: ThemePair
	/** Raised panels. */
	panel: ThemePair
}

function themed([light, dark]: ThemePair) {
	return `light-dark(${light}, ${dark})`
}

export function ForPage(props: { palette: ForPalette; children: ReactNode }) {
	return (
		<article
			css={pageCss}
			style={
				{
					'--for-accent': themed(props.palette.accent),
					'--for-paper': themed(props.palette.paper),
					'--for-panel': themed(props.palette.panel),
				} as CSSProperties
			}
		>
			{props.children}
		</article>
	)
}

function onboardingHref(slug: ForAudienceSlug) {
	return `/onboarding?utm_source=kody.codes&utm_medium=for-page&utm_campaign=${slug}`
}

function audienceFor(slug: ForAudienceSlug) {
	const audience = findForAudience(slug)
	if (!audience) throw new Error(`Unknown /for audience: ${slug}`)
	return audience
}

type HeroProps = {
	slug: ForAudienceSlug
	lead: string
	action: string
} & (
	| {
			layout: 'cinema' | 'tableau' | 'landscape'
			backdrop: { src: string; alt: string; position?: string }
			visual?: ReactNode
	  }
	| {
			layout?: 'split' | 'stack' | 'overlap' | 'stage' | 'panorama'
			visual: ReactNode
	  }
)

/** The page h1 comes from the audience registry so social images match it. */
export function ForHero(props: HeroProps) {
	const audience = audienceFor(props.slug)
	const { layout = 'split' } = props
	const copy = (
		<div
			css={[
				heroCopyCss,
				(layout === 'stack' || layout === 'panorama') && wideIntroCss,
				layout === 'overlap' && overlapIntroCss,
			]}
		>
			<p css={audienceCss}>Kody for {audience.name}</p>
			<h1 css={heroTitleCss}>{audience.headline}</h1>
			<div css={heroIntroCss}>
				<p css={heroLeadCss}>{props.lead}</p>
				<div css={actionsCss}>
					<Button size="lg" href={onboardingHref(props.slug)}>
						{props.action}
					</Button>
				</div>
			</div>
		</div>
	)
	if (props.layout === 'tableau') {
		return (
			<header
				css={tableauCss}
				style={{ backgroundImage: `url("${publicAsset(props.backdrop.src)}")` }}
			>
				<div css={[wrapCss, heroCss, heroSplitCss]}>
					<div css={litCopyCss}>{copy}</div>
					<div css={heroVisualCss}>{props.visual}</div>
				</div>
			</header>
		)
	}
	if (props.layout === 'cinema' || props.layout === 'landscape') {
		const landscape = props.layout === 'landscape'
		const { src, alt, position } = props.backdrop
		return (
			<header css={cinemaCss}>
				<div css={[backdropCss, landscape && landscapeBackdropCss]}>
					<img
						src={publicAsset(src)}
						alt={alt}
						style={{ objectPosition: position }}
						fetchPriority="high"
					/>
				</div>
				<div css={[wrapCss, filmTitleCss, landscape && landscapeTitleCss]}>
					{copy}
				</div>
				{props.visual ? (
					<div css={[wrapCss, foregroundCss]}>{props.visual}</div>
				) : null}
			</header>
		)
	}
	const split = layout === 'split' || layout === 'stage'
	return (
		<header
			css={[
				layout === 'stage' && stageCss,
				layout === 'panorama' && panoramaCss,
			]}
		>
			<div css={[wrapCss, heroCss, split ? heroSplitCss : heroStackCss]}>
				{copy}
				<div css={[heroVisualCss, layout === 'panorama' && wideVisualCss]}>
					{props.visual}
				</div>
			</div>
		</header>
	)
}

/** A titled band. Pass `wide` children freely; the band owns the gutters. */
export function ForSection(props: {
	title: ReactNode
	lead?: ReactNode
	/** `panel` fills the band with the panel color, edge to edge. */
	tone?: 'paper' | 'panel'
	children: ReactNode
}) {
	return (
		<section css={props.tone === 'panel' ? panelBandCss : undefined}>
			<div css={[wrapCss, sectionCss]}>
				<div css={sectionHeadCss}>
					<h2 css={sectionTitleCss}>{props.title}</h2>
					{props.lead ? <p css={sectionLeadCss}>{props.lead}</p> : null}
				</div>
				{props.children}
			</div>
		</section>
	)
}

export type ForLedgerRow = {
	/** The product, or a category when no single product fits. */
	name: string
	/** Published price with its unit, exactly as the vendor states it. */
	price?: string
	/** What people buy it for. */
	job: string
	/** What they get instead. */
	instead: string
}

/** What the audience stops renting, and the core services that stay. */
export function ForLedger(props: {
	rows: ReadonlyArray<ForLedgerRow>
	keep: ReadonlyArray<string>
	/** One sentence on what the kept services still do. */
	keepNote: string
	sources: ReadonlyArray<{ label: string; href: string }>
}) {
	return (
		<div css={ledgerCss}>
			<ul css={ledgerListCss}>
				{props.rows.map((row) => (
					<li key={row.name} css={ledgerRowCss}>
						<div>
							<h3 css={ledgerNameCss}>{row.name}</h3>
							{row.price ? <p css={ledgerPriceCss}>{row.price}</p> : null}
						</div>
						<p css={ledgerJobCss}>{row.job}</p>
						<p css={ledgerInsteadCss}>{row.instead}</p>
					</li>
				))}
			</ul>
			<div css={keepCss}>
				<h3 css={keepTitleCss}>Keep what already works</h3>
				<ul css={keepListCss}>
					{props.keep.map((name) => (
						<li key={name}>{name}</li>
					))}
				</ul>
				<p>{props.keepNote}</p>
				<h3 css={keepTitleCss}>What Kody already does</h3>
				<p>
					Kody already handles storage, permissions and schedules. Tell your AI
					agent what you want to happen. Kody keeps the software running after
					you close the chat.
				</p>
			</div>
			<p css={sourcesCss}>
				Prices checked in December 2026.{' '}
				{props.sources.map((source, index) => (
					<span key={source.href}>
						{index > 0 ? ', ' : null}
						<a href={source.href} target="_blank" rel="noreferrer noopener">
							{source.label}
						</a>
					</span>
				))}
				.
			</p>
		</div>
	)
}

/** Final call to action: a prompt the reader can hand to their own agent. */
export function ForClose(props: {
	slug: ForAudienceSlug
	title: string
	/** How the first request grows into software for the rest of the job. */
	growth: string
	/** First-person request in the reader's words. Shown and copied. */
	prompt: string
	requirements: string
	testCase: string
}) {
	const instructions = [
		'Build this as reusable software with Kody. If Kody isn’t connected, read https://kody.codes/auth.md and help me connect it. Check what Kody already provides and reuse what fits.',
		props.requirements,
		'Ask me only for missing decisions and inputs that affect this first version. Confirm which data you can use. Use the least access needed and never ask me to paste secrets into chat. If a connection is missing, use clearly labeled sample data and tell me what remains unconnected.',
		'Build a private working version first. Keep live records unchanged, schedules off and outgoing messages in preview until I approve the exact actions, recipients and timing.',
		props.testCase,
		'Show me the result, what you tested and what still needs my input. Explain how to run it again, change a rule in plain English and turn it off.',
	]
	const audience = audienceFor(props.slug)
	const related = forAudiences.filter(
		(other) =>
			other.category === audience.category && other.slug !== audience.slug,
	)
	return (
		<section css={panelBandCss}>
			<div css={[wrapCss, sectionCss, closeCss]}>
				<div css={closeIntroCss}>
					<h2 css={sectionTitleCss}>{props.title}</h2>
					<p css={sectionLeadCss}>{props.growth}</p>
				</div>
				<div css={requestCss}>
					<blockquote css={promptCss}>{props.prompt}</blockquote>
					<details>
						<summary>Review the full prompt</summary>
						{instructions.map((paragraph) => (
							<p key={paragraph}>{paragraph}</p>
						))}
					</details>
				</div>
				<div css={actionsCss}>
					<CopyTextButton
						variant="pill"
						value={[props.prompt, ...instructions].join('\n\n')}
						idleLabel="Copy this for your agent"
						copiedLabel="Copied! Paste it into your agent"
					/>
					<Button
						size="lg"
						variant="secondary"
						href={onboardingHref(props.slug)}
					>
						Get started with Kody
					</Button>
				</div>
				<nav aria-label="Related pages" css={relatedCss}>
					<span>Also for</span>
					{related.map((other) => (
						<SiteLink key={other.slug} href={forAudienceHref(other.slug)}>
							{other.name}
						</SiteLink>
					))}
				</nav>
			</div>
		</section>
	)
}

const pageCss: CSSObject = {
	'--for-line': 'color-mix(in oklab, var(--color-text) 16%, transparent)',
	background: 'var(--for-paper)',
	color: colors.text,
	fontFamily: typography.fontFamily,
	lineHeight: 1.6,
	overflowX: 'clip',
	'& :where(h1, h2, h3, h4, p, ul, ol, dl, dd, blockquote, figure)': {
		margin: 0,
	},
	'& :where(ul, ol)': { padding: 0, listStyle: 'none' },
	'& :where(h1, h2, h3, h4)': {
		fontFamily: 'var(--font-display)',
		textWrap: 'balance',
	},
	'& :where(p)': { textWrap: 'pretty' },
	'@media (prefers-reduced-motion: reduce)': {
		'& *, & *::before, & *::after': {
			animation: 'none !important',
			transition: 'none !important',
		},
	},
}

/** Site-width container, for page sections that build their own band. */
export const wrapCss: CSSObject = {
	maxWidth: layoutMaxWidths.extended,
	marginInline: 'auto',
	paddingInline: pageGutter,
	boxSizing: 'border-box',
	width: '100%',
}

const rise = keyframes({
	from: { transform: 'translateY(12px)', opacity: 0.65 },
})
// Keep the image in its own layer. The text stays on a dark exposure
// even when a bright subject moves behind the edge of the scrim.
const litCopyCss: CSSObject = {
	color: '#fff',
	'& p': { color: '#f5f6f8', textShadow: '0 1px 5px #0008' },
	'--action-bg': '#fff',
	'--action-fg': '#10151c',
}
const tableauCss: CSSObject = {
	position: 'relative',
	isolation: 'isolate',
	backgroundSize: 'cover',
	backgroundPosition: 'center right',
	backgroundColor: '#0b101a',
	'&::before': {
		content: '""',
		position: 'absolute',
		inset: 0,
		zIndex: -1,
		background:
			'linear-gradient(90deg, #060910eb 0%, #060910b0 38%, transparent 65%)',
	},
	'@media (max-width:900px)': {
		backgroundPosition: '65% bottom',
		'&::before': {
			background: 'linear-gradient(#060910f0, #060910bd 35%,transparent 65%)',
		},
	},
}
const cinemaCss: CSSObject = {
	'--film-height': 'clamp(20rem, 80vw, 32rem)',
	position: 'relative',
	isolation: 'isolate',
	background: '#090e16',
	display: 'grid',
	gridTemplateColumns: 'minmax(0,1fr)',
}
const fadeScene = keyframes({ from: { opacity: 1 }, to: { opacity: 0.38 } })
const backdropCss: CSSObject = {
	'@supports (animation-timeline:view())': {
		'@media (min-width:801px)': {
			animation: `${fadeScene} linear both`,
			animationTimeline: 'view()',
			animationRange: 'exit 25% exit 100%',
		},
	},
	position: 'absolute',
	inset: 0,
	zIndex: -1,
	overflow: 'hidden',
	'& img': {
		position: 'absolute',
		right: 0,
		top: 0,
		width: '78%',
		height: '100%',
		objectFit: 'cover',
		maskImage: 'linear-gradient(to right, transparent, black 42%)',
	},
	'&::after': {
		content: '""',
		position: 'absolute',
		inset: 0,
		background:
			'linear-gradient(90deg,#080d16ed 0%,#080d16c9 36%,#080d1666 55%,transparent 74%),linear-gradient(0deg,#080d16c9,transparent 29%)',
	},
	'@media (max-width: 800px)': {
		height: 'var(--film-height)',
		'& img': { width: '100%', maskImage: 'none' },
		'&::after': { background: 'linear-gradient(transparent 45%,#090e16 100%)' },
	},
}
// A low horizon keeps the whole upper frame clear for a wide establishing shot.
const landscapeBackdropCss: CSSObject = {
	'@media (min-width: 801px)': {
		'& img': { width: '100%', maskImage: 'none' },
		'&::after': {
			background:
				'linear-gradient(0deg, #050a12 0%, rgb(4 9 17 / .87) 22%, rgb(4 9 17 / .58) 41%, transparent 74%)',
		},
	},
}
const landscapeTitleCss: CSSObject = {
	'@media (min-width: 801px)': {
		alignItems: 'end',
		minHeight: 'clamp(42rem, 89svh, 62rem)',
		paddingBottom: spacing['2xl'],
		'& > div': {
			maxWidth: 'none',
			gridTemplateColumns: 'minmax(0,1.35fr) minmax(0,1fr)',
			columnGap: '7%',
			alignContent: 'end',
		},
		'& > div > p': { alignSelf: 'end' },
		'& h1': {
			fontSize: 'clamp(3.1rem,5.7vw,5.5rem)',
			lineHeight: 1.02,
			textShadow: '0 3px 22px #03060c99',
		},
		'& > div > div': { gridArea: '1/2/3/3', alignSelf: 'end' },
		'& > div > div > p': { fontSize: 'clamp(1rem,1.4vw,1.17rem)' },
	},
}
const filmTitleCss: CSSObject = {
	...litCopyCss,
	display: 'grid',
	alignItems: 'center',
	minHeight: 'clamp(36rem, 79svh, 54rem)',
	paddingBlock: `calc(${spacing['2xl']} * 1.6)`,
	'& > div': { maxWidth: 'min(48%, 35rem)' },
	'& h1': { fontSize: 'clamp(3rem, 5.8vw, 5.1rem)', lineHeight: 0.99 },
	'& p:first-child': { maxWidth: '32rem' },
	'@media (max-width: 800px)': {
		minHeight: 0,
		paddingTop: `calc(var(--film-height) - ${spacing['2xl']})`,
		paddingBottom: spacing.xl,
		'& > div': { maxWidth: '38rem' },
		'& h1': { fontSize: 'clamp(2.55rem, 8vw, 4rem)' },
	},
}
const foregroundCss: CSSObject = {
	position: 'relative',
	paddingBottom: spacing.xl,
	color: '#f5f6f8',
}
const stageCss: CSSObject = {
	position: 'relative',
	isolation: 'isolate',
	background:
		'radial-gradient(ellipse 48% 70% at 73% 40%, color-mix(in oklab, var(--for-accent) 19%, var(--for-paper)), transparent),linear-gradient(153deg, var(--for-paper) 30%, var(--for-panel))',
	'&::before': {
		content: '""',
		position: 'absolute',
		inset: 0,
		zIndex: -1,
		background:
			'linear-gradient(122deg, transparent 46%, light-dark(#ffffff63,#ffffff08) 56%,transparent 75%)',
	},
	'& > div': { minHeight: 'min(80svh, 52rem)' },
	'@media (max-width:900px)': {
		background:
			'radial-gradient(ellipse 80% 40% at 50% 74%, color-mix(in oklab, var(--for-accent) 20%, var(--for-paper)), transparent)',
	},
}
const panoramaCss: CSSObject = {
	'& > div': { paddingBottom: 0 },
}
const wideVisualCss: CSSObject = {
	width: '100vw',
	marginInline: 'calc(50% - 50vw)',
}
const heroCss: CSSObject = {
	display: 'grid',
	gap: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2))`,
	paddingTop: `clamp(${spacing.xl}, 5vw, calc(${spacing.xl} * 2.5))`,
	paddingBottom: `clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} * 2))`,
}
const heroSplitCss: CSSObject = {
	alignItems: 'center',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.1fr)',
	'@media (max-width: 900px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const heroStackCss: CSSObject = { gridTemplateColumns: 'minmax(0, 1fr)' }
const heroCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	justifyItems: 'start',
	maxWidth: '44rem',
}
const overlapIntroCss: CSSObject = {
	'@media (min-width: 1180px)': { maxWidth: '49%' },
}
const wideIntroCss: CSSObject = {
	'@media (min-width: 960px)': {
		maxWidth: 'none',
		gridTemplateColumns: 'minmax(0, 1.18fr) minmax(0, 1fr)',
		columnGap: '6%',
		alignContent: 'center',
		'& > div': { gridArea: '1 / 2 / 3 / 3', alignSelf: 'center' },
		'& > p': { alignSelf: 'end' },
	},
}
const heroIntroCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	animation: `${rise} .55s cubic-bezier(.2,.7,.2,1) backwards`,
}
const heroVisualCss: CSSObject = {
	minWidth: 0,
	animation: `${rise} .65s cubic-bezier(.2,.7,.2,1) backwards`,
}
const audienceCss: CSSObject = {
	fontWeight: 600,
	fontSize: '.95rem',
	color: 'var(--for-accent)',
}
const heroTitleCss: CSSObject = {
	fontSize: 'clamp(2.35rem, 5.6vw, 4.45rem)',
	overflowWrap: 'anywhere',
	fontWeight: 720,
	lineHeight: 1,
	letterSpacing: '-0.025em',
}
const heroLeadCss: CSSObject = {
	fontSize: 'clamp(1.1rem, 1.6vw, 1.25rem)',
	lineHeight: 1.55,
	maxWidth: '36rem',
	color: colors.textMuted,
}
const actionsCss: CSSObject = {
	alignItems: 'center',
	'& > [data-button]:first-child': {
		background: 'var(--action-bg,var(--for-accent))',
		borderColor: 'transparent',
		color: 'var(--action-fg,var(--for-paper))',
		transition: 'box-shadow .2s, translate .2s',
		'&:hover': {
			translate: '0 -2px',
			boxShadow:
				'0 5px 14px color-mix(in oklab, var(--for-accent) 20%, transparent)',
		},
		'&:active': { translate: 'none', boxShadow: 'none' },
	},
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.md,
}
const panelBandCss: CSSObject = { background: 'var(--for-panel)' }
const sectionCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
	paddingBlock: `clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} * 2))`,
}
const comeIntoView = keyframes({
	from: { translate: '0 1.4rem', opacity: 0.86 },
})
const sectionHeadCss: CSSObject = {
	'@supports (animation-timeline: view())': {
		animation: `${comeIntoView} linear both`,
		animationTimeline: 'view()',
		animationRange: 'entry 0% entry 95%',
	},
	display: 'grid',
	gap: spacing.md,
	maxWidth: '44rem',
}
const sectionTitleCss: CSSObject = {
	fontSize: 'clamp(2rem, 4vw, 3.1rem)',
	fontWeight: 700,
	lineHeight: 1.06,
	letterSpacing: '-0.03em',
}
const sectionLeadCss: CSSObject = {
	fontSize: '1.12rem',
	maxWidth: '38rem',
	color: colors.textMuted,
}
const ledgerCss: CSSObject = {
	display: 'grid',
	gap: spacing.xl,
	'@media (min-width:1100px)': {
		gridTemplateColumns: 'minmax(0, 2.6fr) minmax(0, 1fr)',
		columnGap: '6%',
		'& > div': { position: 'sticky', top: '16svh', alignSelf: 'start' },
		'& > p': { gridColumn: 1 },
	},
}
const ledgerListCss: CSSObject = { borderTop: '1px solid var(--for-line)' }
const ledgerRowCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, .9fr) minmax(0, 1fr) minmax(0, 1.5fr)',
	gap: `${spacing.sm} ${spacing.xl}`,
	paddingBlock: spacing.lg,
	borderBottom: '1px solid var(--for-line)',
	'@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const ledgerNameCss: CSSObject = {
	fontSize: '1.2rem',
	fontWeight: 650,
	lineHeight: 1.3,
}
const ledgerPriceCss: CSSObject = {
	fontSize: '.92rem',
	color: colors.textMuted,
}
const ledgerJobCss: CSSObject = { color: colors.textMuted }
const ledgerInsteadCss: CSSObject = {
	position: 'relative',
	paddingLeft: spacing.xl,
	fontWeight: 550,
	'&::before': {
		content: '""',
		position: 'absolute',
		left: 0,
		top: '.45em',
		width: '1.1em',
		height: '.7em',
		background: 'var(--for-accent)',
		clipPath:
			'polygon(0 42%, 78% 42%, 55% 10%, 63% 0, 100% 50%, 63% 100%, 55% 90%, 78% 58%, 0 58%)',
	},
}
const keepCss: CSSObject = {
	paddingBlock: spacing.lg,
	borderTop: '2px solid var(--for-accent)',
	display: 'grid',
	gap: spacing.md,
	'& > p': { maxWidth: '42rem', color: colors.textMuted },
}
const keepTitleCss: CSSObject = { fontSize: '1.2rem', fontWeight: 650 }
const keepListCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: `${spacing.xs} ${spacing.lg}`,
	fontWeight: 600,
	color: 'var(--for-accent)',
}
const sourcesCss: CSSObject = {
	fontSize: '.85rem',
	color: colors.textMuted,
	'& a': { color: 'inherit' },
}
const closeCss: CSSObject = {
	gap: spacing.xl,
	'@media (min-width: 1000px)': {
		gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 3fr)',
		columnGap: '6%',
		'& > div:first-child': { gridRow: '1 / 3' },
		'& > nav': { gridColumn: '1 / -1', marginTop: spacing.lg },
	},
}
const closeIntroCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.md,
}
const requestCss: CSSObject = {
	minWidth: 0,
	'& details': { marginTop: spacing.md, overflowWrap: 'anywhere' },
	'& summary': {
		cursor: 'pointer',
		width: 'fit-content',
		color: 'var(--for-accent)',
		fontWeight: 600,
	},
	'& details p': { marginTop: spacing.md, lineHeight: 1.55 },
}
const promptCss: CSSObject = {
	maxWidth: '46rem',
	fontSize: 'clamp(1.1rem, 1.5vw, 1.3rem)',
	lineHeight: 1.5,
}
const relatedCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: `${spacing.sm} ${spacing.lg}`,
	paddingTop: spacing.lg,
	borderTop: '1px solid var(--for-line)',
	fontSize: '.95rem',
	color: colors.textMuted,
	'& a': { color: colors.text, textUnderlineOffset: '.2em' },
}
