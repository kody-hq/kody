import { css } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import type { ReactNode } from 'react'

import { SiteLink } from '../components/site-link.tsx'
import { shortCommunityCommit } from '#universal/community-display.ts'
import { routes } from '#universal/routes.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import type { AccountPackageDetail } from '#universal/loader-data.ts'
import { AccountManagementPanel } from './account-management-components.tsx'

function hasUnpublishedPackageCommit(packageDetail: AccountPackageDetail) {
	if (!packageDetail.pendingCommitKnown) return false
	const pending = packageDetail.pendingCommit
	if (!pending) return false
	return (
		packageDetail.publishedCommit == null ||
		packageDetail.publishedCommit !== pending
	)
}

function liveVersionLabel(packageDetail: AccountPackageDetail) {
	if (packageDetail.publishedVersion) return packageDetail.publishedVersion
	if (packageDetail.publishedCommit) {
		return shortCommunityCommit(packageDetail.publishedCommit)
	}
	return null
}

export function visibilityAudienceCopy(packageDetail: AccountPackageDetail) {
	if (!packageDetail.isPrivate) {
		return 'Anyone can see it on the community'
	}
	if (packageDetail.ownerIsPersonal) {
		return 'Only you can see it'
	}
	return 'People in your organization can see it'
}

function newerChangesCopy(packageDetail: AccountPackageDetail) {
	if (!packageDetail.pendingCommitKnown) {
		return 'Could not check whether HEAD has unpublished changes.'
	}
	if (!hasUnpublishedPackageCommit(packageDetail)) return null
	const since = liveVersionLabel(packageDetail)
	const count = packageDetail.unpublishedChangeCount
	if (count != null && count > 0 && since) {
		return `${count} change${count === 1 ? '' : 's'} since ${since}`
	}
	if (count != null && count > 0) {
		return `${count} unpublished change${count === 1 ? '' : 's'}`
	}
	if (since) return `Newer changes since ${since}`
	return 'Unpublished changes are waiting on HEAD'
}

function primaryPublishLabel(packageDetail: AccountPackageDetail) {
	if (!hasUnpublishedPackageCommit(packageDetail)) {
		return 'Review publish status'
	}
	if (packageDetail.lockedAt) return 'Review merge requests'
	return 'Publish HEAD'
}

function commitApproveHref(approveHref: string, commit: string) {
	return `${approveHref}?commit=${encodeURIComponent(commit)}`
}

function unpublishedCommitCountCopy(packageDetail: AccountPackageDetail) {
	if (!hasUnpublishedPackageCommit(packageDetail)) return null
	const list = packageDetail.unpublishedCommits
	if (!list || list.commits.length === 0) return null
	const count = list.commits.length
	if (list.truncated) return `More than ${count} commits not yet published`
	return `${count} commit${count === 1 ? '' : 's'} not yet published`
}

function publicReleaseIntro(
	packageDetail: Pick<AccountPackageDetail, 'lockedAt' | 'heldForApproval'>,
) {
	if (packageDetail.lockedAt) {
		return 'The last reviewed commit stays live while you review changes in merge requests.'
	}
	if (packageDetail.heldForApproval) {
		return 'Which version is live? The last approved commit. A newer one is built and goes live when you approve its new capabilities.'
	}
	return 'Which version is live? The newest published commit. Protect the default branch when changes should go through merge requests.'
}

/**
 * Public release: what is live, what is newer, a commit picker into the
 * approve flow, and a single primary publish/promote action (plus lock /
 * empty states).
 */
