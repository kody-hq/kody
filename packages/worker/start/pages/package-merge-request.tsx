import { css } from '@tokenami/css'
import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Popover } from '@base-ui/react/popover'
import {
	useMutation,
	useMutationState,
	useQueryClient,
} from '@tanstack/react-query'
import { useLocation, useRouteContext, useRouter } from '@tanstack/react-router'
import { Alert } from '../components/alert.tsx'
import { Button } from '../components/button.tsx'
import { Badge } from '../components/badge.tsx'
import { Field } from '../components/field.tsx'
import { renderIcon } from '../components/icon.tsx'
import { detailArticleCss } from '../components/community-detail-sections.tsx'
import {
	PackageRepoHeader,
	PackageRepoTabPanel,
} from '../components/package-repo-nav.tsx'
import { Input, Textarea } from '../components/input.tsx'
import {
	overlayPopupCss,
	overlayPositionerCss,
} from '../components/overlay-styles.ts'
import { SiteLink } from '../components/site-link.tsx'
import { routes } from '#universal/routes.ts'
import { withInstallOrg } from '#universal/community-search.ts'
import {
	mergeMutationKey,
	packageMergeRequestQuery,
} from '../package-merge-request-query.ts'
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
	openPackageMergeRequestFromWebsite,
	checkPackagePublishCommit,
} from '#start/server/package-mutations'
import type {
	PackageMergeRequestDetailLoaderData,
	PackageMergeRequestReviewData,
	PackageMergeRequestsLoaderData,
} from '#universal/loader-data.ts'
import {
	inlineSpinnerCss,
	visuallyHiddenClass,
} from '#universal/styles/style-primitives.ts'
import {
	PublishChecksPanel,
	usePublishCommitChecks,
} from './account-package-publish-checks.tsx'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'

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

function useInstallOrg() {
	return useLocation({
		select: (location) => new URLSearchParams(location.searchStr).get('org'),
	})
}

export function PackageMergeRequestListRoute(props: {
	username: string
	kodyId: string
	data: PackageMergeRequestsLoaderData
	onOpened: () => Promise<void>
}) {
	const installOrg = useInstallOrg()
	const openRequests = props.data.requests.filter(
		(request) => request.status === 'open',
	)
	const resolvedRequests = props.data.requests.filter(
		(request) => request.status !== 'open',
	)
	return (
		<article {...css(detailArticleCss)}>
			<PackageRepoHeader
				{...props.data.shell}
				active="merge-requests"
				installOrg={installOrg}
			/>
			<PackageRepoTabPanel>
				<section
					aria-labelledby="package-merge-requests"
					data-testid="package-merge-requests-list"
					{...css(listCss)}
				>
					<header>
						<h2 id="package-merge-requests" {...css(sectionHeadingCss)}>
							Merge requests
						</h2>
						<p {...css(mutedTextCss)}>
							Review changes proposed for {props.data.package.name}.
						</p>
					</header>
					<section
						aria-labelledby="open-merge-requests"
						{...css(openWorkspaceCss)}
					>
						<h3 id="open-merge-requests" {...css(sectionHeadingCss)}>
							Open
						</h3>
						{openRequests.length === 0 ? (
							<div
								data-testid="package-merge-requests-empty"
								{...css(emptyWorkspaceCss)}
							>
								<span {...css(emptyWorkspaceIconCss)}>
									{renderIcon('check')}
								</span>
								<p {...css(sectionHeadingCss)}>You're all caught up!</p>
								<p {...css(mutedTextCss)}>There are no open merge requests.</p>
							</div>
						) : (
							openRequests.map((request) => (
								<MergeRequestListItem
									key={request.id}
									request={request}
									href={withInstallOrg(
										requestHref(props.username, props.kodyId, request.id),
										installOrg,
									)}
								/>
							))
						)}
					</section>
					{resolvedRequests.length > 0 ? (
						<section
							aria-labelledby="resolved-merge-requests"
							{...css(historyCss)}
						>
							<h3 id="resolved-merge-requests" {...css(historyHeadingCss)}>
								Recently resolved
							</h3>
							{resolvedRequests.map((request) => (
								<MergeRequestListItem
									key={request.id}
									request={request}
									href={withInstallOrg(
										requestHref(props.username, props.kodyId, request.id),
										installOrg,
									)}
								/>
							))}
						</section>
					) : null}
					{props.data.branchesWithoutRequests.length > 0 ? (
						<div {...css(pendingBranchesCss)}>
							<h3 {...css(sectionHeadingCss)}>Branches without a request</h3>
							{props.data.branchesWithoutRequests.map((branch) => (
								<PendingBranchRequestForm
									key={branch.branch}
									packageId={props.data.package.id}
									branch={branch.branch}
									commit={branch.commit}
									username={props.username}
									kodyId={props.kodyId}
									onOpened={props.onOpened}
								/>
							))}
						</div>
					) : null}
					<Button
						href={withInstallOrg(
							packageHref(props.username, props.kodyId),
							installOrg,
						)}
						variant="secondary"
						{...css({
							'--display': 'inline-flex',
							'--text-decoration': 'none',
						})}
					>
						Back to package
					</Button>
				</section>
			</PackageRepoTabPanel>
		</article>
	)
}

