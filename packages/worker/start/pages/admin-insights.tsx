/** @jsxImportSource @emotion/react */
import { useRouter } from '@tanstack/react-router'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import type { AdminInsightsLoaderData } from '#universal/loader-data.ts'
import { colors, spacing, typography, mq } from '#universal/styles/tokens.ts'
import {
	insightSignals,
	insightTab,
	insightTabs,
} from '#client/routes/admin-insights-signals.ts'
import {
	AccountManagementShell,
	AccountManagementPanel,
	AdminPageHeader,
} from './account-management-components.tsx'
import { Tab, TabList, TabPanel, Tabs } from '../components/tabs.tsx'
import { TextLink } from '../components/text-link.tsx'
import { BillLinePage } from './admin-insights-bill.tsx'
import { renderDashboard } from './admin-insights-dashboard.tsx'

export function AdminInsightsRoute({
	data,
}: {
	data: AdminInsightsLoaderData
}) {
	const router = useRouter()
	const { pageLocation } = useMatchedPageScope()
	const search = new URLSearchParams(pageLocation.searchStr)
	const tab = insightTab(search.get('tab'))
	const lineItem = search.get('lineItem')
	if (tab === 'cost' && lineItem)
		return <BillLinePage bill={data.cloudflareBill} lineItem={lineItem} />
	const { items, trends } = insightSignals(data)
	return (
		<AccountManagementShell
			layout="dashboard"
			currentHref={pageLocation.href}
			maxWidth="min(100%, 92rem)"
		>
			<div
				css={{
					display: 'flex',
					alignItems: 'center',
					justifyContent: 'space-between',
					flexWrap: 'wrap',
					gap: spacing.md,
				}}
			>
				<AdminPageHeader
					title="Admin insights"
					description="Aggregated account metadata only. User content stays private."
					currentHref={pageLocation.href}
				/>
				<nav
					aria-label="Related insights"
					css={{
						display: 'flex',
						gap: spacing.lg,
						fontSize: typography.fontSize.sm,
					}}
				>
					<TextLink href="/admin/insights/sessions">Session insights</TextLink>
					<TextLink href="/admin/insights/client-versions">
						Client versions
					</TextLink>
				</nav>
			</div>
			<AccountManagementPanel
				title="Needs attention"
				headingId="insight-attention"
				tone={items.length ? 'attention' : 'default'}
			>
				{items.length ? (
					<ul
						css={{
							listStyle: 'none',
							overflowWrap: 'anywhere',
							margin: 0,
							padding: 0,
							display: 'grid',
							gap: spacing.md,
							fontSize: typography.fontSize.sm,
						}}
					>
						{items.map((item) => (
							<li
								key={item.target}
								css={{
									display: 'flex',
									flexWrap: 'wrap',
									alignItems: 'baseline',
									columnGap: spacing.md,
									rowGap: spacing.xs,
								}}
							>
								<span>{item.reason}</span>
								<TextLink
									href={`/admin/insights?tab=${item.tab}#insight-${item.target}`}
								>
									{item.action} <span aria-hidden="true">→</span>
								</TextLink>
							</li>
						))}
					</ul>
				) : (
					<p css={{ margin: 0, color: colors.textMuted }}>
						No issues detected in the available data.
					</p>
				)}
			</AccountManagementPanel>
			<Tabs
				variant="underline"
				activeTab={tab}
				onActiveTabChange={(next) => {
					void router.navigate({
						to: pageLocation.pathname,
						search: { ...pageLocation.search, tab: next },
						resetScroll: false,
					})
				}}
			>
				<TabList
					aria-label="Insight categories"
					css={{
						gap: spacing.xl,
						[mq.mobile]: { gap: spacing.md, flexWrap: 'wrap', rowGap: 0 },
					}}
				>
					{Object.entries(insightTabs).map(([key, label]) => (
						<Tab
							key={key}
							name={key}
							css={{
								fontWeight: typography.fontWeight.medium,
								'&:focus-visible': { outlineOffset: -2 },
							}}
						>
							{label}
						</Tab>
					))}
				</TabList>
				{Object.keys(insightTabs).map((key) => (
					<TabPanel
						key={key}
						name={key}
						css={{
							'&:focus-visible': {
								outline: `2px solid ${colors.primary}`,
								outlineOffset: 2,
							},
						}}
					>
						{tab === key ? (
							<div
								css={{
									display: 'grid',
									gridTemplateColumns: 'minmax(0,1fr)',
									gap: spacing.lg,
									paddingTop: spacing.lg,
								}}
							>
								{renderDashboard(data, tab, trends)}
							</div>
						) : null}
					</TabPanel>
				))}
			</Tabs>
		</AccountManagementShell>
	)
}
