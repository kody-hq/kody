import { compactCorners } from '../components/control-corners.ts'
import { css } from '@tokenami/css'
import {
	loadUsageAttribution,
	loadUsageLimits,
} from '#start/server/account-collections'
import {
	whereItWentSectionId,
	orgBillingPath,
	orgUsageCreditsPath,
} from '#universal/org-pages.ts'
import { PageSection } from '../components/page-section.tsx'
import { createPageQuery } from '../page-query.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { TextLink } from '../components/text-link.tsx'
import { Popover } from '@base-ui/react/popover'
import {
	overlayPopupCss,
	overlayPositionerCss,
} from '../components/overlay-styles.ts'
import type { QueryKey } from '@tanstack/react-query'
import { WhereItWentPanel } from './account-usage-where-it-went.tsx'

import { renderIcon } from '../components/icon.tsx'
import { adminGrantDiffersFromSubscription } from '#universal/account-plan-display.ts'
import type {
	AccountUsageEntitlementConsumption,
	AccountUsageLoaderData,
	AdminPlanName,
} from '#universal/loader-data.ts'
import {
	AccountManagementPanel,
	AccountManagementShell,
	AccountPageHeader,
	MetadataGrid,
} from './account-management-components.tsx'
import { RecordTable } from './record-table.tsx'
import { chartColor, formatIntegerNumber } from '#client/charts/chart-theme.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { descriptionCss } from '#universal/styles/style-primitives.ts'
import { warningOffersCredits } from '#universal/compute-overage.ts'
import { formatCappedPercent } from '#universal/usage-presentation.ts'
import { creditsActionForWallet } from '#client/routes/account-usage-shared.ts'
import { AccountUsageCreditsSection } from './account-usage-credits.tsx'
import {
	renderActivityPanel,
	renderCreditsAlarm,
	renderIncludedComputePanel,
} from './account-usage-story.tsx'

const entitlementGroupOrder: Array<
	AccountUsageEntitlementConsumption['group']
> = ['monthly', 'daily', 'counts', 'storage', 'limits']

const entitlementGroupLabels: Record<
	AccountUsageEntitlementConsumption['group'],
	string
> = {
	monthly: 'Monthly compute',
	daily: 'Daily rates',
	counts: 'Resource counts',
	storage: 'Storage',
	limits: 'Per-item limits',
}

const entitlementGroupNotes: Partial<
	Record<AccountUsageEntitlementConsumption['group'], string>
> = {
	monthly:
		'Included unique worker-days, rows read and CPU time this UTC month.',
	daily:
		'Daily counters reset at UTC midnight. Execute and outbound fetches also have a this-week cap (UTC Monday–Sunday). High daily headroom for bursts; weekly total keeps it sustainable.',
}

function formatUsagePercent(value: number | null) {
	return formatCappedPercent(value)
}

/** Whichever window is closer to its cap — daily or weekly — is what blocks. */
export function hotterUsagePercent(
	item: Pick<AccountUsageEntitlementConsumption, 'percentOfLimit' | 'week'>,
) {
	const percents = [item.percentOfLimit, item.week?.percentOfLimit].filter(
		(value): value is number => value != null,
	)
	if (percents.length === 0) return null
	return Math.max(...percents)
}

/**
 * True when a hard daily/weekly/stock entitlement is at or over its cap.
 * Monthly compute includes (`group: 'monthly'`) are not hard caps, so they
 * never count as a hard "Limit reached."
 */
function hasReachedEntitlementLimit(
	item: Pick<
		AccountUsageEntitlementConsumption,
		'percentOfLimit' | 'week' | 'group'
	>,
) {
	if (item.group === 'monthly') return false
	return (
		(item.percentOfLimit !== null && item.percentOfLimit >= 1) ||
		(item.week?.percentOfLimit != null && item.week.percentOfLimit >= 1)
	)
}

function accountUsageWarningsPanelTitle(
	warnings: ReadonlyArray<
		Pick<
			AccountUsageEntitlementConsumption,
			'percentOfLimit' | 'week' | 'group'
		>
	>,
) {
	return warnings.some(hasReachedEntitlementLimit)
		? 'Limit reached'
		: 'Approaching limits'
}

export function formatEntitlementUsedPercent(
	item: Pick<AccountUsageEntitlementConsumption, 'percentOfLimit' | 'week'>,
) {
	if (item.week) {
		return `${formatUsagePercent(item.percentOfLimit)} today · ${formatUsagePercent(item.week.percentOfLimit)} this week`
	}
	return formatUsagePercent(item.percentOfLimit)
}

function formatPlanLabel(plan: AdminPlanName) {
	return plan.charAt(0).toUpperCase() + plan.slice(1)
}

