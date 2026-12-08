/** @jsxImportSource @emotion/react */
import { Button } from '../components/button.tsx'
import { stackCss } from '../components/layout.tsx'
import { landingArtAttrs, publicAsset } from '../public-assets.ts'
import type { CSSObject } from '@emotion/react'
import { type CSSProperties, useMemo } from 'react'
import {
	BLOG_AUTHOR_NAME,
	formatBlogPostDate,
} from '#universal/blog-display.ts'
import type { BlogPostLoaderData } from '#universal/loader-data.ts'
import { routes } from '#universal/routes.ts'
import { publicSignupPrimaryCta } from '#universal/public-signup-copy.ts'
import {
	colors,
	mq,
	radius,
	transitions,
	typography,
	spacing,
} from '#universal/styles/tokens.ts'
import {
	articleMeasure,
	getSurfaceCardCss,
	pageHeadCss,
	proseCss,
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
		<article css={technical ? [postCss, blogTechnicalThemeCss] : postCss}>
			{technical ? (
				<BlogTechnicalBreadcrumb
					current="post"
					data-rise
					style={{ '--rise': '0' } as CSSProperties}
				/>
			) : (
				<SiteLink
					data-rise
					style={{ '--rise': '0' } as CSSProperties}
					href={routes.blog.href()}
					css={postBackCss}
				>
					← Blog
				</SiteLink>
			)}

			{post !== null ? (
				<>
					<header css={postHeadCss}>
						<p
							data-rise
							style={{ '--rise': '1' } as CSSProperties}
							css={postEyebrowCss}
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
							style={{ '--rise': '2' } as CSSProperties}
							css={postMetaCss}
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
							style={{ '--rise': '3' } as CSSProperties}
							css={postImageCss}
						/>
					) : null}

					<div css={proseCss}>{renderedBody}</div>

					<footer css={postFootCss}>
						{post.series ? <SeriesNav series={post.series} /> : null}
						{post.related.length > 0 ? (
							<section aria-labelledby="blog-related-heading" css={relatedCss}>
								<h2 id="blog-related-heading" css={footHeadingCss}>
									Related
								</h2>
								<BlogPostList posts={post.related} />
							</section>
						) : null}
						<div css={postCtaCss}>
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
								css={postCtaButtonCss}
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
		<nav aria-labelledby="blog-series-nav-heading" css={seriesNavCss}>
			<h2 id="blog-series-nav-heading" css={footHeadingCss}>
				<SiteLink href={routes.blogSeries.href({ series: series.slug })}>
					{series.title}
				</SiteLink>
			</h2>
			<p css={postMetaCss}>
				Part {series.part} of {series.parts.length}
			</p>
			<div css={seriesStepsCss}>
				{previous ? (
					<SiteLink
						href={routes.blogPost.href({ slug: previous.slug })}
						css={seriesStepCss}
					>
						<span css={postMetaCss}>← Previous</span>
						<strong>{previous.title}</strong>
					</SiteLink>
				) : (
					<span />
				)}
				{next ? (
					<SiteLink
						href={routes.blogPost.href({ slug: next.slug })}
						css={[seriesStepCss, { textAlign: 'right' as const }]}
					>
						<span css={postMetaCss}>Next →</span>
						<strong>{next.title}</strong>
					</SiteLink>
				) : null}
			</div>
		</nav>
	)
}

