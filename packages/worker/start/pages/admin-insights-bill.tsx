/** @jsxImportSource @emotion/react */
import {
	RecordBackLink,
	recordHref,
	useListDisclosure,
} from './record-navigation.tsx'
import { TextLink } from '../components/text-link.tsx'
import { AccountManagementShell } from './account-management-components.tsx'
import { useRouter } from '@tanstack/react-router'
import type { AdminCloudflareBill } from '#universal/loader-data.ts'
import { colors, spacing, typography, mq } from '#universal/styles/tokens.ts'
import { surfaceCardCss } from '#universal/styles/surface.ts'
import {
	billBreakdown,
	type BillPeriod,
} from '#client/routes/admin-insights-bill.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { Tab, TabList, TabPanel, Tabs } from '../components/tabs.tsx'
import { RecordTable } from './record-table.tsx'
import { ChartCard } from './admin-insights-sections.tsx'

const currency = new Intl.NumberFormat('en-US', {
	style: 'currency',
	currency: 'USD',
})
const precise = new Intl.NumberFormat('en-US', {
	style: 'currency',
	currency: 'USD',
	maximumFractionDigits: 4,
})
const money = currency.format
const secondary = {
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
	margin: 0,
}
const row = {
	display: 'flex',
	gap: spacing.sm,
	alignItems: 'baseline',
	justifyContent: 'space-between',
	fontVariantNumeric: 'tabular-nums',
} as const
const summary = {
	cursor: 'pointer',
	color: colors.primaryText,
	fontWeight: typography.fontWeight.medium,
	'&:focus-visible': {
		outline: `2px solid ${colors.primary}`,
		outlineOffset: 2,
	},
} as const

// Match areas across periods even when they swap rank. The contrasting
// separators and numbers identify adjacent arcs without color perception.
const inks: Record<string, string> = {
	'Package execution': 'light-dark(#245ac4,#83b2ff)',
	'Git repos and package source': 'light-dark(#007864,#53d7b0)',
	'MCP connections': 'light-dark(#7643b5,#c3a0ff)',
	'Execution contexts (self-hosted runners)': 'light-dark(#974c00,#ffb65c)',
	Unattributed: 'light-dark(#586474,#b0b8c4)',
	'Metering and billing': 'light-dark(#006881,#5cd9f5)',
	'Observability (logs and traces)': 'light-dark(#ae295a,#ff93bd)',
	'Jobs and queues': 'light-dark(#536711,#bbd962)',
}
const adjustmentInk = 'light-dark(#a83919,#ff9d7a)'
function ink(area: string) {
	return inks[area] ?? 'light-dark(#454875,#a4acee)'
}

function UsageDonut({
	slices,
	adjustment,
	usage,
}: {
	slices: BillPeriod['areas']
	adjustment: number
	usage: number
}) {
	// A negative credit is not a positive wedge. Draw the signed adjustment
	// on its own inner track, counterclockwise for a reduction. The numbered
	// legend and the adjacent ledger are the complete text equivalent.
	const sum = slices.reduce((a, b) => a + b.usd, 0)

	return (
		<svg
			aria-hidden="true"
			viewBox="-140 -140 280 280"
			css={{
				width: '100%',
				maxWidth: 292,
				justifySelf: 'center',
				display: 'block',
			}}
		>
			{slices.map(({ area, usd }, index) => {
				const length = (usd / sum) * 100
				const start =
					(slices.slice(0, index).reduce((n, item) => n + item.usd, 0) / sum) *
					100
				const angle = ((start + length / 2) * Math.PI) / 50
				return (
					<g key={area}>
						<circle
							r={107}
							fill="none"
							stroke={ink(area)}
							strokeWidth={54}
							pathLength={100}
							strokeDasharray={`${Math.max(0, length - 0.34)} 100`}
							transform={`rotate(${start * 3.6 - 90})`}
						/>
						<text
							x={107 * Math.sin(angle)}
							y={-107 * Math.cos(angle)}
							textAnchor="middle"
							dominantBaseline="central"
							fontSize={12}
							fontWeight={700}
							fill={colors.surface}
						>
							{index + 1}
						</text>
					</g>
				)
			})}
			<circle r={72} fill="none" stroke={colors.border} strokeWidth={5} />
			<circle
				r={72}
				fill="none"
				stroke={adjustmentInk}
				strokeWidth={5}
				pathLength={100}
				strokeDasharray={`${(Math.abs(adjustment) / usage) * 100} 100`}
				transform={`scale(${adjustment < 0 ? -1 : 1} 1) rotate(-90)`}
			/>
			<text
				textAnchor="middle"
				y={0}
				fontSize={26}
				fontWeight={650}
				fill={colors.text}
			>
				{money(usage)}
			</text>
			<text textAnchor="middle" y={21} fontSize={13} fill={colors.textMuted}>
				Usage
			</text>
		</svg>
	)
}

