import { css, type TokenamiProperties } from '@tokenami/css'
import {
	proCreditRatesSummary,
	customerCpuDescription,
} from '#universal/credits.ts'
import { stackCss } from '../components/layout.tsx'
import { Button } from '../components/button.tsx'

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
	layoutMaxWidths,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import {
	getSurfaceCardCss,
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
		<section {...css(pricingCss)}>
			<header {...css(pageHeadCss)}>
				<h1 data-rise style={{ '--rise': '0' } as React.CSSProperties}>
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

			<div {...css(plansCss)}>
				<section
					aria-labelledby="plan-free"
					{...css(planPanelCss)}
					ref={revealRef()}
				>
					<h2 id="plan-free" className={planTitleClass}>
						Free
					</h2>
					<p {...css(planPriceCss)}>$0</p>
					<p className={planCopyClass}>
						The whole {factoryGuideLink()}. 5 jobs, no faster than every 15
						minutes.
					</p>
					{isSignedIn ? (
						<Button
							href="/account"
							variant="primary"
							size="lg"
							{...planPillButtonProps}
						>
							Open your account
						</Button>
					) : (
						<Button
							href={signedOutCta.href}
							variant="primary"
							size="lg"
							{...planPillButtonProps}
						>
							{signedOutCta.label}
						</Button>
					)}
				</section>

				<section
					aria-labelledby="plan-pro"
					{...featuredPlanPanelProps}
					ref={revealRef(90)}
				>
					<h2 id="plan-pro" className={planTitleClass}>
						Pro
					</h2>
					<p {...featuredPlanPriceProps}>
						$12<small {...css(planPriceUnitCss)}>/month</small>
					</p>
					<p {...css(planPriceNoteCss)}>or $120/year</p>
					<p className={planCopyClass}>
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

			<section aria-labelledby="limits-title" {...limitsProps}>
				<h2 id="limits-title" {...css(limitsTitleCss)}>
					Here&rsquo;s what you get
				</h2>
				<div {...css(limitsScrollCss)}>
					{/* oxlint-disable-next-line kody-custom/no-raw-table -- the pricing comparison has its own marketing typography and column widths. */}
					<table className={limitsTableClass}>
						<thead>
							<tr>
								<th scope="col">
									<span {...css(visuallyHiddenCss)}>Resource</span>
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
				<h3 id="credits-title" {...css(creditsTitleCss)}>
					Prepaid credits
				</h3>
				<p className={limitsFootnoteClass} data-credits-story>
					{proCreditRatesSummary} Free stops at its execute caps and other hard
					limits (fetches, job runs, email, and storage).
				</p>
				<p className={limitsFootnoteClass}>{customerCpuDescription}</p>
				<p className={limitsFootnoteClass} data-credits-small-print>
					The &ldquo;Pro + credits&rdquo; column shows daily and weekly caps (up
					to {creditsUnlockMultiplier}× the Pro include). When credits run out,
					usage past the include stops. No overage invoices.
				</p>
				<p className={limitsFootnoteClass} data-credits-seats>
					In an organization, daily and weekly limits are one shared pool for
					everyone. Each paid seat adds to the pool. Credits come from one
					organization wallet.
				</p>
			</section>

			<p {...css(limitsCtaCss)}>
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
				{...planGhostButtonProps}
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
			{...planGhostButtonProps}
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
				<span {...css({ '--color': colors.textMuted })}>{text}</span>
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

const pricingCss: TokenamiProperties = {
	'--max-width': layoutMaxWidths.extended,
	'--margin-inline': 'auto',
	'--padding': `clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} + ${spacing.xl} + ${spacing.sm})) clamp(${spacing.lg}, 4vw, ${spacing['2xl']}) clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
}

/* The prototype's two-up measure; one column once the cards would squeeze. */
const plansCss: TokenamiProperties = {
	'--width': 'min(100%, 44rem)',
	'--margin': `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} + ${spacing.md})) auto 0`,
	'--display': 'grid',
	'--grid-template-columns': 'repeat(2, minmax(0, 1fr))',
	'--gap': spacing.md,
	'--max-680_grid-template-columns': '1fr',
}

const planPanelCss: TokenamiProperties = css(getSurfaceCardCss(), {
	'--display': 'flex',
	'--flex-direction': 'column',
	'--align-items': 'flex-start',
	'--gap': spacing.md,
	'--text-align': 'left',

	/* Prototype `.plan` sits one step above the base card radius. */
	'--border-radius': `calc(${radius.card} + 4px)`,
	'--padding': `clamp(${spacing.lg}, 3vw, ${spacing.xl})`,
	'--max-680_align-items': 'stretch',
	'--max-680_text-align': 'center',
}).style

/*
 * The featured plan carries the accent; the border is the only loud thing on
 * the page.
 */
const featuredPlanPanelProps = css(planPanelCss, {
	'--border-color': `oklch(from ${colors.primary} l c h / 0.6)`,
})

const [planTitleClass] = css.compose({
	'--margin': 0,
	'--font-size': '1.15rem',
	'--font-weight': 720,
	'--letter-spacing': '-0.012em',
})()

const planPriceCss: TokenamiProperties = {
	'--margin': 0,
	'--font-family': typography.fontFamilyDisplay,
	'--font-weight': 760,
	'--font-size': 'clamp(2.1rem, 4vw, 2.6rem)',
	'--line-height': 1,
	'--letter-spacing': '-0.025em',
}

const featuredPlanPriceProps = css(planPriceCss, {
	'--color': colors.primaryText,
})

const planPriceUnitCss: TokenamiProperties = {
	'--font': `550 1rem/1 ${typography.fontFamilyBody}`,
	'--color': colors.textMuted,
	'--letter-spacing': '0',
	'--margin-left': spacing.xs,
}

const planPriceNoteCss: TokenamiProperties = {
	'--margin': 0,
	'--color': colors.textMuted,
	'--font-size': '0.92rem',
}

const [planCopyClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.98rem',
	'--max-width': '34ch',
	'--text-wrap': 'pretty',
	'--{&_a}_color': 'var(--color_primary-text)',
	'--{&_a}_text-decoration': 'underline',
	'--{&_a}_text-underline-offset': '0.15em',
	'--max-680_margin-inline': 'auto',
})()

const planButtonSizeCss: TokenamiProperties = {
	'--margin-top': 'auto',
	'--font-size': '0.95rem',
	'--padding': `${spacing.md} ${spacing.lg}`,
	'--max-width': '100%',
	'--box-sizing': 'border-box',
	'--max-680_margin-top': spacing.sm,
}

const planPillButtonProps = css(planButtonSizeCss)

const planGhostButtonProps = css(planButtonSizeCss)

/* One honest table, no marketing checkmarks. Spec-sheet measure - narrow
   enough that the eye never loses the row between label and value. */
const limitsProps = css(stackCss('lg'), {
	'--width': 'min(100%, 44rem)',
	'--margin': `clamp(calc(${spacing['2xl']} + ${spacing.sm}), 8vw, calc(${spacing['2xl']} + ${spacing.xl} + ${spacing.sm})) auto 0`,
})

const limitsTitleCss: TokenamiProperties = {
	'--margin': 0,
	'--font-size': 'clamp(1.5rem, 2.6vw, 1.9rem)',
	'--font-weight': 720,
	'--letter-spacing': '-0.018em',
	'--text-align': 'center',
}

const limitsScrollCss: TokenamiProperties = { '--overflow-x': 'auto' }

const limitsCtaCss: TokenamiProperties = {
	'--margin': `${spacing.xl} 0 0`,
	'--text-align': 'center',
}

const [limitsFootnoteClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font': '450 0.88rem/1.45 var(--font_body)',
})()

const creditsTitleCss: TokenamiProperties = {
	'--margin': `${spacing.xl} 0 0`,
	'--font': `700 1.05rem/1.2 ${typography.fontFamilyDisplay}`,
	'--letter-spacing': '-0.01em',
	'--color': colors.text,
}

const [limitsTableClass] = css.compose({
	'--width': '100%',
	'--border-collapse': 'collapse',
	'--font-size': '0.98rem',
	'--{&_th,&_td}_padding': 'var(--space_sm) var(--space_md)',
	'--{&_th,&_td}_border-bottom': '1px solid var(--color_border)',
	/* Labels and values sit flush with the hairline edges; the plan columns
	   share one width so the tiers compare down a steady axis. */
	'--{&_th:first-of-type,&_tr[data-note]_td}_padding-left': 'var(--space_xs)',
	'--{&_th:last-child,&_td:last-child}_padding-right': 'var(--space_xs)',
	'--{&_thead_th:not(:first-of-type),&_td}_width': '7.5rem',
	'--{&_thead_th}_font': '600 0.82rem/1.2 var(--font_body)',
	'--{&_thead_th}_letter-spacing': '0.07em',
	'--{&_thead_th}_text-transform': 'uppercase',
	'--{&_thead_th}_color': 'var(--color_text-muted)',
	'--{&_thead_th}_text-align': 'left',
	'--{&_thead_th}_vertical-align': 'bottom',
	'--{&_thead_th}_border-bottom-color': 'var(--color_text-muted)',
	/* Plan header carries its price, so the table answers "which $?" alone. */
	'--{&_[data-limits-plan]}_display': 'block',
	'--{&_[data-limits-plan]}_color': 'var(--color_text)',
	/* Pro columns are the featured plan - the accent follows its panel. */
	'--{&_thead_th:nth-of-type(n+3)_[data-limits-plan]}_color':
		'var(--color_primary-text)',
	'--{&_[data-limits-price]}_display': 'block',
	'--{&_[data-limits-price]}_margin-top': '0.1rem',
	'--{&_[data-limits-price]}_font': '500 0.8rem/1.2 var(--font_body)',
	'--{&_[data-limits-price]}_letter-spacing': '0',
	'--{&_[data-limits-price]}_text-transform': 'none',
	'--{&_[data-limits-price]}_color': 'var(--color_text-muted)',
	'--{&_[data-limits-annual]}_display': 'block',
	'--{&_[data-limits-annual]}_margin-top': 'var(--space_xs)',
	'--{&_[data-limits-annual]}_font': '500 0.72rem/1.25 var(--font_body)',
	'--{&_[data-limits-annual]}_letter-spacing': '0',
	'--{&_[data-limits-annual]}_text-transform': 'none',
	'--{&_[data-limits-annual]}_color': 'var(--color_text-muted)',
	'--{&_[data-limits-annual]}_white-space': 'normal',
	/* Group titles are the table's spine: display face, extra air above. */
	'--{&_tr[data-group]_th}_padding':
		'var(--space_xl) var(--space_xs) var(--space_sm)',
	'--{&_tr[data-group]_th}_font': '700 1.05rem/1.2 var(--font_display)',
	'--{&_tr[data-group]_th}_letter-spacing': '-0.01em',
	'--{&_tr[data-group]_th}_text-transform': 'none',
	'--{&_tr[data-group]_th}_color': 'var(--color_text)',
	'--{&_tbody_tr:first-of-type_th}_padding-top': 'var(--space_md)',
	'--{&_tbody_th}_font-weight': 450,
	'--{&_tbody_th}_color': 'var(--color_text)',
	'--{&_tbody_th}_text-align': 'left',
	'--{&_tr[data-note]_td}_padding':
		'var(--space_sm) var(--space_xs) var(--space_md)',
	'--{&_tr[data-note]_td}_color': 'var(--color_text-muted)',
	'--{&_tr[data-note]_td}_font-size': '0.88rem',
	'--{&_tr[data-note]_td}_white-space': 'normal',
	'--{&_tr[data-note]_td}_border-bottom': '1px solid var(--color_border)',
	'--{&_td}_text-align': 'left',
	'--{&_td}_white-space': 'nowrap',
	'--{&_td}_font-variant-numeric': 'tabular-nums',
	'--{&_td}_color': 'var(--color_text)',
})()
