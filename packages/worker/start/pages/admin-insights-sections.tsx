import { css, type TokenamiProperties } from '@tokenami/css'
import { consumerMedian } from '#client/routes/admin-insights-signals.ts'
import { FunnelChart } from '../charts/funnel-chart.tsx'
import { Table } from '../components/table.tsx'
import { surfaceCardCss } from '#universal/styles/surface.ts'

import type { ReactNode } from 'react'
import { SiteLink } from '../components/site-link.tsx'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { cardCss } from '#universal/styles/style-primitives.ts'
import { chartColor, formatIntegerNumber } from '#client/charts/chart-theme.ts'
import { formatDynamicWorkerUsd } from '#universal/dynamic-worker-cost.ts'
import { formatFleetPackageErrorRateConcentration } from '#universal/fleet-package-error-rate-concentration.ts'
import type {
	AdminInsightsActivation,
	AdminInsightsActivationStep,
	AdminInsightsDurationConsumer,
	AdminInsightsEntitlementPressureUser,
	AdminInsightsDynamicWorkerCost,
	AdminInsightsEventCountConsumer,
	AdminInsightsMetricDurationConsumers,
	AdminInsightsPackageErrorRate,
	AdminInsightsPackageErrorRateCounts,
	AdminInsightsPackageErrorRateMetricRow,
} from '#universal/loader-data.ts'
import {
	adminUserDetailHref,
	formatAdminCostRiskLabel,
	formatDurationHours,
	formatPlanLabel,
	formatPressurePercent,
	runtimeDurationMetricLabels,
} from '#client/routes/admin-insights-shared.ts'

function formatAdminCostRiskSuffix(
	consumer: AdminInsightsDynamicWorkerCost['topConsumers'][number],
) {
	const label = formatAdminCostRiskLabel(
		consumer.risk,
		consumer.estimatedGrossUsd,
	)
	return label ? ` · ${label}` : ''
}

function renderConsumerTable(input: {
	ariaLabel: string
	rows: Array<{
		key: string
		username: string
		stableUserId: string
		value: string
		amount: number
	}>
	emptyText: string
	valueHeader: string
}) {
	const typical = consumerMedian(input.rows.map((row) => row.amount))
	if (input.rows.length === 0) {
		return (
			<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
				{input.emptyText}
			</p>
		)
	}
	return (
		<Table aria-label={input.ariaLabel}>
			<thead>
				<tr>
					<th
						scope="col"
						{...css(tableHeadCellCss, { '--text-align': 'left' })}
					>
						User
					</th>
					<th
						scope="col"
						{...css(tableHeadCellCss, { '--text-align': 'right' })}
					>
						{input.valueHeader}
					</th>
				</tr>
			</thead>
			<tbody>
				{input.rows.map((row) => (
					<tr key={row.key}>
						<td
							{...css({
								'--padding': `${spacing.xs} ${spacing.sm}`,
								'--overflow-wrap': 'anywhere',
							})}
						>
							<SiteLink
								href={adminUserDetailHref(row.stableUserId)}
								{...css({
									'--color': colors.text,
									'--text-decoration': 'none',
								})}
							>
								{row.username}
							</SiteLink>
						</td>
						<td
							{...css(tableNumericCellCss, {
								// Multi-part values ("$1.20 (600) · underwater") may
								// wrap at their separators on a phone.
								'--white-space': 'normal',
								'--color': colors.textMuted,
							})}
						>
							{row.value}
							{typical > 0 && row.amount >= typical * 3 ? (
								<strong
									{...css({
										'--display': 'block',
										'--color': colors.warningText,
									})}
								>
									{(row.amount / typical).toFixed(1)}× list median
								</strong>
							) : null}
						</td>
					</tr>
				))}
			</tbody>
		</Table>
	)
}

export function renderDurationConsumers(
	consumers: Array<AdminInsightsDurationConsumer>,
	ariaLabel: string,
) {
	return renderConsumerTable({
		ariaLabel,
		emptyText: 'No runtime duration recorded this month yet.',
		valueHeader: 'Runtime',
		rows: consumers.map((consumer) => ({
			key: consumer.stableUserId,
			username: consumer.username,
			stableUserId: consumer.stableUserId,
			amount: consumer.totalDurationMs,
			value: formatDurationHours(consumer.totalDurationMs),
		})),
	})
}

