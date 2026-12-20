import { css, type TokenamiProperties } from '@tokenami/css'
import { Stack, stackCss } from '../components/layout.tsx'
import { formatBlogPostDate } from '#universal/blog-display.ts'
import { getBlogCategory } from '#universal/blog-taxonomy.ts'
import type {
	BlogCategoryCountLoaderData,
	BlogPostSummaryLoaderData,
} from '#universal/loader-data.ts'
import { routes } from '#universal/routes.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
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
			{...css(categoryNavCss)}
			ref={scrollActiveTabIntoView}
		>
			<SiteLink
				href={routes.blog.href()}
				aria-current={active === 'all' ? 'page' : undefined}
				{...css(categoryTabCss)}
			>
				All
			</SiteLink>
			{categories.map((category) => (
				<SiteLink
					key={category.slug}
					href={routes.blogCategory.href({ category: category.slug })}
					aria-current={active === category.slug ? 'page' : undefined}
					{...css(
						categoryTabCss,
						isTechnicalBlogCategory(category.slug) && blogTechnicalTabCss,
					)}
				>
					{category.label}
					<span className={categoryCountClass}>{category.count}</span>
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
		<ul {...css(postListCss)}>
			{posts.map((post, index) => (
				<li
					key={post.slug}
					className={postItemClass}
					ref={revealRef(Math.min(index, 3) * 60, 'reveal-card')}
				>
					<SiteLink
						href={routes.blogPost.href({ slug: post.slug })}
						className={
							post.image && post.imageAlt
								? postWithThumbnailClass
								: postLinkClass
						}
					>
						<Stack gap="xs">
							<p className={blogMetaClass}>
								{eyebrow
									? `${eyebrow(post, index)} · ${blogPostMetaText(post, { category: false })}`
									: blogPostMetaText(post, { category: showCategory })}
							</p>
							<h3 className={postTitleClass}>{post.title}</h3>
							<p className={postDescriptionClass}>{post.description}</p>
						</Stack>
						{post.image && post.imageAlt ? (
							<img
								src={publicAsset(post.image)}
								alt={post.imageAlt}
								width={THUMBNAIL_SIZE}
								height={THUMBNAIL_SIZE}
								loading="lazy"
								decoding="async"
								className={postThumbnailClass}
							/>
						) : null}
					</SiteLink>
				</li>
			))}
		</ul>
	)
}

export const [blogMetaClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.88rem',
})()

export const blogPageStackCss = {
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr)',
	'--gap': `clamp(${spacing.xl}, 5vw, ${spacing['2xl']})`,
} satisfies TokenamiProperties

export const blogSectionCss = stackCss('md')

export const [blogSectionTitleClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.82rem',
	'--font-weight': 650,
	'--letter-spacing': '0.08em',
	'--text-transform': 'uppercase',
})()

export const blogInlineLinkCss = {
	'--display': 'inline-flex',
	'--justify-self': 'start',
	'--font-size': '0.95rem',
	'--font-weight': 550,
} satisfies TokenamiProperties

/* One row that scrolls sideways on narrow screens instead of wrapping. */
const categoryNavCss = {
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.lg,
	'--border-bottom': `1px solid ${colors.border}`,
	'--overflow-x': 'auto',
	'--scrollbar-width': 'none',
	'--white-space': 'nowrap',
	'--{&::-webkit-scrollbar}_display': 'none',
} satisfies TokenamiProperties

const [, categoryTabCss] = css.compose({
	'--display': 'inline-flex',
	'--align-items': 'baseline',
	'--gap': 'var(--space_sm)',
	'--flex': 'none',
	'--padding': 'var(--space_sm) 0.1rem',
	'--border-bottom': '2px solid transparent',
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.95rem',
	'--font-weight': 550,
	'--text-decoration': 'none',
	'--transition': 'color var(--transition_fast)',
	'--hover_color': 'var(--color_text)',
	'--current_color': 'var(--color_text)',
	'--current_border-bottom-color': 'var(--color_primary)',
})()

const [categoryCountClass] = css.compose({
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.8rem',
	'--font-weight': 500,
	'--font-variant-numeric': 'tabular-nums',
})()

const postListCss = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
} satisfies TokenamiProperties

const [postItemClass] = css.compose({
	'--border-bottom': '1px solid var(--color_border)',
	'--{&:first-of-type}_border-top': '1px solid var(--color_border)',
})()

const postLink = css.compose({
	'--padding': 'var(--space_lg) var(--space_xs)',
	'--text-decoration': 'none',
	'--color': 'currentColor',
	'--{&:hover_h3}_color': 'var(--color_primary-text)',
})

const [postLinkClass] = css.compose({
	includes: [postLink],
	'--display': 'block',
})()

/* Text first, art on the right, like the featured hero above the list. */
const [postWithThumbnailClass] = css.compose({
	includes: [postLink],
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr) auto',
	'--gap': 'clamp(var(--space_md), 3vw, var(--space_lg))',
	'--align-items': 'center',
	'--max-560_align-items': 'start',
})()

const [postThumbnailClass] = css.compose({
	'--display': 'block',
	'--width': 'clamp(64px, 16vw, 112px)',
	'--height': 'auto',
	'--aspect-ratio': '1 / 1',
	'--object-fit': 'cover',
	'--border-radius': 'var(--radius_md)',
	'--border': '1px solid var(--color_border)',
	'--background': 'var(--color_surface)',
	'--max-560_margin-top': 'var(--space_xs)',
})()

const title = css.compose({
	'--margin': 0,

	'--font-weight': 720,
	'--letter-spacing': '-0.016em',
	'--line-height': 1.2,
	'--text-wrap': 'balance',
	'--transition': 'color var(--transition_fast)',
})

export const [postTitleClass] = css.compose({
	includes: [title],
	'--font-size': '1.3rem',
})()

export const [featuredTitleClass] = css.compose({
	includes: [title],
	'--font-size': 'clamp(1.6rem, 3.2vw, 2rem)',
})()

export const [postDescriptionClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.98rem',
	'--max-width': '58ch',
	'--text-wrap': 'pretty',
})()

export const blogBackLinkCss = {
	'--display': 'inline-flex',
	'--justify-self': 'start',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--font-size': '0.95rem',
	'--font-weight': 550,
	'--color': colors.primaryText,
	'--text-decoration': 'none',
	'--hover_color': colors.text,
} satisfies TokenamiProperties

/* Category and series heads: the shared page-head scaffold, left-aligned. */
export const blogListingHeadCss = css(pageHeadCss, {
	'--text-align': 'left',
	'--display': 'grid',
	'--justify-items': 'start',
	'--gap': spacing.md,
	'--{&_h1}_font-size': 'clamp(2.1rem, 5vw, 3rem)',
	'--{&>p}_margin': 0,
}).style
