/** @jsxImportSource @emotion/react */
import { useState, type FormEvent, type ReactNode } from 'react'
import { useRouter } from '@tanstack/react-router'
import { Button } from '../components/button.tsx'
import { Badge } from '../components/badge.tsx'
import { Input, Textarea } from '../components/input.tsx'
import { SiteLink } from '../components/site-link.tsx'
import {
	AccountManagementShell,
	AccountPageHeader,
	IdValue,
	MetadataGrid,
} from './account-management-components.tsx'
import {
	mergePackageMergeRequest,
	rejectPackageMergeRequest,
	updatePackageMergeRequestDescription,
	checkPackagePublishCommit,
} from '#start/server/package-mutations'
import type {
	PackageMergeRequestDetailLoaderData,
	PackageMergeRequestReviewData,
	PackageMergeRequestsLoaderData,
} from '#universal/loader-data.ts'
import { PublishDiffList } from '../components/publish-diff-list.tsx'
import { visuallyHiddenCss } from '#universal/styles/style-primitives.ts'
import {
	PublishChecksPanel,
	usePublishCommitChecks,
} from './account-package-publish-checks.tsx'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'

function packageHref(username: string, kodyId: string) {
	return `/@${encodeURIComponent(username)}/${encodeURIComponent(kodyId)}`
}

function mergeRequestsHref(username: string, kodyId: string) {
	return `${packageHref(username, kodyId)}/merge-requests`
}

function requestHref(username: string, kodyId: string, requestId: string) {
	return `${mergeRequestsHref(username, kodyId)}/${encodeURIComponent(requestId)}`
}

function shortCommit(commit: string) {
	return commit.slice(0, 12)
}

function requestStatusLabel(request: PackageMergeRequestReviewData) {
	if (request.status === 'rejected') return 'Rejected'
	if (request.status === 'closed') return 'Closed'
	return request.status === 'open' ? 'Open' : 'Merged'
}

export function PackageMergeRequestListRoute(props: {
	username: string
	kodyId: string
	data: PackageMergeRequestsLoaderData
}) {
	const currentHref = useRouter().state.location.href
	const openRequests = props.data.requests.filter(
		(request) => request.status === 'open',
	)
	const resolvedRequests = props.data.requests.filter(
		(request) => request.status !== 'open',
	)
	return (
		<AccountManagementShell
			layout="list"
			currentHref={currentHref}
			busy={false}
		>
			<AccountPageHeader
				title="Merge requests"
				description={`Review changes proposed for ${props.data.package.name}.`}
				currentHref={currentHref}
			/>
			<section data-testid="package-merge-requests-list" css={listCss}>
				<h2 css={sectionHeadingCss}>Open</h2>
				{openRequests.length === 0 ? (
					<p data-testid="package-merge-requests-empty" css={mutedTextCss}>
						There are no open merge requests.
					</p>
				) : (
					openRequests.map((request) => (
						<MergeRequestListItem
							key={request.id}
							request={request}
							href={requestHref(props.username, props.kodyId, request.id)}
						/>
					))
				)}
				{resolvedRequests.length > 0 ? (
					<>
						<h2 css={sectionHeadingCss}>Recently resolved</h2>
						{resolvedRequests.map((request) => (
							<MergeRequestListItem
								key={request.id}
								request={request}
								href={requestHref(props.username, props.kodyId, request.id)}
							/>
						))}
					</>
				) : null}
				<Button
					href={packageHref(props.username, props.kodyId)}
					variant="secondary"
					css={{ display: 'inline-flex', textDecoration: 'none' }}
				>
					Back to package
				</Button>
			</section>
		</AccountManagementShell>
	)
}