const postCss = {
	maxWidth: articleMeasure,
	marginInline: 'auto',
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr)',
	gap: `clamp(${spacing.lg}, 4vw, ${spacing.xl})`,
	padding: `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} + ${spacing.md})) clamp(${spacing.lg}, 4vw, ${spacing['2xl']}) clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
} satisfies CSSObject

const postBackCss = {
	display: 'inline-flex',
	alignItems: 'center',
	gap: spacing.sm,
	fontSize: '0.95rem',
	fontWeight: 550,
	color: colors.primaryText,
	textDecoration: 'none',
	'&:hover': {
		color: colors.text,
	},
} satisfies CSSObject

/* The shared shirt-pattern whisper drifts behind the head, pulled toward the
   reading edge (the post head is left-aligned, unlike the centered page
   head). */
const postHeadCss = {
	position: 'relative' as const,
	// Borrows `pageHeadCss`'s `zIndex: -1` pseudo without the rest of it, so it
	// has to carry the `isolate` that scopes that negative z-index to this
	// element. `blogHeadCss` and timeline's `headCss` spread all of
	// `pageHeadCss` and inherit it for free.
	isolation: 'isolate' as const,
	display: 'grid',
	gap: spacing.md,
	'&::before': {
		...pageHeadCss['&::before'],
		inset: '-90% -30% -250%',
		background: `radial-gradient(ellipse 46% 55% at 70% 30%, oklch(from ${colors.text} l c h / 0.05), transparent 72%)`,
	},
	'& h1': {
		margin: 0,
		fontSize: 'clamp(2.1rem, 5vw, 3rem)',
		fontWeight: 760,
		letterSpacing: '-0.028em',
		lineHeight: 1.06,
		textWrap: 'balance' as const,
	},
	'& > p': {
		margin: 0,
	},
} satisfies CSSObject

const postMetaCss = {
	margin: 0,
	color: colors.textMuted,
	fontSize: '0.88rem',
} satisfies CSSObject

const postImageCss = {
	display: 'block',
	width: '100%',
	height: 'auto',
	// HTML width/height stay a 16:9 reservation for older posts; let the
	// file's intrinsic ratio win so square art is not stretched.
	aspectRatio: 'auto',
	margin: 0,
	borderRadius: radius.card,
	border: `1px solid ${colors.border}`,
} satisfies CSSObject

const postFootCss = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 5vw, ${spacing['2xl']})`,
	paddingTop: `clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
	borderTop: `1px solid ${colors.border}`,
} satisfies CSSObject

const postEyebrowCss = {
	margin: 0,
	color: colors.textMuted,
	fontSize: '0.88rem',
	fontWeight: 550,
	'& a': {
		color: colors.primaryText,
		textDecoration: 'none',
	},
	'& a:hover': {
		color: colors.text,
		textDecoration: 'underline',
	},
} satisfies CSSObject

const relatedCss = stackCss('sm')

const footHeadingCss = {
	margin: 0,
	color: colors.textMuted,
	fontSize: '0.82rem',
	fontWeight: 650,
	letterSpacing: '0.08em',
	textTransform: 'uppercase' as const,
	'& a': {
		color: 'inherit',
		textDecorationThickness: '1px',
		textUnderlineOffset: '3px',
	},
	'& a:hover': {
		color: colors.text,
	},
} satisfies CSSObject

const seriesNavCss = {
	...getSurfaceCardCss(),
	padding: `clamp(${spacing.md}, 3vw, ${spacing.lg})`,
	display: 'grid',
	gap: spacing.sm,
} satisfies CSSObject

const seriesStepsCss = {
	display: 'grid',
	gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	gap: spacing.md,
	'@media (max-width: 560px)': {
		gridTemplateColumns: '1fr',
		'& a': {
			textAlign: 'left' as const,
		},
	},
} satisfies CSSObject

const seriesStepCss = {
	display: 'grid',
	gap: spacing.xs,
	textDecoration: 'none',
	color: 'inherit',
	'& span': {
		display: 'block',
	},
	'& strong': {
		display: 'block',
		font: `700 1.05rem/1.3 ${typography.fontFamilyDisplay}`,
		letterSpacing: '-0.01em',
		textWrap: 'balance' as const,
		transition: `color ${transitions.fast}`,
	},
	'&:hover strong': {
		color: colors.primaryText,
	},
} satisfies CSSObject

const postCtaCss = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.md,
	flexWrap: 'wrap' as const,
	'& img': {
		width: '76px',
		height: '76px',
		flex: 'none',
	},
	'& p': {
		flex: 1,
		minWidth: 0,
		margin: 0,
		color: colors.textMuted,
		fontSize: '0.98rem',
	},
	[mq.mobile]: {
		flexDirection: 'column',
		alignItems: 'flex-start',
		gap: spacing.md,
		'& p': {
			flex: 'none',
			width: '100%',
		},
	},
} satisfies CSSObject

const postCtaButtonCss = {
	fontSize: '0.95rem',
	padding: `${spacing.md} ${spacing.lg}`,
	[mq.mobile]: {
		width: '100%',
		boxSizing: 'border-box',
		justifyContent: 'center',
		textAlign: 'center',
	},
} satisfies CSSObject
