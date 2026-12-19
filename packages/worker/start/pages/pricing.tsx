/** @jsxImportSource @emotion/react */
import { tokenami } from '../components/tokenami.ts'
import {
	proCreditRatesSummary,
	customerCpuDescription,
} from '#universal/credits.ts'
import { stackCss } from '../components/layout.tsx'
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
		<section {...tokenami(pricingCss)}>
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

			<div {...tokenami(plansCss)}>
				<section
					aria-labelledby="plan-free"
					css={planPanelCss}
					ref={revealRef()}
				>
					<h2 id="plan-free" {...tokenami(planTitleCss)}>
						Free
					</h2>
					<p {...tokenami(planPriceCss)}>$0</p>
					<p {...tokenami(planCopyCss)}>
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
					<h2 id="plan-pro" {...tokenami(planTitleCss)}>
						Pro
					</h2>
					<p {...tokenami(featuredPlanPriceCss)}>
						$12<small {...tokenami(planPriceUnitCss)}>/month</small>
					</p>
					<p {...tokenami(planPriceNoteCss)}>or $120/year</p>
					<p {...tokenami(planCopyCss)}>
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
				<h2 id="limits-title" {...tokenami(limitsTitleCss)}>
					Here&rsquo;s what you get
				</h2>
				<div {...tokenami(limitsScrollCss)}>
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
				<h3 id="credits-title" {...tokenami(creditsTitleCss)}>
					Prepaid credits
				</h3>
				<p {...tokenami(limitsFootnoteCss)} data-credits-story>
					{proCreditRatesSummary} Free stops at its execute caps and other hard
					limits (fetches, job runs, email, and storage).
				</p>
				<p {...tokenami(limitsFootnoteCss)}>{customerCpuDescription}</p>
				<p {...tokenami(limitsFootnoteCss)} data-credits-small-print>
					The &ldquo;Pro + credits&rdquo; column shows daily and weekly caps (up
					to {creditsUnlockMultiplier}× the Pro include). When credits run out,
					usage past the include stops. No overage invoices.
				</p>
				<p {...tokenami(limitsFootnoteCss)} data-credits-seats>
					In an organization, daily and weekly limits are one shared pool for
					everyone. Each paid seat adds to the pool. Credits come from one
					organization wallet.
				</p>
			</section>

			<p {...tokenami(limitsCtaCss)}>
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

const pricingCss = {
	'--max-width': layoutMaxWidths.extended,
	'--margin-inline': 'auto',
	'--padding': `clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} + ${spacing.xl} + ${spacing.sm})) clamp(${spacing.lg}, 4vw, ${spacing['2xl']}) clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
} as const

/* The prototype's two-up measure; one column once the cards would squeeze. */
const plansCss = {
	'--width': 'min(100%, 44rem)',
	'--margin': `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} + ${spacing.md})) auto 0`,
	'--display': 'grid',
	'--grid-template-columns': 'repeat(2, minmax(0, 1fr))',
	'--gap': 'var(--spacing_md)',
	'--pricing_grid-template-columns': '1fr',
} as const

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

const planTitleCss = {
	'--margin': '0',
	'--font-size': '1.15rem',
	'--font-weight': '720',
	'--letter-spacing': '-0.012em',
} as const

const planPriceCss = {
	'--margin': '0',
	'--font-family': 'var(--font_display)',
	'--font-weight': '760',
	'--font-size': 'clamp(2.1rem, 4vw, 2.6rem)',
	'--line-height': '1',
	'--letter-spacing': '-0.025em',
} as const

const featuredPlanPriceCss = {
	...planPriceCss,
	'--color': 'var(--color_primaryText)',
} as const

const planPriceUnitCss = {
	'--font': `550 1rem/1 ${typography.fontFamilyBody}`,
	'--color': 'var(--color_textMuted)',
	'--letter-spacing': '0',
	'--margin-left': 'var(--spacing_xs)',
} as const

const planPriceNoteCss = {
	'--margin': '0',
	'--color': 'var(--color_textMuted)',
	'--font-size': '0.92rem',
} as const

const planCopyCss = {
	'--margin': '0',
	'--color': 'var(--color_textMuted)',
	'--font-size': '0.98rem',
	'--max-width': '34ch',
	'--text-wrap': 'pretty',
	'--link_color': 'var(--color_primaryText)',
	'--link_text-decoration': 'underline',
	'--link_text-underline-offset': '0.15em',
	'--pricing_margin-inline': 'auto',
} as const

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

const limitsTitleCss = {
	'--margin': '0',
	'--font-size': 'clamp(1.5rem, 2.6vw, 1.9rem)',
	'--font-weight': '720',
	'--letter-spacing': '-0.018em',
	'--text-align': 'center',
} as const

const limitsScrollCss = {
	'--overflow-x': 'auto',
} as const

const limitsCtaCss = {
	'--margin': `${spacing.xl} 0 0`,
	'--text-align': 'center',
} as const

const limitsFootnoteCss = {
	'--margin': '0',
	'--color': 'var(--color_textMuted)',
	'--font': `450 0.88rem/1.45 ${typography.fontFamilyBody}`,
} as const

const creditsTitleCss = {
	'--margin': `${spacing.xl} 0 0`,
	'--font': `700 1.05rem/1.2 ${typography.fontFamilyDisplay}`,
	'--letter-spacing': '-0.01em',
	'--color': 'var(--color_text)',
} as const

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
}
