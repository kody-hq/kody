import { proseCss } from '../components/prose.ts'
import { css, type TokenamiProperties } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import { stackCss } from '../components/layout.tsx'
import { landingArtAttrs, publicAsset } from '../public-assets.ts'

import { type CSSProperties, useMemo } from 'react'
import {
	BLOG_AUTHOR_NAME,
	formatBlogPostDate,
} from '#universal/blog-display.ts'
import type { BlogPostLoaderData } from '#universal/loader-data.ts'
import { routes } from '#universal/routes.ts'
import { publicSignupPrimaryCta } from '#universal/public-signup-copy.ts'
import {
	articleMeasure,
	colors,
	radius,
	spacing,
	transitions,
	typography,
} from '#universal/styles/tokens.ts'
import {
	getSurfaceCardCss,
	pageHeadCss,
} from '#universal/styles/style-primitives.ts'
import { renderMarkdownNodes } from '../components/markdown-view.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { BlogPostList, blogCategoryLabel } from './blog-parts.tsx'
import {
	BlogTechnicalBreadcrumb,
	blogTechnicalThemeCss,
	isTechnicalBlogCategory,
} from './blog-technical.tsx'
/** Blog posts are repo-authored, so they render with the first-party docs policy. */
const blogPostMarkdownOptions = {
	headingOffset: 0,
	linkRel: 'noopener noreferrer',
	linkPolicy: 'first-party',
	headingIds: true,
	blogImages: true,
} as const

export function BlogPostRoute({ post }: { post: BlogPostLoaderData }) {
	const signedOutCta = publicSignupPrimaryCta()
	const renderedBody = useMemo(
		() =>
			renderMarkdownNodes(post.body, {
				...blogPostMarkdownOptions,
				fences: post.bodyFences,
			}),
		[post.body, post.bodyFences],
	)
	const technical = isTechnicalBlogCategory(post.category)
	return (
		<article {...css(postCss, technical && blogTechnicalThemeCss)}>
			{technical ? (
				<BlogTechnicalBreadcrumb
					current="post"
					data-rise
					style={{ '--rise': '0' } as CSSProperties}
				/>
			) : (
				<SiteLink
					data-rise
					href={routes.blog.href()}
					{...css(postBackCss, { '--rise': '0' } as CSSProperties)}
				>
					← Blog
				</SiteLink>
			)}

			{post !== null ? (
				<>
					<header {...css(postHeadCss)}>
						<p
							data-rise
							{...css(postEyebrowCss, { '--rise': '1' } as CSSProperties)}
						>
							<SiteLink
								href={routes.blogCategory.href({ category: post.category })}
							>
								{blogCategoryLabel(post.category)}
							</SiteLink>
							{post.series ? (
								<>
									{' · '}
									<SiteLink
										href={routes.blogSeries.href({ series: post.series.slug })}
									>
										{post.series.title}, part {post.series.part} of{' '}
										{post.series.parts.length}
									</SiteLink>
								</>
							) : null}
						</p>
						<h1 data-rise style={{ '--rise': '1' } as CSSProperties}>
							{post.title}
						</h1>
						<p
							data-rise
							{...css(postMetaCss, { '--rise': '2' } as CSSProperties)}
						>
							{BLOG_AUTHOR_NAME} ·{' '}
							<time dateTime={post.date}>{formatBlogPostDate(post.date)}</time>
							{post.updated ? (
								<>
									{' · Updated '}
									<time dateTime={post.updated}>
										{formatBlogPostDate(post.updated)}
									</time>
								</>
							) : null}
							{` · ${post.readingMinutes} min read`}
						</p>
					</header>

					{post.image && post.imageAlt ? (
						<img
							src={publicAsset(post.image)}
							alt={post.imageAlt}
							width={1600}
							height={900}
							loading="eager"
							decoding="async"
							data-rise
							{...css(postImageCss, { '--rise': '3' } as CSSProperties)}
						/>
					) : null}

					<div {...css(proseCss)}>{renderedBody}</div>

					<footer {...css(postFootCss)}>
						{post.series ? <SeriesNav series={post.series} /> : null}
						{post.related.length > 0 ? (
							<section
								aria-labelledby="blog-related-heading"
								{...css(relatedCss)}
							>
								<h2 id="blog-related-heading" className={footHeadingClass}>
									Related
								</h2>
								<BlogPostList posts={post.related} />
							</section>
						) : null}
						<div {...css(postCtaCss)}>
							<img
								{...landingArtAttrs('kody-greeting')}
								width={480}
								height={480}
								alt=""
							/>
							<p>
								Give your assistant a home of its own. Create a free account and
								start saving packages.
							</p>
							<Button
								href={signedOutCta.href}
								variant="primary"
								size="lg"
								{...css(postCtaButtonCss)}
							>
								{signedOutCta.label}
							</Button>
						</div>
					</footer>
				</>
			) : null}
		</article>
	)
}

