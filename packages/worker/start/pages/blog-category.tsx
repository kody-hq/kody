/** @jsxImportSource @emotion/react */
import type { CSSObject } from '@emotion/react'
import type { CSSProperties } from 'react'
import type {
	BlogCategoryLoaderData,
	BlogPostSummaryLoaderData,
} from '#universal/loader-data.ts'
import { routes } from '#universal/routes.ts'
import { SiteLink } from '../components/site-link.tsx'
import { TextLink } from '../components/text-link.tsx'
import {
	BlogCategoryNav,
	BlogPostList,
	blogBackLinkCss,
	blogInlineLinkCss,
	blogListingHeadCss,
	blogPageStackCss,
	blogSectionCss,
	blogSectionTitleCss,
} from './blog-parts.tsx'
import {
	BlogTechnicalBreadcrumb,
	blogTechnicalThemeCss,
	isTechnicalBlogCategory,
} from './blog-technical.tsx'
import { spacing } from '#universal/styles/tokens.ts'

/** A category's full archive, newest first, grouped by year. */
export function BlogCategoryRoute({ data }: { data: BlogCategoryLoaderData }) {
	const technical = isTechnicalBlogCategory(data.slug)
	return (
		<section
			css={
				technical
					? [pageCss, blogPageStackCss, blogTechnicalThemeCss]
					: [pageCss, blogPageStackCss]
			}
		>
			{technical ? (
				<BlogTechnicalBreadcrumb current="archive" />
			) : (
				<SiteLink href={routes.blog.href()} css={blogBackLinkCss}>
					← Blog
				</SiteLink>
			)}
			<header css={blogListingHeadCss}>
				<h1 data-rise style={{ '--rise': '0' } as CSSProperties}>
					{data.label}
				</h1>
				<p data-rise style={{ '--rise': '1' } as CSSProperties}>
					{data.description}
				</p>
				<TextLink
					tone="prose"
					href={routes.blogCategoryRss.href({ category: data.slug })}
					reloadDocument
					css={blogInlineLinkCss}
				>
					Subscribe to {data.label.toLowerCase()} via RSS
				</TextLink>
			</header>

			<BlogCategoryNav categories={data.categories} active={data.slug} />

			{groupByYear(data.posts).map(([year, posts]) => (
				<section
					key={year}
					aria-labelledby={`blog-year-${year}`}
					css={blogSectionCss}
				>
					<h2 id={`blog-year-${year}`} css={blogSectionTitleCss}>
						{year}
					</h2>
					<BlogPostList posts={posts} showCategory={false} />
				</section>
			))}
		</section>
	)
}

function groupByYear(posts: ReadonlyArray<BlogPostSummaryLoaderData>) {
	const groups = new Map<string, Array<BlogPostSummaryLoaderData>>()
	for (const post of posts) {
		const year = post.date.slice(0, 4)
		groups.set(year, [...(groups.get(year) ?? []), post])
	}
	return [...groups]
}

const pageCss = {
	maxWidth: '46rem',
	marginInline: 'auto',
	padding: `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} + ${spacing.md})) clamp(${spacing.lg}, 4vw, ${spacing['2xl']}) clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
} satisfies CSSObject
