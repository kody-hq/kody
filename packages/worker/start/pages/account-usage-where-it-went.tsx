import { css } from '@tokenami/css'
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
	filterAndSortCreditAttributionVisitors,
	type CreditAttributionAdHocConnections,
	type CreditAttributionBreakdown,
	type CreditAttributionRow,
	type CreditAttributionVisitorRow,
} from '#universal/credit-attribution.ts'
import { formatOnCreditsMicroUsd } from '#universal/usage-presentation.ts'
import { formatLedgerMicroUsd } from '#universal/credits.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { descriptionCss } from '#universal/styles/style-primitives.ts'
import { Input } from '../components/input.tsx'
import { Inline, Section, Toolbar, stackCss } from '../components/layout.tsx'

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
		return <p {...css(descriptionCss)}>No billable compute this month.</p>
	}
	return (
		<p {...css(descriptionCss)} data-where-it-went-split>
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
					? `Credits beyond this month's included amount, by package. Total ${formatOnCreditsMicroUsd(breakdown.totalCreditsMicroUsd)}.`
					: "Credits beyond this month's included amount, by package. Nothing on credits yet."
			}
		>
			{rows.length === 0 ? (
				<p {...css(descriptionCss)}>
					No credits beyond your included amount this period.
				</p>
			) : (
				<ul data-where-it-went {...css(listCss)}>
					{rows.map((row) => (
						<li
							key={row.isAdHoc ? 'adhoc' : row.packageId}
							data-where-it-went-row={row.isAdHoc ? 'adhoc' : row.packageId}
							className={rowClass}
						>
							<details {...css(detailsCss)}>
								<summary className={summaryClass}>
									<span {...css(nameCss)}>{row.name}</span>
									<span className={metaClass}>
										<span data-where-it-went-credits>
											{formatOnCreditsMicroUsd(row.creditsMicroUsd)}
										</span>
										<span data-where-it-went-share>
											{formatShare(row.share)}
										</span>
									</span>
								</summary>
								<div className={expandClass}>
									{renderMeterSplit(row)}
									{row.isAdHoc ? (
										<>
											<p {...css(descriptionCss)}>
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
												<p {...css({ '--margin': 0 })}>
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
			<p {...css(descriptionCss)}>
				Ad hoc workers started by each connection since{' '}
				{formatDayLabel(connections.sinceDay)} (unique worker-days, inside and
				beyond your included amount):
			</p>
			<ul {...css({ '--margin': 0, '--padding-left': spacing.lg })}>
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
	const [search, setSearch] = useState('')
	const [sort, setSort] = useState<'credits' | 'username'>('credits')
	const [page, setPage] = useState(0)
	const pageSize = 20
	const filtered = filterAndSortCreditAttributionVisitors(rows, search, sort)
	const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize))
	const currentPage = Math.min(page, pageCount - 1)
	const visible = filtered.slice(
		currentPage * pageSize,
		(currentPage + 1) * pageSize,
	)
	return (
		<Section
			title="Visitors"
			headingId="package-visitors-heading"
			data-package-visitors
		>
			<Toolbar
				aria-label="Visitor search and sort"
				search={
					<label {...css(stackCss('xs'))}>
						Search visitors
						<Input
							type="search"
							value={search}
							onChange={(event) => {
								setSearch(event.currentTarget.value)
								setPage(0)
							}}
							placeholder="Search usernames"
							data-visitors-search
						/>
					</label>
				}
				controls={
					<>
						<Button
							type="button"
							aria-pressed={sort === 'credits'}
							onClick={() => setSort('credits')}
							data-visitors-sort="credits"
							variant={sort === 'credits' ? 'primary' : 'secondary'}
						>
							Sort by credits
						</Button>
						<Button
							type="button"
							aria-pressed={sort === 'username'}
							onClick={() => setSort('username')}
							data-visitors-sort="username"
							variant={sort === 'username' ? 'primary' : 'secondary'}
						>
							Sort by username
						</Button>
					</>
				}
				count={
					<span data-visitors-count>
						Showing {formatIntegerNumber(visible.length)} of{' '}
						{formatIntegerNumber(filtered.length)} visitors
						{truncated
							? ` (top ${formatIntegerNumber(rows.length)} of ${formatIntegerNumber(total)})`
							: ''}
					</span>
				}
			/>
			{rows.some((row) => row.billedToVisitorOrg) ? (
				<p {...css(descriptionCss)} data-visitors-billed-elsewhere>
					Visitors marked "their org pays" came from another organization. Their
					org pays for the metered work their visits cause, so those units carry
					no credits here. You still pay the app's unique worker-days.
				</p>
			) : null}
			<RecordTable
				mode="none"
				ariaLabel="Visitors"
				scrollHeight="none"
				emptyLabel="No visitors match your search."
				columns={[
					{ key: 'visitor', label: 'Visitor', primary: true },
					{ key: 'credits', label: 'Credits', align: 'end' },
					{ key: 'meters', label: 'Meters' },
					{ key: 'lastDay', label: 'Last day' },
				]}
				rows={visible.map((row, index) => ({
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
				}))}
			/>
			{pageCount > 1 ? (
				<Inline>
					<Button
						type="button"
						disabled={currentPage === 0}
						onClick={() => setPage(currentPage - 1)}
						variant="secondary"
					>
						Previous
					</Button>
					<span>
						Page {currentPage + 1} of {pageCount}
					</span>
					<Button
						type="button"
						disabled={currentPage + 1 >= pageCount}
						onClick={() => setPage(currentPage + 1)}
						variant="secondary"
					>
						Next
					</Button>
				</Inline>
			) : null}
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
				{...css({
					'--margin': 0,
					'--font-size': typography.fontSize.lg,
					'--font-weight': typography.fontWeight.semibold,
					'--color': colors.text,
					'--font-variant-numeric': 'tabular-nums',
				})}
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
	'--margin': 0,
	'--padding': 0,
	'--list-style': 'none',
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr)',
	'--gap': spacing.sm,
}

const [rowClass] = css.compose({
	'--border-top': '1px solid var(--color_border)',
	'--padding-top': 'var(--space_sm)',
	'--{&:first-of-type}_border-top': 'none',
	'--{&:first-of-type}_padding-top': 0,
})()

const detailsCss = { '--margin': 0 }

const [summaryClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--justify-content': 'space-between',
	'--align-items': 'baseline',
	'--gap': 'var(--space_sm)',
	'--cursor': 'pointer',
	'--list-style': 'none',
	'--{&::-webkit-details-marker}_display': 'none',
})()

const nameCss = {
	'--font-weight': typography.fontWeight.semibold,
	'--color': colors.text,
}

const [metaClass] = css.compose({
	'--display': 'inline-flex',
	'--gap': 'var(--space_md)',
	'--font-variant-numeric': 'tabular-nums',
	'--font-size': 'var(--size_sm)',
	'--color': 'var(--color_text-muted)',
})()

const [expandClass] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr)',
	'--gap': 'var(--space_sm)',
	'--padding-top': 'var(--space_sm)',
	'--padding-bottom': 'var(--space_xs)',
})()
