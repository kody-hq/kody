import { css } from '@tokenami/css'
import { parseListingOwnerUsername } from '#universal/community-links.ts'
import { Button } from '../components/button.tsx'
import {
	approvePackagePublish,
	checkPackagePublishCommit,
} from '#start/server/package-mutations'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { ErrorAgentPromptButton } from '../components/error-agent-prompt-button.tsx'
import { buildHumanApprovalErrorAgentPrompt } from '#universal/error-agent-prompt-presets.ts'
import { usePackageMutation } from '../package-mutation.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import { useState, useRef, type ReactNode } from 'react'
import { shortCommunityCommit } from '#universal/community-display.ts'
import { useRouter } from '@tanstack/react-router'

import {
	AccountManagementMessage,
	AccountManagementShell,
	AccountPageHeader,
	IdValue,
	MetadataGrid,
	accountDisclosureCss,
} from './account-management-components.tsx'
import { getAccentCalloutCss } from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import type {
	AccountPackageListingBehindHint,
	AccountPackageApprovePublishLoaderData,
} from '#universal/loader-data.ts'
import { routes } from '#universal/routes.ts'
import {
	PublishChecksPanel,
	usePublishCommitChecks,
} from './account-package-publish-checks.tsx'
import { PublishDiffList } from '../components/publish-diff-list.tsx'
function approvePublishDetailItems(
	payload: AccountPackageApprovePublishLoaderData,
) {
	const items: Array<{ label: string; value: ReactNode }> = []
	// Title already names the short public commit when nothing is pending,
	// do not repeat it in the metadata grid.
	if (payload.alreadyPublished || !payload.pendingCommit) {
		return items
	}
	items.push(
		{
			label: 'Current published commit',
			value: payload.publishedCommit ? (
				<IdValue value={payload.publishedCommit} label="published commit" />
			) : (
				'None'
			),
		},
		{
			label: payload.package.lockedAt
				? 'Commit in merge request'
				: payload.pendingIsDefaultHead
					? 'HEAD to publish'
					: 'Pinned commit to publish',
			value: <IdValue value={payload.pendingCommit} label="pending commit" />,
		},
	)
	return items
}

function renderListingBehindPrompt(input: {
	listing?: AccountPackageListingBehindHint | null
}) {
	if (!input.listing?.behind) return null
	return (
		<div
			data-testid="approve-publish-listing-syncing"
			{...css({
				'--display': 'grid',
				'--gap': spacing.xs,
				'--padding': spacing.sm,
				'--border-radius': '0.55rem',
				'--border': `1px solid ${colors.border}`,
				'--background-color': colors.surface,
			})}
		>
			<p {...css({ '--margin': 0, '--color': colors.text })}>
				The community listing is catching up to this published version. No extra
				republish step is required.
			</p>
		</div>
	)
}

