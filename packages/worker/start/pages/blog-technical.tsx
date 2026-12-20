import { css, type TokenamiProperties } from '@tokenami/css'
import type { ComponentProps } from 'react'
import { routes } from '#universal/routes.ts'
import { colors, radius, typography } from '#universal/styles/tokens.ts'
import { SiteLink } from '../components/site-link.tsx'

/**
 * The `technical` category's look: monospace headings, a faint green
 * graph-paper grid, and a `~/blog/technical` breadcrumb. Applied only to the
 * technical archive and technical posts; site chrome and other categories
 * keep the editorial look.
 */
const TECHNICAL_BLOG_CATEGORY = 'technical'

export function isTechnicalBlogCategory(slug: string) {
	return slug === TECHNICAL_BLOG_CATEGORY
}

const gridLine = (percent: number) =>
	`color-mix(in srgb, ${colors.primary} ${percent}%, transparent)`

const readingPanel = (percent: number) =>
	`color-mix(in srgb, ${colors.background} ${percent}%, transparent)`

export const blogTechnicalThemeCss = {
	'--position': 'relative',
	'--isolation': 'isolate',

	// Full-bleed paper behind the reading column; `body` clips overflow-x.
	'--after_content': '""',
	'--after_position': 'absolute',
	'--after_z-index': -2,
	'--after_top': '0',
	'--after_bottom': '0',
	'--after_left': 'calc(50% - 50vw)',
	'--after_right': 'calc(50% - 50vw)',
	'--after_pointer-events': 'none',
	'--after_background-image': [
		`linear-gradient(${gridLine(14)} 1px, transparent 1px)`,
		`linear-gradient(90deg, ${gridLine(14)} 1px, transparent 1px)`,
		`linear-gradient(${gridLine(7)} 1px, transparent 1px)`,
		`linear-gradient(90deg, ${gridLine(7)} 1px, transparent 1px)`,
	].join(', '),
	'--after_background-size': '120px 120px, 120px 120px, 24px 24px, 24px 24px',
	'--after_background-position': 'center top',
	'--after_mask-image':
		'linear-gradient(to bottom, transparent, #000 6rem, #000 calc(100% - 10rem), transparent)',

	// Reading panel: the theme background at 88% (82% dark, where the lines
	// are dimmer) keeps the grid a faint texture behind the words.
	'--before_content': '""',
	'--before_position': 'absolute',
	'--before_z-index': -1,
	'--before_inset': 'clamp(1rem, 3vw, 2rem) 0 clamp(2rem, 5vw, 3.5rem)',
	'--before_pointer-events': 'none',
	'--before_background': `light-dark(${readingPanel(88)}, ${readingPanel(82)})`,
	'--before_border-radius': radius.card,
	'--squircle_before_border-radius': '1.75rem',
	'--squircle_before_corner-shape': 'squircle',
	'--mobile_before_inset-inline': '0.5rem',
	'--{&_h1,&_h2,&_h3}_font-family': typography.fontFamilyMono,
	'--{&_h1,&_h2,&_h3}_letter-spacing': '-0.01em',
	'--{&_header_h1}_font-size': 'clamp(1.75rem, 4.4vw, 2.5rem)',
	'--{&_header_h1}_line-height': 1.15,
} satisfies TokenamiProperties

/** Active-tab accent for the technical category in `BlogCategoryNav`. */
export const blogTechnicalTabCss = {
	'--current_color': colors.primaryText,
	'--current_font-family': typography.fontFamilyMono,
	'--current_font-size': '0.9rem',
	'--current_border-bottom-color': colors.primaryText,
} satisfies TokenamiProperties

/** `~/blog/technical`: links up to the blog and, from a post, the archive. */
export function BlogTechnicalBreadcrumb({
	current,
	...props
}: { current: 'archive' | 'post' } & ComponentProps<'nav'>) {
	const [className, style] = breadcrumb(props)
	return (
		<nav aria-label="Breadcrumb" {...props} className={className} style={style}>
			<SiteLink href={routes.blog.href()}>~/blog</SiteLink>
			<span aria-hidden="true">/</span>
			{current === 'post' ? (
				<SiteLink
					href={routes.blogCategory.href({
						category: TECHNICAL_BLOG_CATEGORY,
					})}
				>
					technical
				</SiteLink>
			) : (
				<span aria-current="page">technical</span>
			)}
		</nav>
	)
}

const breadcrumb = css.compose({
	'--display': 'inline-flex',
	'--align-items': 'baseline',
	'--gap': 'var(--space_xs)',
	'--font-family': 'var(--font_mono)',
	'--font-size': '0.9rem',
	'--font-weight': 600,
	'--color': 'var(--color_text-muted)',
	'--{&_a}_color': 'var(--color_primary-text)',
	'--{&_a}_text-decoration': 'none',
	'--{&_a:hover}_color': 'var(--color_text)',
	'--{&_a:hover}_text-decoration': 'underline',
	'--{&_a:hover}_text-underline-offset': '3px',
	'--current_color': 'var(--color_text)',
})