function PendingBranchRequestForm(props: {
	packageId: string
	branch: string
	commit: string
	username: string
	kodyId: string
	onOpened: () => Promise<void>
}) {
	const router = useRouter()
	const installOrg = useInstallOrg()
	const [title, setTitle] = useState(`Changes from ${props.branch}`)
	const [description, setDescription] = useState('')
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string | null>(null)
	async function open(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		setBusy(true)
		setError(null)
		try {
			const request = await openPackageMergeRequestFromWebsite({
				data: {
					packageId: props.packageId,
					branch: props.branch,
					title,
					description,
				},
			})
			await props.onOpened()
			await router.navigate({
				href: withInstallOrg(
					routes.communityPackageMergeRequest.href({
						username: props.username,
						kodyId: props.kodyId,
						requestId: request.id,
					}),
					installOrg,
				),
			})
		} catch (reason) {
			setError(
				reason instanceof Error ? reason.message : 'Unable to open request.',
			)
		} finally {
			setBusy(false)
		}
	}
	return (
		<details data-testid="package-branch-without-request">
			<summary>
				<code>{props.branch}</code> at <code>{props.commit.slice(0, 12)}</code>
			</summary>
			<form onSubmit={(event) => void open(event)} {...css(branchFormCss)}>
				<label htmlFor={`merge-request-title-${props.branch}`}>Title</label>
				<Input
					id={`merge-request-title-${props.branch}`}
					value={title}
					maxLength={200}
					required
					onChange={(event) => setTitle(event.currentTarget.value)}
				/>
				<label htmlFor={`merge-request-description-${props.branch}`}>
					Description
				</label>
				<Textarea
					id={`merge-request-description-${props.branch}`}
					value={description}
					maxLength={20_000}
					rows={3}
					onChange={(event) => setDescription(event.currentTarget.value)}
				/>
				{error ? <p role="alert">{error}</p> : null}
				<Button
					type="submit"
					data-testid="package-open-merge-request"
					variant="secondary"
					disabled={busy}
				>
					{busy ? 'Opening…' : 'Open merge request'}
				</Button>
			</form>
		</details>
	)
}

const mergeRequestDateFormat = new Intl.DateTimeFormat('en-US', {
	timeZone: 'UTC',
})

