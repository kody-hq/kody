/** @jsxImportSource @emotion/react */
import { monthlyAllowanceCopy } from '#universal/public-pricing-copy.ts'
import { formatIntegerNumber } from '#client/charts/chart-theme.ts'
import { formatCents, formatMicroUsd } from '#universal/credits.ts'
import type { CreditBalances } from '#universal/loader-data.ts'
import { descriptionCss } from '#universal/styles/style-primitives.ts'
import { MetadataGrid } from './account-management-components.tsx'
import {
	creditLimitCopy,
	formatRunCredits,
	runCopy,
	runRate,
} from './usage-credit-copy.ts'

export function UsageCreditBalances({
	balances,
	monthlyRuns,
	prepaidMicroUsd,
}: {
	balances?: CreditBalances
	monthlyRuns?: number
	prepaidMicroUsd: number
}) {
	return (
		<div data-app-price css={{ display: 'contents' }}>
			<MetadataGrid
				items={[
					{
						label: 'Included credit this month',
						value: balances
							? `${formatCents(balances.remainingCents)} of ${formatCents(balances.allowanceCents)} remaining`
							: 'Unavailable',
					},
					{
						label: 'Purchased and other credit',
						value: formatMicroUsd(balances?.prepaidMicroUsd ?? prepaidMicroUsd),
					},
					{
						label: 'Runs',
						value:
							monthlyRuns === undefined ? (
								runRate
							) : (
								<>
									{formatIntegerNumber(monthlyRuns)} this month ·{' '}
									{formatRunCredits(monthlyRuns)}
									<div css={descriptionCss}>{runRate}</div>
								</>
							),
					},
				]}
			/>
			<p css={descriptionCss}>
				{balances
					? 'Unused included credit expires at the end of each month.'
					: monthlyAllowanceCopy}
			</p>
			<p css={descriptionCss}>
				Usage spends included credit first. Each month starts with the full
				allowance. Purchased and other credit carries forward.
			</p>
			<p css={descriptionCss}>{runCopy}</p>
			<p css={descriptionCss}>{creditLimitCopy}</p>
		</div>
	)
}
