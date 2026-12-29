/** @jsxImportSource @emotion/react */
import { formatCents, formatMicroUsd } from '#universal/credits.ts'
import type { CreditBalances } from '#universal/loader-data.ts'
import { descriptionCss } from '#universal/styles/style-primitives.ts'
import { MetadataGrid } from './account-management-components.tsx'
import { allowanceCopy, creditLimitCopy } from './usage-credit-copy.ts'

export function UsageCreditBalances({
	balances,
	prepaidMicroUsd,
}: {
	balances?: CreditBalances
	prepaidMicroUsd: number
}) {
	return (
		<>
			<MetadataGrid
				items={[
					{
						label: 'Included credit this month',
						value: balances
							? `${formatCents(balances.remainingCents)} of ${formatCents(balances.allowanceCents)} remaining`
							: 'Pending launch',
					},
					{
						label: 'Purchased and other credit',
						value: formatMicroUsd(balances?.prepaidMicroUsd ?? prepaidMicroUsd),
					},
				]}
			/>
			<p css={descriptionCss}>
				{balances
					? 'Unused included credit expires at the end of each UTC month.'
					: allowanceCopy}
			</p>
			<p css={descriptionCss}>
				Usage spends included credit first. Each UTC month starts with the full
				allowance. Purchased and other credit carries forward.
			</p>
			<p css={descriptionCss}>{creditLimitCopy}</p>
		</>
	)
}