export function AccountPackageApprovePublishRoute({
	payload,
	username,
	kodyId,
}: {
	payload: AccountPackageApprovePublishLoaderData
	username: string
	kodyId: string
}) {
	const mutation = usePackageMutation(
		payload.package.id,
		approvePackagePublish,
		'approve-publish',
	)
	const capture = useSubmitterScope()
	const router = useRouter(),
		currentHref = useMatchedPageScope().pageLocation.href
	const mergeRequestsHref = routes.communityPackageMergeRequests.href({
		username,
		kodyId,
	})
	const [busy, setBusy] = useState(false),
		[message, setMessage] = useState<string | null>(null)
	const [promotedListing, setPromotedListing] =
		useState<AccountPackageListingBehindHint | null>(null)
	const busyRef = useRef(false)
	async function promoteCommit() {
		if (payload.package.lockedAt) return
		if (!payload.pendingCommit || busyRef.current) return
		await submit(
			{
				packageId: payload.package.id,
				commit: payload.pendingCommit,
				target: payload.pendingIsDefaultHead ? 'head' : 'pinned',
			},
			payload.packageHref,
		)
	}
	async function submit(
		body: Parameters<typeof approvePackagePublish>[0]['data'],
		destination: string,
	) {
		if (busyRef.current) return
		busyRef.current = true
		setBusy(true)
		setMessage(null)
		const isCurrent = capture()
		try {
			const accepted = await mutation.submit(body)
			if (isCurrent()) {
				if (accepted.listing?.behind) setPromotedListing(accepted.listing)
				else await router.navigate({ to: destination })
			}
		} catch (error) {
			if (isCurrent())
				setMessage(
					error instanceof Error
						? error.message
						: 'Unable to approve these changes.',
				)
		} finally {
			busyRef.current = false
			setBusy(false)
		}
	}
	const nothingToPublish =
		payload != null && (payload.alreadyPublished || !payload.pendingCommit)
	const upToDateShort =
		payload?.alreadyPublished && payload.publishedCommit
			? shortCommunityCommit(payload.publishedCommit)
			: null
	const headUpToDate =
		Boolean(payload?.alreadyPublished) &&
		Boolean(payload?.pendingIsDefaultHead) &&
		upToDateShort != null
	const pinnedCommitAlreadyPublished =
		Boolean(payload?.alreadyPublished) &&
		payload?.pendingIsDefaultHead === false &&
		upToDateShort != null
	const detailItems = approvePublishDetailItems(payload)
	const publishLabel = payload.pendingIsDefaultHead
		? 'Publish HEAD'
		: `Publish pinned commit ${shortCommunityCommit(payload.pendingCommit ?? '')}`
	const checks = usePublishCommitChecks({
		packageId: payload.package.id,
		commit:
			nothingToPublish || promotedListing || payload.package.lockedAt
				? null
				: payload.pendingCommit,
		check: checkPackagePublishCommit,
	})
	// Promote waits for the preview and stays off while it reports failures.
	// A preview that could not run leaves Promote on: Promote runs the same
	// checks again before it publishes anything.
	const promoteBlocked =
		checks.status === 'running' || checks.status === 'failed'
	return (
		<AccountManagementShell
			layout="detail"
			currentHref={currentHref}
			busy={busy}
		>
			<AccountPageHeader
				title={
					promotedListing
						? 'Published'
						: headUpToDate
							? `Nothing to publish: the public version is up to date at ${upToDateShort}`
							: pinnedCommitAlreadyPublished
								? `This commit is already published at ${upToDateShort}`
								: nothingToPublish
									? 'Nothing to publish'
									: payload?.package.lockedAt
										? 'Review merge requests'
										: publishLabel
				}
				description={
					promotedListing
						? 'This version is live. The community listing follows automatically when the package is public.'
						: headUpToDate
							? 'No unpublished commit is waiting. Nothing was approved or changed.'
							: pinnedCommitAlreadyPublished
								? 'The commit in this link matches the live version. Open Approve without a commit pin to review default-branch HEAD if it has moved.'
								: nothingToPublish
									? 'No commit is available to publish from this page.'
									: payload?.package.lockedAt
										? 'Push changes to a branch and open a merge request. The owner reviews and merges changes on the website.'
										: payload.pendingIsDefaultHead
											? 'Review the files that changed since the last publish, then publish default-branch HEAD. Runtime keeps using the published commit until you do.'
											: 'Review the files that changed since the last publish, then publish the pinned commit, not the current default-branch HEAD.'
				}
				currentHref={currentHref}
			/>
			{message ? (
				<>
					<AccountManagementMessage tone="error">
						{message}
					</AccountManagementMessage>
					<ErrorAgentPromptButton
						prompt={buildHumanApprovalErrorAgentPrompt({
							activity:
								'Approving a package publish from the browser approval page.',
							errorMessage: message,
							ids: {
								packageName: payload?.package.name,
								orgSlug: parseListingOwnerUsername(payload?.package.name ?? ''),
								packageKodyId: payload?.package.kodyId,
								path: currentHref,
							},
						})}
					/>
				</>
			) : null}

			{promotedListing ? (
				<section
					data-testid="package-approve-publish-success"
					{...css(getAccentCalloutCss())}
				>
					<p>
						{payload.package.name} is published at{' '}
						<code>{shortCommunityCommit(payload.pendingCommit ?? '')}</code>.
					</p>
					{renderListingBehindPrompt({ listing: promotedListing })}
					<Button href={payload.packageHref} variant="primary">
						Back to package
					</Button>
				</section>
			) : null}
			{payload && !promotedListing ? (
				<section
					data-testid="package-approve-publish-card"
					{...css(getAccentCalloutCss())}
				>
					<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
						<h2
							{...css({
								'--margin': 0,
								'--font-size': typography.fontSize.lg,
								'--font-weight': typography.fontWeight.semibold,
								'--color': colors.text,
							})}
						>
							{payload.package.name}
						</h2>
						<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
							{payload.package.lockedAt
								? 'This package protects its default branch. Review merge requests before changes go live.'
								: 'This package is not locked. Lock it from the package page if you want later publishes to require approval.'}
						</p>
					</div>
					{renderListingBehindPrompt({ listing: payload.listing })}
					{payload.secretMountCompatNotice ? (
						<p
							data-testid="secret-mount-compat-notice"
							{...css({
								'--margin': 0,
								'--color': colors.text,
								'--padding': spacing.sm,
								'--border-radius': '0.55rem',
								'--border': `1px solid ${colors.warning}`,
							})}
						>
							{payload.secretMountCompatNotice}
						</p>
					) : null}
					{[
						[
							'allowed-packages-publish-notice',
							payload.allowedPackagesPublishNotice,
						],
						['oidc-webhook-publish-notice', payload.oidcWebhookPublishNotice],
					].map(([id, notice]) =>
						notice ? (
							<p
								key={id}
								data-testid={id}
								{...css({
									'--margin': 0,
									'--color': colors.text,
									'--padding': spacing.sm,
									'--border-radius': '0.55rem',
									'--border': `1px solid ${colors.warning}`,
									'--white-space': 'pre-wrap',
								})}
							>
								{notice}
							</p>
						) : null,
					)}
					<PublishChecksPanel
						state={checks}
						locked={Boolean(payload.package.lockedAt)}
					/>
					{nothingToPublish && headUpToDate ? (
						<p
							data-testid="approve-publish-empty-state"
							{...css({ '--margin': 0, '--color': colors.textMuted })}
						>
							You are all caught up. Come back here when HEAD moves to publish
							an unlocked package.
						</p>
					) : null}
					{detailItems.length > 0 ? (
						<details
							data-testid="package-approve-publish-details"
							{...css(accountDisclosureCss)}
						>
							<summary>Details</summary>
							<MetadataGrid items={detailItems} />
						</details>
					) : null}
					<div
						{...css({
							'--display': 'flex',
							'--flex-wrap': 'wrap',
							'--gap': spacing.xs,
						})}
					>
						{payload.package.lockedAt ? (
							<Button
								href={mergeRequestsHref}
								variant="primary"
								{...css({
									'--display': 'inline-flex',
									'--text-decoration': 'none',
								})}
							>
								Review merge requests
							</Button>
						) : payload.alreadyPublished || !payload.pendingCommit ? (
							<Button
								href={payload.packageHref}
								variant="primary"
								{...css({
									'--display': 'inline-flex',
									'--text-decoration': 'none',
								})}
							>
								Back to package
							</Button>
						) : (
							<>
								<Button
									type="button"
									data-testid="approve-package-publish"
									disabled={busy || promoteBlocked}
									variant="primary"
									onClick={() => void promoteCommit()}
								>
									{busy ? 'Publishing…' : publishLabel}
								</Button>
								<Button
									href={payload.packageHref}
									variant="secondary"
									{...css({
										'--display': 'inline-flex',
										'--text-decoration': 'none',
									})}
								>
									Cancel
								</Button>
							</>
						)}
						<Button
							href={payload.filesHref}
							variant="secondary"
							{...css({
								'--display': 'inline-flex',
								'--text-decoration': 'none',
							})}
						>
							Browse published files
						</Button>
					</div>
					<PublishDiffList
						files={payload.diff.files}
						omittedCount={payload.diff.omittedCount}
						heading={
							payload.alreadyPublished ? 'No unpublished changes' : undefined
						}
					/>
				</section>
			) : null}
		</AccountManagementShell>
	)
}
