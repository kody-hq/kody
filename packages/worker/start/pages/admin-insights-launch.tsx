/** @jsxImportSource @emotion/react */
import { cardCss } from '#universal/styles/style-primitives.ts'
import { Table } from '../components/table.tsx'
import { RecordTable } from './record-table.tsx'

import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { FunnelChart } from '../charts/funnel-chart.tsx'
import { DonutChart } from '../charts/donut-chart.tsx'
import { StatCard } from '../charts/stat-card.tsx'
import { chartColor, formatIntegerNumber } from '#client/charts/chart-theme.ts'
import type {
	AdminInsightsLaunchFunnelStep,
	AdminInsightsLaunchSignals,
	AdminInsightsOnboardingFunnel,
} from '#universal/loader-data.ts'
import { onboardingFunnelStageLabels } from '#universal/onboarding-funnel.ts'
import {
	formatPlanLabel,
	formatUsdFromCents,
} from '#client/routes/admin-insights-shared.ts'
import {
	ChartCard,
	ChartGrid,
	StatGrid,
	TableScroller,
	tableHeadCellCss,
	tableNumericCellCss,
	tableStickyColumnCss,
} from './admin-insights-sections.tsx'

const launchFunnelLabels: Record<
	AdminInsightsLaunchFunnelStep['step'],
	string
> = {
	signed_up: 'Signed up',
	email_verified: 'Verified email',
	first_mcp: 'Connected MCP',
	first_search: 'First search',
	first_execute: 'First execute',
	first_saved_package: 'Saved a package',
}

const mcpClientColors: Record<string, string> = {
	cursor: chartColor.blue,
	'claude-code': chartColor.amber,
	codex: chartColor.violet,
	'claude-desktop': chartColor.rose,
	chatgpt: chartColor.emerald,
	other: chartColor.cyan,
}

function formatOpenedDay(day: string) {
	const [year, month, dayOfMonth] = day.split('-')
	if (!year || !month || !dayOfMonth) return day
	return `${year}-${month}-${dayOfMonth}`
}

function renderLaunchFunnel(input: {
	id: string
	steps: Array<AdminInsightsLaunchFunnelStep>
	ariaLabel: string
}) {
	return (
		<FunnelChart
			ariaLabel={input.ariaLabel}
			steps={input.steps.map((entry) => ({
				key: `${input.id}-${entry.step}`,
				label: launchFunnelLabels[entry.step],
				users: entry.users,
				color:
					entry.step === 'first_saved_package'
						? chartColor.emerald
						: chartColor.blue,
			}))}
		/>
	)
}

