/** @jsxImportSource @emotion/react */
import { TextLink } from '../components/text-link.tsx'
import { Button } from '../components/button.tsx'
import { whereItWentSectionId } from '#universal/org-pages.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { recordHref, useListState } from './record-navigation.tsx'
import { AreaChart } from '../charts/area-chart.tsx'
import { chartColor, formatIntegerNumber } from '#client/charts/chart-theme.ts'
import { AccountManagementPanel } from './account-management-components.tsx'
import { RecordTable } from './record-table.tsx'
import {
	creditAttributionDefaultVisiblePackages,
	type CreditAttributionAdHocConnections,
	type CreditAttributionBreakdown,
	type CreditAttributionRow,
	type CreditAttributionVisitorRow,
} from '#universal/credit-attribution.ts'
import { formatOnCreditsMicroUsd } from '#universal/usage-presentation.ts'
import { formatLedgerMicroUsd } from '#universal/credits.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { descriptionCss } from '#universal/styles/style-primitives.ts'
import { Inline, Section } from '../components/layout.tsx'

function formatShare(share: number) {
	if (!Number.isFinite(share) || share <= 0) return '0%'
	const percent = Math.round(share * 1000) / 10
	return `${percent}%`
}

function formatDayLabel(day: string) {
	const date = new Date(`${day}T00:00:00.000Z`)
	if (Number.isNaN(date.getTime())) return day
	return date.toLocaleString('en-US', {
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC',
	})
}

function renderMeterSplit(row: CreditAttributionRow) {
	if (row.meters.length === 0) {
		return <p css={descriptionCss}>No metered compute this month.</p>
	}
	return (
		<p css={descriptionCss} data-where-it-went-split>
			{row.meters
				.map(
					(meter) =>
						`${meter.label}: ${formatIntegerNumber(meter.units)} (${formatOnCreditsMicroUsd(meter.creditsMicroUsd)} on credits)`,
				)
				.join(' · ')}
		</p>
	)
}

// Plot integer microdollars so even a single CPU debit has a nonzero scale.
function formatCreditPoint(value: number) {
	return Number.isInteger(value) ? formatLedgerMicroUsd(value) : ''
}

function renderCumulativeGraph(input: {
	id: string
	row: CreditAttributionRow
	ariaLabel: string
}) {
	if (input.row.creditsMicroUsd === 0 || input.row.cumulative.length === 0)
		return null
	return (
		<div data-where-it-went-graph={input.row.packageId || 'adhoc'}>
			<AreaChart
				id={input.id}
				ariaLabel={input.ariaLabel}
				formatValue={formatCreditPoint}
				xLabels={input.row.cumulative.map((point) => formatDayLabel(point.day))}
				series={[
					{
						label: 'Credits',
						color: chartColor.blue,
						values: input.row.cumulative.map((point) => point.creditsMicroUsd),
					},
				]}
				height={180}
			/>
		</div>
	)
}

export function WhereItWentPanel({
	breakdown,
	anchored = true,
}: {
	anchored?: boolean
	breakdown: CreditAttributionBreakdown
}) {
	const { pageLocation } = useMatchedPageScope()
	const [showAll, setShowAll] = useListState('usage:show-all', false)
	const packageRows = breakdown.rows.filter((row) => !row.isAdHoc)
	const adHocRow = breakdown.rows.find((row) => row.isAdHoc) ?? null
	const visiblePackages = showAll
		? packageRows
		: packageRows.slice(0, creditAttributionDefaultVisiblePackages)
	const hiddenCount = packageRows.length - visiblePackages.length
	const rows = [...visiblePackages, ...(adHocRow ? [adHocRow] : [])]
	return (
		<AccountManagementPanel
			id={anchored ? whereItWentSectionId : undefined}
			title="Where it went"
			description={
				breakdown.totalCreditsMicroUsd > 0
					? `This month's compute usage by package. ${formatOnCreditsMicroUsd(breakdown.totalCreditsMicroUsd)} billed to credits.`
					: "This month's usage by package. No credits used for compute yet."
			}
		>
			{rows.length === 0 ? (
				<p css={descriptionCss}>No metered compute this month.</p>
			) : (
				<ul data-where-it-went css={listCss}>
					{rows.map((row) => (
						<li
							key={row.isAdHoc ? 'adhoc' : row.packageId}
							data-where-it-went-row={row.isAdHoc ? 'adhoc' : row.packageId}
							css={rowCss}
						>
							<TextLink
								href={recordHref(
									pageLocation.href,
									'usageItem',
									usageItemId(row),
								)}
								data-record-link
								resetScroll
								css={summaryCss}
							>
								<span css={nameCss}>{row.name}</span>
								<span css={metaCss}>
									<span data-where-it-went-credits>
										{formatOnCreditsMicroUsd(row.creditsMicroUsd)}
									</span>
									<span data-where-it-went-share>{formatShare(row.share)}</span>
								</span>
							</TextLink>
						</li>
					))}
				</ul>
			)}
			{hiddenCount > 0 ? (
				<Inline>
					<Button
						type="button"
						variant="secondary"
						data-where-it-went-show-all
						onClick={() => setShowAll(true)}
					>
						Show all ({formatIntegerNumber(packageRows.length)} packages)
					</Button>
				</Inline>
			) : null}
		</AccountManagementPanel>
	)
}

