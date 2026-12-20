import { css } from '@tokenami/css'
import { TextLink } from '../components/text-link.tsx'
import { Button } from '../components/button.tsx'
import {
	cardCss,
	pageDescriptionCss,
	pageHeaderCss,
	pageTitleCss,
	stackedPageCss,
} from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import type { TipsUnsubscribeOutcome } from '#universal/token-outcomes.ts'

export function UnsubscribeTipsRoute({
	data,
}: {
	data: TipsUnsubscribeOutcome
}) {
	return (
		<section {...pageProps}>
			<header {...css(pageHeaderCss)}>
				<h1 {...css(pageTitleCss)}>
					{data.ok ? 'Unsubscribed from tips' : 'Unsubscribe from tips'}
				</h1>
				<p {...css(pageDescriptionCss)}>
					{data.ok
						? 'Kody tips are the usage-state campaign nudges. Verification, billing, and error-rate mail is unchanged.'
						: 'We could not unsubscribe this address from Kody tips.'}
				</p>
			</header>
			<div {...css(cardCss)}>
				<p
					role={data.ok ? 'status' : 'alert'}
					{...css({
						'--color': data.ok ? colors.text : colors.error,
						'--font-size': typography.fontSize.base,
						'--margin': 0,
					})}
				>
					{data.ok ? data.message : data.error}
				</p>
				{data.ok ? (
					<Button
						href="/account"
						variant="primary"
						size="md"
						{...css(ctaButtonCss)}
					>
						Go to account
					</Button>
				) : (
					<TextLink tone="muted" href="/account">
						Go to account
					</TextLink>
				)}
			</div>
		</section>
	)
}

const pageProps = css(stackedPageCss, {
	'--max-width': '36rem',
	'--margin': '0 auto',
	'--gap': spacing.lg,
})

const ctaButtonCss = { '--display': 'inline-flex', '--text-decoration': 'none' }