function MergeRequestListItem(props: {
	request: PackageMergeRequestReviewData
	href: string
}) {
	const { request } = props
	const open = request.status === 'open'
	const pendingMerges = useMutationState({
		filters: {
			mutationKey: mergeMutationKey(request.packageId, request.id),
			exact: true,
			status: 'pending',
		},
	})
	const merging = open && (request.merging || pendingMerges.length > 0)
	const preview = usePublishCommitChecks({
		packageId: request.packageId,
		commit: request.headCommit,
		check: checkPackagePublishCommit,
		observeOnly: true,
	})
	const checkStatus =
		request.checkStatusSource !== 'merge' &&
		(!request.checkStatus ||
			request.checkStatus === 'running' ||
			preview.status === 'running') &&
		(preview.status === 'running' ||
			preview.status === 'passed' ||
			preview.status === 'failed')
			? preview.status
			: request.checkStatus
	return (
		<article
			data-testid="package-merge-request-item"
			data-status={props.request.status}
			{...css(
				props.request.status === 'open' ? requestItemCss : historyItemCss,
			)}
		>
			<div {...css(requestItemTitleCss)}>
				<SiteLink href={props.href}>{props.request.title}</SiteLink>
				{merging ? (
					<Badge
						data-testid="package-merge-request-merging-badge"
						role="status"
					>
						<MergingLabel />
					</Badge>
				) : (
					<Badge>{requestStatusLabel(request)}</Badge>
				)}
				{checkStatus ? (
					<Badge
						data-testid="package-merge-request-check-status-badge"
						data-check-status={checkStatus}
						role="status"
						tone={
							checkStatus === 'failed'
								? 'danger'
								: checkStatus === 'passed'
									? 'accent'
									: 'neutral'
						}
					>
						{checkStatus === 'running' ? (
							<>
								<span aria-hidden="true" {...css(inlineSpinnerCss)} />
								Checks running
							</>
						) : checkStatus === 'passed' ? (
							'Checks passed'
						) : (
							'Checks failed'
						)}
					</Badge>
				) : null}
				{props.request.kody_migration ? (
					<Badge data-testid="package-merge-request-kody-migration-badge">
						Kody migration
					</Badge>
				) : null}
			</div>
			<p {...css(mutedTextCss)}>
				Opened by {props.request.requestedByLabel} ·{' '}
				{mergeRequestDateFormat.format(new Date(props.request.createdAt))}
			</p>
		</article>
	)
}

type MergeAction = 'merge' | 'approve-credentials' | 'finish-publishing'
type PendingAction = MergeAction | 'description' | 'reject'
type MergeResult = Awaited<ReturnType<typeof mergePackageMergeRequest>>
const publishChecksId = 'package-merge-request-publish-checks'

