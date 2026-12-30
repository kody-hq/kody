/** @jsxImportSource @emotion/react */
import { isUnlimitedLimit } from '#universal/plans.ts'
import { UsageCreditBalances } from './usage-credit-balances.tsx'
import {
	loadUsageAttribution,
	loadUsageLimits,
} from '#start/server/account-collections'
import {
	whereItWentSectionId,
	orgBillingPath,
	orgUsageCreditsPath,
	orgCreditsPath,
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
import { recordHref, RecordBackLink } from './record-navigation.tsx'
import {
	UsageItemDetail,
	WhereItWentPanel,
} from './account-usage-where-it-went.tsx'
import type { CSSObject } from '@emotion/react'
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
import {
	descriptionCss,
	hoverMq,
	getControlCornerCss,
} from '#universal/styles/style-primitives.ts'
import { warningOffersCredits } from '#universal/compute-overage.ts'
import { formatCappedPercent } from '#universal/usage-presentation.ts'
import { creditsActionForWallet } from '#client/routes/account-usage-shared.ts'
import { AccountUsageCreditsSection } from './account-usage-credits.tsx'
import {
	renderActivityStrip,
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

const limitsNote =
	'Daily counters reset at UTC midnight, weekly ones on Monday (UTC). Monthly compute covers this UTC month.'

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
	if (isUnlimitedLimit(item.limit)) return '—'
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
			css={{
				display: 'flex',
				alignItems: 'center',
				gap: spacing.xs,
				minWidth: 0,
				width: '100%',
			}}
		>
			<span
				data-usage-resource-label=""
				css={{
					fontWeight: typography.fontWeight.medium,
					color: colors.text,
					// The cell is nowrap and the table columns are fixed, so a
					// long name would paint over the info button. Shrink the
					// label and keep the button in the row.
					flex: '0 1 auto',
					minWidth: 0,
					overflow: 'hidden',
					textOverflow: 'ellipsis',
					whiteSpace: 'nowrap',
				}}
			>
				{label}
			</span>
			<Popover.Root>
				<Popover.Trigger
					aria-label={`What counts toward ${label}`}
					data-usage-resource-tip={id}
					css={usageTipButtonCss}
				>
					{renderIcon('information', { size: '1.05rem' })}
				</Popover.Trigger>
				<Popover.Portal>
					<Popover.Positioner
						align="start"
						sideOffset={6}
						css={overlayPositionerCss}
					>
						<Popover.Popup
							aria-label={label}
							data-usage-resource-panel={id}
							css={{
								...overlayPopupCss,
								display: 'grid',
								width: '24rem',
								gap: spacing.sm,
								padding: `${spacing.md} ${spacing.md}`,
							}}
						>
							<p css={usageTipBodyCss}>{whatCounts}</p>
							<p css={usageTipBodyCss}>{howToReduce}</p>
							{note ? <p css={usageTipBodyCss}>{note}</p> : null}
						</Popover.Popup>
					</Popover.Positioner>
				</Popover.Portal>
			</Popover.Root>
		</span>
	)
}

const usageTipButtonCss: CSSObject = {
	display: 'inline-flex',
	flex: 'none',
	alignItems: 'center',
	justifyContent: 'center',
	width: '1.75rem',
	height: '1.75rem',
	padding: 0,
	border: 'none',
	...getControlCornerCss('xs'),
	background: 'transparent',
	color: colors.textMuted,
	cursor: 'pointer',
	[hoverMq]: {
		'&:hover': {
			color: colors.text,
			backgroundColor: colors.primarySoft,
		},
	},
	'&:focus-visible': {
		outline: `2px solid ${colors.primary}`,
		outlineOffset: '2px',
	},
}

