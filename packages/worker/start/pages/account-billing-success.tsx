import { css } from '@tokenami/css'
import { TextLink } from '../components/text-link.tsx'
import { Button } from '../components/button.tsx'
import { kodyDiscordInviteUrl } from '#universal/community-links.ts'
import type { AccountBillingSuccessLoaderData } from '#universal/loader-data.ts'
import {
	giftTrialFirstChargeCopy,
	giftTrialSingleInvoicePromoCopy,
} from './gift-trial-checkout-copy.tsx'
import {
	cardCss,
	pageDescriptionCss,
	pageHeaderCss,
	pageTitleCss,
	stackedPageCss,
} from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'

const onboardingPath = '/onboarding'
export function AccountBillingSuccessPage({
	data,
	billingPath,
}: {
	billingPath: string
	data: AccountBillingSuccessLoaderData
}) {
	if (data.planTransfer) {
		const completed = data.planTransfer.status === 'completed'
		return (
			<section {...pageProps}>
				<header {...css(pageHeaderCss)}>
					<h1 {...css(pageTitleCss)}>
						{completed ? 'Plan moved' : 'Finishing your plan move'}
					</h1>
					<p {...css(pageDescriptionCss)}>
						{completed
							? 'Pro is active here. The other organization switched to Free and the unused value from its plan is now a credit on this organization. Nothing was deleted or moved between them.'
							: 'Pro is active here. Kody is still switching the other organization to Free and crediting its unused value. This page and the billing page retry automatically.'}
					</p>
				</header>
				<div {...css(cardCss)}>
					<div className={ctaRowClass}>
						<Button
							href={billingPath}
							variant="primary"
							size="md"
							{...css(primaryCtaCss)}
						>
							View billing
						</Button>
					</div>
				</div>
			</section>
		)
	}
	return (
		<section {...pageProps}>
			<header {...css(pageHeaderCss)}>
				<h1 {...css(pageTitleCss)}>You&rsquo;re in</h1>
				<p {...css(pageDescriptionCss)}>
					{data.giftTrialFirstChargeAt
						? 'Your Pro subscription is set up.'
						: 'Your paid plan is active. Same factory, more room for jobs, workflows, and daily volume.'}
				</p>
			</header>
			<div {...css(cardCss)}>
				<p {...css(statusCss)} role="status">
					{data.giftTrialFirstChargeAt
						? giftTrialFirstChargeCopy(data.giftTrialFirstChargeAt)
						: data.giftTrialSingleInvoicePromo
							? giftTrialSingleInvoicePromoCopy
							: 'Thanks for paying for the volume you actually use.'}
				</p>
				<div className={ctaRowClass}>
					<Button
						href={kodyDiscordInviteUrl}
						variant="primary"
						size="md"
						{...css(primaryCtaCss)}
					>
						Join the Kody Discord
					</Button>
					{data.needsOnboarding ? (
						<Button
							href={onboardingPath}
							variant="secondary"
							size="lg"
							{...css(secondaryCtaCss)}
						>
							Connect your agent
						</Button>
					) : null}
					<TextLink tone="muted" href={billingPath}>
						Manage billing
					</TextLink>
				</div>
			</div>
		</section>
	)
}
const pageProps = css(stackedPageCss, {
	'--max-width': '36rem',
	'--margin': '0 auto',
	'--gap': spacing.lg,
})

const statusCss = {
	'--color': colors.text,
	'--font-size': typography.fontSize.base,
	'--margin': 0,
}

const [ctaRowClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_md)',
	'--flex-wrap': 'wrap',
})()

const primaryCtaCss = {
	'--display': 'inline-flex',
	'--text-decoration': 'none',
}

const secondaryCtaCss = {
	'--display': 'inline-flex',
	'--text-decoration': 'none',
}