export function renderDynamicWorkerCost(cost: AdminInsightsDynamicWorkerCost) {
	return (
		<div {...css({ '--display': 'grid', '--gap': spacing.md })}>
			<div
				{...css({
					'--display': 'flex',
					'--justify-content': 'space-between',
					'--gap': spacing.sm,
					'--flex-wrap': 'wrap',
				})}
			>
				<strong {...css({ '--font-size': typography.fontSize.sm })}>
					{formatDynamicWorkerUsd(cost.estimatedGrossUsd)} gross
				</strong>
				<span
					{...css({
						'--color': colors.textMuted,
						'--font-size': typography.fontSize.sm,
						'--font-variant-numeric': 'tabular-nums',
					})}
				>
					{formatIntegerNumber(cost.uniqueWorkerDays)} unique worker-days ·{' '}
					{formatIntegerNumber(cost.customerCodeCpuMs)} customer CPU-ms (
					{formatDynamicWorkerUsd(cost.customerCodeCpuGrossUsd)})
				</span>
			</div>
			{renderConsumerTable({
				ariaLabel: 'Top Dynamic Worker cost consumers this month',
				emptyText: 'No unique worker-days or customer CPU recorded this month.',
				valueHeader: 'Gross cost',
				rows: cost.topConsumers.map((consumer) => ({
					key: consumer.stableUserId,
					username: consumer.username,
					stableUserId: consumer.stableUserId,
					amount: consumer.estimatedGrossUsd,
					value: `${formatDynamicWorkerUsd(consumer.estimatedGrossUsd)} (${formatIntegerNumber(consumer.uniqueWorkerDays)} days · ${formatIntegerNumber(consumer.customerCodeCpuMs)} CPU-ms)${formatAdminCostRiskSuffix(consumer)}`,
				})),
			})}
		</div>
	)
}

export function renderEventCountConsumers(
	consumers: Array<AdminInsightsEventCountConsumer>,
) {
	return renderConsumerTable({
		ariaLabel: 'Top event count consumers this month',
		emptyText: 'No metered events recorded this month yet.',
		valueHeader: 'Events',
		rows: consumers.map((consumer) => ({
			key: consumer.stableUserId,
			username: consumer.username,
			stableUserId: consumer.stableUserId,
			amount: consumer.eventCount,
			value: formatIntegerNumber(consumer.eventCount),
		})),
	})
}

export function renderDurationByMetric(
	entries: Array<AdminInsightsMetricDurationConsumers>,
) {
	const hasData = entries.some((entry) => entry.consumers.length > 0)
	if (!hasData) {
		return (
			<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
				No per-metric runtime leaders this month yet.
			</p>
		)
	}
	return (
		<div {...css({ '--display': 'grid', '--gap': spacing.md })}>
			{entries.map((entry) => (
				<div
					key={entry.metric}
					{...css({ '--display': 'grid', '--gap': spacing.xs })}
				>
					<h3
						{...css({
							'--margin': 0,
							'--font-size': typography.fontSize.sm,
							'--font-weight': typography.fontWeight.semibold,
							'--color': colors.text,
						})}
					>
						{runtimeDurationMetricLabels[entry.metric]}
					</h3>
					{renderDurationConsumers(
						entry.consumers,
						`Top ${runtimeDurationMetricLabels[entry.metric]} duration consumers`,
					)}
				</div>
			))}
		</div>
	)
}