export function PackageMergeRequestDetailRoute(props: {
	username: string
	kodyId: string
	data: PackageMergeRequestDetailLoaderData
	diff: ReactNode
	onChanged: () => Promise<void>
}) {
	const router = useRouter()
	const queryClient = useQueryClient()
	const { actorKey } = useRouteContext({ from: '__root__' })
	const installOrg = useInstallOrg()
	const listHref = withInstallOrg(
		mergeRequestsHref(props.username, props.kodyId),
		installOrg,
	)
	const { data } = props
	const { request } = data
	const [description, setDescription] = useState(request.description)
	const [pendingAction, setPendingAction] = useState<PendingAction | null>(null)
	const [message, setMessage] = useState<string | null>(null)
	const [mergeResult, setMergeResult] = useState<MergeResult | null>(null)
	const merge = useMutation({
		mutationKey: mergeMutationKey(data.package.id, request.id),
		mutationFn: mergePackageMergeRequest,
		onSettled: async (result) => {
			if (result?.status === 'merged') {
				await props.onChanged()
				return
			}
			const list = packageMergeRequestQuery(actorKey, {
				username: props.username,
				kodyId: props.kodyId,
			})
			const filters = { queryKey: list.queryKey, exact: true }
			await queryClient.cancelQueries(filters)
			await queryClient.invalidateQueries(filters)
		},
	})
	const busy = pendingAction !== null
	const merging =
		pendingAction === 'merge' ||
		pendingAction === 'approve-credentials' ||
		pendingAction === 'finish-publishing'
	const credentialApproval =
		!merging && mergeResult?.status === 'credential_needs_approval'
			? mergeResult
			: null
	const showCredentialApproval =
		credentialApproval !== null || pendingAction === 'approve-credentials'
	const showFinishPublishing =
		(!merging && mergeResult?.status === 'finish_publishing') ||
		pendingAction === 'finish-publishing'
	const checks = usePublishCommitChecks({
		packageId: data.package.id,
		commit:
			data.viewerCanPublish && request.status === 'open'
				? request.headCommit
				: null,
		check: checkPackagePublishCommit,
		mergeRequestId: request.id,
	})
	const checksRunning = checks.status === 'running'
	const checksFailed = checks.status === 'failed'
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
	if (request.absorbedUpstreamCommit) {
		detailItems.push({
			label:
				request.status === 'open'
					? 'Upstream commit to absorb on merge'
					: 'Requested upstream commit',
			value: (
				<IdValue
					value={request.absorbedUpstreamCommit}
					label="upstream commit"
				/>
			),
		})
	}

	async function submitDescription(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		setPendingAction('description')
		setMessage(null)
		try {
			await updatePackageMergeRequestDescription({
				data: {
					packageId: data.package.id,
					requestId: request.id,
					description,
				},
			})
			await props.onChanged()
		} catch (error) {
			setMessage(errorMessage(error, 'Unable to save the description.'))
		} finally {
			setPendingAction(null)
		}
	}

	async function submitMerge(action: MergeAction) {
		setPendingAction(action)
		setMergeResult(null)
		setMessage(null)
		try {
			const result = await merge.mutateAsync({
				data: {
					packageId: data.package.id,
					requestId: request.id,
					expectedHeadCommit: request.headCommit,
					expectedBaseCommit: data.currentBaseCommit,
					...(action === 'approve-credentials'
						? { credentialNeedsApproved: true }
						: {}),
				},
			})
			setMergeResult(result)
		} catch (error) {
			setMessage(errorMessage(error, 'Unable to merge this request.'))
		} finally {
			setPendingAction(null)
		}
	}

	async function submitReject(reason: string) {
		setPendingAction('reject')
		setMessage(null)
		try {
			await rejectPackageMergeRequest({
				data: {
					packageId: data.package.id,
					requestId: request.id,
					...(reason ? { reason } : {}),
				},
			})
			await props.onChanged()
			await router.navigate({
				href: listHref,
			})
		} finally {
			setPendingAction(null)
		}
	}

	const mergeStatus = merging ? (
		<Alert>
			<MergingLabel />
		</Alert>
	) : mergeResult?.status === 'merged' ? (
		<MergeResultNotice result={mergeResult} />
	) : null

	return (
		<AccountManagementShell
			layout="detail"
			currentHref={currentHref}
			busy={busy && !merging}
		>
			<AccountPageHeader
				eyebrow={
					<SiteLink href={listHref} {...css(backLinkCss)}>
						{renderIcon('arrow-left')}
						Back to merge requests
					</SiteLink>
				}
				title={request.title}
				description={`Merge request for ${data.package.name}.`}
				currentHref={currentHref}
			/>
			<div data-testid="package-merge-request-detail" {...css(detailCss)}>
				{request.kody_migration ? (
					<Badge data-testid="package-merge-request-kody-migration-badge">
						Kody migration
					</Badge>
				) : null}
				<MetadataGrid items={detailItems} />
				<section
					data-testid="package-merge-request-description"
					{...css(panelCss)}
				>
					<h2 {...css(sectionHeadingCss)}>Description</h2>
					{request.canEditDescription && request.status === 'open' ? (
						<form
							onSubmit={(event) => void submitDescription(event)}
							{...css(formCss)}
						>
							<label
								htmlFor="package-merge-request-description-input"
								className={visuallyHiddenClass}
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
								{pendingAction === 'description'
									? 'Saving description...'
									: 'Save description'}
							</Button>
						</form>
					) : (
						<p
							data-testid="package-merge-request-description-text"
							className={plainTextClass}
						>
							{request.description || 'No description provided.'}
						</p>
					)}
				</section>
				{request.rejectReason ? (
					<section
						data-testid="package-merge-request-reject-reason"
						{...css(panelCss)}
					>
						<h2 {...css(sectionHeadingCss)}>Reason</h2>
						<p className={plainTextClass}>{request.rejectReason}</p>
					</section>
				) : null}
				<section
					id={publishChecksId}
					data-testid={publishChecksId}
					{...css(panelCss, checksRunning && runningChecksCss)}
				>
					<h2 {...css(sectionHeadingCss, mergingLabelCss)}>
						{checksRunning ? (
							<span aria-hidden="true" {...css(inlineSpinnerCss)} />
						) : null}
						Publish checks
					</h2>
					<PublishChecksPanel
						state={checks}
						locked={Boolean(data.package.lockedAt)}
						action="Merge"
					/>
				</section>
				{props.diff}
				<div
					role="status"
					data-testid="package-merge-request-status"
					className={mergeStatus ? undefined : visuallyHiddenClass}
				>
					{mergeStatus}
				</div>
				{!merging && mergeResult && mergeResult.status !== 'merged' ? (
					<MergeResultNotice result={mergeResult} />
				) : null}
				{message ? (
					<Alert
						tone="error"
						data-testid="package-merge-request-message"
						role="alert"
					>
						{message}
					</Alert>
				) : null}
				{request.status === 'open' ? (
					<>
						{data.viewerCanPublish || data.viewerCanReject ? (
							<div {...reviewActionsProps}>
								{data.viewerCanPublish ? (
									<div {...mergeActionProps}>
										<Button
											type="button"
											data-testid="package-merge-request-merge"
											variant="primary"
											disabled={busy || checksRunning}
											aria-describedby={
												checksRunning || checksFailed
													? 'package-merge-request-checks-hint'
													: undefined
											}
											onClick={() => void submitMerge('merge')}
										>
											{pendingAction === 'merge' ? <MergingLabel /> : 'Merge'}
										</Button>
										{checksRunning || checksFailed ? (
											<p
												id="package-merge-request-checks-hint"
												{...css(checksHintCss)}
											>
												<SiteLink
													href={`#${publishChecksId}`}
													{...checksHintLinkProps}
												>
													{checksRunning ? (
														<span
															{...css(inlineSpinnerCss)}
															aria-hidden="true"
														/>
													) : null}
													{checksRunning
														? 'Publish checks running...'
														: 'Branch publish checks failed.'}
												</SiteLink>
												{checksFailed
													? ' Merge checks the merge result.'
													: null}
											</p>
										) : null}
									</div>
								) : null}
								{data.viewerCanReject ? (
									<RejectRequestPopover
										branch={request.branch}
										busy={busy}
										rejecting={pendingAction === 'reject'}
										onReject={submitReject}
									/>
								) : null}
							</div>
						) : null}
						{data.viewerCanPublish &&
						(showCredentialApproval || showFinishPublishing) ? (
							<div {...css(actionsCss)}>
								{showCredentialApproval ? (
									<section
										data-testid="package-merge-request-credential-confirm"
										{...css(panelCss)}
									>
										{credentialApproval ? (
											<>
												<p>
													This change affects credential needs. Review the
													changes before approving and merging.
												</p>
												<ul>
													{credentialApproval.changes.map((change, index) => (
														<li key={`${change.key}-${index}`}>
															<strong>{change.key}</strong>: {change.change}{' '}
															<code>{JSON.stringify(change)}</code>
														</li>
													))}
												</ul>
											</>
										) : null}
										<Button
											type="button"
											variant="primary"
											disabled={busy}
											onClick={() => void submitMerge('approve-credentials')}
										>
											{pendingAction === 'approve-credentials' ? (
												<MergingLabel />
											) : (
												'Approve credential changes and merge'
											)}
										</Button>
									</section>
								) : null}
								{showFinishPublishing ? (
									<Button
										type="button"
										data-testid="package-merge-request-finish-publishing"
										variant="primary"
										disabled={busy}
										onClick={() => void submitMerge('finish-publishing')}
									>
										{pendingAction === 'finish-publishing' ? (
											<MergingLabel />
										) : (
											'Finish publishing'
										)}
									</Button>
								) : null}
							</div>
						) : null}
					</>
				) : null}
				<Button
					href={listHref}
					variant="secondary"
					{...css({ '--display': 'inline-flex', '--text-decoration': 'none' })}
				>
					Back to merge requests
				</Button>
			</div>
		</AccountManagementShell>
	)
}