function SeriesNav({
	series,
}: {
	series: NonNullable<BlogPostLoaderData['series']>
}) {
	const previous = series.parts[series.part - 2]
	const next = series.parts[series.part]
	return (
		<nav aria-labelledby="blog-series-nav-heading" {...seriesNavProps}>
			<h2 id="blog-series-nav-heading" className={footHeadingClass}>
				<SiteLink href={routes.blogSeries.href({ series: series.slug })}>
					{series.title}
				</SiteLink>
			</h2>
			<p {...css(postMetaCss)}>
				Part {series.part} of {series.parts.length}
			</p>
			<div {...css(seriesStepsCss)}>
				{previous ? (
					<SiteLink
						href={routes.blogPost.href({ slug: previous.slug })}
						{...css(seriesStepCss)}
					>
						<span {...css(postMetaCss)}>← Previous</span>
						<strong>{previous.title}</strong>
					</SiteLink>
				) : (
					<span />
				)}
				{next ? (
					<SiteLink
						href={routes.blogPost.href({ slug: next.slug })}
						{...css(seriesStepCss, { '--text-align': 'right' })}
					>
						<span {...css(postMetaCss)}>Next →</span>
						<strong>{next.title}</strong>
					</SiteLink>
				) : null}
			</div>
		</nav>
	)
}

const postCss = {
	'--max-width': articleMeasure,
	'--margin-inline': 'auto',
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr)',
	'--gap': `clamp(${spacing.lg}, 4vw, ${spacing.xl})`,
	'--padding': `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} + ${spacing.md})) clamp(${spacing.lg}, 4vw, ${spacing['2xl']}) clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
} satisfies TokenamiProperties

const postBackCss = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--font-size': '0.95rem',
	'--font-weight': 550,
	'--color': colors.primaryText,
	'--text-decoration': 'none',
	'--hover_color': colors.text,
} satisfies TokenamiProperties

/* The shared shirt-pattern whisper drifts behind the head, pulled toward the
   reading edge (the post head is left-aligned, unlike the centered page
   head). */
const postHeadCss = {
	'--position': 'relative',

	// Borrows `pageHeadCss`'s `zIndex: -1` pseudo without the rest of it, so it
	// has to carry the `isolate` that scopes that negative z-index to this
	// element. `blogHeadCss` and timeline's `headCss` spread all of
	// `pageHeadCss` and inherit it for free.
	'--isolation': 'isolate',
	'--display': 'grid',
	'--gap': spacing.md,
	'--before_content': pageHeadCss['--before_content'],
	'--before_position': pageHeadCss['--before_position'],
	'--before_z-index': pageHeadCss['--before_z-index'],
	'--before_mask-image': pageHeadCss['--before_mask-image'],
	'--before_mask-position': pageHeadCss['--before_mask-position'],
	'--before_mask-size': pageHeadCss['--before_mask-size'],
	'--before_mask-repeat': pageHeadCss['--before_mask-repeat'],
	'--before_pointer-events': pageHeadCss['--before_pointer-events'],
	'--before_inset': '-90% -30% -250%',
	'--before_background': `radial-gradient(ellipse 46% 55% at 70% 30%, oklch(from ${colors.text} l c h / 0.05), transparent 72%)`,
	'--{&_h1}_margin': 0,
	'--{&_h1}_font-size': 'clamp(2.1rem, 5vw, 3rem)',
	'--{&_h1}_font-weight': 760,
	'--{&_h1}_letter-spacing': '-0.028em',
	'--{&_h1}_line-height': 1.06,
	'--{&_h1}_text-wrap': 'balance',
	'--{&>p}_margin': 0,
} satisfies TokenamiProperties

const postMetaCss = {
	'--margin': 0,
	'--color': colors.textMuted,
	'--font-size': '0.88rem',
} satisfies TokenamiProperties

const postImageCss = {
	'--display': 'block',
	'--width': '100%',
	'--height': 'auto',

	// HTML width/height stay a 16:9 reservation for older posts; let the
	// file's intrinsic ratio win so square art is not stretched.
	'--aspect-ratio': 'auto',
	'--margin': 0,
	'--border-radius': radius.card,
	'--border': `1px solid ${colors.border}`,
} satisfies TokenamiProperties

const postFootCss = {
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr)',
	'--gap': `clamp(${spacing.xl}, 5vw, ${spacing['2xl']})`,
	'--padding-top': `clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
	'--border-top': `1px solid ${colors.border}`,
} satisfies TokenamiProperties

