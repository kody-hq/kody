/** @jsxImportSource @emotion/react */
import { TextLink } from '../components/text-link.tsx'
import { Button } from '../components/button.tsx'
import { whereItWentSectionId } from '#universal/org-pages.ts'
import { useState } from 'react'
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

/**
 * "Where it went" on `/account/usage`: ranked packages + Ad hoc for this
 * period's past-include credits. Details expand closed by default. No chart
 * in the default view; no UWD jargon.
 */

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
		return <p css={descriptionCss}>No billable compute this month.</p>
	}
	return (
		<p css={descriptionCss} data-where-it-went-split>
			{row.meters
				.map(
					(meter) =>
						`${meter.label}: ${formatOnCreditsMicroUsd(meter.creditsMicroUsd)}`,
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
	if (input.row.cumulative.length === 0) return null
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
	const [showAll, setShowAll] = useState(false)
	const packageRows = breakdown.rows.filter((row) => !row.isAdHoc)
	const adHocCandidate = breakdown.rows.find((row) => row.isAdHoc) ?? null
	// A zero Ad hoc row with no connections to show says nothing the
	// description does not already say.
	const adHocRow =
		adHocCandidate &&
		(adHocCandidate.creditsMicroUsd > 0 ||
			(breakdown.adHocConnections?.rows.length ?? 0) > 0)
			? adHocCandidate
			: null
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
					? `Credits beyond this month's included amount, by package. Total ${formatOnCreditsMicroUsd(breakdown.totalCreditsMicroUsd)}.`
					: "Credits beyond this month's included amount, by package."
			}
		>
			{rows.length === 0 ? (
				<p css={descriptionCss}>Nothing on credits yet.</p>
			) : (
				<ul data-where-it-went css={listCss}>
					{rows.map((row) => (
						<li
							key={row.isAdHoc ? 'adhoc' : row.packageId}
							data-where-it-went-row={row.isAdHoc ? 'adhoc' : row.packageId}
							css={rowCss}
						>
							<details css={detailsCss}>
								<summary css={summaryCss}>
									<span css={nameCss}>{row.name}</span>
									<span css={metaCss}>
										<span data-where-it-went-credits>
											{formatOnCreditsMicroUsd(row.creditsMicroUsd)}
										</span>
										<span data-where-it-went-share>
											{formatShare(row.share)}
										</span>
									</span>
								</summary>
								<div css={expandCss}>
									{renderMeterSplit(row)}
									{row.isAdHoc ? (
										<>
											<p css={descriptionCss}>
												Direct execute and any debit we cannot tie to a package.
											</p>
											{breakdown.adHocConnections &&
											breakdown.adHocConnections.rows.length > 0 ? (
												<AdHocConnectionList
													connections={breakdown.adHocConnections}
												/>
											) : null}
											{renderCumulativeGraph({
												id: `where-adhoc-${breakdown.month}`,
												row,
												ariaLabel:
													'Cumulative Ad hoc credits across the period',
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
							</details>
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
				mode="none"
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
			description="Credits beyond your included amount for this package this UTC month."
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

const detailsCss = {
	margin: 0,
}

const summaryCss = {
	display: 'flex',
	flexWrap: 'wrap' as const,
	justifyContent: 'space-between',
	alignItems: 'baseline',
	gap: spacing.sm,
	cursor: 'pointer',
	listStyle: 'none',
	'&::-webkit-details-marker': { display: 'none' },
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

const expandCss = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr)',
	gap: spacing.sm,
	paddingTop: spacing.sm,
	paddingBottom: spacing.xs,
}
