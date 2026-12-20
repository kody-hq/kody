import { css, type TokenamiProperties } from '@tokenami/css'
import type { CSSProperties } from 'react'
import type { BlogSeriesLoaderData } from '#universal/loader-data.ts'
import { routes } from '#universal/routes.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { SiteLink } from '../components/site-link.tsx'
import { TextLink } from '../components/text-link.tsx'
import {
	BlogPostList,
	blogBackLinkCss,
	blogInlineLinkCss,
	blogListingHeadCss,
	blogPageStackCss,
} from './blog-parts.tsx'

/** Every part of a series in reading order (oldest first). */
export function BlogSeriesRoute({ data }: { data: BlogSeriesLoaderData }) {
	const first = data.posts[0]
	return (
		<section {...css(pageCss, blogPageStackCss)}>
			<SiteLink href={routes.blog.href()} {...css(blogBackLinkCss)}>
				← Blog
			</SiteLink>
			<header {...css(blogListingHeadCss)}>
				<div {...css(eyebrowCss)}>Series · {data.posts.length} parts</div>
				<h1 data-rise style={{ '--rise': '0' } as CSSProperties}>
					{data.title}
				</h1>
				<p data-rise style={{ '--rise': '1' } as CSSProperties}>
					{data.description}
				</p>
				{first ? (
					<TextLink
						tone="prose"
						href={routes.blogPost.href({ slug: first.slug })}
						{...css(blogInlineLinkCss)}
					>
						Start with part 1 →
					</TextLink>
				) : null}
			</header>
			<BlogPostList
				posts={data.posts}
				eyebrow={(_post, index) => `Part ${index + 1}`}
			/>
		</section>
	)
}

const pageCss = {
	'--max-width': '46rem',
	'--margin-inline': 'auto',
	'--padding': `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} + ${spacing.md})) clamp(${spacing.lg}, 4vw, ${spacing['2xl']}) clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
} satisfies TokenamiProperties

const eyebrowCss = {
	'--margin': 0,
	'--color': colors.textMuted,
	'--font-size': '0.82rem',
	'--font-weight': 650,
	'--letter-spacing': '0.08em',
	'--text-transform': 'uppercase',
} satisfies TokenamiProperties
