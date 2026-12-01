/** @jsxImportSource @emotion/react */
import { publicAsset } from '../public-assets.ts'
import type { CSSObject } from '@emotion/react'
import type { CSSProperties } from 'react'
import { BLOG_AUTHOR_NAME } from '#universal/blog-display.ts'
import type {
	BlogLoaderData,
	BlogPostSummaryLoaderData,
} from '#universal/loader-data.ts'
import { routes } from '#universal/routes.ts'
import { colors, transitions, spacing } from '#universal/styles/tokens.ts'
import {
	getSurfaceCardCss,
	hoverMq,
	pageHeadCss,
} from '#universal/styles/style-primitives.ts'
import { revealRef } from '../components/reveal.ts'
import { SiteLink } from '../components/site-link.tsx'
import { TextLink } from '../components/text-link.tsx'
import {
	BlogCategoryNav,
	BlogPostList,
	blogInlineLinkCss,
	blogMetaCss,
	blogPageStackCss,
	blogPostTextCss,
	blogSectionCss,
	blogPostMetaText,
	blogSectionTitleCss,
	postDescriptionCss,
	postTitleCss,
} from './blog-parts.tsx'
export function BlogRoute({ data }: { data: BlogLoaderData }) {
	const featured = data.featured
	return (
		<section css={[blogPageCss, blogPageStackCss]}>
			<header css={blogHeadCss}>
				<h1 data-rise style={{ '--rise': '0' } as CSSProperties}>
					Notes from the <em>eucalyptus</em>
				</h1>
				<p data-rise style={{ '--rise': '1' } as CSSProperties}>
					Why your assistant deserves a home, written while building it. From{' '}
					{BLOG_AUTHOR_NAME}.
				</p>
				<SiteLink
					data-rise
					style={{ '--rise': '2' } as CSSProperties}
					href={routes.blogRss.href()}
					reloadDocument
					css={rssLinkCss}
				>
					Subscribe via RSS
				</SiteLink>
			</header>

			<BlogCategoryNav categories={data.categories} active="all" />

			{featured ? (
				<ul css={featuredListCss}>{renderFeaturedPostItem(featured)}</ul>
			) : null}

			{data.series.length > 0 ? (
				<section aria-labelledby="blog-series-heading" css={blogSectionCss}>
					<h2 id="blog-series-heading" css={blogSectionTitleCss}>
						Series
					</h2>
					<ul css={seriesListCss}>
						{data.series.map((series) => (
							<li key={series.slug}>
								<SiteLink
									href={routes.blogSeries.href({ series: series.slug })}
									css={seriesCardCss}
								>
									<p css={blogMetaCss}>{series.count} parts</p>
									<h3 css={postTitleCss}>{series.title}</h3>
									<p css={postDescriptionCss}>{series.description}</p>
								</SiteLink>
							</li>
						))}
					</ul>
				</section>
			) : null}

			{data.latest.length > 0 ? (
				<section aria-labelledby="blog-latest-heading" css={blogSectionCss}>
					<h2 id="blog-latest-heading" css={blogSectionTitleCss}>
						Latest
					</h2>
					<BlogPostList posts={data.latest} />
				</section>
			) : null}

			{data.updates.length > 0 ? (
				<section aria-labelledby="blog-updates-heading" css={blogSectionCss}>
					<h2 id="blog-updates-heading" css={blogSectionTitleCss}>
						Product updates
					</h2>
					<BlogPostList posts={data.updates} showCategory={false} />
					<TextLink
						tone="prose"
						href={routes.blogCategory.href({ category: 'updates' })}
						css={blogInlineLinkCss}
					>
						All updates →
					</TextLink>
				</section>
			) : null}

			{!featured && data.latest.length === 0 && data.updates.length === 0 ? (
				<p css={listStatusCss}>No posts yet.</p>
			) : null}
		</section>
	)
}

/**
 * The pinned post (`featured: true`, else the newest) gets Kody at its side.
 */