function formatBytes(value: number) {
	if (value < 1024) return `${value} B`
	if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`
	if (value < 1024 * 1024 * 1024) {
		return `${(value / (1024 * 1024)).toFixed(1)} MiB`
	}
	return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GiB`
}

function formatUsageValue(resource: string, value: number) {
	if (resource === 'storage_bytes' || resource === 'email_message_bytes') {
		return formatBytes(value)
	}
	return formatIntegerNumber(value)
}

function formatCurrentValue(item: AccountUsageEntitlementConsumption) {
	if (item.kind === 'per_unit_max') return '—'
	return formatUsageValue(item.resource, item.current)
}

function formatLimitValue(item: AccountUsageEntitlementConsumption) {
	return formatUsageValue(item.resource, item.limit)
}

function usageProgressPercent(item: AccountUsageEntitlementConsumption) {
	const percent = hotterUsagePercent(item)
	if (percent === null) return null
	return Math.min(100, Math.round(percent * 100))
}

function groupEntitlementRows(rows: Array<AccountUsageEntitlementConsumption>) {
	const grouped = new Map<
		AccountUsageEntitlementConsumption['group'],
		Array<AccountUsageEntitlementConsumption>
	>()
	for (const group of entitlementGroupOrder) grouped.set(group, [])
	for (const row of rows) {
		const bucket = grouped.get(row.group) ?? []
		bucket.push(row)
		grouped.set(row.group, bucket)
	}
	return entitlementGroupOrder
		.map((group) => ({
			group,
			rows: grouped.get(group) ?? [],
		}))
		.filter((entry) => entry.rows.length > 0)
}

type UsageResourceNameProps = {
	id: string
	label: string
	whatCounts: string
	howToReduce: string
	/** Extra sentence that used to sit under the label, such as the weekly cap note. */
	note?: string
}

/**
 * Resource label plus the long "what counts / how to reduce" copy in a
 * popover. The table stays scannable; the explanation stays one click away
 * and is not clipped by the cell's overflow.
 */
function UsageResourceName({
	id,
	label,
	whatCounts,
	howToReduce,
	note,
}: UsageResourceNameProps) {
	return (
		<span
			{...css({
				'--display': 'flex',
				'--align-items': 'center',
				'--gap': spacing.xs,
				'--min-width': '0',
				'--width': '100%',
			})}
		>
			<span
				{...css({
					'--font-weight': typography.fontWeight.medium,
					'--color': colors.text,

					// The cell is nowrap and the table columns are fixed, so a
					// long name would paint over the info button. Shrink the
					// label and keep the button in the row.
					'--flex': '0 1 auto',
					'--min-width': '0',
					'--overflow': 'hidden',
					'--text-overflow': 'ellipsis',
					'--white-space': 'nowrap',
				})}
			>
				{label}
			</span>
			<Popover.Root>
				<Popover.Trigger
					aria-label={`What counts toward ${label}`}
					data-usage-resource-tip={id}
					{...css(usageTipButtonCss)}
				>
					{renderIcon('information', { size: '1.05rem' })}
				</Popover.Trigger>
				<Popover.Portal>
					<Popover.Positioner
						align="start"
						sideOffset={6}
						{...css(overlayPositionerCss)}
					>
						<Popover.Popup
							aria-label={label}
							data-usage-resource-panel={id}
							{...css(overlayPopupCss, {
								'--display': 'grid',
								'--width': '24rem',
								'--gap': spacing.sm,
								'--padding': `${spacing.md} ${spacing.md}`,
							})}
						>
							<p className={usageTipBodyClass}>{whatCounts}</p>
							<p className={usageTipBodyClass}>{howToReduce}</p>
							{note ? <p className={usageTipBodyClass}>{note}</p> : null}
						</Popover.Popup>
					</Popover.Positioner>
				</Popover.Portal>
			</Popover.Root>
		</span>
	)
}

const [, usageTipButtonCss] = css.compose({
	includes: [compactCorners],
	'--display': 'inline-flex',
	'--flex': 'none',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--width': '1.75rem',
	'--height': '1.75rem',
	'--padding': 0,
	'--border': 'none',
	'--background': 'transparent',
	'--color': 'var(--color_text-muted)',
	'--cursor': 'pointer',
	'--fine-pointer_hover_color': 'var(--color_text)',
	'--fine-pointer_hover_background-color': 'var(--color_primary-soft)',
	'--focus-visible_outline': '2px solid var(--color_primary)',
	'--focus-visible_outline-offset': '2px',
})()

const [usageTipBodyClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
	'--line-height': 1.45,
	'--text-wrap': 'pretty',
})()

