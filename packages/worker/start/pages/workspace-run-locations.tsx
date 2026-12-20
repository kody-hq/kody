import { css, type TokenamiProperties } from '@tokenami/css'
import { useState } from 'react'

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

const runLocationsCountsTooltip =
	'Top-level runs from the last 7 UTC days, counted where they finished. If a context was offline, busy, or declined, the run counts on Kody cloud and the context row notes the fallback. Local CLI is kody execute running on your machine. Package exports and child runs are excluded.'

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
		locations.local.runs > 0 ? 'Kody cloud and Local CLI' : 'Kody cloud'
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
			<SiteLink href={rowHref(row, orgSlug)} {...css(rowCss)}>
				<span aria-hidden="true" {...iconProps}>
					{renderIcon(
						row.kind === 'cloud'
							? 'cloud'
							: row.kind === 'local'
								? 'code'
								: 'server',
						{ size: '1.1rem' },
					)}
				</span>
				<span {...css(rowBodyCss)}>
					<span {...css(rowTopCss)}>
						<span {...css(nameCss)}>
							<strong title={row.name}>{row.name}</strong>
							{row.kind === 'context' && row.offline ? (
								<Badge tone="warning">Offline</Badge>
							) : null}
						</span>
						<span {...css(countsCss)}>
							<strong>{row.runs.toLocaleString('en-US')}</strong>
							<span {...css(mutedCss)}>{`${share}%`}</span>
						</span>
					</span>
					<span {...css(trackCss)} aria-hidden="true">
						<span
							data-run-location-bar=""
							{...css(fillCss, {
								'--width': `${width}%`,
								'--background':
									row.kind === 'cloud' ? colors.textMuted : colors.primary,
							})}
						/>
					</span>
					<span {...css(metaCss)}>
						{row.runs > 0 ? (
							<span
								data-error-rate={danger ? 'danger' : 'muted'}
								{...css({
									'--color': danger ? colors.danger : colors.textMuted,
								})}
							>
								{`${Math.floor(errorRate * 100)}% errors`}
							</span>
						) : (
							<span {...css(mutedCss)}>No runs</span>
						)}
						{note ? <span {...css(mutedCss)}>{note}</span> : null}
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
			{...css(calloutCss)}
			data-run-locations-callout={desktop ? 'desktop' : 'web'}
		>
			<p {...css(calloutTextCss)}>
				<strong>Add an execution context.</strong> Run execute on a machine of
				yours, like a laptop or build server, instead of only on Kody cloud.
			</p>
			<div {...css(calloutActionsCss)}>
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
		<li {...css(localCalloutCss)} data-run-locations-local-callout="">
			<span aria-hidden="true" {...smallIconProps}>
				{renderIcon('code', { size: '1rem' })}
			</span>
			<span>
				<code>kody execute</code> runs on your machine by default, without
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
		<div {...css(dashboardHeaderCss)}>
			<h2 id="where-runs-happened" {...css(dashboardHeadingCss)}>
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
			<span {...css(mutedCss)}>Last 7 days · UTC</span>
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
			<section
				{...css(dashboardPanelCss)}
				aria-labelledby="where-runs-happened"
			>
				<RunLocationsHeader />
				<p {...captionProps} data-run-locations-unavailable="">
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
		<section {...css(dashboardPanelCss)} aria-labelledby="where-runs-happened">
			<RunLocationsHeader />
			<div {...css(bodyCss)}>
				{locations.hasContexts || locations.contextsUnavailable ? null : (
					<NoContextsCallout orgSlug={orgSlug} desktop={desktop} />
				)}
				{visible.length ? (
					<ul {...css(listCss)} aria-label="Execution contexts">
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
				<ul {...css(listCss, footerCss)} aria-label="Kody cloud and Local CLI">
					{locations.local.runs > 0 ? (
						<LocationRow row={locations.local} {...rowProps} />
					) : (
						<LocalCallout />
					)}
					<LocationRow row={locations.cloud} {...rowProps} />
				</ul>
				<p {...captionProps}>{runLocationsCaption(locations)}</p>
			</div>
		</section>
	)
}

const mutedCss: TokenamiProperties = {
	'--font-size': '0.8rem',
	'--color': colors.textMuted,
}
const bodyCss: TokenamiProperties = {
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr)',
	'--gap': spacing.md,
	'--padding': `0 ${spacing.lg} ${spacing.lg}`,
}
const listCss: TokenamiProperties = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': spacing.xs,
}
const footerCss: TokenamiProperties = {
	'--border-top': `1px solid ${colors.borderSubtle}`,
	'--padding-top': spacing.md,
}
const rowCss: TokenamiProperties = {
	'--display': 'flex',
	'--gap': spacing.md,
	'--align-items': 'flex-start',
	'--padding': `${spacing.sm} ${spacing.sm}`,
	'--margin': `0 calc(-1 * ${spacing.sm})`,
	'--border-radius': '0.75rem',
	'--color': colors.text,
	'--text-decoration': 'none',
	'--hover_background': colors.primarySoftest,
	'--focus-visible_outline': `2px solid ${colors.primary}`,
	'--focus-visible_outline-offset': '2px',
}
const iconProps = css(dashboardIconCss, {
	'--width': '2.25rem',
	'--height': '2.25rem',
})
const smallIconProps = css(dashboardIconCss, {
	'--width': '1.75rem',
	'--height': '1.75rem',
	'--border-radius': '0.6rem',
})
const rowBodyCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.xs,
	'--flex': 1,
	'--min-width': '0',
}
const rowTopCss: TokenamiProperties = {
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--align-items': 'baseline',
	'--gap': spacing.md,
	'--font-size': '0.875rem',
}
const nameCss: TokenamiProperties = {
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--min-width': '0',
	'--{&_strong}_font-weight': 600,
	'--{&_strong}_overflow': 'hidden',
	'--{&_strong}_text-overflow': 'ellipsis',
	'--{&_strong}_white-space': 'nowrap',
}
const countsCss: TokenamiProperties = {
	'--display': 'flex',
	'--gap': spacing.sm,
	'--align-items': 'baseline',
	'--flex-shrink': 0,
	'--font-variant-numeric': 'tabular-nums',
}
const trackCss: TokenamiProperties = {
	'--display': 'block',
	'--height': '7px',
	'--border-radius': '4px',
	'--overflow': 'hidden',
	'--background': colors.border,
}
const fillCss: TokenamiProperties = {
	'--display': 'block',
	'--height': '100%',
	'--border-radius': '4px',
}
const metaCss: TokenamiProperties = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--column-gap': spacing.md,
	'--row-gap': spacing.xs,
	'--font-size': '0.8rem',
}
const calloutCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.md,
	'--padding': spacing.md,
	'--border-radius': '0.9rem',
	'--background': colors.primarySoftest,
	'--border': `1px solid ${colors.borderSubtle}`,
}
const calloutTextCss: TokenamiProperties = {
	'--margin': 0,
	'--font-size': '0.875rem',
	'--line-height': 1.45,
}
const calloutActionsCss: TokenamiProperties = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--gap': spacing.md,
}
const localCalloutCss: TokenamiProperties = {
	'--display': 'flex',
	'--gap': spacing.md,
	'--align-items': 'center',
	'--padding': `${spacing.xs} 0`,
	'--font-size': '0.8rem',
	'--line-height': 1.45,
	'--color': colors.textMuted,
	'--{&_code}_font-size': '0.78rem',
	'--{&_code}_color': colors.text,
}
const captionProps = css(mutedCss, {
	'--margin': 0,
	'--line-height': 1.4,
})