const postEyebrowCss = {
	'--margin': 0,
	'--color': colors.textMuted,
	'--font-size': '0.88rem',
	'--font-weight': 550,
	'--{&_a}_color': colors.primaryText,
	'--{&_a}_text-decoration': 'none',
	'--{&_a:hover}_color': colors.text,
	'--{&_a:hover}_text-decoration': 'underline',
} satisfies TokenamiProperties

const relatedCss = stackCss('sm')

const [footHeadingClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.82rem',
	'--font-weight': 650,
	'--letter-spacing': '0.08em',
	'--text-transform': 'uppercase',
	'--{&_a}_color': 'currentColor',
	'--{&_a}_text-decoration-thickness': '1px',
	'--{&_a}_text-underline-offset': '3px',
	'--{&_a:hover}_color': 'var(--color_text)',
})()

const seriesNavProps = css(getSurfaceCardCss(), {
	'--padding': `clamp(${spacing.md}, 3vw, ${spacing.lg})`,
	'--display': 'grid',
	'--gap': spacing.sm,
})

const seriesStepsCss = {
	'--display': 'grid',
	'--grid-template-columns': 'repeat(2, minmax(0, 1fr))',
	'--gap': spacing.md,
	'--max-560_grid-template-columns': '1fr',
	'--max-560_{&_a}_text-align': 'left',
} satisfies TokenamiProperties

const seriesStepCss = {
	'--display': 'grid',
	'--gap': spacing.xs,
	'--text-decoration': 'none',
	'--color': 'currentColor',
	'--{&_span}_display': 'block',
	'--{&_strong}_display': 'block',
	'--{&_strong}_font': `700 1.05rem/1.3 ${typography.fontFamilyDisplay}`,
	'--{&_strong}_letter-spacing': '-0.01em',
	'--{&_strong}_text-wrap': 'balance',
	'--{&_strong}_transition': `color ${transitions.fast}`,
	'--{&:hover_strong}_color': colors.primaryText,
} satisfies TokenamiProperties

const postCtaCss = {
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.md,
	'--flex-wrap': 'wrap',
	'--{&_img}_width': '76px',
	'--{&_img}_height': '76px',
	'--{&_img}_flex': 'none',
	'--{&_p}_flex': 1,
	'--{&_p}_min-width': '0',
	'--{&_p}_margin': 0,
	'--{&_p}_color': colors.textMuted,
	'--{&_p}_font-size': '0.98rem',
	'--mobile_flex-direction': 'column',
	'--mobile_align-items': 'flex-start',
	'--mobile_gap': spacing.md,
	'--mobile_{&_p}_flex': 'none',
	'--mobile_{&_p}_width': '100%',
} satisfies TokenamiProperties

const postCtaButtonCss = {
	'--font-size': '0.95rem',
	'--padding': `${spacing.md} ${spacing.lg}`,
	'--mobile_width': '100%',
	'--mobile_box-sizing': 'border-box',
	'--mobile_justify-content': 'center',
	'--mobile_text-align': 'center',
} satisfies TokenamiProperties