function MergeRequestListItem(props: {
	request: PackageMergeRequestReviewData
	href: string
}) {
	return (
		<article
			data-testid="package-merge-request-item"
			data-status={props.request.status}
			css={requestItemCss}
		>
			<div css={requestItemTitleCss}>
				<SiteLink href={props.href}>{props.request.title}</SiteLink>
				<Badge>{requestStatusLabel(props.request)}</Badge>
				{props.request.kody_migration ? (
					<Badge data-testid="package-merge-request-kody-migration-badge">
						Kody migration
					</Badge>
				) : null}
			</div>
			<p css={mutedTextCss}>
				Opened by {props.request.requestedByLabel} ·{' '}
				{new Date(props.request.createdAt).toLocaleDateString()}
			</p>
		</article>
	)
}

export function PackageMergeRequestDetailRoute(props: {
	username: string
	kodyId: string
	data: PackageMergeRequestDetailLoaderData
}) {
	const router = useRouter()
	const { data } = props
	const { request } = data
	const [description, setDescription] = useState(request.description)
	const [rejectReason, setRejectReason] = useState('')
	const [busy, setBusy] = useState(false)
	const [message, setMessage] = useState<string | null>(null)
	const [mergeResult, setMergeResult] = useState<Awaited<
		ReturnType<typeof mergePackageMergeRequest>
	> | null>(null)
	const checks = usePublishCommitChecks({
		packageId: data.package.id,
		commit:
			data.viewerCanPublish && request.status === 'open'
				? request.headCommit
				: null,
		check: checkPackagePublishCommit,
	})
	const currentHref = router.state.location.href
	const detailItems: Array<{ label: string; value: ReactNode }> = [
		{ label: 'Branch', value: <code>{request.branch}</code> },
		{ label: 'Opened by', value: request.requestedByLabel },
		{
			label: 'Base commit',
			value: <IdValue value={request.baseCommit} label="base commit" />,
		},
		{
			label: 'Head commit',
			value: <IdValue value={request.headCommit} label="head commit" />,
		},
		{ label: 'Status', value: requestStatusLabel(request) },
	]

	async function submitDescription(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		setBusy(true)
		setMessage(null)
		try {
			await updatePackageMergeRequestDescription({
				data: {
					packageId: data.package.id,
					requestId: request.id,
					description,
				},
			})
			await router.invalidate()
		} catch (error) {
			setMessage(errorMessage(error, 'Unable to save the description.'))
		} finally {
			setBusy(false)
		}
	}

	async function submitMerge(credentialNeedsApproved = false) {
		setBusy(true)
		setMessage(null)
		try {
			const result = await mergePackageMergeRequest({
				data: {
					packageId: data.package.id,
					requestId: request.id,
					expectedHeadCommit: request.headCommit,
					expectedBaseCommit: data.currentBaseCommit,
					...(credentialNeedsApproved ? { credentialNeedsApproved: true } : {}),
				},
			})
			setMergeResult(result)
			if (result.status === 'merged') await router.invalidate()
		} catch (error) {
			setMessage(errorMessage(error, 'Unable to merge this request.'))
		} finally {
			setBusy(false)
		}
	}

	async function submitReject() {
		if (!window.confirm(`Rejecting deletes branch ${request.branch}.`)) return
		setBusy(true)
		setMessage(null)
		try {
			await rejectPackageMergeRequest({
				data: {
					packageId: data.package.id,
					requestId: request.id,
					reason: rejectReason,
				},
			})
			await router.navigate({
				href: mergeRequestsHref(props.username, props.kodyId),
			})
		} catch (error) {
			setMessage(errorMessage(error, 'Unable to reject this request.'))
		} finally {
			setBusy(false)
		}
	}

	return (
		<AccountManagementShell
			layout="detail"
			currentHref={currentHref}
			busy={busy}
		>
			<AccountPageHeader
				title={request.title}
				description={`Merge request for ${data.package.name}.`}
				currentHref={currentHref}
			/>
			<main data-testid="package-merge-request-detail" css={detailCss}>
				{request.kody_migration ? (
					<Badge data-testid="package-merge-request-kody-migration-badge">
						Kody migration
					</Badge>
				) : null}
				<MetadataGrid items={detailItems} />
				<section data-testid="package-merge-request-description" css={panelCss}>
					<h2 css={sectionHeadingCss}>Description</h2>
					{request.canEditDescription && request.status === 'open' ? (
						<form
							onSubmit={(event) => void submitDescription(event)}
							css={formCss}
						>
							<label
								htmlFor="package-merge-request-description-input"
								css={visuallyHiddenCss}
							>
								Description
							</label>
							<Textarea
								id="package-merge-request-description-input"
								data-testid="package-merge-request-description-input"
								value={description}
								onChange={(event) => setDescription(event.currentTarget.value)}
								rows={5}
								maxLength={20_000}
							/>
							<Button type="submit" disabled={busy} variant="secondary">
								Save description
							</Button>
						</form>
					) : (
						<p
							data-testid="package-merge-request-description-text"
							css={plainTextCss}
						>
							{request.description || 'No description provided.'}
						</p>
					)}
				</section>
				{request.rejectReason ? (
					<section
						data-testid="package-merge-request-reject-reason"
						css={panelCss}
					>
						<h2 css={sectionHeadingCss}>Reason</h2>
						<p css={plainTextCss}>{request.rejectReason}</p>
					</section>
				) : null}
				<section
					data-testid="package-merge-request-publish-checks"
					css={panelCss}
				>
					<h2 css={sectionHeadingCss}>Publish checks</h2>
					<PublishChecksPanel
						state={checks}
						locked={Boolean(data.package.lockedAt)}
					/>
				</section>
				<PublishDiffList
					files={data.diff.files}
					omittedCount={data.diff.omittedCount}
					heading="Published tree vs merge result"
				/>
				{!data.diffAvailable ? (
					<p data-testid="package-merge-request-diff-unavailable" role="status">
						{data.diffUnavailableNote ??
							'The published tree or merge result could not be loaded for comparison.'}
					</p>
				) : null}
				{mergeResult ? <MergeResultNotice result={mergeResult} /> : null}
				{message ? (
					<p data-testid="package-merge-request-message" role="alert">
						{message}
					</p>
				) : null}
				{request.status === 'open' ? (
					<>
						{data.viewerCanPublish ? (
							<div css={actionsCss}>
								<Button
									type="button"
									data-testid="package-merge-request-merge"
									variant="primary"
									disabled={busy || checks.status === 'running'}
									onClick={() => void submitMerge()}
								>
									Merge request
								</Button>
								{mergeResult?.status === 'credential_needs_approval' ? (
									<section
										data-testid="package-merge-request-credential-confirm"
										css={panelCss}
									>
										<p>
											This change affects credential needs. Review the changes
											before approving and merging.
										</p>
										<ul>
											{mergeResult.changes.map((change, index) => (
												<li key={`${change.key}-${index}`}>
													<strong>{change.key}</strong> — {change.change}:{' '}
													<code>{JSON.stringify(change)}</code>
												</li>
											))}
										</ul>
										<Button
											type="button"
											variant="primary"
											disabled={busy}
											onClick={() => void submitMerge(true)}
										>
											Approve credential changes and merge
										</Button>
									</section>
								) : null}
								{mergeResult?.status === 'finish_publishing' ? (
									<Button
										type="button"
										data-testid="package-merge-request-finish-publishing"
										variant="primary"
										disabled={busy}
										onClick={() => void submitMerge()}
									>
										Finish publishing
									</Button>
								) : null}
							</div>
						) : null}
						{data.viewerCanReject ? (
							<form
								onSubmit={(event) => {
									event.preventDefault()
									void submitReject()
								}}
								css={formCss}
							>
								<label htmlFor="package-merge-request-reject-input">
									Optional reason
								</label>
								<Input
									id="package-merge-request-reject-input"
									data-testid="package-merge-request-reject-input"
									type="text"
									value={rejectReason}
									maxLength={200}
									onChange={(event) =>
										setRejectReason(event.currentTarget.value)
									}
								/>
								<Button
									type="submit"
									variant="secondary"
									disabled={busy}
									data-testid="package-merge-request-reject"
								>
									Reject request
								</Button>
							</form>
						) : null}
					</>
				) : null}
				<Button
					href={mergeRequestsHref(props.username, props.kodyId)}
					variant="secondary"
					css={{ display: 'inline-flex', textDecoration: 'none' }}
				>
					Back to merge requests
				</Button>
			</main>
		</AccountManagementShell>
	)
}

