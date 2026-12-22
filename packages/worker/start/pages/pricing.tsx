/** @jsxImportSource @emotion/react */
import {
	proCreditRatesSummary,
	customerCpuDescription,
} from '#universal/credits.ts'
import { stackCss } from '../components/layout.tsx'
import { chatRateSummary } from '#universal/chat-pricing.ts'
import { Button } from '../components/button.tsx'
import type { CSSObject } from '@emotion/react'
import { SiteLink } from '../components/site-link.tsx'
import { revealRef } from '../components/reveal.ts'
import { useShellData } from '../routes/__root.tsx'
import {
	creditsUnlockMultiplier,
	formatDurableObjectRowsRead,
	formatMinJobInterval,
	weeklyComputeWindowNote,
	type PlanLimits,
} from '#universal/plans.ts'
import {
	pricingLimitColumns,
	type PricingLimitColumn,
} from '#universal/pricing-limits.ts'
import {
	publicSignupPrimaryCta,
	type PublicSignupCta,
} from '#universal/public-signup-copy.ts'
import { docHref } from '#universal/docs-nav.ts'
import { orgBillingPath } from '#universal/org-pages.ts'
import {
	colors,
	mq,
	radius,
	typography,
	spacing,
} from '#universal/styles/tokens.ts'
import {
	getSurfaceCardCss,
	layoutMaxWidths,
	pageHeadCss,
	visuallyHiddenCss,
} from '#universal/styles/style-primitives.ts'

/**
 * Pricing page, ported from the redesign prototype (`landing/pricing.html`).
 * Two flat plan panels (Free and Pro) over a 44rem spec-sheet measure; Pro's
 * green border is the only loud element. Limits render as one honest table grouped under
 * display-face section titles - every value comes from `plans.ts`, never
 * hardcoded here.
 */

type LimitValue = {
	text: string
	muted?: boolean
}

type LimitRow = {
	label: string
	key: keyof PlanLimits
	format?: (value: number) => LimitValue
	/** Monthly meter that keeps running past the include, debiting credits. */
	chargedPastInclude?: true
}

type LimitGroup = {
	title: string
	note?: string
	rows: ReadonlyArray<LimitRow>
}

const count = new Intl.NumberFormat('en-US')
const size = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 })
const factoryGuideHref = docHref('kody-factory')

const limitGroups: ReadonlyArray<LimitGroup> = [
	{
		title: 'Packages & jobs',
		rows: [
			{ label: 'Connected repos', key: 'maxRepos' },
			{ label: 'Saved packages', key: 'maxSavedPackages' },
			{ label: 'Scheduled jobs', key: 'maxScheduledJobs' },
			{
				label: 'Fastest job interval',
				key: 'minJobIntervalMs',
				format: (value) => ({ text: formatMinJobInterval(value) }),
			},
			{ label: 'Active repo sessions', key: 'maxRepoSessions' },
		],
	},
	{
		title: 'Compute',
		note: weeklyComputeWindowNote,
		rows: [
			{ label: 'Concurrent workflows', key: 'maxConcurrentWorkflows' },
			{
				label: 'Unique execute workers per day',
				key: 'maxExecuteUniqueWorkersPerDay',
			},
			{
				label: 'Unique execute workers per week',
				key: 'maxExecuteUniqueWorkersPerWeek',
			},
			{ label: 'Outbound fetches per day', key: 'maxOutboundFetchesPerDay' },
			{ label: 'Outbound fetches per week', key: 'maxOutboundFetchesPerWeek' },
			{ label: 'Job runs per day', key: 'maxJobRunsPerDay' },
			{
				label: 'Automation invocations per day',
				key: 'maxAutomationInvocationsPerDay',
			},
			{
				label: 'Unique worker-days per month',
				key: 'maxUniqueWorkerDaysPerMonth',
				chargedPastInclude: true,
			},
			{
				label: 'Durable Object rows read per month',
				key: 'maxDurableObjectRowsReadPerMonth',
				format: (value) => ({ text: formatDurableObjectRowsRead(value) }),
				chargedPastInclude: true,
			},
			{
				label: 'CPU time per month (ms)',
				key: 'maxDynamicWorkerCpuMsPerMonth',
				format: (value) => ({ text: `${size.format(value / 1_000_000)}M` }),
				chargedPastInclude: true,
			},
		],
	},
	{
		title: 'Email',
		rows: [
			{ label: 'Sends per day', key: 'maxEmailSendsPerDay' },
			{ label: 'Receives per day', key: 'maxEmailReceivesPerDay' },
			{ label: 'Stored messages', key: 'maxStoredEmailMessages' },
			{
				label: 'Maximum message size',
				key: 'maxEmailMessageBytes',
				format: (value) => ({ text: formatLimitBytes(value) }),
			},
		],
	},
	{
		title: 'Storage & secrets',
		rows: [
			{ label: 'Stored secrets', key: 'maxSecrets' },
			{
				label: 'Durable storage',
				key: 'maxStorageBytes',
				format: (value) => ({ text: formatLimitBytes(value) }),
			},
		],
	},
]

