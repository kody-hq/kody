import { css, type TokenamiProperties } from '@tokenami/css'
import {
	dashboardPanelCss,
	dashboardHeaderCss,
	dashboardHeadingCss,
	dashboardLinkCss,
} from './workspace-dashboard-styles.ts'
import { renderIcon } from '../components/icon.tsx'

import {
	formatWorkspaceChartUtcDay,
	type WorkspaceBilling,
	type WorkspaceRunCharts,
	workspaceChartsPartialSince,
} from '#universal/workspace-charts.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { chartColor } from '#client/charts/chart-theme.ts'
import { formatOnCreditsMicroUsd } from '#universal/usage-presentation.ts'
import {
	ExecutionHistoryChart,
	WorkspaceRankingChart,
} from './workspace-chart-views.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { surfaceLabel } from './account-activity-shared.ts'

export function WorkspaceCharts({
	charts,
	base,
}: {
	/** Null when the viewer can't read run history. */
	charts: WorkspaceRunCharts | null
	base: string
}) {
	const series = [
		{
			label: 'Success',
			color: chartColor.emerald,
			values: (charts?.days ?? []).map((day) => day.success),
		},
		{
			label: 'Error',
			color: chartColor.rose,
			values: (charts?.days ?? []).map((day) => day.error),
		},
		{
			label: 'Running',
			color: chartColor.blue,
			values: (charts?.days ?? []).map((day) => day.running),
		},
	]
	const partialSince = charts ? workspaceChartsPartialSince(charts) : null
	const partialNote = partialSince
		? `Showing runs since ${formatWorkspaceChartUtcDay(partialSince)}.`
		: null
	return (
		<div {...css(gridCss)}>
			{charts ? (
				<>
					<section {...css(panelCss)} aria-labelledby="execution-history">
						<div {...css(headerCss)}>
							<h2 id="execution-history" {...css(headingCss)}>
								{renderIcon('chart')} Execution history
							</h2>
							<span {...css(mutedCss)}>Last 7 days · UTC</span>
						</div>
						<div {...css(bodyCss)}>
							<ExecutionHistoryChart days={charts.days} />
							<div {...css(legendCss)}>
								{series.map((entry) => (
									<span key={entry.label}>
										<i
											aria-hidden="true"
											{...css({
												'--display': 'inline-block',
												'--width': '8px',
												'--height': '8px',
												'--border-radius': '2px',
												'--background': entry.color,
												'--margin-right': spacing.sm,
											})}
										/>
										{entry.label}
									</span>
								))}
							</div>
							{partialNote ? <p {...noteProps}>{partialNote}</p> : null}
							<p {...noteProps}>Package exports and child runs excluded.</p>
						</div>
					</section>
					<section {...css(panelCss)} aria-labelledby="activity-source">
						<div {...css(headerCss)}>
							<h2 id="activity-source" {...css(headingCss)}>
								{renderIcon('pie-chart')} Activity by source
							</h2>
							<span {...css(mutedCss)}>Last 7 days</span>
						</div>
						<div {...css(bodyCss)}>
							{charts.sources.length ? (
								<WorkspaceRankingChart
									id="workspace-sources"
									ariaLabel="Top-level execution counts by source"
									rows={charts.sources.map((source) => ({
										key: source.surface,
										label: surfaceLabel(source.surface),
										value: source.count,
										href: `${base}/activity?view=recent&status=all&triage=all&surface=${encodeURIComponent(source.surface)}`,
									}))}
								/>
							) : (
								<p className={emptyClass}>
									No top-level executions in this period.
								</p>
							)}
							{partialNote ? <p {...noteProps}>{partialNote}</p> : null}
						</div>
					</section>
				</>
			) : null}
		</div>
	)
}