function BillSummary({ period }: { period: BillPeriod }) {
	const { slices, other, total, adjustment } = billBreakdown(period)
	const invoiced = 'invoice' in period
	const smallerAreas = useListDisclosure(`bill:areas:${period.label}`)
	const largestOther = other[0]
	const adjustmentLabel = invoiced
		? 'Invoice reconciliation'
		: 'Workers Paid fee'
	return (
		<div
			css={{
				display: 'grid',
				gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%, 17rem), 1fr))',
				alignItems: 'center',
				gap: spacing.lg,
				fontSize: typography.fontSize.sm,
			}}
		>
			<UsageDonut
				slices={slices}
				adjustment={adjustment}
				usage={period.usageApiUsd}
			/>
			<div>
				<ol
					aria-label="Usage by architecture area"
					css={{
						display: 'grid',
						gap: spacing.sm,
						padding: 0,
						margin: 0,
						listStyle: 'none',
					}}
				>
					{slices.map(({ area, usd }, i) => (
						<li
							key={area}
							css={{
								display: 'grid',
								gridTemplateColumns: '1.4rem 1fr auto',
								gap: spacing.sm,
								alignItems: 'center',
								fontVariantNumeric: 'tabular-nums',
							}}
						>
							<span
								aria-hidden="true"
								css={{
									display: 'grid',
									placeItems: 'center',
									background: ink(area),
									color: colors.surface,
									borderRadius: '50%',
									width: '1.4rem',
									height: '1.4rem',
									fontSize: typography.fontSize.xs,
									fontWeight: 700,
								}}
							>
								{i + 1}
							</span>
							<span>{area}</span>
							<strong>{money(usd)}</strong>
						</li>
					))}
				</ol>
				{largestOther ? (
					<>
						<div
							css={{
								...secondary,
								marginLeft: spacing.xl,
								marginTop: spacing.xs,
							}}
						>
							Includes {largestOther.area} ({money(largestOther.usd)})
						</div>
						<details {...smallerAreas} css={{ marginTop: spacing.sm }}>
							<summary css={summary}>
								See all {other.length} smaller areas
							</summary>
							{other.map((a) => (
								<div key={a.area} css={{ ...row, marginTop: spacing.xs }}>
									<span>{a.area}</span>
									<span>{money(a.usd)}</span>
								</div>
							))}
						</details>
					</>
				) : null}
			</div>
			<div
				css={{
					...surfaceCardCss,
					padding: spacing.lg,
					display: 'grid',
					gap: spacing.md,
				}}
			>
				<div>
					<strong css={{ fontSize: typography.fontSize.base }}>
						{invoiced ? 'Invoice total' : 'Estimated total so far'}
					</strong>
					<div
						css={{
							fontSize: typography.fontSize.xl,
							lineHeight: 1.25,
							marginBlock: spacing.xs,
							fontWeight: 650,
							fontVariantNumeric: 'tabular-nums',
						}}
					>
						{money(total)}
					</div>
					<div css={secondary}>
						{invoiced
							? `${period.invoice.receipt} · Issued ${period.invoice.issued}`
							: 'In progress · Not invoiced'}
					</div>
				</div>
				<div css={{ display: 'grid', gap: spacing.sm }}>
					<div css={row}>
						<span>Billable usage</span>
						<span>{money(period.usageApiUsd)}</span>
					</div>
					<div css={row}>
						<span>
							<span aria-hidden="true" css={{ color: adjustmentInk }}>
								●{' '}
							</span>
							{adjustmentLabel}
						</span>
						<strong>
							{adjustment > 0 ? '+' : ''}
							{money(adjustment)}
						</strong>
					</div>
				</div>
				<p css={secondary}>
					{invoiced
						? 'The inner ring shows the net adjustment. Cloudflare’s API omits invoice line items, so this includes the $5 Workers Paid fee plus any credits, unbilled beta items or rounding.'
						: 'The inner ring shows the $5 monthly fee added to usage. The final invoice may include credits or other adjustments.'}
				</p>
			</div>
		</div>
	)
}

