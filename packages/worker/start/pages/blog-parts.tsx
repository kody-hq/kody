/** @jsxImportSource @emotion/react */
import type { CSSObject } from '@emotion/react'
import { stackCss } from '../components/layout.tsx'
import { formatBlogPostDate } from '#universal/blog-display.ts'
import { getBlogCategory } from '#universal/blog-taxonomy.ts'
import type {
	BlogCategoryCountLoaderData,
	BlogPostSummaryLoaderData,
} from '#universal/loader-data.ts'
import { routes } from '#universal/routes.ts'
import {
	colors,
	radius,
	transitions,
	spacing,
} from '#universal/styles/tokens.ts'
import { pageHeadCss } from '#universal/styles/style-primitives.ts'
import { revealRef } from '../components/reveal.ts'
import { SiteLink } from '../components/site-link.tsx'
import { publicAsset } from '../public-assets.ts'
import {
	blogTechnicalTabCss,
	isTechnicalBlogCategory,
} from './blog-technical.tsx'

const THUMBNAIL_SIZE = 112

export function blogCategoryLabel(slug: string) {
	return getBlogCategory(slug)?.label ?? slug
}

/** "Essays · September 1, 2026 · 6 min read" */
export function blogPostMetaText(
	post: Pick<BlogPostSummaryLoaderData, 'category' | 'date' | 'readingMinutes'>,
	options: { category?: boolean } = {},
) {
	return [
		options.category === false ? null : blogCategoryLabel(post.category),
		formatBlogPostDate(post.date),
		`${post.readingMinutes} min read`,
	]
		.filter(Boolean)
		.join(' · ')
}

/** Underline tabs across the blog's fixed categories (`all` is the index). */
export function BlogCategoryNav({
	categories,
	active,
}: {
	categories: ReadonlyArray<BlogCategoryCountLoaderData>
	active: string
}) {
	return (
		<nav
			aria-label="Blog categories"
			css={categoryNavCss}
			ref={scrollActiveTabIntoView}
		>
			<SiteLink
				href={routes.blog.href()}
				aria-current={active === 'all' ? 'page' : undefined}
				css={categoryTabCss}
			>
				All
			</SiteLink>
			{categories.map((category) => (
				<SiteLink
					key={category.slug}
					href={routes.blogCategory.href({ category: category.slug })}
					aria-current={active === category.slug ? 'page' : undefined}
					css={
						isTechnicalBlogCategory(category.slug)
							? [categoryTabCss, blogTechnicalTabCss]
							: categoryTabCss
					}
				>
					{category.label}
					<span css={categoryCountCss}>{category.count}</span>
				</SiteLink>
			))}
		</nav>
	)
}

/** On narrow screens the tabs scroll; start with the active one visible. */
function scrollActiveTabIntoView(nav: HTMLElement | null) {
	const tab = nav?.querySelector<HTMLElement>('[aria-current="page"]')
	if (!nav || !tab) return
	const navBox = nav.getBoundingClientRect()
	const tabBox = tab.getBoundingClientRect()
	if (tabBox.right > navBox.right) {
		nav.scrollLeft += tabBox.right - navBox.right
	}
}

export function BlogPostList({
	posts,
	showCategory = true,
	eyebrow,
}: {
	posts: ReadonlyArray<BlogPostSummaryLoaderData>
	showCategory?: boolean
	/** Replaces the category in the meta line, e.g. "Part 3". */
	eyebrow?: (post: BlogPostSummaryLoaderData, index: number) => string
}) {
	return (
		<ul css={postListCss}>
			{posts.map((post, index) => (
				<li
					key={post.slug}
					css={postItemCss}
					ref={revealRef(Math.min(index, 3) * 60, 'reveal-card')}
				>
					<SiteLink
						href={routes.blogPost.href({ slug: post.slug })}
						css={
							post.image && post.imageAlt
								? [postLinkCss, postLinkWithThumbnailCss]
								: postLinkCss
						}
					>
						<div css={blogPostTextCss}>
							<p css={blogMetaCss}>
								{eyebrow
									? `${eyebrow(post, index)} · ${blogPostMetaText(post, { category: false })}`
									: blogPostMetaText(post, { category: showCategory })}
							</p>
							<h3 css={postTitleCss}>{post.title}</h3>
							<p css={postDescriptionCss}>{post.description}</p>
						</div>
						{post.image && post.imageAlt ? (
							<img
								src={publicAsset(post.image)}
								alt={post.imageAlt}
								width={THUMBNAIL_SIZE}
								height={THUMBNAIL_SIZE}
								loading="lazy"
								decoding="async"
								css={postThumbnailCss}
							/>
						) : null}
					</SiteLink>
				</li>
			))}
		</ul>
	)
}

