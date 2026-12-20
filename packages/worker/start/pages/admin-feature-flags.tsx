import { css, type TokenamiProperties } from '@tokenami/css'
import { Badge } from '../components/badge.tsx'
import { Button } from '../components/button.tsx'
import { Switch } from '../components/choice-controls.tsx'
import { Dialog, DialogActions } from '../components/dialog.tsx'
import { Field } from '../components/field.tsx'
import { Input, Select } from '../components/input.tsx'
import { Inline, Stack } from '../components/layout.tsx'
import { formatTimestampDate } from '../components/local-timestamp.tsx'
import { renderAdminFeatureFlagAudienceField } from '../components/admin-feature-flag-audience-field.tsx'
import { matchesSearchQuery } from '#client/search-filter.ts'
import { createUiFeedback, type UiFeedback } from '#client/ui-feedback.ts'
import {
	setAdminGlobalFeatureFlag,
	setAdminFeatureFlagOverride,
	clearAdminFeatureFlagOverride,
	setAdminFeatureFlagOrgOverride,
	clearAdminFeatureFlagOrgOverride,
	deleteAdminStaleFeatureFlag,
} from '#start/server/admin-mutations'
import {
	formatMetricMeasureLabel,
	summarizeFeatureFlagMetric,
	type MetricKind,
	type MetricView,
} from '#universal/feature-flags/metric-status.ts'
import {
	isGlobalOnlyFeatureFlag,
	missingSuccessMetricNotice,
} from '#universal/feature-flags/registry.ts'
import type {
	AdminFeatureFlag,
	AdminFeatureFlagsLoaderData,
} from '#universal/loader-data.ts'
import { descriptionCss } from '#universal/styles/style-primitives.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'

import { useMutation } from '@tanstack/react-query'
import { useState, type FormEvent, type ReactNode } from 'react'
import { usePageInvalidation } from '../page-invalidation.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import {
	AccountManagementMessage,
	AccountManagementPanel,
	AccountManagementShell,
	AdminPageHeader,
	IdValue,
	MetadataGrid,
	TimestampValue,
} from './account-management-components.tsx'
import {
	RecordTable,
	RecordTableSearch,
	recordBodyCss,
	recordCellClamp,
	recordStampCss,
} from './record-table.tsx'

type ActionState =
	| 'idle'
	| 'saving-global'
	| 'saving-override'
	| 'clearing-override'
	| 'saving-org-override'
	| 'clearing-org-override'
	| 'deleting-stale'

type RolloutKind = 'on' | 'off' | 'partial' | 'stale'

type RolloutView = {
	kind: RolloutKind
	label: string
	tone: 'accent' | 'neutral' | 'warning' | 'danger'
	detail: string
	audienceLabel: string | null
}

function defaultOrGlobalLabel(flag: AdminFeatureFlag): string {
	if (!flag.global) {
		return flag.defaultEnabled ? 'Default on' : 'Default off'
	}
	if (!flag.global.enabled) return 'Globally off'
	if (flag.global.rolloutPercent !== null) {
		return `On for ${flag.global.rolloutPercent}%`
	}
	return 'Globally on'
}

function summarizeRollout(flag: AdminFeatureFlag): RolloutView {
	const audience = flag.global?.audience ?? flag.defaultAudience ?? 'everyone'
	const audienceLabel = audience === 'experiments_opt_in' ? 'Opt-in' : null
	const hasOverrides = flag.orgOverrides.length > 0 || flag.overrides.length > 0
	if (flag.stale) {
		return {
			kind: 'stale',
			label: 'Stale',
			tone: 'danger',
			detail: 'Absent from the code registry',
			audienceLabel: null,
		}
	}
	if (hasOverrides) {
		return {
			kind: 'partial',
			label: 'Partial',
			tone: 'warning',
			detail: defaultOrGlobalLabel(flag),
			audienceLabel,
		}
	}
	if (!flag.global) {
		return flag.defaultEnabled
			? {
					kind: 'on',
					label: 'Default on',
					tone: 'accent',
					detail: 'No global row yet',
					audienceLabel,
				}
			: {
					kind: 'off',
					label: 'Default off',
					tone: 'neutral',
					detail: 'No global row yet',
					audienceLabel,
				}
	}
	if (!flag.global.enabled) {
		return {
			kind: 'off',
			label: 'Off',
			tone: 'neutral',
			detail: 'Globally off',
			audienceLabel,
		}
	}
	if (flag.global.rolloutPercent === 0) {
		return {
			kind: 'off',
			label: '0%',
			tone: 'neutral',
			detail: '0% rollout (off)',
			audienceLabel,
		}
	}
	if (flag.global.rolloutPercent !== null) {
		return {
			kind: 'on',
			label: `${flag.global.rolloutPercent}%`,
			tone: 'accent',
			detail: `On for ${flag.global.rolloutPercent}% of users`,
			audienceLabel,
		}
	}
	return {
		kind: 'on',
		label: 'On',
		tone: 'accent',
		detail: 'Globally on',
		audienceLabel,
	}
}

function lastUpdated(flag: AdminFeatureFlag): string | null {
	const stamps = [
		flag.global?.updatedAt,
		...flag.orgOverrides.map((item) => item.updatedAt),
		...flag.overrides.map((item) => item.updatedAt),
	].filter((value): value is string => Boolean(value))
	if (stamps.length === 0) return null
	return stamps.reduce((latest, stamp) => (stamp > latest ? stamp : latest))
}