function usageItemId(row: CreditAttributionRow) {
	return row.isAdHoc ? 'adhoc' : `package:${row.packageId}`
}

export function UsageItemDetail({
	breakdown,
	itemId,
}: {
	breakdown: CreditAttributionBreakdown
	itemId: string
}) {
	const row = breakdown.rows.find((item) => usageItemId(item) === itemId)
	if (!row) return <h1>Usage not found</h1>
	return (
		<div css={detailCss}>
			<h1 css={{ margin: 0, overflowWrap: 'anywhere' }}>{row.name}</h1>
			<p css={descriptionCss}>
				{breakdown.month} · {formatOnCreditsMicroUsd(row.creditsMicroUsd)} on
				credits · {formatShare(row.share)} of usage
			</p>
			{renderMeterSplit(row)}
			{row.isAdHoc ? (
				<>
					<p css={descriptionCss}>
						Direct execute and any usage we cannot tie to a package.
					</p>
					{breakdown.adHocConnections &&
					breakdown.adHocConnections.rows.length > 0 ? (
						<AdHocConnectionList connections={breakdown.adHocConnections} />
					) : null}
					{renderCumulativeGraph({
						id: `where-adhoc-${breakdown.month}`,
						row,
						ariaLabel: 'Cumulative Ad hoc credits across the period',
					})}
				</>
			) : (
				<>
					{row.visitors ? (
						<PackageVisitorsTable
							rows={row.visitors}
							total={row.visitorCount ?? row.visitors.length}
							truncated={row.visitorsTruncated ?? false}
						/>
					) : null}
					{row.href ? (
						<p css={{ margin: 0 }}>
							<TextLink href={row.href}>Open package</TextLink>
						</p>
					) : null}
				</>
			)}
		</div>
	)
}

function AdHocConnectionList({
	connections,
}: {
	connections: CreditAttributionAdHocConnections
}) {
	return (
		<section data-where-it-went-adhoc-connections>
			<p css={descriptionCss}>
				Ad hoc workers started by each connection since{' '}
				{formatDayLabel(connections.sinceDay)} (unique worker-days, inside and
				beyond your included amount):
			</p>
			<ul css={{ margin: 0, paddingLeft: spacing.lg }}>
				{connections.rows.map((row) => (
					<li key={row.id} data-where-it-went-adhoc-connection>
						{row.label}: {formatIntegerNumber(row.workerUnits)}
					</li>
				))}
				{connections.otherWorkerUnits > 0 ? (
					<li>
						Other connections:{' '}
						{formatIntegerNumber(connections.otherWorkerUnits)}
					</li>
				) : null}
			</ul>
		</section>
	)
}

