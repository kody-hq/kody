/** @jsxImportSource @emotion/react */
import { adminFleetEntitlementSweepUserLimit } from '#universal/usage-event-types.ts'

import { RecordTable } from './record-table.tsx'
import {
	activitySeries,
	diagnosticSeries,
	type insightSignals,
	type InsightTab,
} from '#client/routes/admin-insights-signals.ts'
import { AreaChart } from '../charts/area-chart.tsx'
import { ChartLegend } from '../components/chart-legend.tsx'
import { DonutChart } from '../charts/donut-chart.tsx'
import { HeatmapChart } from '../charts/heatmap-chart.tsx'
import { StackedBarChart } from '../charts/stacked-bar-chart.tsx'
import { StatCard } from '../charts/stat-card.tsx'
import {
	chartColor,
	formatCompactNumber,
	formatIntegerNumber,
	formatPercentShare,
} from '#client/charts/chart-theme.ts'
import { formatMonthKeyLabel } from '#client/charts/usage-metric-series.ts'
import { dynamicWorkerCostFootnote } from '#universal/dynamic-worker-cost.ts'

import { Trend } from './admin-insights-trend.tsx'
import type { AdminInsightsLoaderData } from '#universal/loader-data.ts'
import {
	authCategoryColors,
	formatDayLabel,
	formatPlanLabel,
	planColors,
	workflowStatusColors,
} from '#client/routes/admin-insights-shared.ts'
import { CloudflareBill } from './admin-insights-bill.tsx'
import { renderCostVsPay } from './admin-insights-cost.tsx'
import {
	renderGrowthStats,
	renderLaunchSignals,
	renderOnboardingFunnelSummary,
} from './admin-insights-launch.tsx'
import {
	ChartCard,
	ChartGrid,
	StatGrid,
	activationSubtitle,
	renderActivationFunnel,
	renderDurationByMetric,
	renderDurationConsumers,
	renderDynamicWorkerCost,
	renderEntitlementPressure,
	renderEventCountConsumers,
	renderPackageErrorRate,
} from './admin-insights-sections.tsx'

