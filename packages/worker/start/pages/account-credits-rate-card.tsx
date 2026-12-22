/** @jsxImportSource @emotion/react */
import { Table } from '../components/table.tsx'
import type { CSSObject } from '@emotion/react'
import { chartColor, formatIntegerNumber } from '#client/charts/chart-theme.ts'
import { accountDisclosureCss } from './account-management-components.tsx'
import { formatLedgerMicroUsd } from '#universal/credits.ts'
import {
	chatDebitLabel,
	chatDebitMeter,
	chatRateSummary,
} from '#universal/chat-pricing.ts'
import type { AccountCreditsDebitMeter } from '#universal/loader-data.ts'
import {
	colors,
	mq,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { includeBarPercent } from '#universal/usage-presentation.ts'

/** The compute table shows estimates. Chat shows actual ledger debits. */
export function renderCreditsDebitRateCard(
	meters: Array<AccountCreditsDebitMeter>,
	options: { pastIncludeNeedsAttention: boolean; chatDebitedMicroUsd: number },
) {
	const chat = (
		<div
			data-credits-debit-meter={chatDebitMeter}
			css={{
				display: 'grid',
				gap: spacing.xs,
				paddingTop: spacing.md,
				borderTop: `1px solid ${colors.border}`,
				minWidth: 0,
			}}
		>
			<div
				css={{
					display: 'flex',
					flexWrap: 'wrap',
					justifyContent: 'space-between',
					gap: spacing.sm,
				}}
			>
				<strong>{chatDebitLabel}</strong>
				<span css={{ fontVariantNumeric: 'tabular-nums' }}>
					{formatLedgerMicroUsd(options.chatDebitedMicroUsd)} charged this month
				</span>
			</div>
			<p css={debitRateStackRateCss}>{chatRateSummary}</p>
			<p css={debitRateStackRateCss}>
				Storage uses the peak across all rooms each UTC day, averaged over 30
				days. You pay for actual bytes and requests. Downloads have no transfer
				fee.
				{options.pastIncludeNeedsAttention
					? ' Uploads pause when the balance runs out. Existing attachments remain available.'
					: null}
			</p>
		</div>
	)
	if (meters.length === 0) return chat
	return (
		<details
			data-credits-rate-card
			css={{
				...accountDisclosureCss,
				borderTop: `1px solid ${colors.border}`,
				paddingTop: `clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
				minWidth: 0,
				maxWidth: '100%',
			}}
		>
			<summary>How credits are charged</summary>
			<p
				data-credits-rate-card-path
				css={{
					margin: `0 0 ${spacing.sm}`,
					fontSize: typography.fontSize.sm,
					color: colors.textMuted,
					textWrap: 'pretty' as const,
					overflowWrap: 'anywhere' as const,
					maxWidth: '100%',
				}}
			>
				Compute within the monthly include is free. Past it, credits pay these
				rates until they run out. Then usage beyond your included amount stops.
			</p>
			{/* Narrow viewports: one stacked card per meter (no page blow-out). */}
			<ul
				data-credits-rate-card-stack
				aria-label="Credit debit rates and usage this period"
				css={debitRateStackCss}
			>
				{meters.map((meter) => {
					const barPercent = includeBarPercent(meter.percentOfInclude)
					const attention =
						options.pastIncludeNeedsAttention && meter.pastInclude > 0
					return (
						<li
							key={meter.meter}
							data-credits-debit-meter={meter.meter}
							css={debitRateStackItemCss}
						>
							<div css={debitRateMeterCellCss}>
								<span>{meter.label}</span>
								{renderIncludeBar({ barPercent, attention })}
							</div>
							<p css={debitRateStackRateCss}>{meter.unitRateLabel}</p>
							<dl css={debitRateStackFactsCss}>
								{stackFacts(meter).map((fact) => (
									<div key={fact.label} css={debitRateStackFactCss}>
										<dt css={debitRateStackFactLabelCss}>{fact.label}</dt>
										<dd css={debitRateStackFactValueCss}>{fact.value}</dd>
									</div>
								))}
							</dl>
						</li>
					)
				})}
			</ul>
			{/* Wider viewports: readable multi-column table. */}
			<div css={debitRateTableScrollCss}>
				<Table
					aria-label="Credit debit rates and usage this period"
					css={{ '& th, & td': { verticalAlign: 'middle' } }}
				>
					<thead>
						<tr>
							<th scope="col">Meter</th>
							<th scope="col">Unit rate</th>
							<th scope="col" css={debitRateNumericCss}>
								Monthly include
							</th>
							<th scope="col" css={debitRateNumericCss}>
								Used this period
							</th>
							<th scope="col" css={debitRateNumericCss}>
								Past include
							</th>
							<th scope="col" css={debitRateNumericCss}>
								Est. credits this period
							</th>
						</tr>
					</thead>
					<tbody>
						{meters.map((meter) => {
							const barPercent = includeBarPercent(meter.percentOfInclude)
							const attention =
								options.pastIncludeNeedsAttention && meter.pastInclude > 0
							return (
								<tr key={meter.meter} data-credits-debit-meter={meter.meter}>
									<th scope="row">
										<div css={debitRateMeterCellCss}>
											<span>{meter.label}</span>
											{renderIncludeBar({ barPercent, attention })}
										</div>
									</th>
									<td>{meter.unitRateLabel}</td>
									<td css={debitRateNumericCss}>
										{formatIntegerNumber(meter.include)}
									</td>
									<td css={debitRateNumericCss}>
										{formatIntegerNumber(meter.used)}
									</td>
									<td css={debitRateNumericCss}>
										{formatIntegerNumber(meter.pastInclude)}
									</td>
									<td css={debitRateNumericCss}>
										{formatLedgerMicroUsd(meter.estCreditsMicroUsd)}
									</td>
								</tr>
							)
						})}
					</tbody>
				</Table>
			</div>
			{chat}
		</details>
	)
}

function stackFacts(meter: AccountCreditsDebitMeter) {
	return [
		{ label: 'Monthly include', value: formatIntegerNumber(meter.include) },
		{ label: 'Used this period', value: formatIntegerNumber(meter.used) },
		{ label: 'Past include', value: formatIntegerNumber(meter.pastInclude) },
		{
			label: 'Est. credits this period',
			value: formatLedgerMicroUsd(meter.estCreditsMicroUsd),
		},
	]
}

function renderIncludeBar(input: { barPercent: number; attention: boolean }) {
	return (
		<div aria-hidden="true" css={debitRateBarTrackCss}>
			<div
				css={{
					...debitRateBarFillCss,
					width: `${input.barPercent}%`,
					background: input.attention ? chartColor.amber : chartColor.blue,
				}}
			/>
		</div>
	)
}

const debitRateStackCss: CSSObject = {
	display: 'none',
	margin: 0,
	padding: 0,
	listStyle: 'none' as const,
	gap: spacing.md,
	minWidth: 0,
	maxWidth: '100%',
	[mq.mobile]: {
		display: 'grid',
	},
}

const debitRateStackItemCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	minWidth: 0,
	paddingBottom: spacing.md,
	borderBottom: `1px solid ${colors.border}`,
	'&:last-child': {
		paddingBottom: 0,
		borderBottom: 'none',
	},
}

const debitRateStackRateCss: CSSObject = {
	margin: 0,
	fontSize: typography.fontSize.sm,
	color: colors.text,
	overflowWrap: 'anywhere' as const,
}

const debitRateStackFactsCss: CSSObject = {
	margin: 0,
	display: 'grid',
	gap: spacing.xs,
	minWidth: 0,
}

const debitRateStackFactCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) auto',
	gap: spacing.sm,
	alignItems: 'baseline' as const,
	minWidth: 0,
}

const debitRateStackFactLabelCss: CSSObject = {
	margin: 0,
	fontSize: typography.fontSize.sm,
	color: colors.textMuted,
	minWidth: 0,
}

const debitRateStackFactValueCss: CSSObject = {
	margin: 0,
	fontSize: typography.fontSize.sm,
	fontVariantNumeric: 'tabular-nums' as const,
	color: colors.text,
	textAlign: 'end' as const,
	whiteSpace: 'nowrap' as const,
}

const debitRateTableScrollCss: CSSObject = {
	display: 'block',
	minWidth: 0,
	maxWidth: '100%',
	overflowX: 'auto' as const,
	[mq.mobile]: {
		display: 'none',
	},
}

const debitRateNumericCss: CSSObject = {
	textAlign: 'end' as const,
	fontVariantNumeric: 'tabular-nums' as const,
	whiteSpace: 'nowrap' as const,
}

const debitRateMeterCellCss: CSSObject = {
	display: 'grid',
	gap: spacing.xs,
	minWidth: 0,
	fontWeight: typography.fontWeight.semibold,
	color: colors.text,
}

const debitRateBarTrackCss: CSSObject = {
	height: '8px',
	borderRadius: radius.md,
	background: colors.border,
	overflow: 'hidden',
	width: '100%',
	maxWidth: '10rem',
	[mq.mobile]: {
		maxWidth: 'none',
	},
}

const debitRateBarFillCss: CSSObject = {
	height: '100%',
}
