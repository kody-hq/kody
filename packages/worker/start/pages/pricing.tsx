/** @jsxImportSource @emotion/react */
import type { CSSObject } from '@emotion/react'
import {
	monthlySafetyCapMeters,
	monthlySafetyCapPlanLimits,
	monthlySafetyCaps,
	type MonthlySafetyCapMeter,
} from '#universal/monthly-safety-caps.ts'
import { orgBillingPath } from '#universal/org-pages.ts'
import {
	monthlyCreditCap,
	prepaidUsageCopy,
} from '#universal/public-pricing-copy.ts'
import { publicSignupPrimaryCta } from '#universal/public-signup-copy.ts'
import {
	getSurfaceCardCss,
	layoutMaxWidths,
	pageGutter,
} from '#universal/styles/style-primitives.ts'
import { colors, mq, spacing, typography } from '#universal/styles/tokens.ts'
import { Button } from '../components/button.tsx'
import { Stack } from '../components/layout.tsx'
import { TextLink } from '../components/text-link.tsx'
import { publicAsset } from '../public-assets.ts'
import { useShellData } from '../routes/__root.tsx'

const number = new Intl.NumberFormat('en-US')

function capValue(meter: MonthlySafetyCapMeter) {
	if (meter === 'tracked_cost_cents') return monthlyCreditCap
	const { field, unit } = monthlySafetyCaps[meter]
	const value = monthlySafetyCapPlanLimits[field]
	if (unit === 'CPU-ms' || unit === 'GB-s')
		return `${number.format(value)} ${unit}`
	return number.format(value)
}

export function PricingPage() {
	const { session } = useShellData()
	const personal = session?.organizations?.find((org) => org.personal)
	const action = session
		? {
				href: personal ? orgBillingPath(personal.slug) : '/account',
				label: personal ? 'Manage billing' : 'Open your account',
			}
		: publicSignupPrimaryCta()

	return (
		<section data-pricing-page css={pricingCss}>
			<header css={heroCss}>
				<h1>
					<strong>Free up to $5</strong> a month, then credits
				</h1>
				<p>
					Per organization. Unlimited organizations and members. No seat fees.
				</p>
				{!session && (
					<p>Try Kody without an account or card. Claim your work later.</p>
				)}
				<Button size="lg" href={action.href}>
					{action.label}
				</Button>
			</header>

			<Stack gap="2xl" css={contentCss}>
				<Stack as="section" gap="lg" css={walletCss}>
					<Stack gap="sm">
						<h2>Prepaid credits</h2>
						<p>
							Each organization gets <strong>$5 in free credits</strong> each
							UTC calendar month. Unused allowance doesn’t roll over. Kody shows
							in-app alerts at 50%, 75% and 100% of the allowance.
						</p>
						<p>{prepaidUsageCopy}</p>
						<p>
							After the first $5, usage draws from your organization’s shared
							prepaid wallet. When the balance runs out, new runs stop until you
							add credits or the next month starts.
						</p>
					</Stack>
					<Stack gap="sm" css={refillCss}>
						<h3>Optional auto-refill</h3>
						<p>
							Auto-refill is off by default. You can buy credits manually or
							turn on auto-refill and adjust these amounts.
						</p>
						<dl css={defaultsCss}>
							<div>
								<dt>At or below</dt>
								<dd>$25</dd>
							</div>
							<div>
								<dt>Refill to</dt>
								<dd>$500</dd>
							</div>
							<div>
								<dt>Monthly maximum</dt>
								<dd>$2,500</dd>
							</div>
						</dl>
						<p>
							For example, a $25 balance triggers a $475 refill to reach $500.
							The maximum limits automatic purchases each UTC calendar month.
							Once you reach it, runs stop when your credits run out.
						</p>
					</Stack>
				</Stack>

				<Stack as="section" gap="sm">
					<h2>Already subscribed?</h2>
					<p>
						Your subscription continues without seat limits unless your
						organization’s owner opts into prepaid pricing. When the owner
						confirms, Kody prorates the amount you paid for the unused part of
						your monthly or annual term and adds it to your existing credit
						balance.
					</p>
				</Stack>

				<Stack as="section" gap="sm">
					<h2>Monthly safety caps</h2>
					<p>
						Each organization can use up to {monthlyCreditCap} in credits per
						UTC calendar month. Reaching any cap stops new runs until the
						monthly reset, even with credits left.
					</p>
					<dl css={capsCss}>
						{monthlySafetyCapMeters.map((meter) => (
							<div key={meter}>
								<dt>
									{meter === 'tracked_cost_cents'
										? 'Credit usage'
										: monthlySafetyCaps[meter].label}
								</dt>
								<dd>{capValue(meter)}</dd>
							</div>
						))}
					</dl>
				</Stack>

				<Stack as="section" gap="sm">
					<h2>Enterprise</h2>
					<p>
						<TextLink href="/contact" tone="prose">
							Contact us
						</TextLink>{' '}
						for higher safety caps. With Enterprise you can set your own spend
						limits and pay in arrears for actual usage.
					</p>
				</Stack>
			</Stack>
		</section>
	)
}