function RejectRequestPopover(props: {
	branch: string
	busy: boolean
	rejecting: boolean
	onReject: (reason: string) => Promise<void>
}) {
	const [open, setOpen] = useState(false)
	const [reason, setReason] = useState('')
	const [error, setError] = useState<string | null>(null)
	const trigger = useRef<HTMLButtonElement>(null)

	async function reject() {
		setError(null)
		try {
			await props.onReject(reason.trim())
		} catch (error) {
			setError(errorMessage(error, 'Unable to reject this request.'))
		}
	}

	return (
		<Popover.Root
			modal="trap-focus"
			open={open}
			onOpenChange={(nextOpen, details) => {
				if (props.rejecting) {
					details.cancel()
					return
				}
				if (nextOpen) {
					setReason('')
					setError(null)
				}
				setOpen(nextOpen)
			}}
		>
			<Popover.Trigger
				ref={trigger}
				render={<Button variant="secondary" />}
				disabled={props.busy}
				data-testid="package-merge-request-reject"
			>
				Reject request
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner
					align="start"
					sideOffset={8}
					{...css(overlayPositionerCss)}
				>
					<Popover.Popup
						data-testid="package-merge-request-reject-popover"
						finalFocus={trigger}
						{...css(overlayPopupCss, rejectPopoverCss)}
					>
						<Popover.Title {...css(sectionHeadingCss)}>
							Reject merge request?
						</Popover.Title>
						<Popover.Description {...css(mutedTextCss)}>
							Rejecting deletes the branch <code>{props.branch}</code>.
						</Popover.Description>
						<Field label="Optional reason">
							<Input
								id="package-merge-request-reject-input"
								data-testid="package-merge-request-reject-input"
								type="text"
								value={reason}
								maxLength={200}
								readOnly={props.rejecting}
								onChange={(event) => setReason(event.currentTarget.value)}
							/>
						</Field>
						{error ? (
							<Alert
								tone="error"
								data-testid="package-merge-request-message"
								role="alert"
							>
								{error}
							</Alert>
						) : null}
						<div {...rejectPopoverActionsProps}>
							<Popover.Close
								render={<Button variant="secondary" />}
								disabled={props.rejecting}
							>
								Cancel
							</Popover.Close>
							<Button
								type="button"
								variant="danger"
								disabled={props.busy}
								pending={props.rejecting}
								pendingLabel="Rejecting..."
								data-testid="package-merge-request-reject-now"
								onClick={() => void reject()}
							>
								Reject now
							</Button>
						</div>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	)
}