const weeklyUsageNote =
	'High daily headroom for bursts; the weekly total keeps it sustainable.'

function renderUsageProgressBar(item: AccountUsageEntitlementConsumption) {
	const percent = usageProgressPercent(item)
	if (percent === null) return null
	const barColor = item.overEightyPercent ? chartColor.amber : chartColor.blue
	return (
		<div
			role="img"
			aria-label={`${item.label}: ${formatEntitlementUsedPercent(item)} of plan limit`}
			{...css({
				'--height': '8px',
				'--border-radius': radius.md,
				'--background': colors.border,
				'--overflow': 'hidden',
				'--min-width': '4rem',
			})}
		>
			<div
				{...css({
					'--height': '100%',
					'--width': `${percent}%`,
					'--background': barColor,
				})}
			/>
		</div>
	)
}

const usageAttributionQuery = createPageQuery(
	'loadUsageAttribution',
	loadUsageAttribution,
)

function DeferredUsageAttribution({
	orgSlug,
	currentHref,
}: {
	orgSlug: string
	currentHref: string
}) {
	const { actorKey } = useMatchedPageScope()
	return (
		<PageSection
			query={usageAttributionQuery(actorKey, { orgSlug })}
			id={whereItWentSectionId}
			label="Where it went"
			minBlockSize="9rem"
			placeholder={<AccountManagementPanel title="Where it went" />}
			loadWhenVisible={
				new URL(currentHref, 'https://kody.local').hash !==
				`#${whereItWentSectionId}`
			}
		>
			{(breakdown) => (
				<WhereItWentPanel breakdown={breakdown} anchored={false} />
			)}
		</PageSection>
	)
}

export function AccountUsagePage({
	queryKey,
	payload,
	currentHref,
	orgSlug,
}: {
	queryKey: QueryKey
	payload: AccountUsageLoaderData
	currentHref: string
	orgSlug: string
}) {
	const usage = payload
	const billingPath = orgBillingPath(orgSlug)
	const accountCreditsPath = orgUsageCreditsPath(orgSlug)

	const { actorKey } = useMatchedPageScope()
	const warningAction = usage
		? creditsActionForWallet(
				usage.computeOverage.creditWallet,
				usage.plan,
				usage.canBuyCredits,
				accountCreditsPath,
			)
		: null

	return (
		<AccountManagementShell
			layout="dashboard"
			currentHref={currentHref}
			busy={false}
		>
			<AccountPageHeader
				entity="usage"
				title="Usage"
				description="Activity, monthly includes, plan limits, and credits: what counts and how close you are."
				currentHref={currentHref}
			/>

			{usage ? (
				<>
					<AccountManagementPanel title="Plan">
						<p
							{...css({
								'--margin': 0,
								'--font-size': typography.fontSize.lg,
								'--font-weight': typography.fontWeight.semibold,
								'--color': colors.text,
							})}
						>
							Current plan: {formatPlanLabel(usage.plan)}
						</p>
						{adminGrantDiffersFromSubscription(
							usage.manualPlan,
							usage.stripePlan,
						) ? (
							<>
								<p {...css(descriptionCss)}>
									Your effective plan is the higher of any admin grant and your
									Stripe subscription.
								</p>
								<MetadataGrid
									items={[
										{
											label: 'Granted plan',
											value: formatPlanLabel(usage.manualPlan),
										},
										{
											label: 'Subscription plan',
											value: usage.stripePlan
												? formatPlanLabel(usage.stripePlan)
												: 'None',
										},
									]}
								/>
							</>
						) : null}
						<p {...css(descriptionCss)}>
							Usage day (UTC): {usage.today}
							{usage.weekStart
								? ` · Week starts (UTC Monday): ${usage.weekStart}`
								: ''}
						</p>
						<p
							{...css({
								'--margin': 0,
								'--display': 'flex',
								'--flex-wrap': 'wrap',
								'--gap': spacing.md,
							})}
						>
							<TextLink href={billingPath}>Manage billing</TextLink>
							{usage.computeOverage.creditWallet !== 'none' ? (
								<TextLink href={accountCreditsPath}>Manage credits</TextLink>
							) : null}
						</p>
					</AccountManagementPanel>
					{renderCreditsAlarm(usage.creditsAlarm, { showAction: true })}
					{renderActivityPanel(usage.activity, {
						note:
							usage.plan === 'free'
								? 'Free is limited by daily and weekly execute caps, listed under Daily rates.'
								: undefined,
					})}
					{renderIncludedComputePanel({
						meters: usage.includedCompute,
						summary: usage.includedComputeSummary,
					})}
					{usage.whereItWent ? (
						<WhereItWentPanel breakdown={usage.whereItWent} />
					) : (
						<DeferredUsageAttribution
							orgSlug={orgSlug}
							currentHref={currentHref}
						/>
					)}
					<PageSection
						query={usageLimitsQuery(actorKey, { orgSlug })}
						label="Plan limits"
						loadWhenVisible
						minBlockSize="8rem"
						placeholder={null}
					>
						{(limits) => (
							<UsageLimitsPanels
								limits={limits}
								warningAction={warningAction}
							/>
						)}
					</PageSection>
					{usage.credits ? (
						<AccountUsageCreditsSection
							queryKey={queryKey}
							key={orgSlug}
							orgSlug={orgSlug}
							credits={usage.credits}
							newSubscription={usage.stripePlan === null}
							giftTrialCheckout={usage.giftTrialCheckout}
							notice={usage.notice}
							error={usage.error}
						/>
					) : null}
				</>
			) : null}
		</AccountManagementShell>
	)
}