export function renderEntitlementPressure(
	entries: Array<AdminInsightsEntitlementPressureUser>,
) {
	if (entries.length === 0) {
		return (
			<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
				No accounts above 80% of a plan limit among the most active users this
				month.
			</p>
		)
	}
	return (
		<div {...css({ '--display': 'grid', '--gap': spacing.md })}>
			{entries.map((entry) => (
				<div
					key={entry.stableUserId}
					{...css(
						{
							'--display': 'grid',
							'--gap': spacing.xs,
							'--padding': spacing.sm,
						},
						surfaceCardCss,
					)}
				>
					<div
						{...css({
							'--display': 'flex',
							'--justify-content': 'space-between',
							'--gap': spacing.sm,
							'--flex-wrap': 'wrap',
						})}
					>
						<SiteLink
							href={adminUserDetailHref(entry.stableUserId)}
							{...css({
								'--color': colors.text,
								'--font-weight': typography.fontWeight.semibold,
								'--text-decoration': 'none',
							})}
						>
							{entry.username}
						</SiteLink>
						<span
							{...css({
								'--color': colors.textMuted,
								'--font-size': typography.fontSize.sm,
							})}
						>
							{formatPlanLabel(entry.plan)} plan
						</span>
					</div>
					<ul
						{...css({
							'--margin': 0,
							'--padding-left': spacing.lg,
							'--color': colors.textMuted,
							'--font-size': typography.fontSize.sm,
						})}
					>
						{entry.pressuredResources.map((resource) => (
							<li key={resource.resource}>
								{resource.label}: {formatIntegerNumber(resource.current)} /{' '}
								{formatIntegerNumber(resource.limit)} (
								{formatPressurePercent(resource.percentOfLimit)})
							</li>
						))}
					</ul>
				</div>
			))}
		</div>
	)
}

const packageErrorRateMetricLabels: Record<
	AdminInsightsPackageErrorRateMetricRow['metric'],
	string
> = {
	package_export: 'Package exports',
	package_static_call: 'Static package calls',
	job_run: 'Job runs',
	workflow_run: 'Workflow runs',
}

function formatErrorRate(counts: AdminInsightsPackageErrorRateCounts) {
	if (counts.rate == null) return 'n/a'
	return `${(counts.rate * 100).toFixed(1)}%`
}

function renderPackageErrorRateSummary(input: {
	label: string
	counts: AdminInsightsPackageErrorRateCounts
}) {
	return (
		<div
			{...css(
				{ '--display': 'grid', '--gap': spacing.xs, '--padding': spacing.sm },
				surfaceCardCss,
			)}
		>
			<span
				{...css({
					'--color': colors.textMuted,
					'--font-size': typography.fontSize.sm,
				})}
			>
				{input.label}
			</span>
			<strong
				{...css({
					'--font-size': typography.fontSize.xl,
					'--font-variant-numeric': 'tabular-nums',
				})}
			>
				{formatErrorRate(input.counts)}
			</strong>
			<span
				{...css({
					'--color': colors.textMuted,
					'--font-size': typography.fontSize.sm,
					'--font-variant-numeric': 'tabular-nums',
				})}
			>
				{formatIntegerNumber(input.counts.errors)} /{' '}
				{formatIntegerNumber(input.counts.events)}
			</span>
		</div>
	)
}

