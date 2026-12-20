import { css, type TokenamiProperties } from '@tokenami/css'
import {
	landingArtAttrs,
	publicAsset,
	publicAssetSrcSet,
} from '../public-assets.ts'

import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import {
	cardCss,
	cardTitleCss,
	descriptionCss,
} from '#universal/styles/style-primitives.ts'

const kodyImages = {
	keys: {
		...landingArtAttrs('kody-keys'),
		alt: 'Kody the koala proudly holding a set of golden keys',
	},
	handoff: {
		src: '/images/kody-hands-you-the-key.webp',
		alt: 'Kody the koala handing a golden key to you',
	},
} as const

const chipCss: TokenamiProperties = {
	'--padding': `${spacing.xs} ${spacing.sm}`,
	'--border-radius': radius.full,
	'--border': `1px solid ${colors.border}`,
	'--font-size': typography.fontSize.sm,
	'--white-space': 'nowrap',
}

const [diagramRowClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_xs)',
	'--flex-wrap': 'wrap',
	'--margin': 0,
})()

const [diagramLabelClass] = css.compose({
	'--font-size': 'var(--size_sm)',
	'--font-weight': 'var(--weight_medium)',
	'--color': 'var(--color_text-muted)',
	'--min-width': '6.5rem',
})()

const [diagramArrowClass] = css.compose({
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
})()

function renderDiagramChip(
	label: string,
	tone: 'plain' | 'their' | 'yours' = 'plain',
) {
	return (
		<span
			{...css(
				chipCss,
				tone === 'their'
					? {
							'--text-decoration': 'line-through',
							'--color': colors.textMuted,
							'--border-style': 'dashed',
						}
					: {},
				tone === 'yours'
					? {
							'--border-color': colors.primary,
							'--background-color': colors.primarySoftest,
							'--color': colors.primaryText,
							'--font-weight': typography.fontWeight.medium,
						}
					: {},
			)}
		>
			{label}
		</span>
	)
}

/**
 * "Bring your own keys" pitch. Shared with the integrations page so the
 * story stays consistent with onboarding.
 */
export function renderByokExplainer(options?: {
	image?: keyof typeof kodyImages
}) {
	const image = kodyImages[options?.image ?? 'keys']

	return (
		<section aria-label="Bring your own keys" {...css(cardCss)}>
			<div
				{...css({
					'--display': 'grid',
					'--grid-template-columns': 'minmax(8rem, 11rem) minmax(0, 1fr)',
					'--gap': spacing.lg,
					'--align-items': 'start',
					'--mobile_grid-template-columns': '1fr',
					'--mobile_justify-items': 'center',
				})}
			>
				<img
					src={publicAsset(image.src)}
					srcSet={
						'srcSet' in image ? publicAssetSrcSet(image.srcSet) : undefined
					}
					sizes={'sizes' in image ? image.sizes : undefined}
					loading={'loading' in image ? image.loading : 'lazy'}
					decoding="async"
					alt={image.alt}
					width={640}
					height={640}
					{...css({
						'--width': '100%',
						'--max-width': '11rem',
						'--height': 'auto',
						'--border-radius': radius.lg,
						'--border': `1px solid ${colors.border}`,
					})}
				/>
				<div {...css({ '--display': 'grid', '--gap': spacing.md })}>
					<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
						<h2 {...css(cardTitleCss)}>Bring your own keys</h2>
						<p {...css(descriptionCss)}>
							You create the connection yourself, and your agent walks you
							through it, so it is completely yours: your app, your scopes, no
							middleman.
						</p>
					</div>
					<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
						<p className={diagramRowClass}>
							<span className={diagramLabelClass}>Typical apps</span>
							{renderDiagramChip('You')}
							<span aria-hidden="true" className={diagramArrowClass}>
								→
							</span>
							{renderDiagramChip('Their shared app', 'their')}
							<span aria-hidden="true" className={diagramArrowClass}>
								→
							</span>
							{renderDiagramChip('GitHub')}
						</p>
						<p className={diagramRowClass}>
							<span className={diagramLabelClass}>Kody (BYO)</span>
							{renderDiagramChip('You')}
							<span aria-hidden="true" className={diagramArrowClass}>
								→
							</span>
							{renderDiagramChip('Your own app', 'yours')}
							<span aria-hidden="true" className={diagramArrowClass}>
								→
							</span>
							{renderDiagramChip('GitHub')}
						</p>
					</div>
					<ul
						{...css({
							'--margin': 0,
							'--padding-left': spacing.lg,
							'--display': 'grid',
							'--gap': spacing.xs,
							'--color': colors.text,
						})}
					>
						<li>
							<strong>Your keys, your scopes.</strong> You decide exactly what
							Kody can touch, and you can revoke it anytime.
						</li>
						<li>
							<strong>Full control when you want it.</strong> Bring-your-own
							keeps nothing between you and the provider: your app, your scopes.
						</li>
						<li>
							<strong>No fixed list.</strong> If it has an API, your Kody can
							learn to use it.
						</li>
					</ul>
					<p {...css(descriptionCss)}>
						Bring-your-own takes a few minutes of setup; your agent does the
						tedious parts.
					</p>
				</div>
			</div>
		</section>
	)
}