function renderPlanTable(input: {
	ariaLabel: string
	rows: Array<{
		label: string
		slices: Array<{ plan: string; count: number }>
	}>
}) {
	const plans = ['free', 'standard', 'pro', 'max', 'none']
	const present = new Set(
		input.rows.flatMap((row) => row.slices.map((slice) => slice.plan)),
	)
	const columns = plans.filter((plan) => present.has(plan))
	const descriptionId = 'admin-insights-plan-sources-description'
	return (
		<div css={{ display: 'grid', gap: spacing.xs }}>
			{/*
			 * Kept outside the table (not a <caption>) so it wraps at the card
			 * width instead of stretching with the table when the plan
			 * columns scroll horizontally on a phone.
			 */}
			<p
				id={descriptionId}
				css={{
					margin: 0,
					color: colors.textMuted,
					fontSize: typography.fontSize.sm,
				}}
			>
				Manual `plan` is the admin grant. `stripePlan` is the paid Stripe
				subscription. `effectivePlan` is the entitlement after overlays.
			</p>
			<TableScroller>
				<Table aria-label={input.ariaLabel} aria-describedby={descriptionId}>
					<thead>
						<tr>
							<th
								scope="col"
								css={{ ...tableHeadCellCss, ...tableStickyColumnCss }}
							>
								Source
							</th>
							{columns.map((plan) => (
								<th
									key={plan}
									scope="col"
									css={{ ...tableHeadCellCss, textAlign: 'right' }}
								>
									{formatPlanLabel(plan)}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{input.rows.map((row) => {
							const byPlan = new Map(
								row.slices.map((slice) => [slice.plan, slice.count]),
							)
							return (
								<tr key={row.label}>
									<th
										scope="row"
										css={{
											...tableStickyColumnCss,
											padding: `${spacing.xs} ${spacing.sm}`,
											fontWeight: typography.fontWeight.medium,
											whiteSpace: 'nowrap',
										}}
									>
										{row.label}
									</th>
									{columns.map((plan) => (
										<td
											key={plan}
											css={{
												...tableNumericCellCss,
												color: colors.textMuted,
											}}
										>
											{formatIntegerNumber(byPlan.get(plan) ?? 0)}
										</td>
									))}
								</tr>
							)
						})}
					</tbody>
				</Table>
			</TableScroller>
		</div>
	)
}

export function renderGrowthStats(signals: AdminInsightsLaunchSignals) {
	const paidLabel =
		signals.unpricedPaidSubscribers > 0
			? `${formatIntegerNumber(signals.paidSubscribers)} paid · ${formatIntegerNumber(signals.unpricedPaidSubscribers)} unpriced`
			: `${formatIntegerNumber(signals.paidSubscribers)} paid Standard/Pro`

	return (
		<>
			<StatCard
				id="stat-mrr"
				label="Rough MRR"
				value={formatUsdFromCents(signals.mrrUsdCents)}
				sub={paidLabel}
				color={chartColor.emerald}
			/>
			<StatCard
				id="stat-active"
				label="Active users"
				value={formatIntegerNumber(signals.activeUsers.hours24)}
				sub={`Today and yesterday (UTC) · ${formatIntegerNumber(signals.activeUsers.hours48)} in 3 UTC days · ${formatIntegerNumber(signals.activeUsers.days7)} in 8 UTC days`}
				color={chartColor.blue}
				sparkValues={[
					signals.activeUsers.hours24,
					signals.activeUsers.hours48,
					signals.activeUsers.days7,
				]}
			/>
		</>
	)
}
export function renderLaunchSignals(signals: AdminInsightsLaunchSignals) {
	const sinceOpenSignups =
		signals.activation.sinceOpen.find((step) => step.step === 'signed_up')
			?.users ?? 0

	return (
		<>
			<StatGrid columns={2}>
				<StatCard
					id="stat-since-open"
					label="New since open"
					value={formatIntegerNumber(sinceOpenSignups)}
					sub={`Cohort from ${formatOpenedDay(signals.openedDay)}`}
					color={chartColor.violet}
				/>
				<StatCard
					id="stat-feedback"
					label="Open feedback"
					value={formatIntegerNumber(signals.openPlatformFeedback)}
					sub="Open items in Platform feedback"
					color={chartColor.amber}
				/>
			</StatGrid>

			<ChartGrid>
				<ChartCard
					title="Launch activation"
					sub="Signup through first saved package from user stamps. Not effective-plan overlays and not RunLog package-activation."
					span={6}
				>
					{renderLaunchFunnel({
						id: 'overall',
						steps: signals.activation.overall,
						ariaLabel: 'Overall launch activation funnel',
					})}
				</ChartCard>
				<ChartCard
					title="Since open"
					sub={`Same funnel for accounts created on or after ${formatOpenedDay(signals.openedDay)}.`}
					span={6}
				>
					{renderLaunchFunnel({
						id: 'since-open',
						steps: signals.activation.sinceOpen,
						ariaLabel: 'Since-open launch activation funnel',
					})}
				</ChartCard>

				<ChartCard
					title="Paid subscriptions"
					sub="Active Standard and Pro from stripe_plan + stripe_price_id. Yearly counts at list/12. Gift and referral overlays are excluded."
					span={6}
				>
					{signals.paidSlices.length === 0 ? (
						<p css={{ margin: 0, color: colors.textMuted }}>
							No paid Stripe subscriptions yet.
						</p>
					) : (
						<RecordTable
							mode="none"
							dense
							surface="plain"
							ariaLabel="Paid subscriptions by plan and interval"
							columns={[
								{ key: 'plan', label: 'Plan', primary: true },
								{
									key: 'subscribers',
									label: 'Subs',
									align: 'end',
									sortType: 'number',
								},
								{ key: 'mrr', label: 'MRR', align: 'end', sortType: 'number' },
							]}
							rows={signals.paidSlices.map((slice) => ({
								id: `${slice.plan}-${slice.interval}`,
								cells: {
									plan: `${formatPlanLabel(slice.plan)} · ${slice.interval}`,
									subscribers: formatIntegerNumber(slice.subscribers),
									mrr: (
										<span css={{ color: colors.textMuted }}>
											{formatUsdFromCents(slice.mrrUsdCents)}
										</span>
									),
								},
								values: {
									subscribers: slice.subscribers,
									mrr: slice.mrrUsdCents / 100,
								},
							}))}
							dataControls={{
								pageSize: false,
								exportName: 'admin-insights-paid-subscriptions',
								visibilityKey: 'admin-insights-paid-subscriptions',
							}}
						/>
					)}
				</ChartCard>
				<ChartCard
					title="Plan sources"
					sub={
						signals.overlayPro > 0
							? `${formatIntegerNumber(signals.overlayPro)} effective Pro come from gift or referral overlays.`
							: 'Manual grant, Stripe subscription, and effective entitlement stay separate.'
					}
					span={6}
				>
					{renderPlanTable({
						ariaLabel: 'Users by plan source',
						rows: [
							{ label: 'plan', slices: signals.manualPlans },
							{ label: 'stripePlan', slices: signals.stripePlans },
							{ label: 'effectivePlan', slices: signals.effectivePlans },
						],
					})}
				</ChartCard>

				<ChartCard
					title="MCP client mix"
					sub="First-touch mcp_client_name classified into Cursor, Claude Code, Codex, and other hosts."
					span={6}
				>
					<DonutChart
						ariaLabel="First-touch MCP clients"
						centerLabel="connected"
						emptyText="Nobody has connected an MCP client yet."
						slices={signals.mcpClients.map((slice, index) => ({
							label: slice.label,
							value: slice.count,
							color:
								((slice.kind && mcpClientColors[slice.kind]) ||
									[chartColor.cyan, chartColor.lime, chartColor.fuchsia][
										index % 3
									]) ??
								chartColor.cyan,
						}))}
					/>
				</ChartCard>
				<ChartCard
					title="Entitlement ladder"
					sub={`${formatIntegerNumber(signals.paidEntitlementLadders.legacy)} paid legacy · ${formatIntegerNumber(signals.paidEntitlementLadders.public)} paid public.`}
					span={6}
				>
					<DonutChart
						ariaLabel="Users by entitlement ladder"
						centerLabel="users"
						slices={[
							{
								label: 'Public',
								value: signals.entitlementLadders.public,
								color: chartColor.blue,
							},
							{
								label: 'Legacy',
								value: signals.entitlementLadders.legacy,
								color: chartColor.amber,
							},
						]}
					/>
				</ChartCard>
			</ChartGrid>
		</>
	)
}

export function renderOnboardingFunnelSummary(
	funnel: AdminInsightsOnboardingFunnel,
) {
	const days7 = new Map(
		funnel.windows.days7.steps.map((step) => [step.stage, step.users]),
	)
	const days28 = new Map(
		funnel.windows.days28.steps.map((step) => [step.stage, step.users]),
	)
	return (
		<section aria-label="Onboarding funnel" css={cardCss}>
			<div css={{ display: 'grid', gap: spacing.xs }}>
				<h2
					css={{
						margin: 0,
						fontSize: typography.fontSize.lg,
						fontWeight: 700,
					}}
				>
					Onboarding funnel
				</h2>
				<p
					css={{
						margin: 0,
						color: colors.textMuted,
						fontSize: typography.fontSize.sm,
					}}
				>
					{funnel.available
						? 'Unique users per stage from Analytics Engine. Sampled, so treat the count as a floor.'
						: 'Analytics Engine funnel is unavailable here (local dev or missing credentials). Stages stay at zero.'}
				</p>
			</div>
			<RecordTable
				mode="none"
				dense
				surface="plain"
				ariaLabel="Unique users by onboarding stage"
				columns={[
					{ key: 'stage', label: 'Stage', primary: true },
					{ key: 'days7', label: '7 days', align: 'end', sortType: 'number' },
					{ key: 'days28', label: '28 days', align: 'end', sortType: 'number' },
				]}
				rows={funnel.windows.days28.steps.map((step) => ({
					id: step.stage,
					cells: {
						stage: onboardingFunnelStageLabels[step.stage],
						days7: formatIntegerNumber(days7.get(step.stage) ?? 0),
						days28: formatIntegerNumber(days28.get(step.stage) ?? 0),
					},
					values: {
						days7: days7.get(step.stage) ?? 0,
						days28: days28.get(step.stage) ?? 0,
					},
				}))}
				dataControls={{
					// Stages are in funnel order; sorting would hide the drop-off.
					sorting: false,
					pageSize: false,
					exportName: 'admin-insights-onboarding-funnel',
					visibilityKey: 'admin-insights-onboarding-funnel',
				}}
			/>
		</section>
	)
}