export function renderPackageErrorRate(rate: AdminInsightsPackageErrorRate) {
	if (!rate.available || !rate.day) {
		return (
			<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
				Fleet package error rates are unavailable until the hourly usage
				aggregation writes the Analytics Engine snapshot.
			</p>
		)
	}
	const rows = rate.day.recent.by_metric.map((recent, index) => ({
		recent,
		previous: rate.day?.previous.by_metric[index] ?? recent,
	}))
	return (
		<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
			<div
				{...css({
					'--display': 'grid',
					'--grid-template-columns':
						'repeat(auto-fit,minmax(min(100%, 12rem), 1fr))',
					'--gap': spacing.sm,
				})}
			>
				{renderPackageErrorRateSummary({
					label: 'Last 24h',
					counts: rate.day.recent.combined,
				})}
				{renderPackageErrorRateSummary({
					label: 'Previous 24h',
					counts: rate.day.previous.combined,
				})}
				{rate.hour
					? renderPackageErrorRateSummary({
							label: 'Last hour',
							counts: rate.hour.recent.combined,
						})
					: null}
				{rate.hour
					? renderPackageErrorRateSummary({
							label: 'Previous hour',
							counts: rate.hour.previous.combined,
						})
					: null}
			</div>
			<Table>
				<caption
					{...css({
						'--caption-side': 'top',
						'--text-align': 'left',
						'--color': colors.textMuted,
						'--padding-bottom': spacing.xs,
					})}
				>
					Combined rates for package_export, package_static_call, job_run, and
					workflow_run. Totals omit user ids and package UUIDs.
				</caption>
				<thead>
					<tr>
						<th
							scope="col"
							{...css({
								'--text-align': 'left',
								'--padding': spacing.xs,
								'--white-space': 'nowrap',
							})}
						>
							Metric
						</th>
						<th
							scope="col"
							{...css({
								'--text-align': 'right',
								'--padding': spacing.xs,
								'--white-space': 'nowrap',
							})}
						>
							Last 24h
						</th>
						<th
							scope="col"
							{...css({
								'--text-align': 'right',
								'--padding': spacing.xs,
								'--white-space': 'nowrap',
							})}
						>
							Previous 24h
						</th>
					</tr>
				</thead>
				<tbody>
					{rows.map(({ recent, previous }) => (
						<tr key={recent.metric}>
							<td {...css({ '--padding': spacing.xs })}>
								{packageErrorRateMetricLabels[recent.metric]}
							</td>
							<td
								{...css({
									'--text-align': 'right',
									'--padding': spacing.xs,
									'--white-space': 'nowrap',
									'--font-variant-numeric': 'tabular-nums',
								})}
							>
								{formatErrorRate(recent)}
							</td>
							<td
								{...css({
									'--text-align': 'right',
									'--padding': spacing.xs,
									'--white-space': 'nowrap',
									'--font-variant-numeric': 'tabular-nums',
									'--color': colors.textMuted,
								})}
							>
								{formatErrorRate(previous)}
							</td>
						</tr>
					))}
				</tbody>
			</Table>
			{rate.concentration ? (
				<p {...css({ '--margin': 0 })}>
					{formatFleetPackageErrorRateConcentration(rate.concentration)}
				</p>
			) : null}
			{rate.lastAlertAt ? (
				<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
					Last elevation alert {rate.lastAlertAt}.
				</p>
			) : null}
		</div>
	)
}

const activationStepLabels: Record<
	AdminInsightsActivationStep['step'],
	string
> = {
	signed_up: 'Signed up',
	email_verified: 'Verified email',
	agent_connected: 'Connected an agent',
	package_forked: 'Forked a package',
	package_run_succeeded: 'Package ran once',
	package_activated: 'Package ran twice',
}

export function activationSubtitle(activation: AdminInsightsActivation) {
	const activated =
		activation.steps.find((entry) => entry.step === 'package_activated')
			?.users ?? 0
	if (activated === 0) return 'Nobody has activated yet.'
	const median = activation.medianHoursToActivation
	// Activation can be recorded without usable timing — backfilled milestones
	// carry no verification date to measure from.
	if (median == null) {
		return `${formatIntegerNumber(activated)} activated; not enough timing data for a median.`
	}
	const rounded = median < 1 ? '<1' : formatIntegerNumber(Math.round(median))
	return `Median ${rounded}h from verified email to a package that ran twice.`
}

/**
 * Horizontal funnel. Bars are scaled against the first step so the drop-off
 * between stages is the thing you see; the per-row percentage is share of
 * signups, which is the number worth tracking over time.
 */
export function renderActivationFunnel(activation: AdminInsightsActivation) {
	return (
		<FunnelChart
			ariaLabel="Account activation funnel"
			steps={activation.steps.map((entry) => ({
				key: entry.step,
				label: activationStepLabels[entry.step],
				users: entry.users,
				color:
					entry.step === 'package_activated'
						? chartColor.emerald
						: chartColor.blue,
			}))}
		/>
	)
}

/**
 * KPI tile row. Four across on wide screens, two on tablets, and as many
 * ~9.5rem tiles as fit on a phone so a 320px viewport stacks while a 390px+
 * one still pairs them up.
 */
