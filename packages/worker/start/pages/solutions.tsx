/** @jsxImportSource @emotion/react */
import type { CSSObject } from '@emotion/react'
import { SiteLink } from '../components/site-link.tsx'
import { publicAsset } from '../public-assets.ts'
import { solutionGroups } from '#universal/solutions.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import {
	layoutMaxWidths,
	pageGutter,
} from '#universal/styles/style-primitives.ts'

const covers = {
	companies: 'startups',
	teams: 'marketing',
	builders: 'game-developers',
	agencies: 'freelancers',
	trades: 'landscapers',
	local: 'small-business',
	creators: 'musicians',
}

export function SolutionsPage() {
	return (
		<article css={directoryCss}>
			<header css={introCss}>
				<h1>What could you build with Kody?</h1>
				<p>
					Find a job you do by hand. Give the starter prompt to your AI agent,
					then tell it what you’d change.
				</p>
			</header>
			<nav aria-label="Solution categories" css={jumpCss}>
				{solutionGroups.map((group) => (
					<SiteLink key={group.id} href={'#' + group.id}>
						{group.label}
					</SiteLink>
				))}
			</nav>
			{solutionGroups.map((group) => (
				<section
					key={group.id}
					id={group.id}
					aria-labelledby={group.id + '-title'}
					css={sectionCss}
				>
					<div css={coverCss}>
						<img
							src={publicAsset('/images/for/' + covers[group.id] + '.webp')}
							alt=""
							loading={group.id === 'companies' ? 'eager' : 'lazy'}
						/>
						<h2 id={group.id + '-title'}>{group.label}</h2>
					</div>
					<ul css={linksCss}>
						{group.items.map((item) => (
							<li key={item.href}>
								<SiteLink href={item.href}>
									<strong>{item.name}</strong>
									<span>{item.summary}</span>
								</SiteLink>
							</li>
						))}
					</ul>
				</section>
			))}
		</article>
	)
}

const directoryCss: CSSObject = {
	maxWidth: layoutMaxWidths.extended,
	marginInline: 'auto',
	padding: `clamp(${spacing['2xl']},7vw,calc(${spacing['2xl']} * 2)) ${pageGutter}`,
	color: colors.text,
	'& h1, & h2, & p': { margin: 0 },
	'& h1, & h2': {
		fontFamily: typography.fontFamilyDisplay,
		letterSpacing: '-.045em',
		lineHeight: 1.04,
		textWrap: 'balance',
	},
}
const introCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: '1.5fr 1fr',
	alignItems: 'end',
	gap: spacing.xl,
	'& h1': { fontSize: 'clamp(2.7rem,5.6vw,4.8rem)', maxWidth: '16ch' },
	'& p': {
		fontSize: 'clamp(1.05rem,1.5vw,1.24rem)',
		lineHeight: 1.5,
		color: colors.textMuted,
		maxWidth: '38ch',
	},
	'@media(max-width:760px)': { gridTemplateColumns: '1fr', gap: spacing.md },
}
const jumpCss: CSSObject = {
	marginTop: spacing.xl,
	display: 'flex',
	flexWrap: 'wrap',
	columnGap: spacing.lg,
	borderBlock: `1px solid ${colors.border}`,
	paddingBlock: spacing.sm,
	'& a': {
		color: colors.primaryText,
		textUnderlineOffset: '.25em',
		fontSize: '.95rem',
		paddingBlock: spacing.sm,
		fontWeight: 550,
	},
	'& a:hover': { color: colors.text },
}
const sectionCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0,1fr) minmax(0,2fr)',
	gap: spacing.xl,
	paddingBlock: spacing.xl,
	scrollMarginTop: '4.5rem',
	borderBottom: `1px solid ${colors.border}`,
	'@media(max-width:800px)': { gridTemplateColumns: '1fr', gap: spacing.md },
}
const coverCss: CSSObject = {
	position: 'relative',
	isolation: 'isolate',
	overflow: 'hidden',
	borderRadius: '.8rem',
	background: '#10161c',
	minHeight: '14rem',
	display: 'grid',
	alignItems: 'end',
	padding: spacing.lg,
	'& img, &::before': {
		position: 'absolute',
		inset: 0,
		width: '100%',
		height: '100%',
		objectFit: 'cover',
		zIndex: -2,
	},
	'&::before': {
		content: '""',
		zIndex: -1,
		background:
			'linear-gradient(transparent 20%, rgb(4 9 17 / .58) 64%, rgb(4 9 17 / .94))',
	},
	'& h2': {
		color: colors.onScrim,
		fontSize: 'clamp(1.85rem,3vw,2.5rem)',
		textShadow: '0 2px 8px rgb(0 0 0 / .6)',
	},
	'@media(max-width:800px)': { minHeight: '10rem' },
}
const linksCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(2,minmax(0,1fr))',
	alignContent: 'center',
	columnGap: spacing.lg,
	listStyle: 'none',
	margin: 0,
	padding: 0,
	'& li:nth-of-type(n+3)': { borderTop: `1px solid ${colors.border}` },
	'& a': {
		display: 'grid',
		gap: spacing.xs,
		paddingBlock: spacing.md,
		textDecoration: 'none',
		color: colors.text,
	},
	'& strong': { fontSize: '1.13rem', lineHeight: 1.25, fontWeight: 650 },
	'& span': { fontSize: '.95rem', lineHeight: 1.4, color: colors.textMuted },
	'& a:is(:hover,:focus-visible) strong': {
		color: colors.primaryText,
		textDecoration: 'underline',
		textUnderlineOffset: '.18em',
	},
	'@media(max-width:580px)': {
		gridTemplateColumns: '1fr',
		'& li + li': { borderTop: `1px solid ${colors.border}` },
	},
}