function overrideSummary(flag: AdminFeatureFlag): {
	label: string
	names: string
} {
	const orgs = flag.orgOverrides
	const users = flag.overrides
	if (orgs.length === 0 && users.length === 0) {
		return { label: 'None', names: '' }
	}
	const parts: Array<string> = []
	if (orgs.length > 0) {
		parts.push(`${orgs.length} org${orgs.length === 1 ? '' : 's'}`)
	}
	if (users.length > 0) {
		parts.push(`${users.length} user${users.length === 1 ? '' : 's'}`)
	}
	const orgNames = orgs.map((item) => `@${item.slug}`)
	const userNames = users.map((item) => item.username)
	const visibleOrgs = orgNames.slice(0, 3)
	const visibleUsers = userNames.slice(0, 3)
	const hidden =
		orgNames.length -
		visibleOrgs.length +
		userNames.length -
		visibleUsers.length
	const names = [
		...visibleOrgs,
		...visibleUsers,
		hidden > 0 ? `+${hidden} more` : null,
	]
		.filter(Boolean)
		.join(', ')
	return { label: parts.join(' · '), names }
}

function matchesFlagSearch(flag: AdminFeatureFlag, query: string): boolean {
	return matchesSearchQuery(query, [
		flag.key,
		flag.description,
		...flag.orgOverrides.flatMap((item) => [
			item.slug,
			`@${item.slug}`,
			item.displayName,
		]),
		...flag.overrides.map((item) => item.username),
	])
}

function parseSelectedFlagKey(currentHref: string): string | null {
	const value = new URL(currentHref, 'https://kody.local').searchParams.get(
		'flag',
	)
	return value ? value : null
}

function buildFeatureFlagHref(currentHref: string, key: string | null): string {
	const url = new URL(currentHref, 'https://kody.local')
	if (key) {
		url.searchParams.set('flag', key)
	} else {
		url.searchParams.delete('flag')
	}
	const search = url.searchParams.toString()
	return search ? `${url.pathname}?${search}` : url.pathname
}

const cappedListLimit = 10

function CappedList<Item>(props: {
	items: Array<Item>
	render: (item: Item) => ReactNode
}) {
	const [showAll, setShowAll] = useState(false)
	const visible = showAll ? props.items : props.items.slice(0, cappedListLimit)
	return (
		<>
			{visible.map(props.render)}
			{props.items.length > cappedListLimit ? (
				<Button
					type="button"
					variant="secondary"
					size="sm"
					aria-expanded={showAll}
					onClick={() => setShowAll((value) => !value)}
					{...css({ '--justify-self': 'start' })}
				>
					{showAll ? 'Show fewer' : `Show all (${props.items.length})`}
				</Button>
			) : null}
		</>
	)
}

const [filterChipClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_xs)',
	'--align-items': 'center',
})()

const flagsTableCss: TokenamiProperties = {
	'--{&_table}_table-layout': 'fixed',
	'--{&_td[data-primary]}_white-space': 'normal',
	'--{&_td[data-primary]}_overflow': 'hidden',
	'--{&_td[data-primary]}_overflow-wrap': 'anywhere',
	'--{&_td[data-primary]_a}_display': 'block',
	'--{&_td[data-primary]_a}_white-space': 'normal',
}

const [overrideRowClass] = css.compose({
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md)',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--border': '1px solid var(--color_border-subtle)',
	'--border-radius': 'var(--radius_md)',
	'--padding': 'var(--space_sm)',
})()

const [mutedMetaClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
})()

function RolloutBadge(props: { flag: AdminFeatureFlag }) {
	const rollout = summarizeRollout(props.flag)
	return (
		<span
			{...css({
				'--display': 'grid',
				'--gap': spacing.xs,
				'--justify-items': 'start',
			})}
		>
			<Inline as="span" gap="xs">
				<Badge tone={rollout.tone}>{rollout.label}</Badge>
				{rollout.audienceLabel ? (
					<Badge tone="neutral">{rollout.audienceLabel}</Badge>
				) : null}
			</Inline>
			<span {...css(recordStampCss, { '--white-space': 'normal' })}>
				{rollout.detail}
			</span>
		</span>
	)
}

function FlagNameCell(props: { flag: AdminFeatureFlag }) {
	return (
		<span
			{...css({ '--display': 'grid', '--gap': spacing.xs, '--min-width': '0' })}
		>
			<code
				{...css({
					'--font-size': typography.fontSize.sm,
					'--font-weight': typography.fontWeight.semibold,
					'--display': 'block',
					'--white-space': 'normal',
					'--overflow-wrap': 'anywhere',
				})}
			>
				{props.flag.key}
			</code>
			{props.flag.stale ? null : (
				<span
					data-clamp-lines="2"
					{...css(recordCellClamp(64), {
						'--color': colors.textMuted,
						'--font-size': typography.fontSize.sm,
						'--white-space': 'normal',
						'--display': '-webkit-box',
					})}
				>
					{props.flag.description ?? 'No description provided.'}
				</span>
			)}
		</span>
	)
}

function MetricCell(props: { metric: MetricView }) {
	return (
		<span
			{...css({
				'--display': 'grid',
				'--gap': spacing.xs,
				'--justify-items': 'start',
				'--min-width': '0',
			})}
		>
			<Badge tone={props.metric.tone}>{props.metric.label}</Badge>
			<span {...css(recordStampCss, { '--white-space': 'normal' })}>
				{props.metric.detail}
			</span>
		</span>
	)
}