function MergingLabel() {
	return (
		<span {...css(mergingLabelCss)}>
			<span aria-hidden="true" {...css(inlineSpinnerCss)} />
			Merging...
		</span>
	)
}

function MergeResultNotice(props: { result: MergeResult }) {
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
				'Publish checks failed on the merge result. Review the check results before merging.'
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
	const needsFollowUp =
		props.result.status === 'finish_publishing' ||
		props.result.status === 'credential_needs_approval'
	return (
		<Alert
			data-testid="package-merge-request-result"
			data-status={props.result.status}
			role={props.result.status === 'merged' ? undefined : 'alert'}
			tone={
				props.result.status === 'merged' || needsFollowUp ? 'info' : 'error'
			}
		>
			<p {...css({ '--margin': 0 })}>{message}</p>
			{props.result.status === 'merged' &&
			props.result.upstream_absorb_warning ? (
				<Alert tone="error" role="alert">
					{props.result.upstream_absorb_warning}
				</Alert>
			) : null}
			{props.result.status === 'checks_failed' ? (
				<ul>
					{props.result.checks.failed_checks.map((check, index) => (
						<li key={`${check.kind}-${index}`}>
							<strong>{check.kind}</strong>: {check.message}
						</li>
					))}
				</ul>
			) : null}
		</Alert>
	)
}

