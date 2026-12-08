/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import type { CSSObject } from '@emotion/react'
import { buildActivitySearch } from '#universal/account-activity-filters.ts'
import { routes } from '#universal/routes.ts'
import {
	runLocationErrorRate,
	runLocationsDangerErrorRate,
	splitRunLocationContexts,
	type RunLocationRow,
	type RunLocations,
} from '#universal/run-locations.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { Badge } from '../components/badge.tsx'
import { Button } from '../components/button.tsx'
import { useDesktopMachine } from '../components/desktop-execution.tsx'
import { renderIcon } from '../components/icon.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { TextLink } from '../components/text-link.tsx'
import { Tooltip } from '../components/tooltip.tsx'
import {
	dashboardHeaderCss,
	dashboardHeadingCss,
	dashboardIconCss,
	dashboardPanelCss,
} from './workspace-dashboard-styles.ts'

export const runLocationsCountsTooltip =
	'Top-level runs from the last 7 UTC days, counted where they finished. If a context was offline, busy, or declined, the run counts on Kody cloud and the context row notes the fallback. CLI --local is kody execute --local on your machine. Package exports and child runs are excluded.'

const fallbackPhrase = {
	offline: 'was offline',
	busy: 'was busy',
	declined: 'declined',
	unavailable: 'was unavailable',
} as const

