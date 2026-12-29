/** @jsxImportSource @emotion/react */
import { UsageCreditControls } from './usage-credit-controls.tsx'
import { TextLink } from '../components/text-link.tsx'
import { Button } from '../components/button.tsx'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { css } from '@emotion/react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { formatTimestamp } from '../components/local-timestamp.tsx'
import {
	AccountManagementMessage,
	AccountManagementPanel,
	AccountManagementShell,
	AccountPageHeader,
	MetadataGrid,
} from './account-management-components.tsx'
import { RecordTable } from './record-table.tsx'
import {
	formatEstimatedCreditMicroUsd,
	formatLedgerAmount,
	formatLedgerMicroUsd,
} from '#universal/credits.ts'
import type {
	OrgCreditsBudget,
	OrgCreditsLedgerEntry,
	OrgCreditsLoaderData,
} from '#universal/loader-data.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { descriptionCss } from '#universal/styles/style-primitives.ts'
import { loadCreditsPage } from '#start/server/org-credits'

export function formatBudgetLine(budget: OrgCreditsBudget) {
	const limit = formatEstimatedCreditMicroUsd(budget.budgetMicroUsd)
	return budget.spentMicroUsd === null
		? `${limit} per month (spend unavailable right now)`
		: `${formatEstimatedCreditMicroUsd(budget.spentMicroUsd)} of ${limit} spent this month`
}

function yourBudgetValue(data: OrgCreditsLoaderData) {
	const yours = data.budgets.yours
	if (!yours) return 'No monthly budget applies to you.'
	const source =
		yours.source === 'individual' ? 'set for you' : 'the organization default'
	return `${formatBudgetLine(yours)} (${source})`
}

function renderBudgets(data: OrgCreditsLoaderData) {
	const orgBudgets = data.budgets.org
	const items = [{ label: 'Your monthly budget', value: yourBudgetValue(data) }]
	if (orgBudgets) {
		items.push(
			{
				label: 'Default per-person budget',
				value:
					orgBudgets.defaultUserBudgetMicroUsd === null
						? 'None'
						: `${formatEstimatedCreditMicroUsd(orgBudgets.defaultUserBudgetMicroUsd)} per month`,
			},
			{
				label: 'Automation budget',
				value: orgBudgets.automation
					? formatBudgetLine(orgBudgets.automation)
					: 'None',
			},
		)
	}
	return (
		<AccountManagementPanel
			title="Budgets"
			description={`Monthly caps on credits spent beyond your included amount. Spend resets each UTC month (now ${data.budgets.month}).`}
		>
			<MetadataGrid items={items} />
		</AccountManagementPanel>
	)
}

function renderBalance(
	wallet: NonNullable<OrgCreditsLoaderData['wallet']>,
	usage: boolean,
) {
	return (
		<AccountManagementPanel
			title="Balance"
			description={
				usage
					? 'Each UTC month includes $5 in credits. Unused monthly credits expire. Usage costs 5 times tracked cost, including attributable Durable Object writes. When the allowance runs out, usage draws from prepaid credits and stops at zero. The monthly safety cap is $2,500 in credits. Contact us about Enterprise for a higher cap.'
					: wallet.creditsEligible
						? 'Your prepaid balance covers compute past the monthly include and Chat attachments.'
						: 'Credits pay for usage past the Pro monthly include. This organization is not on Pro, so the balance is kept until it is.'
			}
		>
			<p
				data-org-credits-balance
				css={css({
					margin: 0,
					fontSize: 'clamp(2rem, 4vw, 2.6rem)',
					fontWeight: 760,
					letterSpacing: '-0.02em',
					fontVariantNumeric: 'tabular-nums',
					color: wallet.balanceMicroUsd < 0 ? colors.error : colors.text,
				})}
			>
				{formatLedgerMicroUsd(wallet.balanceMicroUsd)}
			</p>
			{usage ? null : (
				<p css={css(descriptionCss)}>
					Auto-refill is {wallet.autoRefillEnabled ? 'on' : 'off'}.{' '}
					<TextLink href={wallet.manageHref}>
						Add credits or change auto-refill
					</TextLink>
				</p>
			)}
		</AccountManagementPanel>
	)
}