export function PricingPage({ isSignedIn }: { isSignedIn: boolean }) {
	const { session } = useShellData()
	const signedOutCta = publicSignupPrimaryCta()
	return (
		<section css={pricingCss}>
			<header css={pageHeadCss}>
				<h1 data-rise css={{ '--rise': '0' }}>
					Start free.
					<br />
					Pay when Kody <em>earns it</em>.
				</h1>
				<p>
					Your agents' cloud is a factory: it turns the work they do once into
					durable software that keeps running. Every plan is the whole factory.
					You pay for volume.
				</p>
			</header>

			<div css={plansCss}>
				<section
					aria-labelledby="plan-free"
					css={planPanelCss}
					ref={revealRef()}
				>
					<h2 id="plan-free" css={planTitleCss}>
						Free
					</h2>
					<p css={planPriceCss}>$0</p>
					<p css={planCopyCss}>
						The whole {factoryGuideLink()}. 5 jobs, no faster than every 15
						minutes.
					</p>
					{isSignedIn ? (
						<Button
							href="/account"
							variant="primary"
							size="lg"
							css={planPillButtonCss}
						>
							Open your account
						</Button>
					) : (
						<Button
							href={signedOutCta.href}
							variant="primary"
							size="lg"
							css={planPillButtonCss}
						>
							{signedOutCta.label}
						</Button>
					)}
				</section>

				<section
					aria-labelledby="plan-pro"
					css={featuredPlanPanelCss}
					ref={revealRef(90)}
				>
					<h2 id="plan-pro" css={planTitleCss}>
						Pro
					</h2>
					<p css={featuredPlanPriceCss}>
						$12<small css={planPriceUnitCss}>/month</small>
					</p>
					<p css={planPriceNoteCss}>or $120/year</p>
					<p css={planCopyCss}>
						Same {factoryGuideLink()}. More room for jobs, workflows, and daily
						volume. Create organizations and invite team members.
					</p>
					{renderPaidPlanCta(
						isSignedIn,
						signedOutCta,
						personalBillingHref(session),
					)}
				</section>
			</div>

			<section aria-labelledby="limits-title" css={limitsCss}>
				<h2 id="limits-title" css={limitsTitleCss}>
					Here&rsquo;s what you get
				</h2>
				<div css={limitsScrollCss}>
					{/* oxlint-disable-next-line kody-custom/no-raw-table -- the pricing comparison has its own marketing typography and column widths. */}
					<table css={limitsTableCss}>
						<thead>
							<tr>
								<th scope="col">
									<span css={visuallyHiddenCss}>Resource</span>
								</th>
								{pricingLimitColumns.map((column) => (
									<th scope="col" key={column.id}>
										<span data-limits-plan>{column.plan}</span>
										<span data-limits-price>{column.price}</span>
										{column.priceNote ? (
											<span data-limits-annual>{column.priceNote}</span>
										) : null}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{limitGroups.flatMap((group) => [
								<tr key={group.title} data-group>
									<th colSpan={pricingLimitColumns.length + 1}>
										{group.title}
									</th>
								</tr>,
								...group.rows.map((row) => (
									<tr key={row.key}>
										<th scope="row">{row.label}</th>
										{pricingLimitColumns.map((column) =>
											renderLimitCell(row, column),
										)}
									</tr>
								)),
								...(group.note
									? [
											<tr key={`${group.title}-note`} data-note>
												<td colSpan={pricingLimitColumns.length + 1}>
													{group.note}
												</td>
											</tr>,
										]
									: []),
							])}
						</tbody>
					</table>
				</div>
				<h3 id="credits-title" css={creditsTitleCss}>
					Prepaid credits
				</h3>
				<p css={limitsFootnoteCss} data-credits-story>
					{proCreditRatesSummary} Free stops at its execute caps and other hard
					limits (fetches, job runs, email, and storage).
				</p>
				<p css={limitsFootnoteCss}>{customerCpuDescription}</p>
				<p css={limitsFootnoteCss}>{chatRateSummary}</p>
				<p css={limitsFootnoteCss} data-credits-small-print>
					The &ldquo;Pro + credits&rdquo; column shows daily and weekly caps (up
					to {creditsUnlockMultiplier}× the Pro include). When credits run out,
					usage past the include stops. No overage invoices.
				</p>
				<p css={limitsFootnoteCss} data-credits-seats>
					In an organization, daily and weekly limits are one shared pool for
					everyone. Each paid seat adds to the pool. Credits come from one
					organization wallet.
				</p>
			</section>

			<p css={limitsCtaCss}>
				{isSignedIn ? (
					<Button href="/account" variant="primary" size="lg">
						Open your account
					</Button>
				) : (
					<Button href={signedOutCta.href} variant="primary" size="lg">
						{signedOutCta.label}
					</Button>
				)}
			</p>
		</section>
	)
}

function factoryGuideLink() {
	return <SiteLink href={factoryGuideHref}>factory</SiteLink>
}

function personalBillingHref(
	session: {
		organizations?: ReadonlyArray<{ slug: string; personal: boolean }>
	} | null,
) {
	const slug = session?.organizations?.find((org) => org.personal)?.slug
	return slug ? orgBillingPath(slug) : '/account'
}

function renderPaidPlanCta(
	isSignedIn: boolean,
	signedOutCta: PublicSignupCta,
	signedInBillingHref: string,
) {
	if (isSignedIn) {
		return (
			<Button
				href={signedInBillingHref}
				variant="secondary"
				size="lg"
				css={planGhostButtonCss}
			>
				Upgrade in billing
			</Button>
		)
	}
	return (
		<Button
			href={signedOutCta.href}
			variant="secondary"
			size="lg"
			css={planGhostButtonCss}
		>
			{signedOutCta.label}
		</Button>
	)
}

function renderLimitCell(row: LimitRow, column: PricingLimitColumn) {
	const value = column.limits[row.key]
	if (value == null) {
		return <td key={column.id}>-</td>
	}
	const formatted = row.format
		? row.format(value)
		: { text: count.format(value) }
	const isGuideline = row.chargedPastInclude && column.monthlyIncludeIsGuideline
	const cell = isGuideline
		? { text: `${formatted.text} guideline`, muted: true }
		: formatted
	const text =
		row.chargedPastInclude && column.chargesPastInclude
			? `${cell.text} + credits`
			: cell.text
	return (
		<td key={column.id}>
			{cell.muted ? (
				<span css={{ color: colors.textMuted }}>{text}</span>
			) : (
				text
			)}
		</td>
	)
}

function formatLimitBytes(value: number): string {
	const kibibyte = 1024
	const mebibyte = 1024 * kibibyte
	const gibibyte = 1024 * mebibyte
	// Bounded fraction digits: a limit that is not a clean power of two would
	// otherwise render with `Intl`'s default three decimals (750000 bytes as
	// "732.422 KiB"), which reads like precision the table does not mean.
	if (value >= gibibyte) return `${size.format(value / gibibyte)}\u00A0GiB`
	if (value >= mebibyte) return `${size.format(value / mebibyte)}\u00A0MiB`
	return `${size.format(value / kibibyte)}\u00A0KiB`
}

const pricingCss: CSSObject = {
	maxWidth: layoutMaxWidths.extended,
	marginInline: 'auto',
	padding: `clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} + ${spacing.xl} + ${spacing.sm})) clamp(${spacing.lg}, 4vw, ${spacing['2xl']}) clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
}

/* The prototype's two-up measure; one column once the cards would squeeze. */
const plansCss: CSSObject = {
	width: 'min(100%, 44rem)',
	margin: `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} + ${spacing.md})) auto 0`,
	display: 'grid',
	gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
	gap: spacing.md,
	'@media (max-width: 680px)': {
		gridTemplateColumns: '1fr',
	},
}

const planPanelCss: CSSObject = {
	...getSurfaceCardCss(),
	display: 'flex',
	flexDirection: 'column' as const,
	alignItems: 'flex-start',
	gap: spacing.md,
	textAlign: 'left' as const,
	/* Prototype `.plan` sits one step above the base card radius. */
	borderRadius: `calc(${radius.card} + 4px)`,
	padding: `clamp(${spacing.lg}, 3vw, ${spacing.xl})`,
	'@media (max-width: 680px)': {
		alignItems: 'stretch',
		textAlign: 'center' as const,
	},
}

/*
 * The featured plan carries the accent; the border is the only loud thing on
 * the page.
 */
const featuredPlanPanelCss: CSSObject = {
	...planPanelCss,
	borderColor: `oklch(from ${colors.primary} l c h / 0.6)`,
}

const planTitleCss: CSSObject = {
	margin: 0,
	fontSize: '1.15rem',
	fontWeight: 720,
	letterSpacing: '-0.012em',
}

const planPriceCss: CSSObject = {
	margin: 0,
	fontFamily: typography.fontFamilyDisplay,
	fontWeight: 760,
	fontSize: 'clamp(2.1rem, 4vw, 2.6rem)',
	lineHeight: 1,
	letterSpacing: '-0.025em',
}

const featuredPlanPriceCss: CSSObject = {
	...planPriceCss,
	color: colors.primaryText,
}

const planPriceUnitCss: CSSObject = {
	font: `550 1rem/1 ${typography.fontFamilyBody}`,
	color: colors.textMuted,
	letterSpacing: 0,
	marginLeft: spacing.xs,
}

const planPriceNoteCss: CSSObject = {
	margin: 0,
	color: colors.textMuted,
	fontSize: '0.92rem',
}

const planCopyCss: CSSObject = {
	margin: 0,
	color: colors.textMuted,
	fontSize: '0.98rem',
	maxWidth: '34ch',
	textWrap: 'pretty' as const,
	'& a': {
		color: colors.primaryText,
		textDecoration: 'underline',
		textUnderlineOffset: '0.15em',
	},
	'@media (max-width: 680px)': {
		marginInline: 'auto',
	},
}

const planButtonSizeCss: CSSObject = {
	marginTop: 'auto',
	fontSize: '0.95rem',
	padding: `${spacing.md} ${spacing.lg}`,
	maxWidth: '100%',
	boxSizing: 'border-box' as const,
	'@media (max-width: 680px)': {
		marginTop: spacing.sm,
	},
}

const planPillButtonCss: CSSObject = {
	...planButtonSizeCss,
}

const planGhostButtonCss: CSSObject = {
	...planButtonSizeCss,
}

/* One honest table, no marketing checkmarks. Spec-sheet measure - narrow
   enough that the eye never loses the row between label and value. */
const limitsCss: CSSObject = {
	...stackCss('lg'),
	width: 'min(100%, 44rem)',
	margin: `clamp(calc(${spacing['2xl']} + ${spacing.sm}), 8vw, calc(${spacing['2xl']} + ${spacing.xl} + ${spacing.sm})) auto 0`,
}

const limitsTitleCss: CSSObject = {
	margin: 0,
	fontSize: 'clamp(1.5rem, 2.6vw, 1.9rem)',
	fontWeight: 720,
	letterSpacing: '-0.018em',
	textAlign: 'center' as const,
}

const limitsScrollCss: CSSObject = {
	overflowX: 'auto' as const,
}

const limitsCtaCss: CSSObject = {
	margin: `${spacing.xl} 0 0`,
	textAlign: 'center' as const,
}

const limitsFootnoteCss: CSSObject = {
	margin: 0,
	color: colors.textMuted,
	font: `450 0.88rem/1.45 ${typography.fontFamilyBody}`,
}

const creditsTitleCss: CSSObject = {
	margin: `${spacing.xl} 0 0`,
	font: `700 1.05rem/1.2 ${typography.fontFamilyDisplay}`,
	letterSpacing: '-0.01em',
	color: colors.text,
}

const limitsTableCss: CSSObject = {
	width: '100%',
	borderCollapse: 'collapse' as const,
	fontSize: '0.98rem',
	'& th, & td': {
		padding: `${spacing.sm} ${spacing.md}`,
		borderBottom: `1px solid ${colors.border}`,
	},
	/* Labels and values sit flush with the hairline edges; the plan columns
	   share one width so the tiers compare down a steady axis. */
	'& th:first-of-type, & tr[data-note] td': {
		paddingLeft: spacing.xs,
	},
	'& th:last-child, & td:last-child': {
		paddingRight: spacing.xs,
	},
	'& thead th:not(:first-of-type), & td': {
		width: '7.5rem',
	},
	'& thead th': {
		font: `600 0.82rem/1.2 ${typography.fontFamilyBody}`,
		letterSpacing: '0.07em',
		textTransform: 'uppercase' as const,
		color: colors.textMuted,
		textAlign: 'left' as const,
		verticalAlign: 'bottom',
		borderBottomColor: colors.textMuted,
	},
	/* Plan header carries its price, so the table answers "which $?" alone. */
	'& [data-limits-plan]': {
		display: 'block',
		color: colors.text,
	},
	/* Pro columns are the featured plan - the accent follows its panel. */
	'& thead th:nth-of-type(n + 3) [data-limits-plan]': {
		color: colors.primaryText,
	},
	'& [data-limits-price]': {
		display: 'block',
		marginTop: '0.1rem',
		font: `500 0.8rem/1.2 ${typography.fontFamilyBody}`,
		letterSpacing: 0,
		textTransform: 'none' as const,
		color: colors.textMuted,
	},
	'& [data-limits-annual]': {
		display: 'block',
		marginTop: spacing.xs,
		font: `500 0.72rem/1.25 ${typography.fontFamilyBody}`,
		letterSpacing: 0,
		textTransform: 'none' as const,
		color: colors.textMuted,
		whiteSpace: 'normal' as const,
	},
	/* Group titles are the table's spine: display face, extra air above. */
	'& tr[data-group] th': {
		padding: `${spacing.xl} ${spacing.xs} ${spacing.sm}`,
		font: `700 1.05rem/1.2 ${typography.fontFamilyDisplay}`,
		letterSpacing: '-0.01em',
		textTransform: 'none' as const,
		color: colors.text,
	},
	'& tbody tr:first-of-type th': {
		paddingTop: spacing.md,
	},
	'& tbody th': {
		fontWeight: 450,
		color: colors.text,
		textAlign: 'left' as const,
	},
	'& tr[data-note] td': {
		padding: `${spacing.sm} ${spacing.xs} ${spacing.md}`,
		color: colors.textMuted,
		fontSize: '0.88rem',
		whiteSpace: 'normal' as const,
		borderBottom: `1px solid ${colors.border}`,
	},
	'& td': {
		textAlign: 'left' as const,
		whiteSpace: 'nowrap' as const,
		fontVariantNumeric: 'tabular-nums',
		color: colors.text,
	},
	/* A phone cannot fit a label column beside three plan columns: labels
	   wrapped every word and Pro + credits sat off-screen behind a sideways
	   scroll. Give each label its own line and the plans a full-width row
	   under it. The table element keeps its own display, so it stays a table. */
	[mq.mobile]: {
		'& thead tr, & tbody tr': {
			display: 'grid',
			gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
			columnGap: spacing.sm,
			borderBottom: `1px solid ${colors.border}`,
		},
		'& th, & td': {
			borderBottom: 0,
			paddingInline: spacing.xs,
		},
		'& thead th:first-of-type': {
			gridColumn: '1 / -1',
			padding: 0,
		},
		'& tbody th[scope="row"], & tr[data-group] th, & tr[data-note] td': {
			gridColumn: '1 / -1',
		},
		'& tbody th[scope="row"]': {
			paddingBottom: 0,
			fontWeight: 550,
		},
		'& tr[data-group], & tr[data-note]': {
			borderBottom: 0,
		},
		'& thead th:not(:first-of-type), & td': {
			width: 'auto',
			whiteSpace: 'normal' as const,
		},
	},
}
