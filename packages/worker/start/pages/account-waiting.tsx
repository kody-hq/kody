/** @jsxImportSource @emotion/react */
import { useQuery } from '@tanstack/react-query'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { createPageQuery } from '../page-query.ts'
import { loadWaitingStatus } from '#start/server/account-collections'
import { Button } from '../components/button.tsx'
import {
	usePendingInviteActions,
	renderPendingInviteActions,
	type PendingInviteActions,
} from './pending-invite-actions.tsx'
import { approvalBundlePath } from '#universal/approval-bundles.ts'
import {
	formatTimestamp,
	formatTimestampDate,
} from '../components/local-timestamp.tsx'
import { recordWaitingClick } from '#start/server/account-mutations'
import { SiteLink } from '../components/site-link.tsx'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'

import type { AccountWaitingLoaderData } from '#universal/loader-data.ts'
import { relocateAccountHref } from '#universal/org-pages.ts'
import { getAccentCalloutCss } from '#universal/styles/style-primitives.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { sortWaitingItems, type WaitingSeverity } from '#universal/waiting.ts'
import {
	AccountManagementPanel,
	AccountManagementMessage,
	AccountManagementShell,
	AccountPageHeader,
	noticeCardCss,
} from './account-management-components.tsx'

const severityAccent: Record<WaitingSeverity, string> = {
	block: colors.danger,
	degraded: colors.primary,
	setup: colors.border,
}

const waitingStatusQuery = createPageQuery(
	'loadWaitingStatus',
	loadWaitingStatus,
	{
		staleTime: 10_000,
	},
)

export function AccountWaitingPage({
	payload: initialPayload,
	currentHref,
}: {
	payload: AccountWaitingLoaderData
	currentHref: string
}) {
	const inviteActions = usePendingInviteActions()
	const { actorKey, orgSlug } = useMatchedPageScope()
	const status = useQuery({
		...waitingStatusQuery(actorKey, { orgSlug: orgSlug ?? '' }),
		enabled: orgSlug !== null,
		retry: false,
	})
	const data = status.data?.length
		? {
				...initialPayload,
				items: sortWaitingItems([...initialPayload.items, ...status.data]),
			}
		: initialPayload
	const checkedStatus = orgSlug === null || status.isSuccess

	return (
		<AccountManagementShell
			layout="list"
			currentHref={currentHref}
			busy={false}
		>
			<AccountPageHeader
				entity="waiting"
				title="Waiting"
				description="Things that need you."
				currentHref={currentHref}
			/>

			{inviteActions.message ? (
				<AccountManagementMessage tone={inviteActions.tone}>
					{inviteActions.message}
				</AccountManagementMessage>
			) : null}
			{orgSlug && data.approvalLinks.length ? (
				<AccountManagementPanel title="Recent approval requests">
					{data.approvalLinks.map((link) => (
						<div
							key={link.id}
							css={{
								display: 'grid',
								gap: spacing.xs,
								overflowWrap: 'anywhere',
							}}
						>
							<SiteLink
								href={approvalBundlePath({ orgSlug, bundleId: link.id })}
							>
								Review approvals from {formatTimestamp(link.createdAt)}
							</SiteLink>
							{link.note ? (
								<span css={{ color: colors.textMuted }}>
									Agent note “{link.note}”
								</span>
							) : null}
						</div>
					))}
				</AccountManagementPanel>
			) : null}
			{renderWaitingBody(
				data,
				currentHref,
				orgSlug,
				inviteActions,
				checkedStatus,
			)}
			{status.isError ? (
				<AccountManagementMessage tone="error">
					Some reminders could not load.
				</AccountManagementMessage>
			) : null}
			{!checkedStatus &&
			!status.isError &&
			data.items.length === 0 &&
			data.invites.length === 0 ? (
				<LoadingIndicator label="Checking for more reminders" />
			) : null}
		</AccountManagementShell>
	)
}

function renderWaitingBody(
	data: AccountWaitingLoaderData,
	currentHref: string,
	orgSlug: string | null,
	inviteActions: PendingInviteActions,
	checkedStatus: boolean,
) {
	const items = data.items
	if (items.length === 0 && data.invites.length === 0) {
		if (!checkedStatus || data.approvalLinks.length) return null
		return (
			<AccountManagementPanel
				title="Nothing is waiting on you"
				description="Connections are healthy, no invites are waiting, and no publishes or grants need a click."
			>
				<p css={{ margin: 0, color: colors.textMuted }}>
					<SiteLink
						href={relocateAccountHref('/account/activity', currentHref)}
					>
						Activity
					</SiteLink>{' '}
					is run history.{' '}
					<SiteLink href={relocateAccountHref('/account/email', currentHref)}>
						Email
					</SiteLink>{' '}
					is your mailbox.
				</p>
			</AccountManagementPanel>
		)
	}

	return (
		<div
			css={{
				display: 'grid',
				gap: spacing.md,
			}}
		>
			{data.invites.map((invite) => (
				<section
					key={`invite:${invite.source}:${invite.id}`}
					data-testid="waiting-invite"
					css={{
						...noticeCardCss,
						...getAccentCalloutCss({ accentColor: colors.primary }),
					}}
				>
					<h2
						css={{
							margin: 0,
							fontSize: '1.05rem',
							fontWeight: 700,
							letterSpacing: '-0.01em',
							lineHeight: 1.3,
						}}
					>
						{invite.label}
					</h2>
					<p
						css={{
							margin: 0,
							color: colors.textMuted,
							fontSize: '0.95rem',
							lineHeight: 1.5,
						}}
					>
						Invite from {invite.orgDisplayName?.trim() || `@${invite.orgSlug}`}{' '}
						· Expires {formatTimestampDate(invite.expiresAt)}
					</p>
					{renderPendingInviteActions(invite, inviteActions)}
				</section>
			))}
			{items.map((item) => (
				<section
					key={item.id}
					data-testid={`waiting-item-${item.kind}`}
					css={{
						...noticeCardCss,
						...getAccentCalloutCss({
							accentColor: severityAccent[item.severity],
						}),
					}}
				>
					<h2
						css={{
							margin: 0,
							fontSize: '1.05rem',
							fontWeight: 700,
							letterSpacing: '-0.01em',
							lineHeight: 1.3,
						}}
					>
						{item.title}
					</h2>
					<p
						css={{
							margin: 0,
							color: colors.textMuted,
							fontSize: '0.95rem',
							lineHeight: 1.5,
						}}
					>
						{item.why}
					</p>
					<Button
						href={relocateAccountHref(item.href, currentHref)}
						onClick={() => {
							void recordWaitingClick({
								data: {
									cardId: item.id,
									orgSlug: orgSlug ?? undefined,
								},
							}).catch(() => {})
						}}
						variant="primary"
						css={{ width: 'fit-content', textDecoration: 'none' }}
					>
						{item.doLabel}
					</Button>
				</section>
			))}
		</div>
	)
}