export function PackagePublishingPanel(input: {
	ownerUsername: string
	packageDetail: AccountPackageDetail
	headingId?: string
}): ReactNode {
	const { packageDetail, ownerUsername } = input
	const headingId = input.headingId ?? 'package-public-release-heading'
	const liveVersion = liveVersionLabel(packageDetail)
	const commitCount = unpublishedCommitCountCopy(packageDetail)
	const newer = commitCount ?? newerChangesCopy(packageDetail)
	const approveHref = routes.communityPackageApprovePublish.href({
		username: ownerUsername,
		kodyId: packageDetail.kodyId,
	})
	const mergeRequestsHref = routes.communityPackageMergeRequests.href({
		username: ownerUsername,
		kodyId: packageDetail.kodyId,
	})
	const publishHref = packageDetail.lockedAt ? mergeRequestsHref : approveHref
	const needsAction =
		!packageDetail.pendingCommitKnown ||
		hasUnpublishedPackageCommit(packageDetail)
	const emptyState =
		packageDetail.pendingCommitKnown &&
		!hasUnpublishedPackageCommit(packageDetail)
	const pickerCommits = hasUnpublishedPackageCommit(packageDetail)
		? (packageDetail.unpublishedCommits?.commits ?? [])
		: []

	return (
		<AccountManagementPanel
			testId="package-publishing-panel"
			headingId={headingId}
			title="Public release"
			description={
				<span data-testid="package-public-release-intro">
					{publicReleaseIntro(packageDetail)}
				</span>
			}
		>
			<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
				<p
					{...css({ '--margin': 0, '--color': colors.text })}
					data-testid="package-publishing-live"
				>
					{packageDetail.heldForApproval ? (
						<>
							{'Live for everyone: commit '}
							<code
								data-testid="package-serving-commit"
								title={packageDetail.heldForApproval.servingCommit}
							>
								{shortCommunityCommit(
									packageDetail.heldForApproval.servingCommit,
								)}
							</code>
							{'. Held for approval: commit '}
							<code
								data-testid="package-held-commit"
								title={packageDetail.heldForApproval.heldCommit}
							>
								{shortCommunityCommit(packageDetail.heldForApproval.heldCommit)}
							</code>
							{' is built but not live until you approve its new capabilities.'}
						</>
					) : packageDetail.publishedCommit ? (
						<>
							{`Live: ${packageDetail.publishedVersion ? `${packageDetail.publishedVersion}, ` : ''}published commit `}
							<code
								data-testid="package-published-commit"
								title={packageDetail.publishedCommit}
							>
								{shortCommunityCommit(packageDetail.publishedCommit)}
							</code>
							.
						</>
					) : liveVersion ? (
						`Live: ${liveVersion}.`
					) : (
						'Nothing published yet.'
					)}
				</p>
				{newer ? (
					<p
						{...css({ '--margin': 0, '--color': colors.textMuted })}
						data-testid="package-publishing-newer"
					>
						{newer}
					</p>
				) : null}
				{emptyState ? (
					<p
						{...css({ '--margin': 0, '--color': colors.textMuted })}
						data-testid="package-publishing-empty"
					>
						{packageDetail.lockedAt
							? 'No unpublished commit is waiting. Review open merge requests for proposed changes.'
							: 'No unpublished commit is waiting. Lock publishes if you want agents to ask before going live.'}
					</p>
				) : null}
				{packageDetail.listingNeedsRepublish ? (
					<p
						{...css({ '--margin': 0, '--color': colors.textMuted })}
						data-testid="package-publishing-listing-syncing"
					>
						The community listing is catching up to this published version.
					</p>
				) : null}
			</div>
			<div
				{...css({
					'--display': 'flex',
					'--flex-wrap': 'wrap',
					'--gap': spacing.xs,
					'--align-items': 'center',
				})}
			>
				{needsAction ? (
					<Button
						href={publishHref}
						data-testid="account-approve-publish"
						variant="primary"
					>
						{primaryPublishLabel(packageDetail)}
					</Button>
				) : (
					<SiteLink
						href={publishHref}
						data-testid="account-approve-publish"
						{...css({
							'--color': colors.textMuted,
							'--font-size': typography.fontSize.sm,
							'--text-decoration': 'underline',
							'--text-underline-offset': '0.15em',
						})}
					>
						{primaryPublishLabel(packageDetail)}
					</SiteLink>
				)}
			</div>
			{pickerCommits.length > 0 ? (
				<details
					data-testid="package-release-commit-picker"
					{...css(pickerCss)}
				>
					<summary>Choose a commit to approve</summary>
					<ol {...css(pickerListCss)}>
						{pickerCommits.map((commit, index) => (
							<li key={commit.commit}>
								<SiteLink
									href={
										packageDetail.lockedAt
											? mergeRequestsHref
											: commitApproveHref(approveHref, commit.commit)
									}
									data-testid="package-release-commit-option"
									data-commit={commit.commit}
									className={pickerLinkClass}
								>
									<code>{shortCommunityCommit(commit.commit)}</code>
									<span className={pickerSubjectClass}>
										{commit.subject || '(no message)'}
									</span>
									{index === 0 ? (
										<span className={pickerTagClass}>HEAD</span>
									) : null}
								</SiteLink>
							</li>
						))}
					</ol>
					{packageDetail.unpublishedCommits?.truncated ? (
						<p
							{...css({
								'--margin': 0,
								'--color': colors.textMuted,
								'--font-size': typography.fontSize.sm,
							})}
						>
							Showing the newest {pickerCommits.length}.
						</p>
					) : null}
				</details>
			) : null}
			<p
				{...css({
					'--margin': 0,
					'--color': colors.textMuted,
					'--font-size': typography.fontSize.sm,
				})}
				data-testid="package-public-release-lock"
			>
				{packageDetail.lockedAt
					? 'The default branch is protected. Review merge requests and merge changes on the website.'
					: 'Publish lock is off. Click the lock icon above so agents cannot publish without your approval.'}
			</p>
		</AccountManagementPanel>
	)
}

const pickerCss = {
	'--display': 'grid',
	'--gap': spacing.xs,
	'--min-width': '0',
	'--{&>summary}_cursor': 'pointer',
	'--{&>summary}_color': colors.primaryText,
	'--{&>summary}_font-size': typography.fontSize.sm,
	'--{&>summary}_font-weight': typography.fontWeight.semibold,
} as const

const pickerListCss = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': spacing.xs,
	'--min-width': '0',
	'--max-height': '16rem',
	'--overflow-y': 'auto',
	'--{&>li}_min-width': '0',
} as const

const [pickerLinkClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'baseline',
	'--gap': 'var(--space_sm)',
	'--min-width': '0',
	'--padding': 'var(--space_xs) var(--space_sm)',
	'--border-radius': 'var(--radius_md)',
	'--border': '1px solid var(--color_border)',
	'--background-color': 'var(--color_surface)',
	'--color': 'var(--color_text)',
	'--text-decoration': 'none',
	'--hover_border-color': 'var(--color_primary-text)',
	'--{&_code}_color': 'var(--color_primary-text)',
	'--{&_code}_flex-shrink': 0,
})()

const [pickerSubjectClass] = css.compose({
	'--min-width': '0',
	'--overflow': 'hidden',
	'--text-overflow': 'ellipsis',
	'--white-space': 'nowrap',
	'--flex': 1,
})()

const [pickerTagClass] = css.compose({
	'--flex-shrink': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_xs)',
	'--font-weight': 'var(--weight_semibold)',
})()
