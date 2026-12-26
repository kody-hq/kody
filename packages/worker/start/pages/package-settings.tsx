/** @jsxImportSource @emotion/react */
import { lockPackage, unlockPackage } from '#start/server/package-mutations'
import { usePackageMutation } from '../package-mutation.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import { resolvePackageListIconUrl } from '#universal/identity-icon-urls.ts'
import { useState, type ReactNode } from 'react'
import type { CommunityDetailApiPayload } from '../community-types.ts'
import {
	PackageRepoTabPanel,
	PackageRepoHeader,
} from '../components/package-repo-nav.tsx'
import {
	detailArticleCss,
	renderMissingListing,
} from '../components/community-detail-sections.tsx'
import { AccountManagementStatusToast } from './account-management-components.tsx'
import { AccountPackageOwnerDetails } from './account-package-owner-details.tsx'
import { PackageWebhookSettings } from './package-webhook-settings.tsx'
export function PackageSettingsRoute({
	data,
	sessionInsights,
	usage,
}: {
	data: CommunityDetailApiPayload
	sessionInsights: ReactNode
	usage?: ReactNode
}) {
	const ownerPackage = data.ownerPackage ?? null
	const capture = useSubmitterScope()
	const lock = usePackageMutation(
		ownerPackage?.id ?? '',
		lockPackage,
		'lock',
		'package',
	)
	const unlock = usePackageMutation(
		ownerPackage?.id ?? '',
		unlockPackage,
		'unlock',
		'package',
	)
	const [message, setMessage] = useState<string | null>(null)
	const username = data.username,
		kodyId = data.kodyId
	const lockBusy = lock.pendingAction !== undefined
	const optimisticLockedAt =
		lock.pendingAction === 'lock'
			? lock.pendingLockedAt
			: lock.pendingAction === 'unlock'
				? null
				: ownerPackage?.lockedAt
	async function toggleLock() {
		if (!ownerPackage || lockBusy) return
		setMessage(null)
		const isCurrent = capture()
		try {
			if (ownerPackage.lockedAt)
				await unlock.submit({ packageId: ownerPackage.id })
			else await lock.submit({ packageId: ownerPackage.id })
		} catch (error) {
			if (!isCurrent()) return
			setMessage(
				error instanceof Error
					? error.message
					: 'Could not update the publish lock.',
			)
		}
	}
	if (!ownerPackage)
		return renderMissingListing('Not found', 'This package is not available.')
	return (
		<article css={detailArticleCss} data-testid="package-settings">
			<PackageRepoHeader
				username={username}
				kodyId={kodyId}
				isPrivate={ownerPackage.isPrivate}
				isListed={Boolean(data.listing)}
				hasPackage={data.hasPackage}
				viewerIsOwner={data.viewerIsOwner}
				viewerCanManage={data.viewerCanManage}
				viewerCanManageAccess={data.viewerCanManageAccess}
				viewerCanSeeConnectedPeople={data.viewerCanSeeConnectedPeople}
				openMergeRequestCount={data.openMergeRequestCount}
				active="settings"
				repoActions={data.repoActions ?? null}
				listingId={data.listing?.id}
				defaultBranch={data.listing?.defaultBranch}
				description={data.listing?.description ?? ownerPackage.description}
				ownerProfilePublic={data.ownerProfilePublic}
				iconUrl={
					data.listing?.iconUrl ??
					resolvePackageListIconUrl({
						username,
						kodyId,
						listingId: null,
						listingIconCommit: null,
						publishedCommit: ownerPackage.publishedCommit ?? null,
					})
				}
			/>
			<PackageRepoTabPanel>
				<AccountManagementStatusToast
					tone="error"
					onDismiss={() => setMessage(null)}
				>
					{message}
				</AccountManagementStatusToast>
				<AccountPackageOwnerDetails
					ownerUsername={username}
					packageAppHref={data.repoActions?.packageAppHref ?? null}
					viewerCanPublish={data.viewerCanPublish === true}
					viewerCanDelete={data.viewerCanDelete === true}
					viewerCanAdoptCommunityFork={
						data.viewerCanAdoptCommunityFork === true
					}
					packageDetail={{
						...ownerPackage,
						lockedAt: optimisticLockedAt ?? null,
					}}
					lockInFlight={lockBusy}
					onToggleLock={() => void toggleLock()}
					usage={usage}
					webhooks={
						<>
							<PackageWebhookSettings
								key={`${username}/${kodyId}`}
								username={username}
								kodyId={kodyId}
							/>
							{sessionInsights}
						</>
					}
				/>
			</PackageRepoTabPanel>
		</article>
	)
}
