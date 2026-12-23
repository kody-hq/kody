/** @jsxImportSource @emotion/react */
import { customerCpuDescription } from '#universal/credits.ts'
import { TextLink } from '../components/text-link.tsx'
import type { CSSObject } from '@emotion/react'
import { chartColor, formatIntegerNumber } from '#client/charts/chart-theme.ts'
import { AccountManagementPanel } from './account-management-components.tsx'
import {
	warmWorkNudge,
	type AccountActivity,
	type CreditsAlarm,
	type IncludedComputeMeter,
} from '#universal/usage-presentation.ts'
import {
	colors,
	mq,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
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
			css={getAccentCalloutCss({
				accentColor: alarm.tone === 'warn' ? chartColor.amber : undefined,
			})}
		>
			<p
				css={{
					margin: 0,
					fontWeight: typography.fontWeight.semibold,
					color: colors.text,
				}}
			>
				{alarm.title}
			</p>
			<p css={descriptionCss}>{alarm.body}</p>
			{options.showAction ? (
				<p css={{ margin: 0 }}>
					<TextLink href={alarm.action.href}>{alarm.action.label}</TextLink>
				</p>
			) : null}
		</div>
	)
}

/** This month's counts as one row of numbers, without a box around each. */
export function renderActivityStrip(
	activity: AccountActivity,
	options: { note?: string } = {},
) {
	return (
		<div css={{ display: 'grid', gap: spacing.sm, minWidth: 0 }}>
			<h3 css={stripHeadingCss}>
				Activity this month
				<span css={stripHeadingNoteCss}>
					{formatActivityMonth(activity.month)} (UTC), updated hourly
				</span>
			</h3>
			<dl data-account-activity css={activityStripCss}>
				{activity.metrics.map((item) => (
					<div
						key={item.metric}
						data-account-activity-metric={item.metric}
						css={activityItemCss}
					>
						<dt css={activityLabelCss}>{item.label}</dt>
						<dd css={activityValueCss}>{formatIntegerNumber(item.count)}</dd>
					</div>
				))}
			</dl>
			{options.note ? <p css={nudgeCss}>{options.note}</p> : null}
			<p css={nudgeCss}>{warmWorkNudge}</p>
		</div>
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
			<ul data-included-compute css={meterListCss}>
				{input.meters.map((meter) => (
					<li
						key={meter.resource}
						data-included-compute-meter={meter.resource}
						data-included-compute-tone={meter.tone}
						css={meterRowCss}
					>
						<div css={meterHeadCss}>
							<span
								css={{
									fontWeight: typography.fontWeight.semibold,
									color: colors.text,
								}}
							>
								{meter.label}
							</span>
							<span
								data-included-compute-status
								css={{
									fontSize: typography.fontSize.sm,
									color:
										meter.tone === 'attention'
											? colors.warningText
											: colors.textMuted,
									fontWeight:
										meter.tone === 'attention'
											? typography.fontWeight.semibold
											: typography.fontWeight.normal,
								}}
							>
								{meter.status}
							</span>
						</div>
						{meter.informational ? null : (
							<div
								role="img"
								aria-label={`${meter.label}: ${meter.status}`}
								css={meterTrackCss}
							>
								<div
									data-included-compute-bar={meter.barPercent}
									css={{
										height: '100%',
										width: `${meter.barPercent}%`,
										background:
											meter.tone === 'attention'
												? chartColor.amber
												: chartColor.blue,
									}}
								/>
							</div>
						)}
						<p css={meterCountsCss}>
							{meter.informational
								? `${formatIntegerNumber(meter.current)} ${meter.unitLabel} this month`
								: `${formatIntegerNumber(meter.current)} of ${formatIntegerNumber(meter.include)} ${meter.unitLabel} included`}
						</p>
						{meter.resource === 'customer_code_cpu_ms' ? (
							<p css={meterCountsCss}>{customerCpuDescription}</p>
						) : null}
					</li>
				))}
			</ul>
		</AccountManagementPanel>
	)
}

const stripHeadingCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap' as const,
	alignItems: 'baseline',
	columnGap: spacing.sm,
	margin: 0,
	fontSize: typography.fontSize.sm,
	fontWeight: typography.fontWeight.semibold,
	color: colors.text,
}

const stripHeadingNoteCss: CSSObject = {
	fontWeight: typography.fontWeight.normal,
	color: colors.textMuted,
}

const activityStripCss: CSSObject = {
	margin: 0,
	display: 'grid',
	gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
	columnGap: spacing.md,
	rowGap: spacing.sm,
	paddingBlock: spacing.sm,
	borderBlock: `1px solid ${colors.borderSubtle}`,
	[mq.mobile]: { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
}

const activityItemCss: CSSObject = {
	display: 'grid',
	minWidth: 0,
}

const activityLabelCss: CSSObject = {
	fontSize: typography.fontSize.sm,
	color: colors.textMuted,
}

const activityValueCss: CSSObject = {
	margin: 0,
	fontSize: typography.fontSize.lg,
	fontWeight: typography.fontWeight.semibold,
	fontVariantNumeric: 'tabular-nums' as const,
	color: colors.text,
}

const nudgeCss: CSSObject = {
	margin: 0,
	fontSize: typography.fontSize.sm,
	color: colors.textMuted,
	textWrap: 'pretty' as const,
}

const meterListCss: CSSObject = {
	margin: 0,
	padding: 0,
	listStyle: 'none',
	display: 'grid',
	gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 15rem), 1fr))',
	columnGap: spacing.lg,
	rowGap: spacing.md,
}

const meterRowCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.xs,
}

const meterHeadCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap' as const,
	justifyContent: 'space-between',
	alignItems: 'baseline',
	gap: spacing.sm,
}

const meterTrackCss: CSSObject = {
	height: '8px',
	borderRadius: radius.md,
	background: colors.border,
	overflow: 'hidden',
}

const meterCountsCss: CSSObject = {
	margin: 0,
	fontSize: typography.fontSize.sm,
	color: colors.textMuted,
	fontVariantNumeric: 'tabular-nums' as const,
}
