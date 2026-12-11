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
	TimestampValue,
} from './account-management-components.tsx'
import {
	listCss,
	rowActionsCss,
	rowCss,
	rowTextCss,
} from './package-collaborators-parts.tsx'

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
	const [share, setShare] = useState<{
		url: string
		expires_at: string
	} | null>(null)
	const [error, setError] = useState<string | null>(null)
	const mutation = useMutation({
		retry: false,
		mutationFn: (input: { action: 'share' | 'delete'; previewId: string }) =>
			managePackagePreview({
				data: { username: data.username, ...input },
			}),
		onSettled: (_result, _error, input) => {
			if (input.action === 'delete')
				return queryClient.invalidateQueries({ queryKey })
		},
	})

	async function act(action: 'share' | 'delete', previewId: string) {
		const isCurrent = captureSubmitter()
		setError(null)
		setShare(null)
		try {
			const result = await mutation.mutateAsync({ action, previewId })
			if (isCurrent() && result.kind === 'share') setShare(result)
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
				viewerCanSeeConnectedPeople: true,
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
							<TextLink href={share.url}>Open friend link</TextLink>
							{' · Expires '}
							<TimestampValue value={share.expires_at} />
						</AccountManagementMessage>
					) : null}
					{data.previews.length === 0 ? (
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
										{preview.deployment_digest ? (
											<TextLink href={preview.url}>Open preview</TextLink>
										) : (
											'Upload pending'
										)}
										{' · Expires '}
										<TimestampValue value={preview.expires_at} />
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