export function StatGrid(props: { children: ReactNode; columns?: 2 | 4 }) {
	return (
		<div
			{...css({
				'--display': 'grid',
				'--gap': spacing.md,
				'--grid-template-columns': `repeat(${props.columns ?? 4}, minmax(0, 1fr))`,
				'--between-640-1024_grid-template-columns': 'repeat(2, minmax(0, 1fr))',
				'--mobile_gap': spacing.sm,
				'--mobile_grid-template-columns':
					'repeat(auto-fill, minmax(9.5rem, 1fr))',
			})}
		>
			{props.children}
		</div>
	)
}

/**
 * Twelve-column card grid that `ChartCard` spans into. Every card must live
 * inside one of these: a spanning card dropped straight into the page shell
 * turns the shell's single column into twelve implicit tracks and scatters
 * its siblings across them.
 */
export function ChartGrid(props: { children: ReactNode }) {
	return (
		<div
			{...css({
				'--display': 'grid',
				'--gap': spacing.lg,
				'--grid-template-columns': 'repeat(12, minmax(0, 1fr))',
				'--mobile_gap': spacing.md,
				'--mobile_grid-template-columns': 'minmax(0, 1fr)',
			})}
		>
			{props.children}
		</div>
	)
}

/**
 * Horizontal scroll wrapper for tables that are wider than a phone. Tables
 * inside keep `width: 100%` and use `nowrap` numeric cells, so they only
 * overflow (and scroll) when the content really cannot fit.
 */
export function TableScroller(props: { children: ReactNode }) {
	return (
		<div
			data-table-scroller
			{...css({
				'--min-width': '0',
				'--max-width': '100%',
				'--overflow-x': 'auto',
			})}
		>
			{props.children}
		</div>
	)
}

/** Header cell styles shared by the insight tables. */
export const tableHeadCellCss = {
	'--padding': `${spacing.xs} ${spacing.sm}`,
	'--color': colors.textMuted,
	'--font-weight': typography.fontWeight.medium,
	'--white-space': 'nowrap',
} satisfies TokenamiProperties

/** Right-aligned numeric cell that never wraps mid-number. */
export const tableNumericCellCss = {
	'--padding': `${spacing.xs} ${spacing.sm}`,
	'--text-align': 'right',
	'--white-space': 'nowrap',
	'--font-variant-numeric': 'tabular-nums',
} satisfies TokenamiProperties

/**
 * Pins the first column while a `TableScroller` scrolls the numbers, so the
 * row label stays readable on a phone. Opaque background hides the cells
 * sliding underneath. A no-op when the table fits.
 */
export const tableStickyColumnCss = {
	'--position': 'sticky',
	'--left': '0',
	'--z-index': 1,
	'--background-color': colors.surface,
	'--text-align': 'left',
} satisfies TokenamiProperties

type ChartCardProps = {
	id?: string
	title: string
	sub?: string
	/** Grid column span on wide screens out of 12. */
	span?: 4 | 6 | 8 | 12
	legend?: ReactNode
	children: ReactNode
}

export function ChartCard(props: ChartCardProps) {
	const span = props.span ?? 12
	return (
		<section
			id={props.id}
			tabIndex={props.id ? -1 : undefined}
			aria-label={props.title}
			{...css(cardCss, {
				'--scroll-margin-top': '5.5rem',
				'--grid-column': `span ${span}`,
				'--align-content': 'start',
				'--min-width': '0',

				// Tablets keep a two-up rhythm: wide cards take the row, the
				// rest pair off. Phones stack everything.
				'--between-640-1024_grid-column': span >= 8 ? '1 / -1' : 'span 6',
				'--mobile_grid-column': '1 / -1',
				'--mobile_padding': spacing.md,
				'--mobile_gap': spacing.sm,
			})}
		>
			<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
				<h2
					{...css({
						'--margin': 0,
						'--font-size': typography.fontSize.base,
						'--font-weight': typography.fontWeight.semibold,
						'--color': colors.text,
					})}
				>
					{props.title}
				</h2>
				{props.sub ? (
					<p
						{...css({
							'--margin': 0,
							'--color': colors.textMuted,
							'--font-size': typography.fontSize.sm,
						})}
					>
						{props.sub}
					</p>
				) : null}
			</div>
			{props.legend ?? null}
			{props.children}
		</section>
	)
}