export function renderDashboard(
	data: AdminInsightsLoaderData,
	tab: InsightTab,
	trends: ReturnType<typeof insightSignals>['trends'],
) {
	const signupWeeks = data.signupsByWeek
	const latestWeek = signupWeeks[signupWeeks.length - 1]
	const weekLabels = signupWeeks.map((week) => formatDayLabel(week.weekStart))
	const monthLabels = data.usageByMonth.map((month) =>
		formatMonthKeyLabel(month.month),
	)
	const dayLabels = data.emailByDay.map((day) => formatDayLabel(day.day))
	const authDayLabels = data.authByDay.map((day) => formatDayLabel(day.day))
	const totalAuthEvents = data.authByCategory.reduce(
		(sum, entry) => sum + entry.count,
		0,
	)
	const totalJobRuns = data.jobHealth.successRuns + data.jobHealth.errorRuns
	const emailWindowTotal = data.emailByDay.reduce(
		(sum, day) => sum + day.sends + day.receives,
		0,
	)
	const verifiedShare =
		data.totals.users > 0 ? data.totals.verifiedUsers / data.totals.users : 0

	switch (tab) {
		case 'growth':
			return (
				<>
					<StatGrid>
						<StatCard
							id="stat-users"
							label="Users"
							value={formatIntegerNumber(data.totals.users)}
							sub={`${formatPercentShare(verifiedShare)} verified · +${formatIntegerNumber(latestWeek?.signups ?? 0)} this week`}
							color={chartColor.blue}
							sparkValues={signupWeeks.map((week) => week.cumulativeUsers)}
						/>
						<StatCard
							id="stat-packages"
							label="Saved packages"
							value={formatIntegerNumber(data.totals.savedPackages)}
							sub={`${formatIntegerNumber(data.totals.activeCommunityListings)} community listings`}
							color={chartColor.emerald}
						/>
						{renderGrowthStats(data.launchSignals)}
					</StatGrid>
					<ChartGrid>
						<ChartCard
							title="User growth"
							sub="Cumulative registered users over the last 12 weeks."
							span={8}
						>
							<AreaChart
								id="growth"
								ariaLabel="Cumulative registered users per week"
								series={[
									{
										label: 'Total users',
										color: chartColor.blue,
										values: signupWeeks.map((week) => week.cumulativeUsers),
									},
								]}
								xLabels={weekLabels}
							/>
						</ChartCard>
						<ChartCard
							id="insight-signups"
							title="New signups"
							sub="Weekly registrations, including this week so far."
							span={4}
						>
							<Trend label="Signups" period="week" trend={trends.signups} />
							<StackedBarChart
								id="signups"
								ariaLabel="New signups per week"
								series={[
									{
										label: 'Signups',
										color: chartColor.emerald,
										values: signupWeeks.map((week) => week.signups),
									},
								]}
								xLabels={weekLabels}
								xTickEvery={3}
								viewBoxWidth={360}
							/>
						</ChartCard>
						<ChartCard
							title="Package activation"
							sub={activationSubtitle(data.activation)}
							span={8}
						>
							{renderActivationFunnel(data.activation)}
						</ChartCard>
						<ChartCard
							title="Who forks packages"
							sub="Agent-driven installs are real usage but a weaker activation signal than a person choosing one."
							span={4}
						>
							<DonutChart
								ariaLabel="Community forks by actor"
								centerLabel="forks"
								emptyText="No forks recorded yet."
								slices={[
									{
										label: 'Person',
										value: data.activation.forksByActor.human,
										color: chartColor.emerald,
									},
									{
										label: 'Agent',
										value: data.activation.forksByActor.agent,
										color: chartColor.violet,
									},
									{
										label: 'Unknown',
										value: data.activation.forksByActor.unknown,
										color: chartColor.amber,
									},
								]}
							/>
						</ChartCard>
					</ChartGrid>
					{renderOnboardingFunnelSummary(data.onboardingFunnel)}
					{renderLaunchSignals(data.launchSignals)}
					<ChartGrid>
						<ChartCard
							title="Orgs by plan"
							sub="Manual plan grants only. See Plan sources for Stripe and overlays."
							span={6}
						>
							<DonutChart
								ariaLabel="Orgs by plan"
								centerLabel="orgs"
								slices={data.plans.map((slice, index) => ({
									label: formatPlanLabel(slice.plan),
									value: slice.count,
									color:
										planColors[slice.plan] ??
										[chartColor.amber, chartColor.rose, chartColor.lime][
											index % 3
										] ??
										chartColor.amber,
								}))}
							/>
						</ChartCard>
						<ChartCard
							title="Email verification"
							sub="Verified versus unverified accounts."
							span={6}
						>
							<DonutChart
								ariaLabel="Users by email verification"
								centerLabel="users"
								slices={[
									{
										label: 'Verified',
										value: data.totals.verifiedUsers,
										color: chartColor.blue,
									},
									{
										label: 'Unverified',
										value: data.totals.users - data.totals.verifiedUsers,
										color: chartColor.amber,
									},
								]}
							/>
						</ChartCard>
					</ChartGrid>
				</>
			)
		case 'usage':
			return (
				<>
					<StatGrid columns={2}>
						<StatCard
							id="stat-memories"
							label="Active memories"
							value={formatIntegerNumber(data.totals.activeMemories)}
							sub="Long-term assistant memory"
							color={chartColor.rose}
						/>
						<StatCard
							id="stat-secrets"
							label="Secrets"
							value={formatIntegerNumber(data.totals.secrets)}
							sub="Encrypted references (values never shown)"
							color={chartColor.lime}
						/>
					</StatGrid>
					<ChartGrid>
						<ChartCard
							title="Top runtime consumers"
							sub="Combined execute, job, and workflow runtime duration for the current UTC month."
							span={6}
						>
							{renderDurationConsumers(
								data.topRuntimeDurationConsumers,
								'Top combined runtime duration consumers this month',
							)}
						</ChartCard>
						<ChartCard
							title="Top event consumers"
							sub="Metered events this UTC month, excluding observation-only metrics."
							span={6}
						>
							{renderEventCountConsumers(data.topEventCountConsumers)}
						</ChartCard>
						<ChartCard
							id="insight-activity"
							title="Platform activity"
							sub="Monthly event counts across all accounts. Row reads and CPU usage are listed separately below."
							span={12}
							legend={
								<ChartLegend
									items={activitySeries.map((entry) => ({
										label: entry.label,
										color: entry.color,
									}))}
								/>
							}
						>
							<Trend label="Events" period="month" trend={trends.activity} />
							<StackedBarChart
								id="activity"
								ariaLabel="Metered platform events by month"
								series={activitySeries.map((entry) => ({
									label: entry.label,
									color: entry.color,
									values: data.usageByMonth.map(
										(month) => month.events[entry.metric] ?? 0,
									),
								}))}
								xLabels={monthLabels}
								xTickEvery={1}
							/>
							<details css={{ minWidth: 0 }}>
								<summary>Monthly row reads and CPU usage</summary>
								<RecordTable
									mode="none"
									dense
									surface="plain"
									ariaLabel="Monthly row reads and CPU usage"
									columns={[
										{ key: 'month', label: 'Month', primary: true },
										...diagnosticSeries.map(({ metric, label }) => ({
											key: metric,
											label,
											align: 'end' as const,
											sortType: 'number' as const,
										})),
									]}
									rows={data.usageByMonth.map((month, index) => ({
										id: month.month,
										cells: {
											month: monthLabels[index],
											...Object.fromEntries(
												diagnosticSeries.map(({ metric }) => [
													metric,
													formatIntegerNumber(month.events[metric] ?? 0),
												]),
											),
										},
										values: {
											month: month.month,
											...Object.fromEntries(
												diagnosticSeries.map(({ metric }) => [
													metric,
													month.events[metric] ?? 0,
												]),
											),
										},
									}))}
									dataControls={{
										pageSize: false,
										exportName: 'admin-insights-monthly-diagnostics',
										visibilityKey: 'admin-insights-monthly-diagnostics',
									}}
								/>
							</details>
						</ChartCard>
						<ChartCard
							title="Runtime leaders by metric"
							sub="Per-metric duration leaders for execute, jobs, and workflows."
							span={6}
						>
							{renderDurationByMetric(data.topDurationConsumersByMetric)}
						</ChartCard>
						<ChartCard
							id="insight-limits"
							title="Entitlement pressure"
							sub={`Accounts above 80% of a plan limit among the top ${adminFleetEntitlementSweepUserLimit} by event count this month.`}
							span={6}
						>
							{renderEntitlementPressure(data.entitlementPressure)}
						</ChartCard>
					</ChartGrid>
				</>
			)
		case 'reliability':
			return (
				<>
					<StatGrid columns={2}>
						<StatCard
							id="stat-jobs"
							label="Scheduled jobs"
							value={formatIntegerNumber(data.totals.scheduledJobs)}
							sub={`${formatIntegerNumber(data.totals.enabledJobs)} enabled · ${formatIntegerNumber(totalJobRuns)} runs recorded`}
							color={chartColor.amber}
						/>
						<StatCard
							id="stat-workflows"
							label="Workflow runs"
							value={formatIntegerNumber(data.totals.workflowRuns)}
							sub="All-time durable runs"
							color={chartColor.violet}
						/>
					</StatGrid>
					<ChartGrid>
						<ChartCard
							id="insight-fleet"
							title="Fleet package error rate"
							sub="Hourly and daily error rates from Analytics Engine. Concentrated spikes identify the owning accounts."
							span={12}
						>
							{renderPackageErrorRate(data.packageErrorRate)}
						</ChartCard>
						<ChartCard
							id="insight-outcomes"
							title="Workflow outcomes"
							sub="All durable workflow runs by status."
							span={6}
						>
							<DonutChart
								ariaLabel="Workflow runs by status"
								centerLabel="runs"
								slices={data.workflowStatuses.map((entry, index) => ({
									label: entry.status,
									value: entry.count,
									color:
										workflowStatusColors[entry.status] ??
										[chartColor.cyan, chartColor.lime, chartColor.fuchsia][
											index % 3
										] ??
										chartColor.cyan,
								}))}
							/>
						</ChartCard>
						<ChartCard
							title="Job run health"
							sub={`${formatIntegerNumber(data.jobHealth.enabledJobs)} of ${formatIntegerNumber(data.jobHealth.totalJobs)} scheduled jobs enabled.`}
							span={6}
						>
							<DonutChart
								ariaLabel="Job runs by outcome"
								centerLabel="job runs"
								emptyText="No job runs recorded yet."
								slices={[
									{
										label: 'Succeeded',
										value: data.jobHealth.successRuns,
										color: chartColor.emerald,
									},
									{
										label: 'Failed',
										value: data.jobHealth.errorRuns,
										color: chartColor.rose,
									},
								]}
							/>
						</ChartCard>
					</ChartGrid>
				</>
			)
		case 'email':
			return (
				<>
					<StatGrid columns={2}>
						<StatCard
							id="stat-email"
							label="Stored emails"
							value={
								data.totals.storedEmailMessages == null
									? 'Unavailable'
									: formatIntegerNumber(data.totals.storedEmailMessages)
							}
							sub={`${formatCompactNumber(emailWindowTotal)} sent + received in 28 days`}
							color={chartColor.cyan}
							sparkValues={data.emailByDay.map(
								(day) => day.sends + day.receives,
							)}
						/>
						<StatCard
							id="stat-signin"
							label="Sign-in methods"
							value={formatIntegerNumber(
								data.totals.passkeys + data.totals.oauthConnections,
							)}
							sub={`${formatIntegerNumber(data.totals.passkeys)} passkeys · ${formatIntegerNumber(data.totals.oauthConnections)} social links`}
							color={chartColor.fuchsia}
						/>
					</StatGrid>
					<ChartGrid>
						<ChartCard
							id="insight-email"
							title="Email traffic"
							sub="Daily sends and receives across every inbox, last 28 days."
							span={12}
							legend={
								<ChartLegend
									items={[
										{ label: 'Sends', color: chartColor.cyan },
										{ label: 'Receives', color: chartColor.violet },
									]}
								/>
							}
						>
							<Trend label="Messages" period="day" trend={trends.email} />
							<AreaChart
								id="email"
								ariaLabel="Email sends and receives per day"
								series={[
									{
										label: 'Sends',
										color: chartColor.cyan,
										values: data.emailByDay.map((day) => day.sends),
									},
									{
										label: 'Receives',
										color: chartColor.violet,
										values: data.emailByDay.map((day) => day.receives),
									},
								]}
								xLabels={dayLabels}
							/>
						</ChartCard>
						<ChartCard
							id="insight-delivery"
							title="Email delivery health"
							sub="Outbound delivery outcomes from the provider, last 28 days. Bounces and complaints burn the shared sender domain's reputation."
							span={12}
							legend={
								<ChartLegend
									items={[
										{ label: 'Delivered', color: chartColor.emerald },
										{ label: 'Deferred', color: chartColor.cyan },
										{ label: 'Bounced', color: chartColor.amber },
										{ label: 'Failed', color: chartColor.fuchsia },
										{ label: 'Rejected', color: chartColor.violet },
										{ label: 'Complained', color: chartColor.rose },
									]}
								/>
							}
						>
							<Trend
								label="Bounces, failures, rejections and complaints"
								period="day"
								trend={trends.delivery}
							/>
							<StackedBarChart
								id="email-delivery"
								ariaLabel="Outbound email delivery outcomes per day"
								series={[
									{
										label: 'Delivered',
										color: chartColor.emerald,
										values: data.emailDeliveryByDay.map((day) => day.delivered),
									},
									{
										label: 'Deferred',
										color: chartColor.cyan,
										values: data.emailDeliveryByDay.map((day) => day.deferred),
									},
									{
										label: 'Bounced',
										color: chartColor.amber,
										values: data.emailDeliveryByDay.map((day) => day.bounced),
									},
									{
										label: 'Failed',
										color: chartColor.fuchsia,
										values: data.emailDeliveryByDay.map((day) => day.failed),
									},
									{
										label: 'Rejected',
										color: chartColor.violet,
										values: data.emailDeliveryByDay.map((day) => day.rejected),
									},
									{
										label: 'Complained',
										color: chartColor.rose,
										values: data.emailDeliveryByDay.map(
											(day) => day.complained,
										),
									},
								]}
								xLabels={data.emailDeliveryByDay.map((day) =>
									formatDayLabel(day.day),
								)}
							/>
						</ChartCard>
						<ChartCard
							id="insight-auth"
							title="Auth pulse"
							sub="Authentication and account events per day, last 28 days."
							span={8}
							legend={
								<ChartLegend
									items={[
										{ label: 'Success', color: chartColor.emerald },
										{ label: 'Failure', color: chartColor.rose },
										{ label: 'Rate limited', color: chartColor.amber },
									]}
								/>
							}
						>
							<Trend
								label="Failed or rate-limited events"
								period="day"
								trend={trends.auth}
							/>
							<StackedBarChart
								id="auth"
								ariaLabel="Audit events per day by result"
								series={[
									{
										label: 'Success',
										color: chartColor.emerald,
										values: data.authByDay.map((day) => day.success),
									},
									{
										label: 'Failure',
										color: chartColor.rose,
										values: data.authByDay.map((day) => day.failure),
									},
									{
										label: 'Rate limited',
										color: chartColor.amber,
										values: data.authByDay.map((day) => day.rateLimited),
									},
								]}
								xLabels={authDayLabels}
							/>
						</ChartCard>
						<ChartCard
							title="Event categories"
							sub={`${formatIntegerNumber(totalAuthEvents)} audit events in 28 days.`}
							span={4}
						>
							<DonutChart
								ariaLabel="Audit events by category"
								centerLabel="events"
								slices={data.authByCategory.map((entry, index) => ({
									label: entry.category,
									value: entry.count,
									color:
										authCategoryColors[entry.category] ??
										[chartColor.cyan, chartColor.lime][index % 2] ??
										chartColor.cyan,
								}))}
							/>
						</ChartCard>
						<ChartCard
							title="When things happen"
							sub="Audit event activity by weekday and hour (UTC), last 28 days."
							span={12}
						>
							<HeatmapChart
								ariaLabel="Audit events by weekday and hour"
								cells={data.authHeatmap}
								color={chartColor.blue}
								unitLabel="events"
							/>
						</ChartCard>
					</ChartGrid>
				</>
			)
		case 'cost':
			return (
				<ChartGrid>
					<CloudflareBill bill={data.cloudflareBill} />
					{renderCostVsPay(data.dynamicWorkerCost)}
					<ChartCard
						title="Dynamic Worker cost"
						sub={dynamicWorkerCostFootnote}
						span={12}
					>
						{renderDynamicWorkerCost(data.dynamicWorkerCost)}
					</ChartCard>
				</ChartGrid>
			)
	}
}