function renderFeaturedPostItem(post: BlogPostSummaryLoaderData) {
	return (
		<li key={post.slug} css={featuredItemCss} ref={revealRef(0, 'reveal-card')}>
			<SiteLink
				href={routes.blogPost.href({ slug: post.slug })}
				css={featuredLinkCss}
			>
				<div css={blogPostTextCss}>
					<p css={blogMetaCss}>{blogPostMetaText(post)}</p>
					<h2 css={featuredTitleCss}>{post.title}</h2>
					<p css={postDescriptionCss}>{post.description}</p>
				</div>
				<img
					src={publicAsset('/images/kody-agent-briefing.webp')}
					width={480}
					height={480}
					/*
					 * Decorative. The img sits inside the anchor, so alt text is
					 * appended to the link's accessible name — a screen reader
					 * would announce the date, title, description, and then a
					 * mascot description as one long link name. The art says
					 * nothing the copy does not already say.
					 */
					alt=""
					css={featuredArtCss}
				/>
			</SiteLink>
		</li>
	)
}

const blogPageCss = {
	maxWidth: '46rem',
	marginInline: 'auto',
	padding: `clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} + ${spacing.xl} + ${spacing.sm})) clamp(${spacing.lg}, 4vw, ${spacing['2xl']}) clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
} satisfies CSSObject

/* The shared page-head scaffold, pulled left for the editorial column; the
   shirt-pattern whisper drifts off-center toward the reading edge. */
const blogHeadCss = {
	...pageHeadCss,
	textAlign: 'left' as const,
	'&::before': {
		...pageHeadCss['&::before'],
		inset: '-70% -30% -200%',
		background: `radial-gradient(ellipse 48% 60% at 72% 36%, oklch(from ${colors.text} l c h / 0.05), transparent 72%)`,
	},
	display: 'grid',
	justifyItems: 'start',
	gap: spacing.md,
	'& > p': {
		...pageHeadCss['& > p'],
		margin: 0,
	},
} satisfies CSSObject

const rssLinkCss = {
	display: 'inline-flex',
	fontSize: '0.92rem',
	fontWeight: 550,
	color: colors.primaryText,
	textDecorationThickness: '1.5px',
	textUnderlineOffset: '3px',
	'&:hover': {
		color: colors.text,
	},
} satisfies CSSObject

const listStatusCss = {
	margin: 0,
	color: colors.textMuted,
	fontSize: '0.98rem',
} satisfies CSSObject

const featuredListCss = {
	listStyle: 'none',
	margin: 0,
	padding: 0,
} satisfies CSSObject

const seriesListCss = {
	listStyle: 'none',
	margin: 0,
	padding: 0,
	display: 'grid',
	gap: spacing.md,
} satisfies CSSObject

const seriesCardCss = {
	...getSurfaceCardCss(),
	...blogPostTextCss,
	padding: `clamp(${spacing.md}, 3vw, ${spacing.lg})`,
	textDecoration: 'none',
	color: 'inherit',
	'&:hover h3': {
		color: colors.primaryText,
	},
} satisfies CSSObject

const featuredItemCss = {
	border: 'none',
} satisfies CSSObject

const featuredLinkCss = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) clamp(130px, 20vw, 190px)',
	gap: `clamp(${spacing.md}, 3vw, ${spacing.xl})`,
	alignItems: 'center',
	padding: `0 ${spacing.xs} clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
	textDecoration: 'none',
	color: 'inherit',
	'&:hover h2': {
		color: colors.primaryText,
	},
	// Gated: touch taps would otherwise leave the mascot stuck mid-lift.
	[hoverMq]: {
		'&:hover img': {
			transform: 'translateY(-6px) rotate(-0.5deg)',
		},
	},
	'@media (max-width: 560px)': {
		gridTemplateColumns: '1fr',
	},
	'@media (prefers-reduced-motion: reduce)': {
		'&:hover img': {
			transform: 'none',
		},
	},
} satisfies CSSObject

const featuredTitleCss = {
	...postTitleCss,
	fontSize: 'clamp(1.6rem, 3.2vw, 2rem)',
} satisfies CSSObject

const featuredArtCss = {
	width: '100%',
	height: 'auto',
	transition: `transform 200ms ${transitions.easeOut}`,
	'@media (max-width: 560px)': {
		width: 'min(52%, 200px)',
		marginInline: 'auto',
		order: -1,
	},
	'@media (prefers-reduced-motion: reduce)': {
		transition: 'none',
	},
} satisfies CSSObject