function OverrideCell(props: { flag: AdminFeatureFlag }) {
	const summary = overrideSummary(props.flag)
	if (!summary.names) {
		return <span {...css(recordStampCss)}>{summary.label}</span>
	}
	return (
		<span
			{...css({ '--display': 'grid', '--gap': spacing.xs, '--min-width': '0' })}
		>
			<span {...css({ '--font-weight': typography.fontWeight.medium })}>
				{summary.label}
			</span>
			<span {...css(recordStampCss, { '--white-space': 'normal' })}>
				{summary.names}
			</span>
		</span>
	)
}

function CohortCompareBar(props: {
	label: string
	display: string
	sample: string
	value: number | null
	max: number
	tone: 'accent' | 'muted'
}) {
	const width =
		props.value === null || props.max <= 0
			? 0
			: Math.max(4, Math.min(100, (props.value / props.max) * 100))
	return (
		<div
			{...css({ '--display': 'grid', '--gap': spacing.xs, '--min-width': '0' })}
		>
			<div
				{...css({
					'--display': 'flex',
					'--justify-content': 'space-between',
					'--gap': spacing.sm,
					'--flex-wrap': 'wrap',
					'--align-items': 'baseline',
				})}
			>
				<strong>{props.label}</strong>
				<span {...css({ '--font-variant-numeric': 'tabular-nums' })}>
					{props.display}
				</span>
			</div>
			<div
				{...css({
					'--height': '0.5rem',
					'--border-radius': radius.full,
					'--background-color': colors.borderSubtle,
					'--overflow': 'hidden',
				})}
			>
				<div
					{...css({
						'--width': `${width}%`,
						'--height': '100%',
						'--border-radius': radius.full,
						'--background-color':
							props.tone === 'accent' ? colors.primary : colors.textMuted,
					})}
				/>
			</div>
			{props.sample ? (
				<span {...css(recordStampCss)}>{props.sample}</span>
			) : null}
		</div>
	)
}

function TargetProgressBar(props: {
	metric: MetricView
	goal: 'increase' | 'decrease'
}) {
	const { metric, goal } = props
	const target = metric.targetValue ?? 0
	const value = metric.onValue
	const isDecrease = goal === 'decrease'
	const scaleMax = isDecrease
		? Math.max(value ?? 0, target) * 1.15 || 1
		: target > 0
			? target
			: Math.max(value ?? 0, 1)
	const width =
		value === null || scaleMax <= 0
			? 0
			: Math.max(4, Math.min(100, (value / scaleMax) * 100))
	const targetMarkerPercent =
		isDecrease && scaleMax > 0
			? Math.max(0, Math.min(100, (target / scaleMax) * 100))
			: null
	const barColor =
		metric.kind === 'on-track'
			? colors.primary
			: metric.kind === 'behind'
				? colors.warning
				: colors.textMuted

	return (
		<div
			{...css({ '--display': 'grid', '--gap': spacing.xs, '--min-width': '0' })}
		>
			<div
				{...css({
					'--display': 'flex',
					'--justify-content': 'space-between',
					'--gap': spacing.sm,
					'--flex-wrap': 'wrap',
					'--align-items': 'baseline',
				})}
			>
				<strong>On (fair) vs target</strong>
				<span {...css({ '--font-variant-numeric': 'tabular-nums' })}>
					{metric.onDisplay} / {metric.targetDisplay} target
				</span>
			</div>
			<div
				{...css({
					'--position': 'relative',
					'--height': '0.5rem',
					'--border-radius': radius.full,
					'--background-color': colors.borderSubtle,
					'--overflow': 'hidden',
				})}
			>
				<div
					{...css({
						'--width': `${width}%`,
						'--height': '100%',
						'--border-radius': radius.full,
						'--background-color': barColor,
					})}
				/>
				{targetMarkerPercent !== null ? (
					<div
						aria-hidden="true"
						{...css({
							'--position': 'absolute',
							'--top': '0',
							'--bottom': '0',
							'--left': `${targetMarkerPercent}%`,
							'--width': '2px',
							'--background-color': colors.text,
						})}
					/>
				) : null}
			</div>
			<Inline gap="md" justify="between">
				{metric.onSample ? (
					<span {...css(recordStampCss)}>{metric.onSample}</span>
				) : null}
				<span {...css(recordStampCss)}>
					Target: {metric.targetDisplay} ({goal})
				</span>
			</Inline>
		</div>
	)
}

