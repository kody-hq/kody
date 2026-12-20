import { css } from '@tokenami/css'
import { sessionStuckKindLabels } from '#universal/session-analytics.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import {
	AccountManagementPanel,
	MetadataGrid,
} from './account-management-components.tsx'
import type { loadPackageSessionInsights } from '#start/server/package-session-insights'

type PackageSessionInsightsData = NonNullable<
	Awaited<ReturnType<typeof loadPackageSessionInsights>>
>

const mutedCss = {
	'--margin': 0,
	'--color': colors.textMuted,
	'--font-size': typography.fontSize.sm,
}

/**
 * How a public package does in agent sessions in other organizations that
 * turned on session analytics. Combined totals only.
 */
export function PackageSessionInsights({
	insights,
}: {
	insights: PackageSessionInsightsData
}) {
	if (!insights) return null
	return (
		<AccountManagementPanel
			title="Agent sessions"
			description={`How this package does in agent sessions in organizations that turned on session analytics, over the last ${insights.windowDays} days. Combined totals only: no organization, person, or session is identified.`}
			testId="package-session-insights"
		>
			{insights.available ? (
				<MetadataGrid
					items={[
						{ label: 'Sessions', value: insights.sessions.toLocaleString() },
						{ label: 'Organizations', value: insights.orgs.toLocaleString() },
						{
							label: 'Ended without errors',
							value: `${Math.round((insights.endedWithoutErrors / insights.sessions) * 100)}%`,
						},
						...insights.stuckKinds.map((kind) => ({
							key: `stuck:${kind.stuckKind}`,
							label: `Stuck: ${sessionStuckKindLabels[kind.stuckKind]}`,
							value: `${kind.sessions.toLocaleString()} sessions`,
						})),
					]}
				/>
			) : (
				<p {...css(mutedCss)}>
					Numbers appear once this package has at least {insights.minSessions}{' '}
					sessions from at least {insights.minOrgs} organizations.
				</p>
			)}
		</AccountManagementPanel>
	)
}

export function PackageSessionInsightsPlaceholder() {
	return (
		<AccountManagementPanel
			title="Agent sessions"
			description="How this package does in agent sessions in organizations that turned on session analytics."
			testId="package-session-insights"
		>
			<div
				{...css({
					'--display': 'grid',
					'--gap': spacing.md,
					'--min-height': '4.5rem',
					'--{&>span}_height': '0.75rem',
					'--{&>span}_border-radius': '999px',
					'--{&>span}_background': colors.borderSubtle,
				})}
				aria-hidden="true"
			>
				<span />
				<span {...css({ '--width': '70%' })} />
			</div>
		</AccountManagementPanel>
	)
}
