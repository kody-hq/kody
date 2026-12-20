import { css, type TokenamiProperties } from '@tokenami/css'
import { customerCpuDescription } from '#universal/credits.ts'
import { TextLink } from '../components/text-link.tsx'
import {
	surfaceCardCss,
	nestedSurfaceDarkCss,
} from '#universal/styles/surface.ts'

import { chartColor, formatIntegerNumber } from '#client/charts/chart-theme.ts'
import { AccountManagementPanel } from './account-management-components.tsx'
import {
	warmWorkNudge,
	type AccountActivity,
	type CreditsAlarm,
	type IncludedComputeMeter,
} from '#universal/usage-presentation.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import {
	descriptionCss,
	getAccentCalloutCss,
} from '#universal/styles/style-primitives.ts'

/**
 * Activity, included compute, and the credits alarm on `/account/usage`,
 * rendered once above plan limits and the Credits section.
 */

function formatActivityMonth(month: string): string {
	const date = new Date(`${month}-01T00:00:00.000Z`)
	if (Number.isNaN(date.getTime())) return month
	return date.toLocaleString('en-US', {
		month: 'long',
		year: 'numeric',
		timeZone: 'UTC',
	})
}

export function renderCreditsAlarm(
	alarm: CreditsAlarm | null,
	options: { showAction: boolean },
) {
	if (!alarm) return null
	return (
		<div
			role={alarm.tone === 'warn' ? 'alert' : 'status'}
			data-credits-alarm={alarm.kind}
			{...css(
				getAccentCalloutCss({
					accentColor: alarm.tone === 'warn' ? chartColor.amber : undefined,
				}),
			)}
		>
			<p
				{...css({
					'--margin': 0,
					'--font-weight': typography.fontWeight.semibold,
					'--color': colors.text,
				})}
			>
				{alarm.title}
			</p>
			<p {...css(descriptionCss)}>{alarm.body}</p>
			{options.showAction ? (
				<p {...css({ '--margin': 0 })}>
					<TextLink href={alarm.action.href}>{alarm.action.label}</TextLink>
				</p>
			) : null}
		</div>
	)
}

export function renderActivityPanel(
	activity: AccountActivity,
	options: { note?: string } = {},
) {
	return (
		<AccountManagementPanel
			title="Activity this month"
			description={`Code executions and runs in ${formatActivityMonth(activity.month)} (UTC). Updated hourly.`}
		>
			<dl data-account-activity {...css(activityGridCss)}>
				{activity.metrics.map((item) => (
					<div
						key={item.metric}
						data-account-activity-metric={item.metric}
						{...activityTileProps}
					>
						<dt {...css(activityLabelCss)}>{item.label}</dt>
						<dd className={activityValueClass}>
							{formatIntegerNumber(item.count)}
						</dd>
					</div>
				))}
			</dl>
			{options.note ? <p {...css(descriptionCss)}>{options.note}</p> : null}
			<p {...css(nudgeCss)}>{warmWorkNudge}</p>
		</AccountManagementPanel>
	)
}

export function renderIncludedComputePanel(input: {
	meters: Array<IncludedComputeMeter>
	summary: string
}) {
	if (input.meters.length === 0) return null
	const informational = input.meters.every((meter) => meter.informational)
	return (
		<AccountManagementPanel
			title={informational ? 'Behind the scenes' : 'Monthly includes'}
			description={input.summary}
		>
			<ul data-included-compute {...css(meterListCss)}>
				{input.meters.map((meter) => (
					<li
						key={meter.resource}
						data-included-compute-meter={meter.resource}
						data-included-compute-tone={meter.tone}
						{...css(meterRowCss)}
					>
						<div className={meterHeadClass}>
							<span
								{...css({
									'--font-weight': typography.fontWeight.semibold,
									'--color': colors.text,
								})}
							>
								{meter.label}
							</span>
							<span
								data-included-compute-status
								{...css({
									'--font-size': typography.fontSize.sm,
									'--color':
										meter.tone === 'attention'
											? colors.warningText
											: colors.textMuted,
									'--font-weight':
										meter.tone === 'attention'
											? typography.fontWeight.semibold
											: typography.fontWeight.normal,
								})}
							>
								{meter.status}
							</span>
						</div>
						{meter.informational ? null : (
							<div
								role="img"
								aria-label={`${meter.label}: ${meter.status}`}
								className={meterTrackClass}
							>
								<div
									data-included-compute-bar={meter.barPercent}
									{...css({
										'--height': '100%',
										'--width': `${meter.barPercent}%`,
										'--background':
											meter.tone === 'attention'
												? chartColor.amber
												: chartColor.blue,
									})}
								/>
							</div>
						)}
						<p className={meterCountsClass}>
							{meter.informational
								? `${formatIntegerNumber(meter.current)} ${meter.unitLabel} this month`
								: `${formatIntegerNumber(meter.current)} of ${formatIntegerNumber(meter.include)} ${meter.unitLabel} included`}
						</p>
						{meter.resource === 'customer_code_cpu_ms' ? (
							<p className={meterCountsClass}>{customerCpuDescription}</p>
						) : null}
					</li>
				))}
			</ul>
		</AccountManagementPanel>
	)
}

const activityGridCss: TokenamiProperties = {
	'--margin': 0,
	'--display': 'grid',
	'--grid-template-columns': 'repeat(4, minmax(0, 1fr))',
	'--gap': spacing.md,
	'--mobile_grid-template-columns': 'repeat(2, minmax(0, 1fr))',
}

const activityTileProps = css(surfaceCardCss, {
	'--dark_background': nestedSurfaceDarkCss['--background'],
	'--dark_border-color': nestedSurfaceDarkCss['--border-color'],
	'--dark_box-shadow': 'none',
	'--display': 'grid',
	'--gap': spacing.xs,
	'--padding': `${spacing.sm} ${spacing.md}`,
	'--min-width': '0',
})

const activityLabelCss: TokenamiProperties = {
	'--font-size': typography.fontSize.sm,
	'--color': colors.textMuted,
}

const [activityValueClass] = css.compose({
	'--margin': 0,
	'--font-size': 'clamp(1.5rem, 3vw, 2rem)',
	'--font-weight': 760,
	'--letter-spacing': '-0.02em',
	'--font-variant-numeric': 'tabular-nums',
	'--color': 'var(--color_text)',
})()

const nudgeCss: TokenamiProperties = {
	'--margin': 0,
	'--font-size': typography.fontSize.sm,
	'--color': colors.textMuted,
	'--text-wrap': 'pretty',
}

const meterListCss: TokenamiProperties = {
	'--margin': 0,
	'--padding': 0,
	'--list-style': 'none',
	'--display': 'grid',
	'--gap': spacing.md,
}

const meterRowCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.sm,
}

const [meterHeadClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--justify-content': 'space-between',
	'--align-items': 'baseline',
	'--gap': 'var(--space_sm)',
})()

const [meterTrackClass] = css.compose({
	'--height': '8px',
	'--border-radius': 'var(--radius_md)',
	'--background': 'var(--color_border)',
	'--overflow': 'hidden',
})()

const [meterCountsClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_sm)',
	'--color': 'var(--color_text-muted)',
	'--font-variant-numeric': 'tabular-nums',
})()
