/** @jsxImportSource @emotion/react */
import { useQuery } from '@tanstack/react-query'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { createPageQuery } from '../page-query.ts'
import { loadInboxStatus } from '#start/server/account-collections'
import { usePendingInviteActions } from './pending-invite-actions.tsx'
import { approvalBundlePath } from '#universal/approval-bundles.ts'
import { formatTimestamp } from '../components/local-timestamp.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import type { PersonWaitingLoaderData } from '#universal/loader-data.ts'
import { routes } from '#universal/routes.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { sortWaitingItems } from '#universal/waiting.ts'
import {
	AccountManagementPanel,
	AccountManagementMessage,
	AccountManagementShell,
	AccountPageHeader,
} from './account-management-components.tsx'
import { renderWaitingBody } from './account-waiting.tsx'

const statusQuery = createPageQuery('loadInboxStatus', loadInboxStatus, {
	staleTime: 10_000,
})

/** What needs the person in every workspace, so nobody opens each to check. */
export function AccountInboxPage({
	payload,
	currentHref,
}: {
	payload: PersonWaitingLoaderData
	currentHref: string
}) {
	const { actorKey } = useMatchedPageScope()
	const inviteActions = usePendingInviteActions()
	const status = useQuery({ ...statusQuery(actorKey, {}), retry: false })
	const workspaces = payload.workspaces
		.map((workspace) => ({
			...workspace,
			items: sortWaitingItems([
				...workspace.items,
				...(status.data?.find((entry) => entry.slug === workspace.slug)
					?.items ?? []),
			]),
		}))
		.filter(
			(workspace) =>
				workspace.items.length ||
				workspace.approvals.length ||
				workspace.incomplete,
		)
	const empty = workspaces.length === 0 && payload.invites.length === 0

	return (
		<AccountManagementShell
			layout="list"
			currentHref={currentHref}
			busy={false}
		>
			<AccountPageHeader
				entity="waiting"
				title="Inbox"
				description="Things that need you, across your workspaces."
				currentHref={currentHref}
			/>
			{inviteActions.message ? (
				<AccountManagementMessage tone={inviteActions.tone}>
					{inviteActions.message}
				</AccountManagementMessage>
			) : null}
			{renderWaitingBody(
				{ ok: true, items: [], invites: payload.invites },
				currentHref,
				null,
				inviteActions,
				false,
			)}
			{workspaces.map((workspace) => (
				<section
					key={workspace.slug}
					data-testid="waiting-workspace"
					aria-labelledby={`waiting-${workspace.slug}`}
					css={{ display: 'grid', gap: spacing.md }}
				>
					<h2
						id={`waiting-${workspace.slug}`}
						css={{
							margin: 0,
							fontSize: '0.8rem',
							fontWeight: 600,
							letterSpacing: '0.04em',
							textTransform: 'uppercase',
							color: colors.textMuted,
						}}
					>
						<SiteLink
							href={routes.orgWaiting.href({ orgSlug: workspace.slug })}
							css={{ color: 'inherit', textDecoration: 'none' }}
						>
							{workspace.personal
								? 'Personal'
								: workspace.displayName?.trim() || `@${workspace.slug}`}
						</SiteLink>
					</h2>
					{workspace.incomplete ? (
						<AccountManagementMessage tone="error" inline>
							Some of this workspace could not load. Open its Waiting page to
							see everything.
						</AccountManagementMessage>
					) : null}
					{workspace.approvals.length ? (
						<AccountManagementPanel title="Recent approval requests">
							{workspace.approvals.map((link) => (
								<div
									key={link.id}
									css={{
										display: 'grid',
										gap: spacing.xs,
										overflowWrap: 'anywhere',
									}}
								>
									<SiteLink
										href={approvalBundlePath({
											orgSlug: workspace.slug,
											bundleId: link.id,
										})}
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
							{workspace.moreApprovals ? (
								<SiteLink
									href={routes.orgWaiting.href({ orgSlug: workspace.slug })}
								>
									Show older requests
								</SiteLink>
							) : null}
						</AccountManagementPanel>
					) : null}
					{renderWaitingBody(
						{ ok: true, items: workspace.items, invites: [] },
						currentHref,
						workspace.slug,
						inviteActions,
						false,
					)}
				</section>
			))}
			{status.isError ? (
				<AccountManagementMessage tone="error">
					Some reminders could not load.
				</AccountManagementMessage>
			) : null}
			{empty && status.isSuccess ? (
				<AccountManagementPanel
					title="Nothing is waiting on you"
					description="Across your workspaces, connections are healthy, no invites are waiting, and no publishes or grants need a click."
				/>
			) : null}
			{empty && status.isPending ? (
				<LoadingIndicator label="Checking for more reminders" />
			) : null}
		</AccountManagementShell>
	)
}
