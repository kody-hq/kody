import { css, type TokenamiProperties } from '@tokenami/css'
import { Table } from '../components/table.tsx'

import { chartColor, formatIntegerNumber } from '#client/charts/chart-theme.ts'
import { accountDisclosureCss } from './account-management-components.tsx'
import { formatLedgerMicroUsd } from '#universal/credits.ts'
import type { AccountCreditsDebitMeter } from '#universal/loader-data.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { includeBarPercent } from '#universal/usage-presentation.ts'

/** Collapsed rate card for monthly compute in the usage page's Credits section. */
export function renderCreditsDebitRateCard(
	meters: Array<AccountCreditsDebitMeter>,
	options: { pastIncludeNeedsAttention: boolean },
) {
	if (meters.length === 0) return null
	return (
		<details
			data-credits-rate-card
			{...css(accountDisclosureCss, {
				'--border-top': `1px solid ${colors.border}`,
				'--padding-top': `clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
				'--min-width': '0',
				'--max-width': '100%',
			})}
		>
			<summary>How credits are charged</summary>
			<p
				data-credits-rate-card-path
				{...css({
					'--margin': `0 0 ${spacing.sm}`,
					'--font-size': typography.fontSize.sm,
					'--color': colors.textMuted,
					'--text-wrap': 'pretty',
					'--overflow-wrap': 'anywhere',
					'--max-width': '100%',
				})}
			>
				Usage within the monthly include is free. Past it, credits pay these
				rates until they run out. Then usage beyond your included amount stops.
			</p>
			{/* Narrow viewports: one stacked card per meter (no page blow-out). */}
			<ul
				data-credits-rate-card-stack
				aria-label="Credit debit rates and usage this period"
				{...css(debitRateStackCss)}
			>
				{meters.map((meter) => {
					const barPercent = includeBarPercent(meter.percentOfInclude)
					const attention =
						options.pastIncludeNeedsAttention && meter.pastInclude > 0
					return (
						<li
							key={meter.meter}
							data-credits-debit-meter={meter.meter}
							className={debitRateStackItemClass}
						>
							<div className={debitRateMeterCellClass}>
								<span>{meter.label}</span>
								{renderIncludeBar({ barPercent, attention })}
							</div>
							<p className={debitRateStackRateClass}>{meter.unitRateLabel}</p>
							<dl className={debitRateStackFactsClass}>
								{stackFacts(meter).map((fact) => (
									<div key={fact.label} className={debitRateStackFactClass}>
										<dt className={debitRateStackFactLabelClass}>
											{fact.label}
										</dt>
										<dd className={debitRateStackFactValueClass}>
											{fact.value}
										</dd>
									</div>
								))}
							</dl>
						</li>
					)
				})}
			</ul>
			{/* Wider viewports: readable multi-column table. */}
			<div {...css(debitRateTableScrollCss)}>
				<Table
					aria-label="Credit debit rates and usage this period"
					{...css({ '--{&_th,&_td}_vertical-align': 'middle' })}
				>
					<thead>
						<tr>
							<th scope="col">Meter</th>
							<th scope="col">Unit rate</th>
							<th scope="col" className={debitRateNumericClass}>
								Monthly include
							</th>
							<th scope="col" className={debitRateNumericClass}>
								Used this period
							</th>
							<th scope="col" className={debitRateNumericClass}>
								Past include
							</th>
							<th scope="col" className={debitRateNumericClass}>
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
										<div className={debitRateMeterCellClass}>
											<span>{meter.label}</span>
											{renderIncludeBar({ barPercent, attention })}
										</div>
									</th>
									<td>{meter.unitRateLabel}</td>
									<td className={debitRateNumericClass}>
										{formatIntegerNumber(meter.include)}
									</td>
									<td className={debitRateNumericClass}>
										{formatIntegerNumber(meter.used)}
									</td>
									<td className={debitRateNumericClass}>
										{formatIntegerNumber(meter.pastInclude)}
									</td>
									<td className={debitRateNumericClass}>
										{formatLedgerMicroUsd(meter.estCreditsMicroUsd)}
									</td>
								</tr>
							)
						})}
					</tbody>
				</Table>
			</div>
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
		<div aria-hidden="true" {...css(debitRateBarTrackCss)}>
			<div
				{...css(debitRateBarFillCss, {
					'--width': `${input.barPercent}%`,
					'--background': input.attention ? chartColor.amber : chartColor.blue,
				})}
			/>
		</div>
	)
}

const debitRateStackCss: TokenamiProperties = {
	'--display': 'none',
	'--margin': 0,
	'--padding': 0,
	'--list-style': 'none',
	'--gap': spacing.md,
	'--min-width': '0',
	'--max-width': '100%',
	'--mobile_display': 'grid',
}

const [debitRateStackItemClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
	'--min-width': '0',
	'--padding-bottom': 'var(--space_md)',
	'--border-bottom': '1px solid var(--color_border)',
	'--last-child_padding-bottom': 0,
	'--last-child_border-bottom': 'none',
})()

const [debitRateStackRateClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_sm)',
	'--color': 'var(--color_text)',
	'--overflow-wrap': 'anywhere',
})()

const [debitRateStackFactsClass] = css.compose({
	'--margin': 0,
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--min-width': '0',
})()

const [debitRateStackFactClass] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr) auto',
	'--gap': 'var(--space_sm)',
	'--align-items': 'baseline',
	'--min-width': '0',
})()

const [debitRateStackFactLabelClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_sm)',
	'--color': 'var(--color_text-muted)',
	'--min-width': '0',
})()

const [debitRateStackFactValueClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_sm)',
	'--font-variant-numeric': 'tabular-nums',
	'--color': 'var(--color_text)',
	'--text-align': 'end',
	'--white-space': 'nowrap',
})()

const debitRateTableScrollCss: TokenamiProperties = {
	'--display': 'block',
	'--min-width': '0',
	'--max-width': '100%',
	'--overflow-x': 'auto',
	'--mobile_display': 'none',
}

const [debitRateNumericClass] = css.compose({
	'--text-align': 'end',
	'--font-variant-numeric': 'tabular-nums',
	'--white-space': 'nowrap',
})()

const [debitRateMeterCellClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--min-width': '0',
	'--font-weight': 'var(--weight_semibold)',
	'--color': 'var(--color_text)',
})()

const debitRateBarTrackCss: TokenamiProperties = {
	'--height': '8px',
	'--border-radius': radius.md,
	'--background': colors.border,
	'--overflow': 'hidden',
	'--width': '100%',
	'--max-width': '10rem',
	'--mobile_max-width': 'none',
}

const debitRateBarFillCss: TokenamiProperties = { '--height': '100%' }
