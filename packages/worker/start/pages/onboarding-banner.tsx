/** @jsxImportSource @emotion/react */
import { Button } from '../components/button.tsx'
import { publicAsset } from '../public-assets.ts'
import type { OnboardingChecklistLoaderData } from '#universal/loader-data.ts'
import { noticeCardCss } from './account-management-components.tsx'
import { colors, mq, spacing, typography } from '#universal/styles/tokens.ts'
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
 * banner: mascot cutout standing on the bottom edge, copy in the middle, the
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
			css={{
				...noticeCardCss,
				display: 'flex',
				alignItems: 'center',
				flexWrap: 'wrap',
				gap: spacing.md,
				padding: `${spacing.md} ${spacing.md}`,
				[mq.mobile]: {
					display: 'grid',
					gridTemplateAreas: '"copy copy" "action mascot"',
					gridTemplateColumns: 'minmax(0, 1fr) auto',
				},
			}}
		>
			<img
				src={publicAsset('/images/kody-connect-callout.webp')}
				alt=""
				width={88}
				height={88}
				css={{
					width: '88px',
					height: '88px',
					objectFit: 'contain',
					objectPosition: 'bottom',
					flex: 'none',
					alignSelf: 'flex-end',
					// The mascot is a cutout: it stands on the banner's bottom
					// edge rather than floating inside it.
					marginBottom: `calc(-1 * ${spacing.md})`,
					[mq.mobile]: {
						gridArea: 'mascot',
						width: '64px',
						height: '64px',
					},
				}}
			/>
			<div css={{ flex: 1, minWidth: 0, [mq.mobile]: { gridArea: 'copy' } }}>
				<h2
					css={{
						margin: 0,
						fontSize: typography.fontSize.lg,
						fontWeight: 700,
						letterSpacing: '-0.01em',
						lineHeight: 1.3,
					}}
				>
					Connect your AI agent
				</h2>
				<p
					css={{
						margin: `${spacing.xs} 0 0`,
						color: colors.textMuted,
						fontSize: typography.fontSize.base,
						lineHeight: 1.5,
					}}
				>
					{showChecklistProgress && nextLabel
						? `Next up: ${nextLabel}`
						: 'Kody works through MCP. Add this deployment as an MCP server in Cursor, Claude, Copilot, or any MCP-capable agent, then ask your agent to help you get set up.'}
				</p>
			</div>
			<Button
				href={onboardingPath}
				variant="primary"
				size="md"
				css={{
					flex: 'none',
					[mq.mobile]: {
						gridArea: 'action',
						justifySelf: 'start',
						maxWidth: '100%',
						whiteSpace: 'normal',
					},
				}}
			>
				{showChecklistProgress ? 'Continue onboarding' : 'Connect your agent'}
			</Button>
		</section>
	)
}
