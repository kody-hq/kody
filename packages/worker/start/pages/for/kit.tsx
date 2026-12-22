/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import type { CSSProperties, ReactNode } from 'react'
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

/** The page `h1`, from the audience registry so social images match it. */
export function ForHero(props: {
	slug: ForAudienceSlug
	lead: ReactNode
	/** Primary button label. */
	action: string
	/** The page's signature visual. */
	visual: ReactNode
	/** Overlapping illustrations use the space to the right of the title. */
	layout?: 'split' | 'stack' | 'overlap'
}) {
	const audience = audienceFor(props.slug)
	const split = (props.layout ?? 'split') === 'split'
	return (
		<header css={[wrapCss, heroCss, split ? heroSplitCss : heroStackCss]}>
			<div
				css={[
					heroCopyCss,
					props.layout === 'stack' && wideIntroCss,
					props.layout === 'overlap' && overlapIntroCss,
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
			<div css={heroVisualCss}>{props.visual}</div>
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
	/** First-person request in the reader's words. Shown and copied. */
	prompt: string
}) {
	const audience = audienceFor(props.slug)
	const related = forAudiences.filter(
		(other) =>
			other.category === audience.category && other.slug !== audience.slug,
	)
	return (
		<section css={panelBandCss}>
			<div css={[wrapCss, sectionCss, closeCss]}>
				<h2 css={sectionTitleCss}>{props.title}</h2>
				<blockquote css={promptCss}>{props.prompt}</blockquote>
				<div css={actionsCss}>
					<CopyTextButton
						variant="pill"
						value={`${props.prompt}\n\nBuild this with Kody, my agents' cloud. If Kody is not connected yet, read https://kody.codes/auth.md and help me connect it first. Ask me what you need to know, start with one small piece I can use today, and check with me before sending anything to other people.`}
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
	'& > [data-button]:first-child': {
		background: 'var(--for-accent)',
		borderColor: 'transparent',
		color: 'var(--for-paper)',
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
const sectionHeadCss: CSSObject = {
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
const ledgerCss: CSSObject = { display: 'grid', gap: spacing.xl }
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
		'& > h2': { gridRow: '1 / 3' },
		'& > nav': { gridColumn: '1 / -1', marginTop: spacing.lg },
	},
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