function MetricPanel(props: { flag: AdminFeatureFlag; metric: MetricView }) {
	const { flag, metric } = props
	if (!flag.successMetric) return null
	const max = Math.max(metric.onValue ?? 0, metric.offValue ?? 0)
	const barTone = metric.kind === 'behind' ? 'muted' : 'accent'
	return (
		<div
			data-testid={`success-metric-${flag.key}`}
			{...css({
				'--border': `1px solid ${colors.borderSubtle}`,
				'--border-radius': radius.md,
				'--padding': spacing.md,
				'--display': 'grid',
				'--gap': spacing.md,
			})}
		>
			<Inline gap="sm">
				<Badge tone={metric.tone}>{metric.label}</Badge>
				<h3
					{...css({
						'--margin': 0,
						'--font-size': typography.fontSize.base,
						'--font-weight': typography.fontWeight.semibold,
					})}
				>
					<code {...css({ '--font-size': typography.fontSize.sm })}>
						{flag.successMetric.eventType}
					</code>{' '}
					{formatMetricMeasureLabel(flag.successMetric.measure)} should{' '}
					{flag.successMetric.goal}
					{metric.targetDisplay ? ` (target: ${metric.targetDisplay})` : ''}
				</h3>
			</Inline>
			<p {...css(descriptionCss)}>{flag.successMetric.hypothesis}</p>
			{flag.metricReadout?.status === 'ok' ? (
				<>
					{metric.mode === 'target' ? (
						<Stack gap="sm">
							<TargetProgressBar
								metric={metric}
								goal={flag.successMetric.goal}
							/>
							{flag.metricReadout.off.users > 0 ? (
								<p {...css(recordStampCss, { '--white-space': 'normal' })}>
									Off (fair) context: {metric.offDisplay} ({metric.offSample})
								</p>
							) : null}
						</Stack>
					) : (
						<div
							{...css({
								'--display': 'grid',
								'--grid-template-columns': 'repeat(2, minmax(0, 1fr))',
								'--gap': spacing.lg,
								'--mobile_grid-template-columns': 'minmax(0, 1fr)',
							})}
						>
							<CohortCompareBar
								label="On (fair)"
								display={metric.onDisplay}
								sample={metric.onSample}
								value={metric.onValue}
								max={max}
								tone={barTone}
							/>
							<CohortCompareBar
								label="Off (fair)"
								display={metric.offDisplay}
								sample={metric.offSample}
								value={metric.offValue}
								max={max}
								tone="muted"
							/>
						</div>
					)}
					<p {...css(descriptionCss, { '--margin': 0 })}>{metric.verdict}</p>
					<p {...css(recordStampCss, { '--white-space': 'normal' })}>
						{flag.metricReadout.overrideUsers +
							flag.metricReadout.orgOverrideUsers +
							flag.metricReadout.mixedUsers >
						0
							? `${flag.metricReadout.overrideUsers} user override${flag.metricReadout.overrideUsers === 1 ? '' : 's'}, ${flag.metricReadout.orgOverrideUsers} org-override user${flag.metricReadout.orgOverrideUsers === 1 ? '' : 's'}, and ${flag.metricReadout.mixedUsers} mixed-exposure user${flag.metricReadout.mixedUsers === 1 ? '' : 's'} are excluded from this comparison. `
							: ''}
						Window: {flag.metricReadout.windowStart.slice(0, 10)} to{' '}
						{flag.metricReadout.windowEnd.slice(0, 10)} (month to date).
					</p>
				</>
			) : flag.metricReadout?.status === 'unavailable' ? (
				<p {...css(descriptionCss)}>{flag.metricReadout.reason}</p>
			) : (
				<p {...css(descriptionCss)}>{metric.verdict}</p>
			)}
		</div>
	)
}