export const blogMetaCss = {
	margin: 0,
	color: colors.textMuted,
	fontSize: '0.88rem',
} satisfies CSSObject

export const blogPageStackCss = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr)',
	gap: `clamp(${spacing.xl}, 5vw, ${spacing['2xl']})`,
} satisfies CSSObject

export const blogSectionCss = stackCss('md')

export const blogPostTextCss = stackCss('xs')

export const blogSectionTitleCss = {
	margin: 0,
	color: colors.textMuted,
	fontSize: '0.82rem',
	fontWeight: 650,
	letterSpacing: '0.08em',
	textTransform: 'uppercase' as const,
} satisfies CSSObject

export const blogInlineLinkCss = {
	display: 'inline-flex',
	justifySelf: 'start',
	fontSize: '0.95rem',
	fontWeight: 550,
} satisfies CSSObject

/* One row that scrolls sideways on narrow screens instead of wrapping. */
const categoryNavCss = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.lg,
	borderBottom: `1px solid ${colors.border}`,
	overflowX: 'auto' as const,
	scrollbarWidth: 'none' as const,
	whiteSpace: 'nowrap' as const,
	'&::-webkit-scrollbar': {
		display: 'none',
	},
} satisfies CSSObject

const categoryTabCss = {
	display: 'inline-flex',
	alignItems: 'baseline',
	gap: spacing.sm,
	flex: 'none',
	padding: `${spacing.sm} 0.1rem`,
	borderBottom: '2px solid transparent',
	color: colors.textMuted,
	fontSize: '0.95rem',
	fontWeight: 550,
	textDecoration: 'none',
	transition: `color ${transitions.fast}`,
	'&:hover': {
		color: colors.text,
	},
	'&[aria-current="page"]': {
		color: colors.text,
		borderBottomColor: colors.primary,
	},
} satisfies CSSObject

const categoryCountCss = {
	color: colors.textMuted,
	fontSize: '0.8rem',
	fontWeight: 500,
	fontVariantNumeric: 'tabular-nums' as const,
} satisfies CSSObject

const postListCss = {
	listStyle: 'none',
	margin: 0,
	padding: 0,
} satisfies CSSObject

const postItemCss = {
	borderBottom: `1px solid ${colors.border}`,
	'&:first-of-type': {
		borderTop: `1px solid ${colors.border}`,
	},
} satisfies CSSObject

const postLinkCss = {
	display: 'block',
	padding: `${spacing.lg} ${spacing.xs}`,
	textDecoration: 'none',
	color: 'inherit',
	'&:hover h3': {
		color: colors.primaryText,
	},
} satisfies CSSObject

/* Text first, art on the right, like the featured hero above the list. */
const postLinkWithThumbnailCss = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) auto',
	gap: `clamp(${spacing.md}, 3vw, ${spacing.lg})`,
	alignItems: 'center',
	'@media (max-width: 560px)': {
		alignItems: 'start',
	},
} satisfies CSSObject

const postThumbnailCss = {
	display: 'block',
	width: `clamp(64px, 16vw, ${THUMBNAIL_SIZE}px)`,
	height: 'auto',
	aspectRatio: '1 / 1',
	objectFit: 'cover' as const,
	borderRadius: radius.md,
	border: `1px solid ${colors.border}`,
	background: colors.surface,
	'@media (max-width: 560px)': {
		marginTop: spacing.xs,
	},
} satisfies CSSObject

export const postTitleCss = {
	margin: 0,
	fontSize: '1.3rem',
	fontWeight: 720,
	letterSpacing: '-0.016em',
	lineHeight: 1.2,
	textWrap: 'balance' as const,
	transition: `color ${transitions.fast}`,
} satisfies CSSObject

export const postDescriptionCss = {
	margin: 0,
	color: colors.textMuted,
	fontSize: '0.98rem',
	maxWidth: '58ch',
	textWrap: 'pretty' as const,
} satisfies CSSObject

export const blogBackLinkCss = {
	display: 'inline-flex',
	justifySelf: 'start',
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

/* Category and series heads: the shared page-head scaffold, left-aligned. */
export const blogListingHeadCss = {
	...pageHeadCss,
	textAlign: 'left' as const,
	display: 'grid',
	justifyItems: 'start',
	gap: spacing.md,
	'& h1': {
		...pageHeadCss['& h1'],
		fontSize: 'clamp(2.1rem, 5vw, 3rem)',
	},
	'& > p': {
		...pageHeadCss['& > p'],
		margin: 0,
	},
} satisfies CSSObject