function MergeResultNotice(props: {
	result: Awaited<ReturnType<typeof mergePackageMergeRequest>>
}) {
	let message: string
	switch (props.result.status) {
		case 'merged':
			message = `Merged as ${shortCommit(props.result.merged_commit)} and published.${props.result.branch_kept_newer_commits ? ' Newer commits remain on the topic branch.' : ''}`
			break
		case 'stale':
			message =
				'This branch or main changed since you opened the page. Reload to review again.'
			break
		case 'conflict':
			message =
				'This branch conflicts with main and cannot be merged automatically.'
			break
		case 'checks_failed':
			message =
				'Publish checks failed. Review the check results before merging.'
			break
		case 'main_not_published':
			message = `Main must be published before this request can be merged. Main: ${props.result.current_base_commit ?? 'none'}; published: ${props.result.published_commit ?? 'none'}.`
			break
		case 'owner_must_merge':
			message =
				'This request must be merged by the package owner on the website.'
			break
		case 'main_moved':
			message =
				'Main moved while the merge was being prepared. Reload to review again.'
			break
		case 'finish_publishing':
			message = `The merge commit ${shortCommit(props.result.merged_commit)} is ready. Finish publishing to complete the merge.`
			break
		case 'credential_needs_approval':
			message = 'Credential changes need your approval before merging.'
			break
		default: {
			const exhaustive: never = props.result
			throw new Error(`Unknown merge request result: ${String(exhaustive)}`)
		}
	}
	return (
		<section
			data-testid="package-merge-request-result"
			data-status={props.result.status}
			role={props.result.status === 'merged' ? 'status' : 'alert'}
			css={panelCss}
		>
			<p css={{ margin: 0 }}>{message}</p>
			{props.result.status === 'checks_failed' ? (
				<ul>
					{props.result.checks.failed_checks.map((check, index) => (
						<li key={`${check.kind}-${index}`}>
							<strong>{check.kind}</strong>: {check.message}
						</li>
					))}
				</ul>
			) : null}
		</section>
	)
}