function FlagDetail(props: {
	flag: AdminFeatureFlag
	metric: MetricView
	actionState: ActionState
	isMutating: boolean
	confirmDelete: boolean
	onRequestDelete: () => void
	onCancelDelete: () => void
	onConfirmDelete: () => void
	onSaveGlobal: (event: FormEvent<HTMLFormElement>, enabled: boolean) => void
	onAddOrgOverride: (event: FormEvent<HTMLFormElement>) => void
	onRemoveOrgOverride: (orgSlug: string) => void
	onAddUserOverride: (event: FormEvent<HTMLFormElement>) => void
	onRemoveUserOverride: (stableUserId: string, username: string) => void
}) {
	const { flag, metric, actionState, isMutating } = props
	const globalOnly = isGlobalOnlyFeatureFlag(flag.key)
	const [enabled, setEnabled] = useState(flag.global?.enabled ?? false)

	return (
		<Stack gap="lg" {...css(recordBodyCss)}>
			{flag.stale ? (
				<p {...css(descriptionCss)}>
					This key has database rows but is absent from the code registry.
					Deleting it removes the global row and every override.
				</p>
			) : (
				<p {...css(descriptionCss)}>
					{flag.description ?? 'No description provided.'}
				</p>
			)}

			{flag.successMetric ? (
				<MetricPanel flag={flag} metric={metric} />
			) : flag.stale ? null : (
				<details
					data-testid={`success-metric-notice-${flag.key}`}
					{...css({
						'--font-size': typography.fontSize.sm,
						'--color': colors.textMuted,
					})}
				>
					<summary>No success metric declared</summary>
					<p
						{...css({ '--margin': `${spacing.sm} 0 0`, '--max-width': '60ch' })}
					>
						{missingSuccessMetricNotice}
					</p>
				</details>
			)}

			{flag.stale ? null : (
				<form
					method="post"
					onSubmit={(event) => props.onSaveGlobal(event, enabled)}
					{...css({ '--display': 'grid', '--gap': spacing.md })}
				>
					<div
						{...css({
							'--display': 'grid',
							'--grid-template-columns':
								'auto minmax(0, 8rem) minmax(0, 12rem) minmax(0, 1fr) auto',
							'--gap': spacing.md,
							'--align-items': 'end',
							'--between-640-1024_grid-template-columns':
								'repeat(2, minmax(0, 1fr))',
							'--mobile_grid-template-columns': 'minmax(0, 1fr)',
							'--mobile_align-items': 'stretch',
						})}
					>
						<Field label="Enabled">
							<Switch
								checked={enabled}
								onCheckedChange={setEnabled}
								disabled={isMutating}
								aria-label={`Enable ${flag.key}`}
							/>
						</Field>
						{globalOnly ? null : (
							<Field label="Rollout %">
								<Input
									name="rolloutPercent"
									type="number"
									min="0"
									max="100"
									step="1"
									placeholder="All users"
									defaultValue={
										flag.global?.rolloutPercent == null
											? ''
											: String(flag.global.rolloutPercent)
									}
									disabled={isMutating}
								/>
							</Field>
						)}
						{globalOnly
							? null
							: renderAdminFeatureFlagAudienceField({
									audience:
										flag.global?.audience ?? flag.defaultAudience ?? undefined,
									disabled: isMutating,
								})}
						<Field label="Note">
							<Input
								name="note"
								type="text"
								placeholder="Optional operator note"
								defaultValue={flag.global?.note ?? ''}
								disabled={isMutating}
							/>
						</Field>
						<Button type="submit" disabled={isMutating} variant="primary">
							{actionState === 'saving-global' ? 'Saving...' : 'Save'}
						</Button>
					</div>
					{flag.global ? (
						<MetadataGrid
							items={[
								{
									label: 'Last updated',
									value: (
										<TimestampValue
											value={flag.global.updatedAt}
											fallback="Never"
										/>
									),
								},
								{
									label: 'Updated by',
									value:
										flag.global.updatedByStableUserId == null ? (
											'Unknown'
										) : (
											<IdValue
												value={flag.global.updatedByStableUserId}
												label="updater id"
											/>
										),
								},
							]}
						/>
					) : (
						<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
							No global row yet. Saving creates one. Empty rollout means all
							users when enabled.
						</p>
					)}
				</form>
			)}

			<AccountManagementPanel
				title="Organization overrides"
				description="Turn a flag on or off for every member of an organization while they work in it. Per-user overrides still win."
			>
				{flag.orgOverrides.length === 0 ? (
					<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
						No organization overrides.
					</p>
				) : (
					<Stack gap="sm">
						<CappedList
							items={flag.orgOverrides}
							render={(orgOverrideRow) => (
								<div
									key={`${flag.key}:org:${orgOverrideRow.slug}`}
									className={overrideRowClass}
								>
									<div
										{...css({
											'--display': 'grid',
											'--gap': spacing.xs,
											'--min-width': '0',
										})}
									>
										<Inline gap="sm">
											<strong>
												{orgOverrideRow.displayName ??
													`@${orgOverrideRow.slug}`}
											</strong>
											<Badge
												tone={orgOverrideRow.enabled ? 'accent' : 'neutral'}
											>
												{orgOverrideRow.enabled ? 'Forced on' : 'Forced off'}
											</Badge>
										</Inline>
										<p className={mutedMetaClass}>
											@{orgOverrideRow.slug}
											{orgOverrideRow.personal ? ' · personal' : ' · team'} ·
											updated {formatTimestampDate(orgOverrideRow.updatedAt)}
										</p>
										{orgOverrideRow.note ? (
											<p className={mutedMetaClass}>{orgOverrideRow.note}</p>
										) : null}
									</div>
									{flag.stale ? null : (
										<Button
											type="button"
											variant="secondary"
											size="sm"
											disabled={isMutating}
											onClick={() =>
												props.onRemoveOrgOverride(orgOverrideRow.slug)
											}
										>
											{actionState === 'clearing-org-override'
												? 'Removing...'
												: 'Remove'}
										</Button>
									)}
								</div>
							)}
						/>
					</Stack>
				)}
				{flag.stale ? null : (
					<form
						method="post"
						onSubmit={props.onAddOrgOverride}
						{...css({
							'--display': 'grid',
							'--grid-template-columns':
								'minmax(0, 1fr) minmax(0, 8rem) minmax(0, 1fr) auto',
							'--gap': spacing.md,
							'--align-items': 'end',
							'--mobile_grid-template-columns': 'minmax(0, 1fr)',
							'--mobile_align-items': 'stretch',
						})}
					>
						<Field label="Organization handle">
							<Input
								name="orgSlug"
								type="text"
								required
								placeholder="org-handle"
								disabled={isMutating}
							/>
						</Field>
						<Field label="State">
							<Select name="enabled" defaultValue="true" disabled={isMutating}>
								<option value="true">On</option>
								<option value="false">Off</option>
							</Select>
						</Field>
						<Field label="Note">
							<Input
								name="note"
								type="text"
								maxLength={500}
								placeholder="Why this org has the flag"
								disabled={isMutating}
							/>
						</Field>
						<Button type="submit" disabled={isMutating} variant="primary">
							{actionState === 'saving-org-override'
								? 'Adding...'
								: 'Add org override'}
						</Button>
					</form>
				)}
			</AccountManagementPanel>

			<AccountManagementPanel
				title="User overrides"
				description="Per-user overrides win over organization overrides, global state, and percentage rollouts."
			>
				{flag.overrides.length === 0 ? (
					<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
						No user overrides.
					</p>
				) : (
					<Stack gap="sm">
						<CappedList
							items={flag.overrides}
							render={(override) => (
								<div
									key={`${flag.key}:${override.stableUserId}`}
									className={overrideRowClass}
								>
									<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
										<Inline gap="sm">
											<strong>{override.username}</strong>
											<Badge tone={override.enabled ? 'accent' : 'neutral'}>
												{override.enabled ? 'Forced on' : 'Forced off'}
											</Badge>
										</Inline>
										<p className={mutedMetaClass}>
											updated {formatTimestampDate(override.updatedAt)}
										</p>
									</div>
									{flag.stale ? null : (
										<Button
											type="button"
											variant="secondary"
											size="sm"
											disabled={isMutating}
											onClick={() =>
												props.onRemoveUserOverride(
													override.stableUserId,
													override.username,
												)
											}
										>
											{actionState === 'clearing-override'
												? 'Removing...'
												: 'Remove'}
										</Button>
									)}
								</div>
							)}
						/>
					</Stack>
				)}
				{flag.stale ? null : (
					<form
						method="post"
						onSubmit={props.onAddUserOverride}
						{...css({
							'--display': 'grid',
							'--grid-template-columns': 'minmax(0, 1fr) minmax(0, 8rem) auto',
							'--gap': spacing.md,
							'--align-items': 'end',
							'--mobile_grid-template-columns': 'minmax(0, 1fr)',
							'--mobile_align-items': 'stretch',
						})}
					>
						<Field label="Username">
							<Input
								name="username"
								type="text"
								required
								placeholder="username"
								disabled={isMutating}
							/>
						</Field>
						<Field label="State">
							<Select name="enabled" defaultValue="true" disabled={isMutating}>
								<option value="true">On</option>
								<option value="false">Off</option>
							</Select>
						</Field>
						<Button type="submit" disabled={isMutating} variant="primary">
							{actionState === 'saving-override' ? 'Adding...' : 'Add override'}
						</Button>
					</form>
				)}
			</AccountManagementPanel>

			{flag.stale ? (
				<div>
					<Button
						type="button"
						variant="danger"
						disabled={isMutating}
						onClick={props.onRequestDelete}
					>
						Delete stale flag
					</Button>
				</div>
			) : null}

			{flag.stale ? (
				<Dialog
					open={props.confirmDelete}
					role="alertdialog"
					onClose={props.onCancelDelete}
					title={`Delete stale flag ${flag.key}?`}
					description={`This removes the database rows for ${flag.key}, including ${
						flag.orgOverrides.length === 1
							? '1 org override'
							: `${flag.orgOverrides.length} org overrides`
					} and ${
						flag.overrides.length === 1
							? '1 user override'
							: `${flag.overrides.length} user overrides`
					}. This cannot be undone.`}
				>
					<DialogActions>
						<Button
							type="button"
							variant="secondary"
							disabled={isMutating}
							onClick={props.onCancelDelete}
						>
							Cancel
						</Button>
						<Button
							type="button"
							variant="danger"
							disabled={isMutating}
							onClick={props.onConfirmDelete}
						>
							{actionState === 'deleting-stale' ? 'Deleting...' : 'Delete flag'}
						</Button>
					</DialogActions>
				</Dialog>
			) : null}
		</Stack>
	)
}