const usageLimitsQuery = createPageQuery('loadUsageLimits', loadUsageLimits)
function UsageLimitsPanels({
	limits,
	warningAction,
}: {
	limits: Awaited<ReturnType<typeof loadUsageLimits>>
	warningAction: ReturnType<typeof creditsActionForWallet>
}) {
	const groupedRows = groupEntitlementRows(limits.entitlementConsumption)
	return (
		<div {...css({ '--display': 'grid', '--gap': spacing.md })}>
			{limits.warnings.length > 0 ? (
				<AccountManagementPanel
					title={accountUsageWarningsPanelTitle(limits.warnings)}
					description={
						limits.warnings.some(hasReachedEntitlementLimit)
							? 'These resources are at or over your plan limit.'
							: 'These resources are above 80% of your plan limit.'
					}
				>
					<ul
						{...css({
							'--margin': 0,
							'--padding-left': spacing.lg,
							'--display': 'grid',
							'--gap': spacing.sm,
							'--color': colors.text,
						})}
					>
						{limits.warnings.map((item) => (
							<li key={item.resource}>
								<strong>{item.label}</strong>:{' '}
								{item.week
									? `${formatCurrentValue(item)} / ${formatLimitValue(item)} today (${formatUsagePercent(item.percentOfLimit)}) · ${formatIntegerNumber(item.week.current)} / ${formatIntegerNumber(item.week.limit)} this week (${formatUsagePercent(item.week.percentOfLimit)})`
									: `${formatCurrentValue(item)} / ${formatLimitValue(item)} (${formatUsagePercent(item.percentOfLimit)})`}
								. {item.howToReduce}
								{warningAction && warningOffersCredits(item.resource) ? (
									<>
										{' '}
										<TextLink href={warningAction.href}>
											{warningAction.label}
										</TextLink>
									</>
								) : null}
							</li>
						))}
					</ul>
				</AccountManagementPanel>
			) : null}
			{groupedRows.map(({ group, rows }) => (
				<AccountManagementPanel
					key={group}
					title={entitlementGroupLabels[group]}
					description={
						entitlementGroupNotes[group] ??
						'Current use compared to your plan limit.'
					}
				>
					<RecordTable
						mode="none"
						ariaLabel={`${entitlementGroupLabels[group]} usage`}
						// Each group is a handful of rows inside a panel that is
						// already part of a scrolling page; a nested scroller here
						// would only hide rows.
						scrollHeight="none"
						columns={[
							{ key: 'resource', label: 'Resource', primary: true },
							{ key: 'current', label: 'In use', align: 'end' },
							{ key: 'limit', label: 'Limit', align: 'end' },
							{ key: 'used', label: 'Used', align: 'end' },
							{ key: 'progress', label: 'Progress' },
						]}
						rows={rows.map((item) => ({
							id: item.resource,
							cells: {
								resource: (
									<UsageResourceName
										id={item.resource}
										label={item.label}
										whatCounts={item.whatCounts}
										howToReduce={item.howToReduce}
										note={item.week ? weeklyUsageNote : undefined}
									/>
								),
								current: item.week
									? `${formatCurrentValue(item)} today · ${formatIntegerNumber(item.week.current)} this week`
									: formatCurrentValue(item),
								limit: item.week
									? `${formatLimitValue(item)} / day · ${formatIntegerNumber(item.week.limit)} / week`
									: formatLimitValue(item),
								used: (
									<span
										{...css(
											item.overEightyPercent
												? {
														'--color': chartColor.amber,
														'--font-weight': typography.fontWeight.semibold,
													}
												: {},
										)}
									>
										{formatEntitlementUsedPercent(item)}
									</span>
								),
								progress: renderUsageProgressBar(item),
							},
						}))}
					/>
				</AccountManagementPanel>
			))}
		</div>
	)
}