export function WorkspaceBillingPanel({
	billing,
	base,
}: {
	billing: WorkspaceBilling | null
	base: string
}) {
	const spend = billing?.whereItWent
	const spendRows = [...(spend?.rows ?? [])]
		.filter((row) => row.creditsMicroUsd > 0)
		.sort((a, b) => b.creditsMicroUsd - a.creditsMicroUsd)
	return (
		<section
			{...css(panelCss, { '--grid-column': '1 / -1', '--height': '100%' })}
			aria-labelledby="credits-by-package"
		>
			<div {...css(headerCss)}>
				<h2 id="credits-by-package" {...css(headingCss)}>
					{renderIcon('wallet')} Credits spent by package
				</h2>
				<SiteLink {...css(moreCss)} href={`${base}/usage`}>
					Usage & billing
				</SiteLink>
			</div>
			<div {...billingGridProps}>
				<div {...css(spendColumnCss)}>
					{spendRows.length > 0 ? (
						<p {...noteProps}>
							{spend?.month} ·{' '}
							{formatOnCreditsMicroUsd(spend?.totalCreditsMicroUsd ?? 0)} beyond
							included usage
						</p>
					) : null}
					{spendRows.length ? (
						<WorkspaceRankingChart
							id="workspace-credit-spend"
							currency
							ariaLabel="Credits spent beyond included usage by package in US dollars"
							rows={spendRows.slice(0, 5).map((row) => ({
								key: row.packageId || 'ad-hoc',
								label: row.name,
								value: row.creditsMicroUsd / 1_000_000,
								href: row.href ?? `${base}/usage`,
							}))}
						/>
					) : (
						<p className={emptyClass}>
							No credits spent beyond included usage this month.
						</p>
					)}
					{spendRows.length > 5 ? (
						<SiteLink {...css(moreCss)} href={`${base}/usage`}>
							View all {spendRows.length} sources
						</SiteLink>
					) : null}
				</div>
				<div
					{...css({
						'--display': 'grid',
						'--gap': spacing.sm,
						'--align-content': 'start',
					})}
				>
					{(billing?.includedCompute ?? []).map((meter) => (
						<div key={meter.resource} {...css(spendColumnCss)}>
							<div className={labelClass}>
								<span>{meter.label}</span>
								<span>
									{meter.current.toLocaleString('en-US')}
									{!meter.informational
										? ` / ${meter.include.toLocaleString('en-US')}`
										: ''}
								</span>
							</div>
							{!meter.informational ? (
								<div
									role="meter"
									aria-label={`${meter.label}, monthly included usage`}
									aria-valuemin={0}
									aria-valuemax={Math.max(meter.include, meter.current, 1)}
									aria-valuenow={meter.current}
									aria-valuetext={`${meter.current} used, ${meter.include} included`}
									className={trackClass}
								>
									<span
										{...css(fillCss, {
											'--width': `${Math.max(0, Math.min(100, meter.barPercent))}%`,
											'--background':
												meter.tone === 'attention'
													? chartColor.amber
													: chartColor.emerald,
										})}
									/>
								</div>
							) : null}
							<p {...noteProps}>{meter.status}</p>
						</div>
					))}
					{billing?.creditsAlarm ? (
						<SiteLink
							href={`${base}/usage#credits`}
							{...css(barLinkCss, {
								'--border-left': `3px solid ${chartColor.amber}`,
								'--padding-left': spacing.md,
							})}
						>
							<strong>{billing.creditsAlarm.title}</strong>
							<span {...css(mutedCss)}>{billing.creditsAlarm.body}</span>
						</SiteLink>
					) : null}
				</div>
			</div>
		</section>
	)
}

export function WorkspaceBillingPlaceholder() {
	return (
		<section
			{...css(panelCss, { '--grid-column': '1 / -1', '--height': '100%' })}
			aria-label="Credits spent by package"
		>
			<div {...css(headerCss)}>
				<h2 {...css(headingCss)}>
					{renderIcon('wallet')} Credits spent by package
				</h2>
				<span {...css(moreCss)}>Usage &amp; billing</span>
			</div>
			<div {...billingGridProps} aria-hidden="true">
				<div {...css(spendColumnCss, { '--min-height': '6rem' })}>
					<div {...css(placeholderBarCss)} />
					<div
						{...css(placeholderBarCss, {
							'--width': '70%',
							'--height': '5rem',
						})}
					/>
				</div>
				<div
					{...css({
						'--display': 'grid',
						'--gap': spacing.sm,
						'--align-content': 'start',
					})}
				>
					<div {...css(spendColumnCss, { '--min-height': '2.5rem' })}>
						<div {...css(placeholderBarCss)} />
					</div>
					<div {...css(spendColumnCss, { '--min-height': '2.5rem' })}>
						<div {...css(placeholderBarCss)} />
					</div>
				</div>
			</div>
		</section>
	)
}

const gridCss: TokenamiProperties = {
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1.5fr) minmax(0, 1fr)',
	'--gap': spacing.lg,
	'--max-1100_grid-template-columns': 'minmax(0, 1fr)',
}
const placeholderBarCss: TokenamiProperties = {
	'--height': '0.75rem',
	'--border-radius': '999px',
	'--background': colors.borderSubtle,
}
const panelCss = dashboardPanelCss
const headerCss = dashboardHeaderCss
const headingCss = dashboardHeadingCss
const mutedCss: TokenamiProperties = {
	'--font-size': '0.8rem',
	'--color': colors.textMuted,
}
const bodyCss: TokenamiProperties = {
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr)',
	'--gap': spacing.md,
	'--padding': `${spacing.md} ${spacing.lg} ${spacing.lg}`,
}
const billingGridProps = css(bodyCss, {
	'--display': 'grid',
	'--gap': spacing.md,
	'--grid-template-columns': 'minmax(0, 1.5fr) minmax(0, 1fr)',
	'--max-700_grid-template-columns': 'minmax(0, 1fr)',
})
const legendCss: TokenamiProperties = {
	'--display': 'flex',
	'--gap': spacing.md,
	'--flex-wrap': 'wrap',
	'--font-size': '0.8rem',
}
const spendColumnCss: TokenamiProperties = {
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr)',
	'--align-content': 'start',
	'--gap': spacing.sm,
	'--min-width': '0',
}
const noteProps = css(mutedCss, {
	'--margin': 0,
	'--line-height': 1.4,
})
const [labelClass] = css.compose({
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md)',
	'--font-size': '0.85rem',
	'--align-items': 'baseline',
})()
const barLinkCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.sm,
	'--text-decoration': 'none',
	'--color': colors.text,
	'--hover_color': colors.primaryText,
}
const [trackClass] = css.compose({
	'--display': 'block',
	'--height': '7px',
	'--border-radius': '4px',
	'--overflow': 'hidden',
	'--background': 'var(--color_border)',
	'--margin-top': 'var(--space_sm)',
})()
const fillCss: TokenamiProperties = {
	'--display': 'block',
	'--height': '100%',
	'--border-radius': '4px',
}
const [emptyClass] = css.compose({
	'--margin': 'var(--space_sm) 0',
	'--font-size': '0.875rem',
	'--color': 'var(--color_text-muted)',
})()
const moreCss = dashboardLinkCss