function errorMessage(error: unknown, fallback: string) {
	return error instanceof Error ? error.message : fallback
}

const listCss = {
	display: 'grid',
	gap: spacing.md,
}

const detailCss = {
	display: 'grid',
	gap: spacing.md,
}

const panelCss = {
	display: 'grid',
	gap: spacing.xs,
	padding: spacing.sm,
	border: `1px solid ${colors.border}`,
	borderRadius: '0.55rem',
	backgroundColor: colors.surface,
}

const formCss = {
	display: 'grid',
	gap: spacing.xs,
}

const plainTextCss = {
	margin: 0,
	color: colors.text,
	whiteSpace: 'pre-wrap' as const,
}

const actionsCss = {
	display: 'flex',
	flexWrap: 'wrap' as const,
	gap: spacing.xs,
}

const sectionHeadingCss = {
	margin: 0,
	fontSize: typography.fontSize.base,
	fontWeight: typography.fontWeight.semibold,
	color: colors.text,
}

const mutedTextCss = {
	margin: 0,
	color: colors.textMuted,
}

const requestItemCss = {
	display: 'grid',
	gap: spacing.xs,
	padding: spacing.sm,
	border: `1px solid ${colors.border}`,
	borderRadius: '0.55rem',
}

const requestItemTitleCss = {
	display: 'flex',
	alignItems: 'center',
	flexWrap: 'wrap' as const,
	gap: spacing.xs,
}