const usageTipBodyCss: CSSObject = {
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
	lineHeight: 1.45,
	textWrap: 'pretty' as const,
}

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
			css={{
				height: '8px',
				borderRadius: radius.md,
				background: colors.border,
				overflow: 'hidden',
				minWidth: '4rem',
			}}
		>
			<div
				css={{
					height: '100%',
					width: `${percent}%`,
					background: barColor,
				}}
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
	const usageBilling = usage?.plan === 'free' && usage.stripePlan === null
	const accountCreditsPath = usageBilling
		? orgCreditsPath(orgSlug)
		: orgUsageCreditsPath(orgSlug)

	const { actorKey } = useMatchedPageScope()
	const warningAction = usageBilling
		? { label: 'Add credits' as const, href: accountCreditsPath }
		: usage
			? creditsActionForWallet(
					usage.computeOverage.creditWallet,
					usage.plan,
					usage.canBuyCredits,
					accountCreditsPath,
				)
			: null

	const itemId = new URL(currentHref, 'https://kody.local').searchParams.get(
		'usageItem',
	)
	if (usage && itemId) {
		return (
			<AccountManagementShell layout="detail" currentHref={currentHref}>
				<RecordBackLink
					href={
						recordHref(currentHref, 'usageItem', null) +
						'#' +
						whereItWentSectionId
					}
				>
					Back to usage
				</RecordBackLink>
				{usage.whereItWent ? (
					<UsageItemDetail breakdown={usage.whereItWent} itemId={itemId} />
				) : (
					<PageSection
						query={usageAttributionQuery(actorKey, { orgSlug })}
						label="Usage breakdown"
						minBlockSize="9rem"
						placeholder={<p role="status">Loading usage…</p>}
					>
						{(breakdown) => (
							<UsageItemDetail breakdown={breakdown} itemId={itemId} />
						)}
					</PageSection>
				)}
			</AccountManagementShell>
		)
	}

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
					{/* One heading names the plan; billing links ride on its row. */}
					<AccountManagementPanel
						title={`${formatPlanLabel(usage.plan)} plan`}
						actions={
							<span
								css={{
									display: 'flex',
									flexWrap: 'wrap',
									gap: spacing.md,
								}}
							>
								<TextLink href={billingPath}>Manage billing</TextLink>
								{usageBilling ? (
									<TextLink href={accountCreditsPath}>
										Buy prepaid credits
									</TextLink>
								) : usage.computeOverage.creditWallet !== 'none' ? (
									<TextLink href={accountCreditsPath}>Manage credits</TextLink>
								) : null}
							</span>
						}
					>
						{adminGrantDiffersFromSubscription(
							usage.manualPlan,
							usage.stripePlan,
						) ? (
							<>
								<p css={descriptionCss}>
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
						<p css={descriptionCss}>
							Usage day (UTC): {usage.today}
							{usage.weekStart
								? ` · Week starts (UTC Monday): ${usage.weekStart}`
								: ''}
						</p>
						{usage.cronRunout ? (
							<p role="alert" css={descriptionCss}>
								At their current rate, scheduled jobs could use your remaining
								credits within 24 hours. Review Jobs or add credits.
							</p>
						) : null}
						{usage.allowanceAlert ? (
							<p data-app-price role="status" css={descriptionCss}>
								{usage.allowanceAlert.cap
									? `You’ve reached ${usage.allowanceAlert.percent}% of the $${(usage.allowanceAlert.allowanceCents / 100).toLocaleString('en-US')} monthly usage cap. New runs pause at 100% until the next UTC month.`
									: usage.allowanceAlert.percent === 100
										? `You’ve used 100% of your $${usage.allowanceAlert.allowanceCents / 100} allowance. New runs require prepaid credits.`
										: `You’ve used at least ${usage.allowanceAlert.percent}% of your $${usage.allowanceAlert.allowanceCents / 100} allowance. Further runs use prepaid credits after the allowance runs out.`}
							</p>
						) : null}
						{usageBilling ? (
							<UsageCreditBalances
								balances={usage.creditBalances}
								monthlyRuns={usage.monthlyRuns}
								prepaidMicroUsd={usage.credits?.balanceMicroUsd ?? 0}
							/>
						) : null}
						{renderActivityStrip(usage.activity)}
					</AccountManagementPanel>
					{renderCreditsAlarm(usage.creditsAlarm, { showAction: true })}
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
						minBlockSize="clamp(66.6rem, calc(98rem - 61.1vw), 94rem)"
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
							usageBilling={usageBilling}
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

/** "0 of 10 · 0%": In use, Limit and Used on one line for a phone row. */
function usageCompactLines(item: AccountUsageEntitlementConsumption) {
	if (isUnlimitedLimit(item.limit)) return [formatCurrentValue(item)]
	if (item.kind === 'per_unit_max') return [`Up to ${formatLimitValue(item)}`]
	if (item.week) {
		return [
			`${formatCurrentValue(item)} of ${formatLimitValue(item)} today · ${formatUsagePercent(item.percentOfLimit)}`,
			`${formatIntegerNumber(item.week.current)} of ${formatIntegerNumber(item.week.limit)} this week · ${formatUsagePercent(item.week.percentOfLimit)}`,
		]
	}
	return [
		`${formatCurrentValue(item)} of ${formatLimitValue(item)} · ${formatUsagePercent(item.percentOfLimit)}`,
	]
}

/**
 * Below 620px the table stacks. Four labeled lines for each of about twenty
 * resources is a very long page, so a resource becomes one row instead: its
 * name, the numbers on one line, and the bar underneath. `&&` outranks the
 * table's own stacked-card rules.
 */
const compactLimitRowsCss: CSSObject = {
	'& [data-usage-compact]': { display: 'none' },
	'@container (max-width: 620px)': {
		'&& tbody tr:has(> td[data-primary])': {
			display: 'grid',
			gridTemplateColumns: 'minmax(0, 1fr) auto',
			columnGap: spacing.md,
			rowGap: spacing.xs,
			alignItems: 'center',
			padding: `${spacing.sm} ${spacing.md}`,
		},
		'&& tbody tr > td': { gridColumn: 'auto', gridRow: 'auto', padding: 0 },
		'&& tbody tr > td::before': { content: 'none' },
		'&& tbody tr > td[data-label="In use"], && tbody tr > td[data-label="Limit"], && tbody tr > td[data-label="Progress"]:empty':
			{ display: 'none' },
		'&& tbody tr > td[data-primary]': {
			gridColumn: 1,
			marginBottom: 0,
			fontSize: typography.fontSize.sm,
		},
		'&& [data-usage-resource-label]': { whiteSpace: 'normal' },
		'&& tbody tr > td[data-label="Used"]': {
			display: 'block',
			gridColumn: 2,
			textAlign: 'right',
			whiteSpace: 'nowrap',
			color: colors.textMuted,
			fontVariantNumeric: 'tabular-nums',
		},
		'&& tbody tr > td[data-label="Progress"]': {
			display: 'block',
			gridColumn: '1 / -1',
		},
		'&& [data-usage-wide]': { display: 'none' },
		'&& [data-usage-compact]': { display: 'grid' },
	},
}
function UsageLimitsPanels({
	limits,
	warningAction,
}: {
	limits: Awaited<ReturnType<typeof loadUsageLimits>>
	warningAction: ReturnType<typeof creditsActionForWallet>
}) {
	const groupedRows = groupEntitlementRows(limits.entitlementConsumption)
	return (
		<div css={{ display: 'grid', gap: spacing.md }}>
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
						css={{
							margin: 0,
							paddingLeft: spacing.lg,
							display: 'grid',
							gap: spacing.sm,
							color: colors.text,
						}}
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
			<AccountManagementPanel title="Plan limits" description={limitsNote}>
				<div css={compactLimitRowsCss}>
					<RecordTable
						surface="plain"
						ariaLabel="Plan limits"
						// Part of a scrolling page; a nested scroller would only hide rows.
						scrollHeight="none"
						// Five columns cannot share a phone row; stack each resource
						// into a card instead of hiding Limit and Progress off-screen.
						stackWhenNarrow
						rowGroup={(row) => String(row.values?.group ?? '')}
						dataControls={{
							// Sorting across groups would split them up.
							sorting: false,
							pageSize: false,
							search: { label: 'Search limits' },
							visibilityKey: 'plan-limits',
							exportName: 'plan-limits',
							defaultHidden: ['group'],
						}}
						columns={[
							// Resource names run long; the numbers are short.
							{
								key: 'resource',
								label: 'Resource',
								primary: true,
								width: '32%',
							},
							{ key: 'current', label: 'In use', align: 'end' },
							{ key: 'limit', label: 'Limit', align: 'end' },
							{ key: 'used', label: 'Used', align: 'end' },
							// A bar of the Used column, so it has nothing to search or export.
							{
								key: 'progress',
								label: 'Progress',
								sortable: false,
								searchable: false,
							},
							// The group headers show this; search and the CSV need it too.
							{ key: 'group', label: 'Category', exportWhenHidden: true },
						]}
						rows={groupedRows.flatMap(({ group, rows }) =>
							rows.map((item) => ({
								id: item.resource,
								values: {
									group: entitlementGroupLabels[group],
									resource: item.label,
									used: formatEntitlementUsedPercent(item),
								},
								cells: {
									group: entitlementGroupLabels[group],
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
											css={
												item.overEightyPercent
													? {
															color: chartColor.amber,
															fontWeight: typography.fontWeight.semibold,
														}
													: {}
											}
										>
											<span data-usage-wide="">
												{formatEntitlementUsedPercent(item)}
											</span>
											<span data-usage-compact="">
												{usageCompactLines(item).map((line) => (
													<span key={line}>{line}</span>
												))}
											</span>
										</span>
									),
									progress: renderUsageProgressBar(item),
								},
							})),
						)}
					/>
				</div>
			</AccountManagementPanel>
		</div>
	)
}