export function AdminFeatureFlagsPage({
	payload,
	currentHref,
}: {
	payload: AdminFeatureFlagsLoaderData
	currentHref: string
}) {
	const captureSubmitter = useSubmitterScope()
	const invalidate = usePageInvalidation('permissions', { refreshShell: true })
	const setGlobalMutation = useMutation({
		gcTime: 0,
		mutationFn: setAdminGlobalFeatureFlag,
		onMutate: () => invalidate,
		onSettled: (_data, _error, _input, reconcile) => reconcile?.(),
	})
	const setOverrideMutation = useMutation({
		gcTime: 0,
		mutationFn: setAdminFeatureFlagOverride,
		onMutate: () => invalidate,
		onSettled: (_data, _error, _input, reconcile) => reconcile?.(),
	})
	const clearOverrideMutation = useMutation({
		gcTime: 0,
		mutationFn: clearAdminFeatureFlagOverride,
		onMutate: () => invalidate,
		onSettled: (_data, _error, _input, reconcile) => reconcile?.(),
	})
	const setOrgOverrideMutation = useMutation({
		gcTime: 0,
		mutationFn: setAdminFeatureFlagOrgOverride,
		onMutate: () => invalidate,
		onSettled: (_data, _error, _input, reconcile) => reconcile?.(),
	})
	const clearOrgOverrideMutation = useMutation({
		gcTime: 0,
		mutationFn: clearAdminFeatureFlagOrgOverride,
		onMutate: () => invalidate,
		onSettled: (_data, _error, _input, reconcile) => reconcile?.(),
	})
	const deleteStaleMutation = useMutation({
		gcTime: 0,
		mutationFn: deleteAdminStaleFeatureFlag,
		onMutate: () => invalidate,
		onSettled: (_data, _error, _input, reconcile) => reconcile?.(),
	})

	const featureFlags = payload.featureFlags
	const [searchQuery, setSearchQuery] = useState('')
	const [rolloutFilter, setRolloutFilter] = useState<'all' | RolloutKind>('all')
	const [metricFilter, setMetricFilter] = useState<'all' | MetricKind>('all')
	const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null)
	const [feedback, setFeedback] = useState<UiFeedback | null>(() =>
		createUiFeedback(null, 'info'),
	)
	const message = feedback?.message ?? null
	const messageTone = feedback?.tone ?? 'info'

	const actionState: ActionState = setGlobalMutation.isPending
		? 'saving-global'
		: setOverrideMutation.isPending
			? 'saving-override'
			: clearOverrideMutation.isPending
				? 'clearing-override'
				: setOrgOverrideMutation.isPending
					? 'saving-org-override'
					: clearOrgOverrideMutation.isPending
						? 'clearing-org-override'
						: deleteStaleMutation.isPending
							? 'deleting-stale'
							: 'idle'
	const isMutating = actionState !== 'idle'

	async function submitAdminAction(
		submit: () => Promise<unknown>,
		successMessage: string,
	): Promise<boolean> {
		const isCurrent = captureSubmitter()
		setFeedback(createUiFeedback(null, 'info'))
		try {
			await submit()
			if (!isCurrent()) return false
			setFeedback(createUiFeedback(successMessage, 'info'))
			return true
		} catch (error) {
			if (!isCurrent()) return false
			setFeedback(
				createUiFeedback(
					error instanceof Error
						? error.message
						: 'Unable to update feature flags.',
					'error',
				),
			)
			return false
		}
	}

	function handleSaveGlobalSubmit(
		event: FormEvent<HTMLFormElement>,
		key: string,
		enabled: boolean,
	) {
		event.preventDefault()
		if (!(event.currentTarget instanceof HTMLFormElement)) return
		const formData = new FormData(event.currentTarget)
		const rolloutRaw = String(formData.get('rolloutPercent') ?? '').trim()
		const audience = String(formData.get('audience') ?? 'everyone').trim()
		const note = String(formData.get('note') ?? '')
		void submitAdminAction(
			() =>
				setGlobalMutation.mutateAsync({
					data: {
						key,
						enabled,
						rolloutPercent: rolloutRaw === '' ? null : Number(rolloutRaw),
						audience,
						note,
					},
				}),
			`Saved global state for ${key}.`,
		)
	}

	function handleAddOverrideSubmit(
		event: FormEvent<HTMLFormElement>,
		key: string,
	) {
		event.preventDefault()
		if (!(event.currentTarget instanceof HTMLFormElement)) return
		const form = event.currentTarget
		const formData = new FormData(form)
		const username = String(formData.get('username') ?? '').trim()
		const enabled = String(formData.get('enabled') ?? 'true') === 'true'
		void submitAdminAction(
			() =>
				setOverrideMutation.mutateAsync({
					data: {
						key,
						username,
						enabled,
					},
				}),
			`Saved override for ${username} on ${key}.`,
		).then((ok) => {
			if (ok) form.reset()
		})
	}

	function handleAddOrgOverrideSubmit(
		event: FormEvent<HTMLFormElement>,
		key: string,
	) {
		event.preventDefault()
		if (!(event.currentTarget instanceof HTMLFormElement)) return
		const form = event.currentTarget
		const formData = new FormData(form)
		const orgSlug = String(formData.get('orgSlug') ?? '')
			.trim()
			.replace(/^@/, '')
		const enabled = String(formData.get('enabled') ?? 'true') === 'true'
		const note = String(formData.get('note') ?? '').trim()
		void submitAdminAction(
			() =>
				setOrgOverrideMutation.mutateAsync({
					data: { key, orgSlug, enabled, note: note || null },
				}),
			`Saved org override for @${orgSlug} on ${key}.`,
		).then((ok) => {
			if (ok) form.reset()
		})
	}

	const metricByKey = new Map(
		featureFlags.map((flag) => [flag.key, summarizeFeatureFlagMetric(flag)]),
	)
	const rolloutByKey = new Map(
		featureFlags.map((flag) => [flag.key, summarizeRollout(flag)]),
	)

	const statusCounts = {
		all: featureFlags.length,
		on: featureFlags.filter((flag) => rolloutByKey.get(flag.key)?.kind === 'on')
			.length,
		off: featureFlags.filter(
			(flag) => rolloutByKey.get(flag.key)?.kind === 'off',
		).length,
		partial: featureFlags.filter(
			(flag) => rolloutByKey.get(flag.key)?.kind === 'partial',
		).length,
		stale: featureFlags.filter((flag) => flag.stale).length,
		overrides: featureFlags.filter(
			(flag) => flag.orgOverrides.length + flag.overrides.length > 0,
		).length,
	}

	const metricCounts = {
		all: featureFlags.length,
		'on-track': featureFlags.filter(
			(flag) => metricByKey.get(flag.key)?.kind === 'on-track',
		).length,
		behind: featureFlags.filter(
			(flag) => metricByKey.get(flag.key)?.kind === 'behind',
		).length,
		'not-enough-data': featureFlags.filter(
			(flag) => metricByKey.get(flag.key)?.kind === 'not-enough-data',
		).length,
		'no-metric': featureFlags.filter(
			(flag) => metricByKey.get(flag.key)?.kind === 'no-metric',
		).length,
	}

	const visibleFlags = featureFlags.filter((flag) => {
		if (
			rolloutFilter !== 'all' &&
			rolloutByKey.get(flag.key)?.kind !== rolloutFilter
		) {
			return false
		}
		if (
			metricFilter !== 'all' &&
			metricByKey.get(flag.key)?.kind !== metricFilter
		) {
			return false
		}
		if (searchQuery.trim() && !matchesFlagSearch(flag, searchQuery)) {
			return false
		}
		return true
	})

	const selectedKey = parseSelectedFlagKey(currentHref)
	const selectedFlag =
		visibleFlags.find((flag) => flag.key === selectedKey) ?? null
	const selectedMetric = selectedFlag
		? (metricByKey.get(selectedFlag.key) ??
			summarizeFeatureFlagMetric(selectedFlag))
		: null

	const rolloutFilterItems = [
		{ id: 'all' as const, label: `All (${statusCounts.all})` },
		{ id: 'on' as const, label: `On (${statusCounts.on})` },
		{ id: 'off' as const, label: `Off (${statusCounts.off})` },
		{ id: 'partial' as const, label: `Partial (${statusCounts.partial})` },
		{ id: 'stale' as const, label: `Stale (${statusCounts.stale})` },
	]

	const metricFilterItems = [
		{ id: 'all' as const, label: `All (${metricCounts.all})` },
		{
			id: 'on-track' as const,
			label: `On track (${metricCounts['on-track']})`,
		},
		{ id: 'behind' as const, label: `Behind (${metricCounts.behind})` },
		{
			id: 'not-enough-data' as const,
			label: `Not enough data (${metricCounts['not-enough-data']})`,
		},
		{
			id: 'no-metric' as const,
			label: `No metric (${metricCounts['no-metric']})`,
		},
	]

	return (
		<AccountManagementShell
			layout="list"
			currentHref={currentHref}
			busy={isMutating}
		>
			<AdminPageHeader
				title="Admin feature flags"
				description="Search and filter flags, see the rollout, who it is on for, and whether the success metric is on track versus off or its target."
				currentHref={currentHref}
			/>

			{message ? (
				<AccountManagementMessage tone={messageTone}>
					{message}
				</AccountManagementMessage>
			) : null}

			<div {...css(flagsTableCss)}>
				<RecordTable
					mode="expand"
					stackWhenNarrow
					busy={isMutating}
					ariaLabel="Feature flags"
					selectedId={selectedFlag?.key ?? null}
					onNavigate={() => {
						setConfirmDeleteKey(null)
					}}
					countLabel={`${visibleFlags.length} ${visibleFlags.length === 1 ? 'flag' : 'flags'} · ${statusCounts.overrides} with overrides · ${statusCounts.stale} stale`}
					emptyLabel="No flags match this search or filter."
					toolbar={
						<Stack
							gap="sm"
							{...css({ '--flex': '1 1 16rem', '--min-width': '0' })}
						>
							<Inline gap="sm">
								<RecordTableSearch
									label="Search flags"
									placeholder="Search flags, orgs, or users"
									value={searchQuery}
									onInput={setSearchQuery}
								/>
								<div
									role="toolbar"
									aria-label="Filter flags"
									className={filterChipClass}
								>
									{rolloutFilterItems.map((item) => {
										const selected = item.id === rolloutFilter
										return (
											<Button
												key={item.id}
												type="button"
												size="sm"
												variant={selected ? 'primary' : 'secondary'}
												aria-pressed={selected}
												onClick={() => setRolloutFilter(item.id)}
											>
												{item.label}
											</Button>
										)
									})}
								</div>
							</Inline>
							<Inline gap="xs">
								<span
									{...css({
										'--color': colors.textMuted,
										'--font-size': typography.fontSize.sm,
										'--font-weight': typography.fontWeight.medium,
									})}
								>
									Metric
								</span>
								<div
									role="toolbar"
									aria-label="Filter by metric"
									className={filterChipClass}
								>
									{metricFilterItems.map((item) => {
										const selected = item.id === metricFilter
										return (
											<Button
												key={item.id}
												type="button"
												size="sm"
												variant={selected ? 'primary' : 'secondary'}
												aria-pressed={selected}
												onClick={() => setMetricFilter(item.id)}
											>
												{item.label}
											</Button>
										)
									})}
								</div>
							</Inline>
						</Stack>
					}
					columns={[
						{ key: 'flag', label: 'Flag', primary: true, searchable: true },
						{ key: 'rollout', label: 'Rollout' },
						{ key: 'metric', label: 'Metric' },
						{ key: 'overrides', label: 'Overrides' },
						{ key: 'updated', label: 'Updated' },
					]}
					rows={visibleFlags.map((flag) => {
						const updated = lastUpdated(flag)
						const metric =
							metricByKey.get(flag.key) ?? summarizeFeatureFlagMetric(flag)
						const isSelected = selectedFlag?.key === flag.key
						return {
							id: flag.key,
							href: isMutating
								? undefined
								: buildFeatureFlagHref(
										currentHref,
										isSelected ? null : flag.key,
									),
							selectionLabel: flag.key,
							cells: {
								flag: <FlagNameCell flag={flag} />,
								rollout: <RolloutBadge flag={flag} />,
								metric: <MetricCell metric={metric} />,
								overrides: <OverrideCell flag={flag} />,
								updated: (
									<span {...css(recordStampCss)}>
										{updated ? formatTimestampDate(updated) : 'Never'}
									</span>
								),
							},
						}
					})}
					record={
						selectedFlag && selectedMetric ? (
							<FlagDetail
								key={`${selectedFlag.key}:${selectedFlag.global?.updatedAt ?? 'none'}:${selectedFlag.global?.audience ?? 'everyone'}:${selectedFlag.overrides.length}:${selectedFlag.orgOverrides.length}`}
								flag={selectedFlag}
								metric={selectedMetric}
								actionState={actionState}
								isMutating={isMutating}
								confirmDelete={confirmDeleteKey === selectedFlag.key}
								onRequestDelete={() => setConfirmDeleteKey(selectedFlag.key)}
								onCancelDelete={() => setConfirmDeleteKey(null)}
								onConfirmDelete={() => {
									const key = selectedFlag.key
									void submitAdminAction(
										() =>
											deleteStaleMutation.mutateAsync({
												data: { key },
											}),
										`Deleted stale flag ${key}.`,
									).then((ok) => {
										if (ok) setConfirmDeleteKey(null)
									})
								}}
								onSaveGlobal={(event, enabled) =>
									handleSaveGlobalSubmit(event, selectedFlag.key, enabled)
								}
								onAddOrgOverride={(event) =>
									handleAddOrgOverrideSubmit(event, selectedFlag.key)
								}
								onRemoveOrgOverride={(orgSlug) =>
									void submitAdminAction(
										() =>
											clearOrgOverrideMutation.mutateAsync({
												data: {
													key: selectedFlag.key,
													orgSlug,
												},
											}),
										`Removed org override for @${orgSlug}.`,
									)
								}
								onAddUserOverride={(event) =>
									handleAddOverrideSubmit(event, selectedFlag.key)
								}
								onRemoveUserOverride={(stableUserId, username) =>
									void submitAdminAction(
										() =>
											clearOverrideMutation.mutateAsync({
												data: {
													key: selectedFlag.key,
													stableUserId,
												},
											}),
										`Removed override for ${username}.`,
									)
								}
							/>
						) : null
					}
				/>
			</div>
		</AccountManagementShell>
	)
}