export function BillLinePage({
	bill,
	lineItem,
}: {
	bill: AdminCloudflareBill
	lineItem: string
}) {
	const { pageLocation } = useMatchedPageScope()
	const period = bill.periods[billPeriod(pageLocation.searchStr)]
	const line = period.lines.find((item) => item.lineItem === lineItem)
	return (
		<AccountManagementShell layout="detail" currentHref={pageLocation.href}>
			<RecordBackLink href={recordHref(pageLocation.href, 'lineItem', null)}>
				Back to cost
			</RecordBackLink>
			{line ? (
				<>
					<h1 css={{ margin: 0, overflowWrap: 'anywhere' }}>{line.lineItem}</h1>
					<p css={secondary}>
						{period.label} · {precise.format(line.usd)} · {line.method}
					</p>
					<RecordTable
						ariaLabel="Estimated cost by architecture area"
						columns={[
							{ key: 'area', label: 'Architecture area', primary: true },
							{
								key: 'cost',
								label: 'Estimated cost',
								align: 'end',
								sortType: 'number',
							},
						]}
						rows={Object.entries(line.areas).map(([area, amount]) => ({
							id: area,
							cells: { area, cost: precise.format(amount) },
							values: { cost: amount },
						}))}
					/>
				</>
			) : (
				<h1>Line item not found</h1>
			)}
		</AccountManagementShell>
	)
}

function billPeriod(search: string) {
	return new URLSearchParams(search).get('period') === 'current'
		? 'current'
		: 'lastFull'
}

function BillLines({ period }: { period: BillPeriod }) {
	const { pageLocation } = useMatchedPageScope()
	return (
		<RecordTable
			surface="plain"
			ariaLabel="Cloudflare billable line items"
			columns={[
				{ key: 'lineItem', label: 'Billable line item', primary: true },
				{ key: 'usd', label: 'Usage cost', align: 'end', sortType: 'number' },
				{ key: 'areas', label: 'Architecture areas' },
				{ key: 'method', label: 'Attribution method' },
			]}
			rows={period.lines.map((line) => {
				const entries = Object.entries(line.areas)
				return {
					id: line.lineItem,
					cells: {
						lineItem: line.lineItem,
						usd: precise.format(line.usd),
						areas:
							entries.length === 1 ? (
								entries[0]?.[0]
							) : (
								<TextLink
									data-record-link
									resetScroll
									href={recordHref(
										pageLocation.href,
										'lineItem',
										line.lineItem,
									)}
								>
									{entries.length} areas · estimated
								</TextLink>
							),
						method: line.method,
					},
					values: {
						usd: line.usd,
						areas: entries.map(([area]) => area).join(', '),
					},
				}
			})}
			dataControls={{
				initialState: { sorting: [{ id: 'usd', desc: true }] },
				search: {
					label: 'Search line items',
					placeholder: 'Search line items, areas, or methods',
				},
				exportName: 'admin-insights-cloudflare-bill',
				visibilityKey: 'admin-insights-cloudflare-bill',
			}}
			footer={
				<div css={row}>
					<strong>Billable usage</strong>
					<span>
						{money(period.usageApiUsd)}{' '}
						<span css={secondary}>after included amounts</span>
					</span>
				</div>
			}
		/>
	)
}

export function CloudflareBill({ bill }: { bill: AdminCloudflareBill }) {
	const { pageLocation } = useMatchedPageScope()
	const router = useRouter()
	const active = billPeriod(pageLocation.searchStr)
	const period = bill.periods[active]
	const keys = ['lastFull', 'current'] as const
	return (
		<ChartCard
			title="Cloudflare bill by architecture area"
			sub={`Snapshot ${bill.generatedAt.slice(0, 10)} · Allocations are estimates. The kody-production CPU split uses a 7-day traffic mix.`}
		>
			<Tabs
				size="lg"
				activeTab={active}
				onActiveTabChange={(next) => {
					void router.navigate({
						to: pageLocation.pathname,
						search: { ...pageLocation.search, tab: 'cost', period: next },
						resetScroll: false,
					})
				}}
			>
				<TabList
					aria-label="Billing period"
					css={{ [mq.mobile]: { width: '100%' } }}
				>
					{keys.map((key) => (
						<Tab
							key={key}
							name={key}
							css={{
								color: colors.text,
								[mq.mobile]: { flex: 1, paddingInline: spacing.xs },
								'&:focus-visible': {
									outline: `2px solid ${colors.primary}`,
									outlineOffset: -2,
								},
							}}
						>
							{key === 'lastFull' ? 'Last invoice' : 'Current period'}
						</Tab>
					))}
				</TabList>
				{keys.map((key) => (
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
						{key === active ? (
							<div
								css={{
									display: 'grid',
									gridTemplateColumns: 'minmax(0,1fr)',
									gap: spacing.lg,
								}}
							>
								<h3 css={{ margin: 0, fontSize: typography.fontSize.base }}>
									{period.label}
								</h3>
								<BillSummary period={period} />
								<div>
									<h3 css={{ fontSize: typography.fontSize.base, margin: 0 }}>
										Billable usage by line item
									</h3>
									<p css={secondary}>
										Sub-cent precision can cause small differences between
										splits and totals.
									</p>
								</div>
								<BillLines period={period} />
							</div>
						) : null}
					</TabPanel>
				))}
			</Tabs>
		</ChartCard>
	)
}
