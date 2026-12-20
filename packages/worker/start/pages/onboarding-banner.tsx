import { css } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import { publicAsset } from '../public-assets.ts'
import type { OnboardingChecklistLoaderData } from '#universal/loader-data.ts'
import { noticeCardCss } from './account-management-components.tsx'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { onboardingPath } from '#client/routes/onboarding-redirect.ts'
import {
	getFirstUndoneChecklistItemLabel,
	shouldShowOnboardingChecklist,
} from '#universal/onboarding-checklist.ts'

type OnboardingBannerOptions = {
	checklist?: OnboardingChecklistLoaderData | null
}

/**
 * Callout shown when the signed-in verified user still needs MCP host setup.
 * Ported from the prototype's `.onboard-callout`: a quiet horizontal surface
 * banner — mascot cutout standing on the bottom edge, copy in the middle, the
 * green pill CTA on the right. Green lives in the CTA, never in the chrome.
 */
export function renderOnboardingBanner(options?: OnboardingBannerOptions) {
	const checklist = options?.checklist
	const showChecklistProgress = shouldShowOnboardingChecklist(checklist)
	const nextLabel =
		showChecklistProgress && checklist
			? getFirstUndoneChecklistItemLabel(checklist)
			: null

	return (
		<section
			aria-label="Get started with Kody"
			{...css(noticeCardCss, {
				'--display': 'flex',
				'--align-items': 'center',
				'--flex-wrap': 'wrap',
				'--gap': spacing.md,
				'--padding': `${spacing.md} ${spacing.md}`,
			})}
		>
			<img
				src={publicAsset('/images/kody-connect-callout.webp')}
				alt=""
				width={88}
				height={88}
				{...css({
					'--width': '88px',
					'--height': '88px',
					'--object-fit': 'contain',
					'--object-position': 'bottom',
					'--flex': 'none',
					'--align-self': 'flex-end',

					// The mascot is a cutout: it stands on the banner's bottom
					// edge rather than floating inside it.
					'--margin-bottom': `calc(-1 * ${spacing.md})`,
				})}
			/>
			<div {...css({ '--flex': 1, '--min-width': '0' })}>
				<h2
					{...css({
						'--margin': 0,
						'--font-size': '1.08rem',
						'--font-weight': 700,
						'--letter-spacing': '-0.01em',
						'--line-height': 1.3,
					})}
				>
					Connect your AI agent
				</h2>
				<p
					{...css({
						'--margin': `${spacing.xs} 0 0`,
						'--color': colors.textMuted,
						'--font-size': '0.95rem',
						'--line-height': 1.5,
					})}
				>
					{showChecklistProgress && nextLabel
						? `Next up: ${nextLabel}`
						: 'Kody works through MCP. Add this deployment as an MCP server in Cursor, Claude, Copilot, or any MCP-capable agent, then ask your agent to help you get set up.'}
				</p>
			</div>
			<Button
				href={onboardingPath}
				variant="primary"
				size="lg"
				{...css({
					'--flex': 'none',
					'--font-size': '0.95rem',
					'--padding': `${spacing.md} ${spacing.lg}`,
				})}
			>
				{showChecklistProgress ? 'Continue onboarding' : 'Connect your agent'}
			</Button>
		</section>
	)
}