function renderLedgerTable(entries: Array<OrgCreditsLedgerEntry>) {
	return (
		<RecordTable
			ariaLabel="Credit ledger"
			scrollHeight="none"
			columns={[
				{ key: 'description', label: 'Entry', primary: true },
				{ key: 'type', label: 'Type' },
				{ key: 'date', label: 'Date' },
				{ key: 'amount', label: 'Amount', align: 'end' },
				{ key: 'balance', label: 'Balance after', align: 'end' },
			]}
			dataControls={{
				// A ledger reads newest first, and older entries load on demand.
				sorting: false,
				pageSize: false,
				visibilityKey: 'credit-ledger',
				exportName: 'credit-ledger',
			}}
			rows={entries.map((entry) => ({
				id: entry.id,
				cells: {
					description: (
						<span data-credits-ledger-kind={entry.kind}>
							{entry.description}
							{entry.detail ? (
								<span
									css={css({
										display: 'block',
										color: colors.textMuted,
										fontSize: '0.85em',
									})}
								>
									{entry.detail}
								</span>
							) : null}
						</span>
					),
					type: entry.typeLabel,
					date: formatTimestamp(entry.createdAt),
					amount: (
						<span
							css={css({
								color:
									entry.amountMicroUsd > 0 ? colors.primaryText : colors.text,
							})}
						>
							{formatLedgerAmount(entry.amountMicroUsd)}
						</span>
					),
					balance: formatLedgerMicroUsd(entry.balanceAfterMicroUsd),
				},
				values: {
					description: [entry.description, entry.detail]
						.filter(Boolean)
						.join(' · '),
					date: entry.createdAt,
					amount: entry.amountMicroUsd / 1_000_000,
					balance: entry.balanceAfterMicroUsd / 1_000_000,
				},
			}))}
		/>
	)
}

export function OrgCreditsPage({
	payload,
	currentHref,
	actorKey,
	orgSlug,
}: {
	payload: OrgCreditsLoaderData
	currentHref: string
	actorKey: string
	orgSlug: string
}) {
	const ledger = useInfiniteQuery({
		queryKey: [
			'orgCreditsLedger',
			actorKey,
			orgSlug,
			payload.ledger?.nextCursor ?? null,
		],
		initialPageParam: payload.ledger?.nextCursor ?? null,
		queryFn: async ({ pageParam, signal }) =>
			(await loadCreditsPage({ data: { orgSlug, cursor: pageParam }, signal }))
				.payload,
		getNextPageParam: (page) => page.ledger?.nextCursor ?? undefined,
		staleTime: 10_000,
		enabled: false,
	})
	const entries = [
		...(payload.ledger?.entries ?? []),
		...(ledger.data?.pages.flatMap((page) => page.ledger?.entries ?? []) ?? []),
	]
	const hasOlder = ledger.data
		? ledger.hasNextPage
		: Boolean(payload.ledger?.nextCursor)
	return (
		<AccountManagementShell layout="detail" currentHref={currentHref}>
			<AccountPageHeader
				entity="credits"
				title="Credits"
				description="Credit balance, budgets, and every credit added or spent."
				currentHref={currentHref}
			/>
			{payload.wallet
				? renderBalance(payload.wallet, !!payload.usageControls)
				: null}
			{payload.usageControls ? (
				<UsageCreditControls
					key={JSON.stringify([
						actorKey,
						orgSlug,
						payload.usageControls.version,
						payload.usageControls.checkoutVersion,
						payload.usageControls.checkoutCents,
					])}
					actorKey={actorKey}
					orgSlug={orgSlug}
					controls={payload.usageControls}
				/>
			) : null}
			{renderBudgets(payload)}
			{payload.access === 'member' ? (
				<p css={descriptionCss} data-org-credits-member-note>
					Owners and billing admins see the balance and ledger.
				</p>
			) : null}
			{payload.ledger && payload.wallet ? (
				<AccountManagementPanel
					title="Ledger"
					description="Every change to the balance, newest first: purchases, auto-refills, grants, and usage charges."
				>
					{entries.length === 0 ? (
						<p css={descriptionCss}>No credit activity yet.</p>
					) : (
						renderLedgerTable(entries)
					)}
					{ledger.error ? (
						<AccountManagementMessage tone="error">
							{ledger.error.message}
						</AccountManagementMessage>
					) : null}
					<div
						css={{
							display: 'flex',
							flexWrap: 'wrap',
							gap: spacing.md,
							alignItems: 'center',
						}}
					>
						{hasOlder ? (
							<Button
								type="button"
								disabled={ledger.isFetchingNextPage}
								data-org-credits-load-older
								variant="secondary"
								onClick={() => void ledger.fetchNextPage()}
							>
								{ledger.isFetchingNextPage ? (
									<LoadingIndicator inline label="Loading…" />
								) : (
									'Load older'
								)}
							</Button>
						) : null}
						<TextLink href={payload.wallet.whereItWentHref}>
							See which packages used credits this month
						</TextLink>
					</div>
				</AccountManagementPanel>
			) : null}
		</AccountManagementShell>
	)
}