const pricingCss: CSSObject = {
	'& h1, & h2, & h3, & p, & dl, & dd': { margin: 0 },
	'& h2': {
		fontSize: typography.fontSize.xl,
		lineHeight: 1.2,
		letterSpacing: '-0.02em',
	},
	'& h3': { fontSize: typography.fontSize.lg, lineHeight: 1.25 },
	'& p': { color: colors.textMuted, textWrap: 'pretty' },
	'& strong': { color: colors.text },
	'& dd': { fontVariantNumeric: 'tabular-nums' },
}

// Keep the clouds outside layout. The same image frames both sides of the sky.
const cloudCss: CSSObject = {
	content: '""',
	position: 'absolute',
	zIndex: -1,
	width: 'min(32vw, 32rem)',
	aspectRatio: '3 / 4',
	background: `url("${publicAsset('/images/pricing/cloud.webp')}") center / contain no-repeat`,
	'@media (prefers-color-scheme: dark)': { opacity: 0.18 },
}

const heroCss: CSSObject = {
	position: 'relative',
	isolation: 'isolate',
	overflow: 'clip',
	textAlign: 'center',
	padding: `clamp(${spacing['2xl']}, 5vw, calc(${spacing['2xl']} + ${spacing.xl})) ${pageGutter}`,
	background: `linear-gradient(light-dark(#bee5fc, #172e47), ${colors.background})`,
	'&::before': { ...cloudCss, left: '-5%', top: '8%' },
	'&::after': {
		...cloudCss,
		right: '-3%',
		top: '-10%',
		transform: 'scaleX(-1)',
	},
	'& h1': {
		fontSize: 'clamp(1.25rem, 3vw, 2.25rem)',
		lineHeight: 1.2,
		fontWeight: 700,
		letterSpacing: '-0.01em',
	},
	'& h1 strong': {
		display: 'block',
		fontSize: 'clamp(2.5rem, 12vw, 7rem)',
		lineHeight: 1,
		fontWeight: 750,
		letterSpacing: 'normal',
		color: 'light-dark(#182f46, #e2f3ff)',
		marginBottom: spacing.sm,
	},
	'& p': {
		margin: `${spacing.sm} auto 0`,
		color: colors.text,
		textWrap: 'balance',
	},
	'& p:last-of-type': { marginBottom: spacing.lg },
}

const contentCss: CSSObject = {
	maxWidth: layoutMaxWidths.narrow,
	marginInline: 'auto',
	padding: `0 ${pageGutter} ${spacing['2xl']}`,
}

const walletCss: CSSObject = {
	...getSurfaceCardCss(),
	padding: `clamp(${spacing.lg}, 4vw, ${spacing.xl})`,
}

const refillCss: CSSObject = {
	paddingTop: spacing.lg,
	borderTop: `1px solid ${colors.border}`,
}

const defaultsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
	paddingBlock: spacing.sm,
	'& dt': { color: colors.textMuted, fontSize: typography.fontSize.sm },
	'& dd': {
		color: colors.primaryText,
		font: `750 ${typography.fontSize['2xl']}/1.2 ${typography.fontFamilyDisplay}`,
	},
	[mq.mobile]: {
		gridTemplateColumns: '1fr',
		gap: spacing.xs,
		'& div': {
			display: 'flex',
			alignItems: 'center',
			justifyContent: 'space-between',
		},
		'& dd': { fontSize: typography.fontSize.lg },
	},
}

const capsCss: CSSObject = {
	fontSize: typography.fontSize.base,
	'& div': {
		display: 'flex',
		justifyContent: 'space-between',
		flexWrap: 'wrap',
		columnGap: spacing.md,
		paddingBlock: spacing.sm,
		borderBottom: `1px solid ${colors.border}`,
	},
	'& dd': { marginLeft: 'auto', fontWeight: typography.fontWeight.semibold },
}
