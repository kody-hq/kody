/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import {
	useMutation,
	useQueryClient,
	type QueryKey,
} from '@tanstack/react-query'
import { Button } from '../components/button.tsx'
import { detailArticleCss } from '../components/community-detail-sections.tsx'
import {
	PackageRepoTabPanel,
	renderPackageRepoChrome,
} from '../components/package-repo-nav.tsx'
import { TextLink } from '../components/text-link.tsx'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import {
	managePackagePreview,
	type loadPackagePreviews,
} from '#start/server/package-previews'
import { getPackageTreeHref } from '#universal/package-files.ts'
import {
	AccountManagementMessage,
	AccountManagementPanel,
} from './account-management-components.tsx'
import {
	listCss,
	rowActionsCss,
	rowCss,
	rowTextCss,
} from './package-collaborators-parts.tsx'

type PreviewAction = 'share' | 'promote' | 'delete'

const previewExpiryDate = new Intl.DateTimeFormat('en-US', {
	month: 'short',
	day: 'numeric',
	year: 'numeric',
	timeZone: 'UTC',
})
const previewExpiryTime = new Intl.DateTimeFormat('en-GB', {
	hour: '2-digit',
	minute: '2-digit',
	timeZone: 'UTC',
})

function PreviewExpiry({ value }: { value: string }) {
	const expiry = new Date(value)
	return (
		<span css={{ whiteSpace: 'nowrap' }}>
			Expires{' '}
			<time dateTime={value}>
				{previewExpiryDate.format(expiry)}, {previewExpiryTime.format(expiry)}{' '}
				UTC
			</time>
		</span>
	)
}

export function PackagePreviewsPage({
	data,
	queryKey,
}: {
	data: Awaited<ReturnType<typeof loadPackagePreviews>>
	queryKey: QueryKey
}) {
	const queryClient = useQueryClient()
	const captureSubmitter = useSubmitterScope()
	const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
	const [promoteTarget, setPromoteTarget] = useState<string | null>(null)
	const [liveUrl, setLiveUrl] = useState<string | null>(null)
	const [share, setShare] = useState<{
		url: string
		expires_at: string
	} | null>(null)
	const [error, setError] = useState<string | null>(null)
	const mutation = useMutation({
		retry: false,
		mutationFn: (input: { action: PreviewAction; previewId: string }) =>
			managePackagePreview({
				data: { username: data.username, ...input },
			}),
		onSettled: (_result, _error, input) => {
			if (input.action === 'delete')
				return queryClient.invalidateQueries({ queryKey })
		},
	})

	async function act(action: PreviewAction, previewId: string) {
		const isCurrent = captureSubmitter()
		setError(null)
		setShare(null)
		setLiveUrl(null)
		try {
			const result = await mutation.mutateAsync({ action, previewId })
			if (!isCurrent()) return
			if (result.kind === 'share') setShare(result)
			if (result.kind === 'promote') setLiveUrl(result.url)
		} catch (error) {
			if (isCurrent())
				setError(
					error instanceof Error ? error.message : 'Could not update preview.',
				)
		}
	}

	return (
		<article css={detailArticleCss} data-testid="package-previews">
			{renderPackageRepoChrome({
				...data,
				active: 'previews',
				filesHref: getPackageTreeHref({
					username: data.username,
					kodyId: data.kodyId,
					listingId: data.listingId,
					ref: data.defaultBranch ?? undefined,
				}),
			})}
			<PackageRepoTabPanel>
				<AccountManagementPanel
					title="Previews"
					description="Review an unpublished build privately. Share a temporary link only when you want someone else to see it."
				>
					{error ? (
						<AccountManagementMessage tone="error">
							{error}
						</AccountManagementMessage>
					) : null}
					{share ? (
						<AccountManagementMessage tone="info">
							<TextLink href={share.url}>Open friend link</TextLink>{' '}
							<PreviewExpiry value={share.expires_at} />
						</AccountManagementMessage>
					) : null}
					{liveUrl ? (
						<AccountManagementMessage tone="info">
							Preview promoted.{' '}
							<TextLink href={liveUrl}>Open live app</TextLink>
						</AccountManagementMessage>
					) : null}
					{data.unavailableReason ? (
						<p>{data.unavailableReason}</p>
					) : data.previews.length === 0 ? (
						<p>
							No active previews. Use{' '}
							<code>kody preview --from {data.kodyId}</code> with your built
							files to create one.
						</p>
					) : (
						<ul css={listCss}>
							{data.previews.map((preview) => (
								<li key={preview.preview_id} css={rowCss}>
									<span css={rowTextCss}>
										<span>
											{preview.deployment_digest
												? 'Ready to review'
												: 'Upload pending'}
										</span>
										<PreviewExpiry value={preview.expires_at} />
										{preview.deployment_digest ? (
											<TextLink href={preview.url}>Open preview</TextLink>
										) : null}
									</span>
									<span css={rowActionsCss}>
										{preview.kind === 'static' && preview.deployment_digest ? (
											<Button
												type="button"
												disabled={mutation.isPending}
												onClick={() => void act('share', preview.preview_id)}
											>
												Share
											</Button>
										) : null}
										{preview.kind === 'static' && preview.deployment_digest ? (
											<Button
												type="button"
												disabled={mutation.isPending}
												onBlur={() => setPromoteTarget(null)}
												onClick={() => {
													if (promoteTarget !== preview.preview_id) {
														setPromoteTarget(preview.preview_id)
														return
													}
													setPromoteTarget(null)
													void act('promote', preview.preview_id)
												}}
											>
												{promoteTarget === preview.preview_id
													? 'Confirm promote'
													: 'Promote'}
											</Button>
										) : null}
										<Button
											type="button"
											variant="danger"
											disabled={mutation.isPending}
											onBlur={() => setDeleteTarget(null)}
											onClick={() => {
												if (deleteTarget !== preview.preview_id) {
													setDeleteTarget(preview.preview_id)
													return
												}
												setDeleteTarget(null)
												void act('delete', preview.preview_id)
											}}
										>
											{deleteTarget === preview.preview_id
												? 'Confirm delete'
												: 'Delete'}
										</Button>
									</span>
								</li>
							))}
						</ul>
					)}
				</AccountManagementPanel>
			</PackageRepoTabPanel>
		</article>
	)
}