function PackageVisitorsTable({
	rows,
	total,
	truncated,
}: {
	rows: Array<CreditAttributionVisitorRow>
	total: number
	truncated: boolean
}) {
	return (
		<Section
			title="Visitors"
			headingId="package-visitors-heading"
			data-package-visitors
		>
			{rows.some((row) => row.billedToVisitorOrg) ? (
				<p css={descriptionCss} data-visitors-billed-elsewhere>
					Visitors marked "their org pays" came from another organization. Their
					org pays for the metered work their visits cause, so those units carry
					no credits here. You still pay the app's unique worker-days.
				</p>
			) : null}
			<RecordTable
				ariaLabel="Visitors"
				scrollHeight="none"
				emptyLabel="No visitors yet."
				countLabel={
					truncated
						? `Top ${formatIntegerNumber(rows.length)} of ${formatIntegerNumber(total)} visitors`
						: `${formatIntegerNumber(rows.length)} ${rows.length === 1 ? 'visitor' : 'visitors'}`
				}
				columns={[
					{ key: 'visitor', label: 'Visitor', primary: true },
					{
						key: 'credits',
						label: 'Credits',
						align: 'end',
						sortType: 'number',
					},
					{ key: 'meters', label: 'Meters' },
					{ key: 'lastDay', label: 'Last day' },
				]}
				dataControls={{
					search: { label: 'Search visitors' },
					initialState: { sorting: [{ id: 'credits', desc: true }] },
					exportName: 'visitors',
				}}
				rows={rows.map((row, index) => ({
					id: `${row.displayName}-${row.lastDay}-${index}`,
					cells: {
						visitor: [
							row.displayName,
							row.agentProfiles?.length
								? ` (via agent ${row.agentProfiles.length === 1 ? 'profile' : 'profiles'} ${row.agentProfiles.join(', ')})`
								: '',
							row.billedToVisitorOrg ? ' (their org pays)' : '',
						].join(''),
						credits: formatOnCreditsMicroUsd(row.creditsMicroUsd),
						meters: row.meters
							.map(
								(meter) =>
									`${meter.label}: ${formatIntegerNumber(meter.units)}${meter.billedToVisitorOrg ? ' (their org paid)' : ''}`,
							)
							.join(' · '),
						lastDay: row.lastDay,
					},
					values: { credits: row.creditsMicroUsd / 1_000_000 },
				}))}
			/>
		</Section>
	)
}

/** Package page: period credit total, meter split, cumulative graph. */
export function PackageCreditAttributionPanel({
	row,
}: {
	row: CreditAttributionRow
}) {
	return (
		<AccountManagementPanel
			title="Credits this period"
			description="This package's usage this UTC month, including any credits beyond your included amount."
		>
			<p
				data-package-credits-total
				css={{
					margin: 0,
					fontSize: typography.fontSize.lg,
					fontWeight: typography.fontWeight.semibold,
					color: colors.text,
					fontVariantNumeric: 'tabular-nums',
				}}
			>
				{formatOnCreditsMicroUsd(row.creditsMicroUsd)}
			</p>
			{renderMeterSplit(row)}
			{row.visitors ? (
				<PackageVisitorsTable
					rows={row.visitors}
					total={row.visitorCount ?? row.visitors.length}
					truncated={row.visitorsTruncated ?? false}
				/>
			) : null}
			{renderCumulativeGraph({
				id: `package-credits-${row.packageId}`,
				row,
				ariaLabel: `Cumulative credits for ${row.name} across the period`,
			})}
		</AccountManagementPanel>
	)
}

const listCss = {
	margin: 0,
	padding: 0,
	listStyle: 'none',
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr)',
	gap: spacing.sm,
}

const rowCss = {
	borderTop: `1px solid ${colors.border}`,
	paddingTop: spacing.sm,
	'&:first-of-type': { borderTop: 'none', paddingTop: 0 },
}

const summaryCss = {
	display: 'flex',
	flexWrap: 'wrap' as const,
	justifyContent: 'space-between',
	alignItems: 'baseline',
	gap: spacing.sm,
	overflowWrap: 'anywhere' as const,
}

const nameCss = {
	fontWeight: typography.fontWeight.semibold,
	color: colors.text,
}

const metaCss = {
	display: 'inline-flex',
	gap: spacing.md,
	fontVariantNumeric: 'tabular-nums' as const,
	fontSize: typography.fontSize.sm,
	color: colors.textMuted,
}

const detailCss = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr)',
	gap: spacing.sm,
	paddingTop: spacing.sm,
	paddingBottom: spacing.xs,
}
