import { css, type TokenamiProperties } from '@tokenami/css'
import { publicAsset } from '../public-assets.ts'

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
	pageHeadCss,
} from '#universal/styles/style-primitives.ts'
import { Stack, stackCss } from '../components/layout.tsx'
import { revealRef } from '../components/reveal.ts'
import { SiteLink } from '../components/site-link.tsx'
import { TextLink } from '../components/text-link.tsx'
import {
	BlogCategoryNav,
	BlogPostList,
	blogInlineLinkCss,
	blogMetaClass,
	blogPageStackCss,
	featuredTitleClass,
	blogSectionCss,
	blogPostMetaText,
	blogSectionTitleClass,
	postDescriptionClass,
	postTitleClass,
} from './blog-parts.tsx'
export function BlogRoute({ data }: { data: BlogLoaderData }) {
	const featured = data.featured
	return (
		<section {...css(blogPageCss, blogPageStackCss)}>
			<header {...blogHeadProps}>
				<h1 data-rise style={{ '--rise': '0' } as CSSProperties}>
					Notes from the <em>eucalyptus</em>
				</h1>
				<p data-rise style={{ '--rise': '1' } as CSSProperties}>
					Why your assistant deserves a home, written while building it. From{' '}
					{BLOG_AUTHOR_NAME}.
				</p>
				<SiteLink
					data-rise
					href={routes.blogRss.href()}
					reloadDocument
					{...css(rssLinkCss, { '--rise': '2' } as CSSProperties)}
				>
					Subscribe via RSS
				</SiteLink>
			</header>

			<BlogCategoryNav categories={data.categories} active="all" />

			{featured ? (
				<ul {...css(featuredListCss)}>{renderFeaturedPostItem(featured)}</ul>
			) : null}

			{data.series.length > 0 ? (
				<section aria-labelledby="blog-series-heading" {...css(blogSectionCss)}>
					<h2 id="blog-series-heading" className={blogSectionTitleClass}>
						Series
					</h2>
					<ul {...css(seriesListCss)}>
						{data.series.map((series) => (
							<li key={series.slug}>
								<SiteLink
									href={routes.blogSeries.href({ series: series.slug })}
									{...seriesCardProps}
								>
									<p className={blogMetaClass}>{series.count} parts</p>
									<h3 className={postTitleClass}>{series.title}</h3>
									<p className={postDescriptionClass}>{series.description}</p>
								</SiteLink>
							</li>
						))}
					</ul>
				</section>
			) : null}

			{data.latest.length > 0 ? (
				<section aria-labelledby="blog-latest-heading" {...css(blogSectionCss)}>
					<h2 id="blog-latest-heading" className={blogSectionTitleClass}>
						Latest
					</h2>
					<BlogPostList posts={data.latest} />
				</section>
			) : null}

			{data.updates.length > 0 ? (
				<section
					aria-labelledby="blog-updates-heading"
					{...css(blogSectionCss)}
				>
					<h2 id="blog-updates-heading" className={blogSectionTitleClass}>
						Product updates
					</h2>
					<BlogPostList posts={data.updates} showCategory={false} />
					<TextLink
						tone="prose"
						href={routes.blogCategory.href({ category: 'updates' })}
						{...css(blogInlineLinkCss)}
					>
						All updates →
					</TextLink>
				</section>
			) : null}

			{!featured && data.latest.length === 0 && data.updates.length === 0 ? (
				<p {...css(listStatusCss)}>No posts yet.</p>
			) : null}
		</section>
	)
}

/**
 * The pinned post (`featured: true`, else the newest) gets Kody at its side.
 */
function renderFeaturedPostItem(post: BlogPostSummaryLoaderData) {
	return (
		<li
			key={post.slug}
			{...css(featuredItemCss)}
			ref={revealRef(0, 'reveal-card')}
		>
			<SiteLink
				href={routes.blogPost.href({ slug: post.slug })}
				{...css(featuredLinkCss)}
			>
				<Stack gap="xs">
					<p className={blogMetaClass}>{blogPostMetaText(post)}</p>
					<h2 className={featuredTitleClass}>{post.title}</h2>
					<p className={postDescriptionClass}>{post.description}</p>
				</Stack>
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
					{...css(featuredArtCss)}
				/>
			</SiteLink>
		</li>
	)
}

const blogPageCss = {
	'--max-width': '46rem',
	'--margin-inline': 'auto',
	'--padding': `clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} + ${spacing.xl} + ${spacing.sm})) clamp(${spacing.lg}, 4vw, ${spacing['2xl']}) clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
} satisfies TokenamiProperties

/* The shared page-head scaffold, pulled left for the editorial column; the
   shirt-pattern whisper drifts off-center toward the reading edge. */
const blogHeadProps = css(pageHeadCss, {
	'--text-align': 'left',
	'--before_inset': '-70% -30% -200%',
	'--before_background': `radial-gradient(ellipse 48% 60% at 72% 36%, oklch(from ${colors.text} l c h / 0.05), transparent 72%)`,
	'--display': 'grid',
	'--justify-items': 'start',
	'--gap': spacing.md,
	'--{&>p}_margin': 0,
})

const rssLinkCss = {
	'--display': 'inline-flex',
	'--font-size': '0.92rem',
	'--font-weight': 550,
	'--color': colors.primaryText,
	'--text-decoration-thickness': '1.5px',
	'--text-underline-offset': '3px',
	'--hover_color': colors.text,
} satisfies TokenamiProperties

const listStatusCss = {
	'--margin': 0,
	'--color': colors.textMuted,
	'--font-size': '0.98rem',
} satisfies TokenamiProperties

const featuredListCss = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
} satisfies TokenamiProperties

const seriesListCss = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': spacing.md,
} satisfies TokenamiProperties

const seriesCardProps = css(getSurfaceCardCss(), stackCss('xs'), {
	'--padding': `clamp(${spacing.md}, 3vw, ${spacing.lg})`,
	'--text-decoration': 'none',
	'--color': 'currentColor',
	'--{&:hover_h3}_color': colors.primaryText,
})

const featuredItemCss = { '--border': 'none' } satisfies TokenamiProperties

const featuredLinkCss = {
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr) clamp(130px, 20vw, 190px)',
	'--gap': `clamp(${spacing.md}, 3vw, ${spacing.xl})`,
	'--align-items': 'center',
	'--padding': `0 ${spacing.xs} clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
	'--text-decoration': 'none',
	'--color': 'currentColor',
	'--{&:hover_h2}_color': colors.primaryText,

	// Gated: touch taps would otherwise leave the mascot stuck mid-lift.
	'--fine-pointer_{&:hover_img}_transform': 'translateY(-6px) rotate(-0.5deg)',
	'--max-560_grid-template-columns': '1fr',
	'--reduce-motion_{&:hover_img}_transform': 'none',
} satisfies TokenamiProperties

const featuredArtCss = {
	'--width': '100%',
	'--height': 'auto',
	'--transition': `transform 200ms ${transitions.easeOut}`,
	'--max-560_width': 'min(52%, 200px)',
	'--max-560_margin-inline': 'auto',
	'--max-560_order': -1,
	'--reduce-motion_transition': 'none',
} satisfies TokenamiProperties