function plural(count: number, one: string, many: string) {
	return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`
}

/** Caption under the rows; wording depends on contexts and --local runs. */
export function runLocationsCaption(locations: RunLocations) {
	const runs = plural(locations.totalRuns, 'top-level run', 'top-level runs')
	if (locations.hasContexts || locations.contexts.some((row) => row.runs > 0)) {
		return `${runs}. Contexts are listed by how many ran there. Kody cloud is always last.`
	}
	const where =
		locations.local.runs > 0 ? 'Kody cloud and CLI --local' : 'Kody cloud'
	if (locations.contextsUnavailable) return `${runs} on ${where}.`
	return `${runs} on ${where}. Add an execution context to run on a machine of yours.`
}

function rowHref(row: RunLocationRow, orgSlug: string) {
	if (row.kind === 'context') {
		return routes.orgExecutionContexts.href({ orgSlug, rest: row.id })
	}
	return `${routes.orgActivity.href({ orgSlug })}${buildActivitySearch({
		view: 'recent',
		status: 'all',
		surface: 'all',
		triage: 'all',
		ranOn: row.kind,
	})}`
}

function rowNote(row: RunLocationRow) {
	if (row.kind === 'context' && row.fellBackToCloud > 0) {
		return `${plural(row.fellBackToCloud, 'more', 'more')} finished on Kody cloud after this machine ${fallbackPhrase[row.fallbackReason ?? 'offline']}`
	}
	if (row.kind === 'cloud' && row.fallbackRuns > 0) {
		const runs = row.fallbackRuns.toLocaleString('en-US')
		if (row.fallbackFromName) {
			return `Includes ${runs} that fell back after ${row.fallbackFromName} ${fallbackPhrase[row.fallbackReason ?? 'offline']}`
		}
		return `Includes ${runs} that fell back from ${row.fallbackSources.toLocaleString('en-US')} contexts`
	}
	return null
}

function LocationRow({
	row,
	orgSlug,
	totalRuns,
	maxRuns,
}: {
	row: RunLocationRow
	orgSlug: string
	totalRuns: number
	maxRuns: number
}) {
	const errorRate = runLocationErrorRate(row)
	const danger = row.runs > 0 && errorRate >= runLocationsDangerErrorRate
	const share = totalRuns > 0 ? Math.round((row.runs / totalRuns) * 100) : 0
	const width = maxRuns > 0 ? (row.runs / maxRuns) * 100 : 0
	const note = rowNote(row)
	return (
		<li data-run-location={row.kind}>
			<SiteLink href={rowHref(row, orgSlug)} css={rowCss}>
				<span aria-hidden="true" css={iconCss}>
					{renderIcon(
						row.kind === 'cloud'
							? 'cloud'
							: row.kind === 'local'
								? 'code'
								: 'server',
						{ size: '1.1rem' },
					)}
				</span>
				<span css={rowBodyCss}>
					<span css={rowTopCss}>
						<span css={nameCss}>
							<strong title={row.name}>{row.name}</strong>
							{row.kind === 'context' && row.offline ? (
								<Badge tone="warning">Offline</Badge>
							) : null}
						</span>
						<span css={countsCss}>
							<strong>{row.runs.toLocaleString('en-US')}</strong>
							<span css={mutedCss}>{`${share}%`}</span>
						</span>
					</span>
					<span css={trackCss} aria-hidden="true">
						<span
							data-run-location-bar=""
							css={[
								fillCss,
								{
									width: `${width}%`,
									background:
										row.kind === 'cloud' ? colors.textMuted : colors.primary,
								},
							]}
						/>
					</span>
					<span css={metaCss}>
						{row.runs > 0 ? (
							<span
								data-error-rate={danger ? 'danger' : 'muted'}
								css={{ color: danger ? colors.danger : colors.textMuted }}
							>
								{`${Math.floor(errorRate * 100)}% errors`}
							</span>
						) : (
							<span css={mutedCss}>No runs</span>
						)}
						{note ? <span css={mutedCss}>{note}</span> : null}
					</span>
				</span>
			</SiteLink>
		</li>
	)
}

function NoContextsCallout({
	orgSlug,
	desktop,
}: {
	orgSlug: string
	desktop: boolean
}) {
	const guide = routes.docDetail.href({ slug: 'execution-contexts' })
	return (
		<div
			css={calloutCss}
			data-run-locations-callout={desktop ? 'desktop' : 'web'}
		>
			<p css={calloutTextCss}>
				<strong>Add an execution context.</strong> Run execute on a machine of
				yours, like a laptop or build server, instead of only on Kody cloud.
			</p>
			<div css={calloutActionsCss}>
				{desktop ? (
					<>
						<Button href={routes.orgExecutionContexts.href({ orgSlug })}>
							Set up this machine
						</Button>
						<TextLink href={guide}>Read the guide</TextLink>
					</>
				) : (
					<>
						<Button href="/download">Download Kody</Button>
						<TextLink href={guide}>Set up with the CLI</TextLink>
					</>
				)}
			</div>
		</div>
	)
}

function LocalCallout() {
	return (
		<li css={localCalloutCss} data-run-locations-local-callout="">
			<span aria-hidden="true" css={smallIconCss}>
				{renderIcon('code', { size: '1rem' })}
			</span>
			<span>
				<code>kody execute --local</code> runs code on your machine, without
				registering an execution context.{' '}
				<TextLink href="/docs/local-execute">
					Read the local execute guide
				</TextLink>
			</span>
		</li>
	)
}

function RunLocationsHeader() {
	return (
		<div css={dashboardHeaderCss}>
			<h2 id="where-runs-happened" css={dashboardHeadingCss}>
				{renderIcon('server')} Where runs happened
				<Button
					type="button"
					variant="ghost"
					size="xs"
					iconOnly
					aria-label="How runs are counted"
					aria-describedby="where-runs-happened-counts"
				>
					{renderIcon('information')}
					<Tooltip id="where-runs-happened-counts" side="bottom" align="start">
						{runLocationsCountsTooltip}
					</Tooltip>
				</Button>
			</h2>
			<span css={mutedCss}>Last 7 days · UTC</span>
		</div>
	)
}

/** Overview "Where runs happened": contexts by volume, then --local, then cloud. */
export function WorkspaceRunLocations(props: {
	locations: RunLocations | null
	orgSlug: string
}) {
	// Only the desktop shell can register the machine it runs on.
	const desktop = useDesktopMachine() != null
	if (!props.locations) {
		return (
			<section css={dashboardPanelCss} aria-labelledby="where-runs-happened">
				<RunLocationsHeader />
				<p css={captionCss} data-run-locations-unavailable="">
					Run locations could not load. Refresh to try again.
				</p>
			</section>
		)
	}
	return (
		<RunLocationsPanel
			locations={props.locations}
			orgSlug={props.orgSlug}
			desktop={desktop}
		/>
	)
}

export function RunLocationsPanel({
	locations,
	orgSlug,
	desktop,
}: {
	locations: RunLocations
	orgSlug: string
	desktop: boolean
}) {
	const [expanded, setExpanded] = useState(false)
	const contextsWithRuns = locations.hasContexts
		? locations.contexts
		: locations.contexts.filter((row) => row.runs > 0)
	const { visible, hidden } = splitRunLocationContexts(
		contextsWithRuns,
		expanded,
	)
	const rowProps = {
		orgSlug,
		totalRuns: locations.totalRuns,
		maxRuns: locations.maxRuns,
	}
	return (
		<section css={dashboardPanelCss} aria-labelledby="where-runs-happened">
			<RunLocationsHeader />
			<div css={bodyCss}>
				{locations.hasContexts || locations.contextsUnavailable ? null : (
					<NoContextsCallout orgSlug={orgSlug} desktop={desktop} />
				)}
				{visible.length ? (
					<ul css={listCss} aria-label="Execution contexts">
						{visible.map((row) => (
							<LocationRow key={row.id} row={row} {...rowProps} />
						))}
					</ul>
				) : null}
				{hidden > 0 ? (
					<div>
						<Button
							type="button"
							variant="secondary"
							aria-expanded={expanded}
							onClick={() => setExpanded((value) => !value)}
						>
							{expanded ? 'Show less' : `Show ${hidden} more`}
							{renderIcon(expanded ? 'chevron-up' : 'chevron-down')}
						</Button>
					</div>
				) : null}
				<ul css={[listCss, footerCss]} aria-label="Kody cloud and CLI --local">
					{locations.local.runs > 0 ? (
						<LocationRow row={locations.local} {...rowProps} />
					) : (
						<LocalCallout />
					)}
					<LocationRow row={locations.cloud} {...rowProps} />
				</ul>
				<p css={captionCss}>{runLocationsCaption(locations)}</p>
			</div>
		</section>
	)
}

const mutedCss: CSSObject = { fontSize: '0.8rem', color: colors.textMuted }
const bodyCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr)',
	gap: spacing.md,
	padding: `0 ${spacing.lg} ${spacing.lg}`,
}
const listCss: CSSObject = {
	listStyle: 'none',
	margin: 0,
	padding: 0,
	display: 'grid',
	gap: spacing.xs,
}
const footerCss: CSSObject = {
	borderTop: `1px solid ${colors.borderSubtle}`,
	paddingTop: spacing.md,
}
const rowCss: CSSObject = {
	display: 'flex',
	gap: spacing.md,
	alignItems: 'flex-start',
	padding: `${spacing.sm} ${spacing.sm}`,
	margin: `0 calc(-1 * ${spacing.sm})`,
	borderRadius: '0.75rem',
	color: colors.text,
	textDecoration: 'none',
	'&:hover': { background: colors.primarySoftest },
	'&:focus-visible': {
		outline: `2px solid ${colors.primary}`,
		outlineOffset: 2,
	},
}
const iconCss: CSSObject = {
	...dashboardIconCss,
	width: '2.25rem',
	height: '2.25rem',
}
const smallIconCss: CSSObject = {
	...dashboardIconCss,
	width: '1.75rem',
	height: '1.75rem',
	borderRadius: '0.6rem',
}
const rowBodyCss: CSSObject = {
	display: 'grid',
	gap: spacing.xs,
	flex: 1,
	minWidth: 0,
}
const rowTopCss: CSSObject = {
	display: 'flex',
	justifyContent: 'space-between',
	alignItems: 'baseline',
	gap: spacing.md,
	fontSize: '0.875rem',
}
const nameCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.sm,
	minWidth: 0,
	'& strong': {
		fontWeight: 600,
		overflow: 'hidden',
		textOverflow: 'ellipsis',
		whiteSpace: 'nowrap',
	},
}
const countsCss: CSSObject = {
	display: 'flex',
	gap: spacing.sm,
	alignItems: 'baseline',
	flexShrink: 0,
	fontVariantNumeric: 'tabular-nums',
}
const trackCss: CSSObject = {
	display: 'block',
	height: 7,
	borderRadius: 4,
	overflow: 'hidden',
	background: colors.border,
}
const fillCss: CSSObject = { display: 'block', height: '100%', borderRadius: 4 }
const metaCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	columnGap: spacing.md,
	rowGap: spacing.xs,
	fontSize: '0.8rem',
}
const calloutCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	padding: spacing.md,
	borderRadius: '0.9rem',
	background: colors.primarySoftest,
	border: `1px solid ${colors.borderSubtle}`,
}
const calloutTextCss: CSSObject = {
	margin: 0,
	fontSize: '0.875rem',
	lineHeight: 1.45,
}
const calloutActionsCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	alignItems: 'center',
	gap: spacing.md,
}
const localCalloutCss: CSSObject = {
	display: 'flex',
	gap: spacing.md,
	alignItems: 'center',
	padding: `${spacing.xs} 0`,
	fontSize: '0.8rem',
	lineHeight: 1.45,
	color: colors.textMuted,
	'& code': { fontSize: '0.78rem', color: colors.text },
}
const captionCss: CSSObject = { ...mutedCss, margin: 0, lineHeight: 1.4 }
