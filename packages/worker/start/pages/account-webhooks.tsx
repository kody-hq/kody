/** @jsxImportSource @emotion/react */
import { TextLink } from '../components/text-link.tsx'
import {
	AccountManagementShell,
	AccountPageHeader,
} from './account-management-components.tsx'
import { RecordTable, recordCellClamp } from './record-table.tsx'
import {
	buildPackageWebhooksHref,
	webhookDeclaredCount,
	webhookModeLabel,
	webhookStatusColor,
	webhookStatusLabel,
	webhookVerificationLabel,
	webhooksDocHref,
} from '#client/routes/webhooks-shared.ts'
import type { AccountWebhooksLoaderData } from '#universal/loader-data.ts'
import { colors } from '#universal/styles/tokens.ts'

const clampedCellCss = recordCellClamp(28)

/**
 * `/account/webhooks` — a thin cross-package index. Each row deep-links into
 * the owning package's settings, where the owner mints, reveals, copies,
 * rotates, and disables the URL. Nothing here carries or mutates a credential.
 */
export function AccountWebhooksPage({
	payload,
	currentHref,
}: {
	payload: AccountWebhooksLoaderData
	currentHref: string
}) {
	const { webhooks } = payload

	const mintedCount = webhooks.filter((webhook) => webhook.minted).length

	return (
		<AccountManagementShell
			layout="list"
			currentHref={currentHref}
			busy={false}
		>
			<AccountPageHeader
				entity="webhooks"
				title="Webhooks"
				description="Inbound webhooks your packages declare. Open one to manage its URL in that package's settings."
				currentHref={currentHref}
			/>

			<RecordTable
				mode="none"
				ariaLabel="Webhooks"
				countLabel={
					webhooks.length > 0
						? `${webhookDeclaredCount(webhooks)} declared · ${mintedCount} minted`
						: undefined
				}
				emptyLabel="No package declares a webhook yet. Add one under kody.webhooks in a package manifest and publish it."
				emptyAction={
					// With rows, an empty table means the search matched nothing.
					webhooks.length === 0 ? (
						<TextLink href={webhooksDocHref}>Inbound webhooks docs</TextLink>
					) : undefined
				}
				columns={[
					{ key: 'name', label: 'Webhook', primary: true },
					{ key: 'package', label: 'Package' },
					{ key: 'status', label: 'Status' },
					{ key: 'mode', label: 'Mode' },
					{ key: 'verification', label: 'Verification' },
				]}
				dataControls={{
					search: { label: 'Search webhooks' },
					visibilityKey: 'webhooks',
					exportName: 'webhooks',
				}}
				rows={webhooks.map((webhook) => ({
					id: webhook.id,
					href: buildPackageWebhooksHref({
						packageName: webhook.packageName,
						kodyId: webhook.packageKodyId,
						webhookName: webhook.name,
						endpointId: webhook.endpointId,
					}),
					cells: {
						name: <span css={clampedCellCss}>{webhook.name}</span>,
						package: <span css={clampedCellCss}>{webhook.packageName}</span>,
						status: (
							<span css={{ color: webhookStatusColor(webhook) }}>
								{webhookStatusLabel(webhook)}
							</span>
						),
						mode: <span css={clampedCellCss}>{webhookModeLabel(webhook)}</span>,
						verification: (
							<span css={clampedCellCss}>
								{webhookVerificationLabel(webhook)}
							</span>
						),
					},
					values: {
						name: webhook.name,
						package: webhook.packageName,
						status: webhookStatusLabel(webhook),
						mode: webhookModeLabel(webhook),
						verification: webhookVerificationLabel(webhook),
					},
				}))}
			/>

			{/* The empty state already carries the declaration hint and docs. */}
			{webhooks.length > 0 ? (
				<p css={{ color: colors.textMuted, margin: 0 }}>
					Each name in <code>package.json#kody.webhooks</code> binds one export.{' '}
					<TextLink href={webhooksDocHref}>Inbound webhooks docs</TextLink>
				</p>
			) : null}
		</AccountManagementShell>
	)
}
