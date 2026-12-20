import { css, type TokenamiProperties } from '@tokenami/css'
import { SiteLink } from '../components/site-link.tsx'

import {
	caseStudies,
	caseStudyAttribution,
	type CaseStudy,
} from '#universal/case-studies.ts'
import { routes } from '#universal/routes.ts'
import { pageHeadCss } from '#universal/styles/style-primitives.ts'
import {
	articleMeasure,
	colors,
	pageGutter,
	spacing,
} from '#universal/styles/tokens.ts'

/**
 * Case studies index. Mirrors the case-studies blog post (`early-kody-users`)
 * so `/case-studies` and deep links like `#maciek-sitkowski` stay live.
 * Section `id`s match homepage carousel `storyAnchor` values; the carousel
 * links to the blog as the long-form home.
 */

export function CaseStudiesRoute() {
	return (
		<article {...css(pageCss)}>
			<header {...headProps}>
				<h1>Case studies</h1>
				<p>
					Longer notes from people using Kody: how it shows up in their work, in
					their words. The same stories also live on the{' '}
					<SiteLink href={routes.blogPost.href({ slug: 'early-kody-users' })}>
						case studies blog post
					</SiteLink>
					.
				</p>
			</header>

			<div {...css(listCss)}>
				{caseStudies.map((study: CaseStudy) => {
					const attribution = caseStudyAttribution(study)
					return (
						<section key={study.id} {...css(studyCss)}>
							<h2 id={study.id} className={studyTitleClass}>
								{study.href ? (
									<SiteLink href={study.href} className={nameLinkClass}>
										{study.name}
									</SiteLink>
								) : (
									study.name
								)}
							</h2>
							{attribution ? (
								<p className={attributionClass}>{attribution}</p>
							) : null}
							<blockquote className={quoteClass}>
								{study.body.split(/\n\n+/).map((paragraph) => (
									<p key={paragraph.slice(0, 48)}>{paragraph}</p>
								))}
							</blockquote>
						</section>
					)
				})}
			</div>

			<p {...css(footCss)}>
				<SiteLink href={routes.home.href()} {...css(backLinkCss)}>
					← Home
				</SiteLink>
			</p>
		</article>
	)
}

const pageCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} + ${spacing.sm}))`,
	'--max-width': articleMeasure,
	'--margin-inline': 'auto',
	'--padding': `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} + ${spacing.md})) ${pageGutter} clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
}

const headProps = css(
	{
		'--display': 'grid',
		'--gap': spacing.md,
	},
	pageHeadCss,
	{
		'--{&_h1}_margin': 0,
		'--{&_h1}_font-size': 'clamp(2.1rem, 5vw, 3rem)',
		'--{&_h1}_font-weight': 760,
		'--{&_h1}_letter-spacing': '-0.028em',
		'--{&_h1}_line-height': 1.06,
		'--{&_h1}_text-wrap': 'balance',
		'--{&>p}_margin': '0 auto',
		'--{&>p}_max-width': '36rem',
		'--{&>p}_font-size': '1.05rem',
		'--{&>p}_line-height': 1.55,
		'--{&>p}_color': colors.textMuted,
		'--{&>p_a}_color': colors.primaryText,
		'--{&>p_a}_text-decoration': 'none',
		'--{&>p_a}_font-weight': 550,
		'--{&>p_a:hover}_color': colors.text,
	},
)

const listCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': `clamp(${spacing['2xl']}, 5vw, calc(${spacing['2xl']} + ${spacing.sm}))`,
}

const studyCss: TokenamiProperties = { '--margin': 0 }

const [studyTitleClass] = css.compose({
	'--margin': '0 0 var(--space_xs)',
	'--font-size': '1.55rem',
	'--font-weight': 700,
	'--letter-spacing': '-0.02em',
	'--line-height': 1.2,
	'--scroll-margin-top': '5rem',
})()

const [nameLinkClass] = css.compose({
	'--color': 'currentColor',
	'--text-decoration': 'none',
	'--hover_color': 'var(--color_primary-text)',
})()

const [attributionClass] = css.compose({
	'--margin': '0 0 var(--space_md)',
	'--font-size': '1rem',
	'--line-height': 1.5,
	'--color': 'var(--color_text-muted)',
})()

const [quoteClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_md)',
	'--margin': 0,
	'--padding': 0,
	'--border': 'none',
	'--{&>p}_margin': 0,
	'--{&>p}_font-size': '1.05rem',
	'--{&>p}_line-height': 1.65,
	'--{&>p}_color': 'var(--color_text)',
})()

const footCss: TokenamiProperties = { '--margin': 0 }

const backLinkCss: TokenamiProperties = {
	'--font-size': '0.95rem',
	'--font-weight': 550,
	'--color': colors.primaryText,
	'--text-decoration': 'none',
	'--hover_color': colors.text,
}