function errorMessage(error: unknown, fallback: string) {
	return error instanceof Error ? error.message : fallback
}

const listCss = { '--display': 'grid', '--gap': spacing.xl }

const openWorkspaceCss = {
	'--display': 'grid',
	'--gap': spacing.md,
	'--padding': spacing.lg,
	'--border': `1px solid ${colors.border}`,
	'--border-radius': radius.md,
	'--background-color': colors.primarySoftest,
}

const emptyWorkspaceCss = {
	'--display': 'grid',
	'--justify-items': 'center',
	'--gap': spacing.xs,
	'--padding-block': spacing.lg,
	'--text-align': 'center',
}

const emptyWorkspaceIconCss = {
	'--display': 'grid',
	'--place-items': 'center',
	'--padding': spacing.sm,
	'--margin-block-end': spacing.xs,
	'--border-radius': radius.full,
	'--color': colors.primaryText,
	'--background-color': colors.primarySoft,
}

const historyCss = { '--display': 'grid' }

const historyHeadingCss = {
	'--margin': 0,
	'--margin-block-end': spacing.xs,
	'--font-size': typography.fontSize.sm,
	'--font-weight': typography.fontWeight.semibold,
	'--color': colors.textMuted,
}

const historyItemCss = {
	'--display': 'grid',
	'--gap': spacing.xs,
	'--padding': `${spacing.xs} ${spacing.sm}`,
	'--border-block-start': `1px solid ${colors.border}`,
	'--font-size': typography.fontSize.sm,
}

const pendingBranchesCss = { '--display': 'grid', '--gap': spacing.xs }

const branchFormCss = {
	'--display': 'grid',
	'--gap': spacing.xs,
	'--padding': spacing.sm,
}

const detailCss = { '--display': 'grid', '--gap': spacing.md }

const panelCss = {
	'--display': 'grid',
	'--gap': spacing.xs,
	'--padding': spacing.sm,
	'--border': `1px solid ${colors.border}`,
	'--border-radius': '0.55rem',
	'--background-color': colors.surface,
}

const runningChecksCss = {
	'--border-color': colors.primary,
	'--background-color': colors.primarySoft,
}

const formCss = { '--display': 'grid', '--gap': spacing.xs }

const [plainTextClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text)',
	'--white-space': 'pre-wrap',
})()

const actionsCss = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': spacing.xs,
}

const reviewActionsProps = css(actionsCss, {
	'--align-items': 'flex-end',
	'--gap': spacing.lg,
})

const mergeActionProps = css(actionsCss, { '--align-items': 'center' })

const checksHintCss = {
	'--margin': 0,
	'--font-size': typography.fontSize.sm,
	'--color': colors.textMuted,
}

const rejectPopoverCss = {
	'--display': 'grid',
	'--gap': spacing.sm,
	'--padding': spacing.md,
	'--width': '22rem',
	'--max-height': 'var(--available-height)',
	'--overflow-wrap': 'anywhere',
	'--font-size': typography.fontSize.sm,
}

const rejectPopoverActionsProps = css(actionsCss, {
	'--justify-content': 'flex-end',
})

const mergingLabelCss = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': spacing.xs,
}

const checksHintLinkProps = css(mergingLabelCss, {
	'--color': colors.primaryText,
})

const backLinkCss = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-self': 'start',
	'--gap': spacing.xs,
	'--font-size': typography.fontSize.sm,
}

const sectionHeadingCss = {
	'--margin': 0,
	'--font-size': typography.fontSize.base,
	'--font-weight': typography.fontWeight.semibold,
	'--color': colors.text,
}

const mutedTextCss = { '--margin': 0, '--color': colors.textMuted }

const requestItemCss = {
	'--display': 'grid',
	'--gap': spacing.xs,
	'--padding': spacing.sm,
	'--border': `1px solid ${colors.border}`,
	'--border-radius': '0.55rem',
	'--background-color': colors.surface,
}

const requestItemTitleCss = {
	'--display': 'flex',
	'--align-items': 'center',
	'--flex-wrap': 'wrap',
	'--gap': spacing.xs,
}
