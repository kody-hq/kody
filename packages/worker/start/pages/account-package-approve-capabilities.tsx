import { css, type TokenamiProperties } from '@tokenami/css'
import { orgScopedAgentPrompt } from '#universal/org-copy.ts'
import { routes } from '#universal/routes.ts'
import { parseListingOwnerUsername } from '#universal/community-links.ts'
import { Badge, type BadgeTone } from '../components/badge.tsx'
import { Button } from '../components/button.tsx'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { Inline, Stack, stackCss } from '../components/layout.tsx'
import {
	approvePackageCapabilities,
	approvePackageCapabilitiesAndGoPublic,
	approvePackageCredentialNeeds,
	approvePackageWentPublic,
} from '#start/server/package-mutations'
import {
	anonymousRealtimeSummary,
	approveCapabilitiesPageCopy,
	approvedCapabilitiesPrompt,
	capabilityListLede,
	capabilityReviewReason,
	capabilityReviewSummary,
	credentialSummary,
	credentialVisitorsNote,
	decisionHeading,
	declaredFieldSummary,
	manifestFieldLabel,
	noCapabilitiesMessage,
	reachingDependency,
	uniqueReasonLines,
	storageSummary,
	storageTitle,
	unboundNeedState,
	unboundNeedSummary,
} from '#client/routes/account-package-approve-capabilities-copy.ts'
import {
	approvalStillRunningMessage,
	capabilityApprovalLanded,
	isApprovalTimeout,
	pendingApprovalLanded,
	withApprovalTimeout,
} from '../approval-request.ts'
import { PackageSecurityAuditField } from './package-security-audit-field.tsx'
import { Fragment, useState, type ReactNode } from 'react'

import { useRouter } from '@tanstack/react-router'
import { usePackageMutation } from '../package-mutation.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import {
	AccountManagementMessage,
	AccountManagementShell,
	AccountManagementHeader,
	IdValue,
	MetadataGrid,
	accountDisclosureCss,
} from './account-management-components.tsx'
import type {
	AccountPackagePendingApproval,
	AccountPackageApproveCapabilitiesLoaderData,
} from '#universal/loader-data.ts'
import { describeCapabilityReviewAppAccess } from '#universal/capability-review-app-access.ts'
import { capabilityReviewRowKey } from '#universal/capability-review-row-key.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
/**
 * Raw identifiers for the collapsed Details disclosure. The decision itself
 * reads in plain language; these are copy targets for support and agents.
 */
function approveCapabilitiesDetailItems(
	payload: AccountPackageApproveCapabilitiesLoaderData,
) {
	const items: Array<{ key: string; label: string; value: ReactNode }> = [
		{
			key: 'published-commit',
			label: 'Published commit',
			value: payload.publishedCommit ? (
				<IdValue
					value={payload.publishedCommit}
					visibleCharacters={7}
					label="published commit"
				/>
			) : (
				'Not published'
			),
		},
		{
			key: 'fingerprint',
			label: 'Capability fingerprint',
			value: <IdValue value={payload.fingerprint} label="fingerprint" />,
		},
	]
	for (const approval of payload.pendingApprovals) {
		if (approval.pendingCommit === payload.publishedCommit) continue
		const label =
			approval.reason === 'went_public'
				? 'Commit waiting to go internet-visible'
				: 'Paused commit'
		items.push({
			key: `pending:${approval.id}`,
			label,
			value: (
				<IdValue
					value={approval.pendingCommit}
					visibleCharacters={7}
					label={label.toLowerCase()}
				/>
			),
		})
	}
	const listedCredentialIds = new Set<string>()
	if (
		payload.review.previousCommit &&
		payload.review.previousCommit !== payload.publishedCommit
	) {
		items.push({
			key: 'previous-commit',
			label: 'Previously approved commit',
			value: (
				<IdValue
					value={payload.review.previousCommit}
					visibleCharacters={7}
					label="previously approved commit"
				/>
			),
		})
	}
	items.push(
		{
			key: 'package-name',
			label: 'Package name',
			value: <IdValue value={payload.package.name} label="package name" />,
		},
		{
			key: 'package-id',
			label: 'Package ID',
			value: <IdValue value={payload.package.id} label="package ID" />,
		},
		{
			key: 'source-id',
			label: 'Source ID',
			value: <IdValue value={payload.package.sourceId} label="source ID" />,
		},
	)
	const credentialChangesInOtherDecisions = payload.review.separatePausedChanges
		? payload.pendingApprovals.flatMap((approval) =>
				approval.pendingCommit === payload.publishedCommit
					? []
					: (approval.credentialChanges ?? []).map((change) => ({
							...change,
							label: change.key,
						})),
			)
		: []
	for (const [index, change] of [
		...payload.review.changes,
		...credentialChangesInOtherDecisions,
	].entries()) {
		for (const [when, providerPackage] of [
			['before', change.beforeProviderPackage],
			['after', change.afterProviderPackage],
		] as const) {
			if (!providerPackage) continue
			const label = `${change.label} credential provider package (${when})`
			items.push({
				key: `provider:${index}:${when}`,
				label,
				value: <IdValue value={providerPackage} label={label} />,
			})
		}
		if (change.from) {
			const label = `${change.label} declaring dependency`
			items.push({
				key: `declared-by:${index}`,
				label,
				value: <IdValue value={change.from} label={label} />,
			})
		}
		if ('grantTarget' in change && change.grantTarget) {
			const { resourceType, resourceId, name } = change.grantTarget
			const label = `${change.change === 'removed' ? 'Removed' : change.change === 'added' ? 'Added' : 'Changed'} app access: ${name ?? resourceType}`
			items.push({
				key: `grant-change:${index}`,
				label,
				value: <IdValue value={resourceId} label={label} />,
			})
		}
	}
	for (const need of payload.unboundNeeds) {
		if (!need.secretProviderPackage) continue
		if (
			payload.review.changes.some(
				(change) =>
					change.label === need.needKey &&
					change.afterProviderPackage === need.secretProviderPackage,
			)
		)
			continue
		const label = `${need.needKey} credential provider package`
		items.push({
			key: `need-provider:${need.needKey}`,
			label,
			value: <IdValue value={need.secretProviderPackage} label={label} />,
		})
	}
	for (const entry of payload.entries) {
		if (entry.kind === 'credential' && entry.credentialId) {
			if (listedCredentialIds.has(entry.credentialId)) continue
			listedCredentialIds.add(entry.credentialId)
			const name = entry.name ?? 'Credential'
			items.push({
				key: `credential:${entry.credentialId}`,
				label: `${name} credential ID`,
				value: (
					<IdValue value={entry.credentialId} label={`${name} credential ID`} />
				),
			})
		} else if (entry.kind === 'profile-grant' && entry.profileGrant) {
			const grant = entry.profileGrant
			const label = `App access: ${grant.permissions.join(', ')} on ${grant.resourceType}`
			items.push({
				key: `profile-grant:${grant.resourceType}:${grant.resourceId}`,
				label,
				value: <IdValue value={grant.resourceId} label={label} />,
			})
		} else if (entry.kind === 'storage' && entry.storageId) {
			const dependency = reachingDependency(entry)
			const label = dependency
				? `Package storage ID (${dependency})`
				: 'Package storage ID'
			items.push({
				key: `storage:${entry.storageId}`,
				label,
				value: <IdValue value={entry.storageId} label={label} />,
			})
		}
	}
	return items
}

const approveCapabilitiesRouteId =
	'/_app/@{$username}_/$kodyId_/approve-capabilities'

export function AccountPackageApproveCapabilitiesRoute({
	payload,
	username,
}: {
	payload: AccountPackageApproveCapabilitiesLoaderData
	username: string
	kodyId: string
}) {
	const capabilities = usePackageMutation(
		payload.package.id,
		withApprovalTimeout(approvePackageCapabilities),
		'approve-capabilities',
	)
	const goPublic = usePackageMutation(
		payload.package.id,
		withApprovalTimeout(approvePackageCapabilitiesAndGoPublic),
		'approve-capabilities-and-go-public',
	)
	const credentials = usePackageMutation(
		payload.package.id,
		withApprovalTimeout(approvePackageCredentialNeeds),
		'approve-credential-needs',
	)
	const wentPublic = usePackageMutation(
		payload.package.id,
		withApprovalTimeout(approvePackageWentPublic),
		'approve-went-public',
	)
	const capture = useSubmitterScope()
	const router = useRouter()
	const [approvingRequestId, setApprovingRequestId] = useState<string | null>(
		null,
	)
	const [approvingCapabilities, setApprovingCapabilities] = useState(false)
	const busy =
		capabilities.pendingAction !== undefined ||
		approvingRequestId !== null ||
		approvingCapabilities
	const goPublicRequestId = payload.goPublicRequestId ?? null
	const allPendingApprovals = payload.pendingApprovals ?? []
	const pendingApprovals = goPublicRequestId
		? allPendingApprovals.filter(
				(approval) => approval.id !== goPublicRequestId,
			)
		: allPendingApprovals
	const hasWentPublicPending = pendingApprovals.some(
		(approval) => approval.reason === 'went_public',
	)
	const hasCredentialNeedsPending = pendingApprovals.some(
		(approval) => approval.reason === 'credential_needs_changed',
	)
	const [message, setMessage] = useState<string | null>(null)
	const [publishWorkflowId, setPublishWorkflowId] = useState<string | null>(
		null,
	)
	const credentialEntries = payload.entries.filter(
		(entry) => entry.kind === 'credential',
	)
	const storageEntries = payload.entries.filter(
		(entry) => entry.kind === 'storage',
	)
	const realtimeEntries = payload.entries.filter(
		(entry) => entry.kind === 'realtime',
	)
	const profileGrantEntries = payload.entries.filter(
		(entry) => entry.kind === 'profile-grant',
	)
	const { unboundNeeds, declaredFields } = payload
	/** Fresh page data after a timed-out approve; null when it cannot load. */
	async function rereadAfterTimeout() {
		try {
			await router.invalidate({ sync: true })
		} catch {
			return null
		}
		const match = router.state.matches.find(
			(entry) => entry.routeId === approveCapabilitiesRouteId,
		)
		const data = match?.loaderData as
			| { payload?: AccountPackageApproveCapabilitiesLoaderData }
			| undefined
		return data?.payload ?? null
	}
	async function approvePending(approval: AccountPackagePendingApproval) {
		if (!approval.approveAction || busy) return
		const isCurrent = capture()
		setApprovingRequestId(approval.id)
		try {
			const input = { packageId: payload.package.id, requestId: approval.id }
			const result =
				approval.approveAction === 'approve-credential-needs'
					? await credentials.submit(input)
					: await wentPublic.submit(input)
			if (isCurrent()) {
				setPublishWorkflowId(result.publishWorkflowId ?? null)
				await router.invalidate({ sync: true })
				if (isCurrent()) setMessage(null)
			}
		} catch (error) {
			if (!isCurrent()) return
			if (isApprovalTimeout(error)) {
				const fresh = await rereadAfterTimeout()
				if (isCurrent())
					setMessage(
						fresh && pendingApprovalLanded(fresh, approval.id)
							? null
							: approvalStillRunningMessage,
					)
				return
			}
			setMessage(
				error instanceof Error
					? error.message
					: 'Could not approve this publish.',
			)
		} finally {
			if (isCurrent()) setApprovingRequestId(null)
		}
	}
	async function approveCapabilities() {
		if (!payload.publishedCommit || busy) return
		setApprovingCapabilities(true)
		const isCurrent = capture()
		try {
			const input = {
				packageId: payload.package.id,
				fingerprint: payload.fingerprint,
			}
			if (goPublicRequestId)
				await goPublic.submit({ ...input, requestId: goPublicRequestId })
			else
				await capabilities.submit({
					...input,
					fingerprint: payload.approvalFingerprint ?? input.fingerprint,
				})
			if (isCurrent()) {
				if (payload.package.isInternetVisible || goPublicRequestId)
					await router.navigate({ to: payload.settingsHref })
				else await router.invalidate({ sync: true })
				if (isCurrent()) setMessage(null)
			}
		} catch (error) {
			if (!isCurrent()) return
			if (isApprovalTimeout(error)) {
				const fresh = await rereadAfterTimeout()
				if (!isCurrent()) return
				if (
					fresh &&
					capabilityApprovalLanded(fresh, {
						fingerprint: payload.fingerprint,
						goPublicRequestId,
					})
				) {
					if (fresh.package.isInternetVisible)
						await router.navigate({ to: payload.settingsHref })
					if (isCurrent()) setMessage(null)
				} else setMessage(approvalStillRunningMessage)
				return
			}
			setMessage(
				error instanceof Error
					? error.message
					: 'Could not approve capabilities.',
			)
		} finally {
			if (isCurrent()) setApprovingCapabilities(false)
		}
	}
	const appAccessPending = payload.appAccessReview?.status === 'pending'
	const { changes, previousCommit, isHeld } = payload.review
	const alreadyApproved =
		payload.fingerprintMatchesApproval &&
		!isHeld &&
		payload.appAccessReview == null &&
		goPublicRequestId === null &&
		pendingApprovals.length === 0
	const pageCopy = approveCapabilitiesPageCopy(payload, alreadyApproved)
	const restingApproveLabel = goPublicRequestId
		? 'Approve and make internet-visible'
		: appAccessPending
			? 'Approve app access'
			: payload.review.previousCommit
				? 'Re-approve capability set'
				: 'Approve capability set'

	const showCapabilityApprove = pageCopy.mentionInternet && !alreadyApproved
	const capabilityWaiting =
		showCapabilityApprove &&
		(goPublicRequestId !== null ||
			isHeld ||
			appAccessPending ||
			!payload.fingerprintMatchesApproval)
	const waitingCount = pendingApprovals.length + (capabilityWaiting ? 1 : 0)
	const firstApproval = !previousCommit && !hasCredentialNeedsPending
	const reviewSummary = capabilityReviewSummary(changes)
	const reviewReason = firstApproval ? null : capabilityReviewReason(payload)
	const separateCredentialApprovals = payload.review.separatePausedChanges
		? pendingApprovals.filter(
				(approval) =>
					approval.credentialChanges?.length &&
					approval.pendingCommit !== payload.publishedCommit,
			)
		: []
	const addedRows = new Set(
		changes.flatMap((change) =>
			change.change === 'added' && change.row ? [change.row] : [],
		),
	)
	const waitingSummary =
		[
			reviewSummary,
			separateCredentialApprovals.length
				? 'Another publish has changed credential needs'
				: null,
			hasWentPublicPending || goPublicRequestId
				? 'Make this package internet-visible'
				: null,
		]
			.filter(Boolean)
			.join(' · ') ||
		(hasCredentialNeedsPending
			? 'Changed credential needs'
			: firstApproval
				? 'First capability approval'
				: 'Re-approve the capability set')
	const decisionCount =
		pendingApprovals.length + (showCapabilityApprove ? 1 : 0)
	const status = decisionStatus({
		mentionInternet: pageCopy.mentionInternet,
		isInternetVisible: payload.package.isInternetVisible,
		isHeld,
		appAccessPending,
	})
	const blocker = payload.selfPublishBlocker
	const waitingLine =
		hasWentPublicPending || goPublicRequestId
			? 'Internet-visible serving stays off until you approve.'
			: hasCredentialNeedsPending
				? 'The previously published version keeps running until you approve.'
				: appAccessPending
					? 'The app keeps its current access until you approve. Its calls that need more fail with an error.'
					: null
	const capabilityButton = showCapabilityApprove ? (
		<Button
			type="button"
			disabled={
				busy ||
				!payload.publishedCommit ||
				payload.review.heldCredentialChangesUnavailable
			}
			data-testid="package-approve-capabilities"
			variant="primary"
			mobileFullWidth
			pending={approvingCapabilities}
			pendingLabel="Approving…"
			onClick={() => void approveCapabilities()}
		>
			{restingApproveLabel}
		</Button>
	) : null
	function pendingButton(approval: AccountPackagePendingApproval) {
		return (
			<Button
				type="button"
				disabled={busy}
				data-testid="package-pending-approval-approve"
				variant="primary"
				mobileFullWidth
				pending={approvingRequestId === approval.id}
				pendingLabel="Approving…"
				onClick={() => void approvePending(approval)}
			>
				{approval.reason === 'went_public'
					? 'Approve and make internet-visible'
					: 'Approve credential needs and publish'}
			</Button>
		)
	}
	const onlyPending =
		decisionCount === 1 && pendingApprovals[0] ? pendingApprovals[0] : null
	const hasCapabilities =
		payload.entries.length > 0 ||
		unboundNeeds.length > 0 ||
		declaredFields.length > 0

	return (
		<AccountManagementShell layout="detail" busy={busy} maxWidth="46rem">
			<AccountManagementHeader
				eyebrow={
					<p
						data-testid="package-approve-capabilities-package"
						{...css(packageContextCss)}
					>
						{payload.package.kodyId.replace(/[-_]+/g, ' ')}
					</p>
				}
				title={pageCopy.title}
				description={pageCopy.description}
			/>
			{message ? (
				<AccountManagementMessage tone="error">
					{message}
				</AccountManagementMessage>
			) : null}
			{publishWorkflowId ? (
				<AccountManagementMessage>
					Approval received. Check the workflow for the publish result.{' '}
					<a
						href={routes.orgWorkflows.href({
							orgSlug: username,
							rest: publishWorkflowId,
						})}
					>
						View publish workflow
					</a>
				</AccountManagementMessage>
			) : null}

			{payload.publishedCommit ? (
				<Stack
					as="section"
					gap="sm"
					aria-labelledby="package-capability-review-heading"
				>
					<h2
						id="package-capability-review-heading"
						className={listHeadingClass}
					>
						{firstApproval
							? 'First approval'
							: 'What changed since you last approved'}
					</h2>
					{firstApproval ? (
						<p {...css(smallMutedCss)}>
							There is no previously approved capability set to compare.
						</p>
					) : (
						<>
							{reviewReason ? (
								<p {...css(smallMutedCss)}>{reviewReason}</p>
							) : null}
							{payload.review.heldCredentialChangesUnavailable ? (
								<p {...css(smallMutedCss)}>
									Credential need changes could not be compared. Reload the
									review before approving.
								</p>
							) : payload.review.declarationsUnavailable ? (
								<p {...css(smallMutedCss)}>
									Declared capabilities could not be compared. Review the full
									capability set below.
								</p>
							) : null}
							{changes.length ? (
								<Stack as="ul" gap="sm">
									{changes.map((change, index) => (
										<CapabilityCard
											key={index}
											testId={`package-capability-review-${change.change}`}
											title={
												change.grantTarget?.name
													? `${change.label}: ${change.grantTarget.name}`
													: change.label
											}
											kind={
												change.change === 'added'
													? 'New'
													: change.change === 'removed'
														? 'Removed'
														: 'Changed'
											}
											tone={change.change === 'added' ? 'accent' : 'neutral'}
										>
											{change.before ? (
												<p {...css(smallMutedCss)}>
													{change.change === 'changed' ? 'Before: ' : ''}
													{change.before}
												</p>
											) : null}
											{change.after ? (
												<p {...css(smallMutedCss)}>
													{change.change === 'changed' && change.before
														? 'Now: '
														: ''}
													{change.after}
												</p>
											) : null}
											{change.beforeProviderPackage !==
											change.afterProviderPackage ? (
												<p {...css(smallMutedCss)}>
													See Details for the credential provider package.
												</p>
											) : null}
											{change.from ? (
												<p {...css(smallMutedCss)}>
													Declared by a dependency. See Details for its name.
												</p>
											) : null}
										</CapabilityCard>
									))}
								</Stack>
							) : !payload.review.declarationsUnavailable &&
							  !payload.review.heldCredentialChangesUnavailable ? (
								<p {...css(smallMutedCss)}>
									{payload.fingerprintMatchesApproval
										? 'No capability changes to review.'
										: 'No differences could be shown. Review the full capability set below.'}
								</p>
							) : null}
						</>
					)}
				</Stack>
			) : null}

			<section
				data-testid="package-approve-decision"
				aria-labelledby="package-approve-decision-heading"
				{...decisionBarProps}
			>
				<Inline gap="sm" align="center" justify="between">
					<h2
						id="package-approve-decision-heading"
						{...css(decisionHeadingCss)}
					>
						{alreadyApproved
							? 'Already approved'
							: decisionHeading(waitingCount)}
					</h2>
					<Badge tone={status.tone} data-testid="package-approve-status">
						{status.label}
					</Badge>
				</Inline>
				{waitingCount > 0 ? (
					<p
						data-testid="package-approve-waiting-summary"
						{...css(smallMutedCss)}
					>
						{waitingSummary}
					</p>
				) : null}
				{blocker ? (
					<p data-testid="package-self-publish-blocker" {...css(smallMutedCss)}>
						{blocker.reasons.length > 0 ? (
							<>
								Agents cannot make this internet-visible without you.{' '}
								<span data-testid="package-self-publish-blocker-reasons">
									{uniqueReasonLines(
										blocker.reasons,
										payload.package.sourceId,
									).map((line, index) => (
										<Fragment key={`${line.kind}-${String(index)}`}>
											{index > 0 ? ' ' : null}
											<span data-reason-kind={line.kind}>{line.text}</span>
										</Fragment>
									))}
								</span>
							</>
						) : (
							blocker.message
						)}
					</p>
				) : waitingLine ? (
					<p {...css(smallMutedCss)}>{waitingLine}</p>
				) : null}
				{!payload.publishedCommit && pageCopy.mentionInternet ? (
					<p {...css(smallMutedCss)}>
						Publish this package before approving internet-visible capabilities.
					</p>
				) : null}
				{hasCredentialNeedsPending && payload.package.isInternetVisible ? (
					<p {...css(smallMutedCss)}>
						This decision only approves the credential needs shown here. Any
						wider app capabilities require a separate review and approval.
					</p>
				) : null}
				{alreadyApproved ? (
					<p {...css(smallMutedCss)}>
						These capabilities are already approved for {payload.package.name}
						{payload.latestApprovedAt ? ` (${payload.latestApprovedAt})` : ''}.
					</p>
				) : null}
				{decisionCount > 1 ? (
					<Stack as="ul" gap="sm">
						{pendingApprovals.map((approval) => (
							<li
								key={approval.id}
								data-testid="package-pending-approval"
								{...cardProps}
							>
								<strong className={cardTitleClass}>
									{approval.reasonLabel}
								</strong>
								{separateCredentialApprovals.includes(approval) ? (
									<>
										<p {...css(smallMutedCss)}>
											A later version is waiting to publish. These changes are
											separate from the capability set above.
										</p>
										{approval.credentialChanges?.map((change) => (
											<div key={change.key} {...css(smallMutedCss)}>
												<strong>{change.key}</strong>{' '}
												<Badge
													tone={
														change.change === 'added' ? 'accent' : 'neutral'
													}
												>
													{change.change === 'added' ? 'New' : 'Changed'}
												</Badge>
												{change.before ? <p>Before: {change.before}</p> : null}
												<p>
													{change.before ? 'Now: ' : ''}
													{change.after}
												</p>
												{change.from ? (
													<p>
														Declared by a dependency. See Details for its name.
													</p>
												) : null}
												{change.beforeProviderPackage !==
												change.afterProviderPackage ? (
													<p>
														See Details for the credential provider package.
													</p>
												) : null}
											</div>
										))}
									</>
								) : (
									(
										approval.credentialChanges?.map(
											(change) => `${change.key}: ${change.after}`,
										) ?? approval.changes
									).map((change) => (
										<p key={change} {...css(smallMutedCss)}>
											{change}
										</p>
									))
								)}
								<Inline gap="sm">{pendingButton(approval)}</Inline>
							</li>
						))}
						{showCapabilityApprove ? (
							<li
								data-testid="package-approve-capabilities-decision"
								{...cardProps}
							>
								<strong className={cardTitleClass}>Capability set</strong>
								<p {...css(smallMutedCss)}>
									{goPublicRequestId
										? 'Records the capability set below and turns on internet-visible serving.'
										: 'Records the capability set below.'}
								</p>
								<Inline gap="sm">{capabilityButton}</Inline>
							</li>
						) : null}
					</Stack>
				) : null}
				<Inline gap="sm">
					{alreadyApproved ? (
						<CopyTextButton
							idleLabel="Copy prompt for your agent"
							value={orgScopedAgentPrompt(
								approvedCapabilitiesPrompt(payload),
								parseListingOwnerUsername(payload.package.name),
							)}
						/>
					) : null}
					{decisionCount === 1
						? onlyPending
							? pendingButton(onlyPending)
							: capabilityButton
						: null}
					<Button
						href={payload.settingsHref}
						variant="secondary"
						mobileFullWidth
						data-testid="package-approve-capabilities-back"
					>
						Back to settings
					</Button>
				</Inline>
			</section>

			{payload.publishedCommit ? (
				<Stack
					as="section"
					gap="sm"
					data-testid="package-approve-capabilities-list"
					aria-labelledby="package-approve-capabilities-list-heading"
				>
					<h2
						id="package-approve-capabilities-list-heading"
						className={listHeadingClass}
					>
						What this package may do
					</h2>
					{hasCapabilities ? (
						<>
							<p {...css(smallMutedCss)}>
								{capabilityListLede({
									isInternetVisible: payload.package.isInternetVisible,
									mentionInternet: pageCopy.mentionInternet,
									hasUnboundNeeds: unboundNeeds.length > 0,
									isHeld,
								})}
							</p>
							<Stack as="ul" gap="sm">
								{credentialEntries.map((entry) => {
									const visitorsNote = credentialVisitorsNote(entry)
									return (
										<CapabilityCard
											key={capabilityReviewRowKey(entry)}
											testId="package-approve-capabilities-credential"
											title={entry.name ?? 'Unnamed credential'}
											kind="Credential"
											isNew={addedRows.has(capabilityReviewRowKey(entry))}
										>
											<p {...css(smallMutedCss)}>{credentialSummary(entry)}</p>
											{visitorsNote ? (
												<p
													data-testid="package-approve-capabilities-credential-visitors"
													{...noteProps}
												>
													{visitorsNote}
												</p>
											) : null}
										</CapabilityCard>
									)
								})}
								{unboundNeeds.map((need) => (
									<CapabilityCard
										key={need.needKey}
										testId="package-approve-capabilities-unbound-need"
										title={need.needKey}
										kind={need.invalid ? 'Invalid' : 'Needs a credential'}
										tone={need.invalid ? 'danger' : 'neutral'}
										isNew={addedRows.has(`need:${need.needKey}`)}
									>
										<p {...css(smallMutedCss)}>
											{unboundNeedSummary(need)}.{' '}
											<span data-testid="package-approve-capabilities-unbound-need-state">
												{unboundNeedState(need)}.
											</span>
										</p>
										{need.description.trim() ? (
											<p {...css(smallMutedCss)}>{need.description}</p>
										) : null}
									</CapabilityCard>
								))}
								{storageEntries.map((entry) => (
									<CapabilityCard
										key={entry.storageId}
										testId="package-approve-capabilities-storage"
										title={storageTitle(entry)}
										isNew={addedRows.has(capabilityReviewRowKey(entry))}
										kind={
											entry.storageAccess === 'read' ? 'Read only' : 'Storage'
										}
									>
										<p {...css(smallMutedCss)}>{storageSummary(entry)}</p>
									</CapabilityCard>
								))}
								{realtimeEntries.map((entry) => (
									<CapabilityCard
										key={`realtime:${entry.anonymousRealtime ?? ''}`}
										testId="package-approve-capabilities-realtime"
										title="Anonymous realtime"
										kind="Realtime"
										isNew={addedRows.has(capabilityReviewRowKey(entry))}
									>
										<p {...css(smallMutedCss)}>
											{anonymousRealtimeSummary(entry)}
										</p>
									</CapabilityCard>
								))}
								{profileGrantEntries.map((entry) => (
									<CapabilityCard
										key={`profile-grant:${entry.profileGrant?.resourceType ?? ''}:${entry.profileGrant?.resourceId ?? ''}`}
										testId="package-approve-capabilities-profile-grant"
										title="App access"
										kind="Access"
										isNew={addedRows.has(capabilityReviewRowKey(entry))}
									>
										<p {...css(smallMutedCss)}>
											{`${describeCapabilityReviewAppAccess(entry.profileGrant)}.`}
										</p>
									</CapabilityCard>
								))}
								{declaredFields.map((item) => (
									<CapabilityCard
										key={`${item.field}:${item.via.join('/')}`}
										testId="package-approve-capabilities-declared-field"
										title={manifestFieldLabel(item.field)}
										kind="Declared"
										isNew={addedRows.has(
											`field:${item.field}:${item.via.join('/')}`,
										)}
									>
										<p {...css(smallMutedCss)}>{declaredFieldSummary(item)}</p>
									</CapabilityCard>
								))}
							</Stack>
						</>
					) : (
						<p
							data-testid="package-approve-capabilities-empty"
							{...css(smallMutedCss)}
						>
							{noCapabilitiesMessage}
						</p>
					)}
				</Stack>
			) : null}
			<PackageSecurityAuditField
				audit={payload.securityAudit}
				packageName={payload.package.name}
				hasPausedPublish={allPendingApprovals.some(
					(approval) => approval.pendingCommit !== payload.publishedCommit,
				)}
			/>
			<details
				data-testid="package-approve-capabilities-details"
				{...css(accountDisclosureCss)}
			>
				<summary>Details for support and agents</summary>
				<MetadataGrid items={approveCapabilitiesDetailItems(payload)} />
			</details>
		</AccountManagementShell>
	)
}

function decisionStatus(input: {
	mentionInternet: boolean
	isInternetVisible: boolean
	isHeld: boolean
	appAccessPending: boolean
}): { label: string; tone: BadgeTone } {
	if (input.isHeld) return { label: 'Publish held', tone: 'warning' }
	if (input.appAccessPending)
		return { label: 'App access waits', tone: 'warning' }
	if (!input.mentionInternet)
		return { label: 'Publish paused', tone: 'warning' }
	return input.isInternetVisible
		? { label: 'Internet-visible', tone: 'accent' }
		: { label: 'Not yet internet-visible', tone: 'warning' }
}

function CapabilityCard(props: {
	testId: string
	title: string
	kind: string
	tone?: BadgeTone
	isNew?: boolean
	children: ReactNode
}) {
	return (
		<li data-testid={props.testId} {...cardProps}>
			<Inline gap="sm" align="baseline" justify="between">
				<strong className={cardTitleClass}>{props.title}</strong>
				<Inline gap="xs">
					<Badge tone={props.tone}>{props.kind}</Badge>
					{props.isNew ? <Badge tone="accent">New</Badge> : null}
				</Inline>
			</Inline>
			{props.children}
		</li>
	)
}

const packageContextCss: TokenamiProperties = {
	'--margin': 0,
	'--width': 'fit-content',
	'--max-width': '100%',
	'--overflow-wrap': 'anywhere',
	'--font-size': typography.fontSize.sm,
	'--font-weight': typography.fontWeight.semibold,
	'--text-transform': 'capitalize',
	'--color': colors.primaryText,
	'--background-color': colors.primarySoft,
	'--border-radius': radius.full,
	'--padding': `${spacing.xs} ${spacing.sm}`,
}

const smallMutedCss: TokenamiProperties = {
	'--margin': 0,
	'--color': colors.textMuted,
	'--font-size': typography.fontSize.sm,
}

const noteProps = css(smallMutedCss, {
	'--color': colors.text,
	'--font-weight': typography.fontWeight.semibold,
})

const cardProps = css(stackCss('xs'), {
	'--padding': spacing.md,
	'--border-radius': radius.md,
	'--border': `1px solid ${colors.border}`,
	'--background-color': colors.surface,
	'--min-width': '0',
})

const decisionBarProps = css(stackCss('sm'), {
	'--padding': spacing.md,
	'--border-radius': radius.md,
	'--border': `1px solid ${colors.border}`,
	'--background-color': colors.surface,
})

const decisionHeadingCss: TokenamiProperties = {
	'--margin': 0,
	'--font-size': typography.fontSize.base,
	'--font-weight': typography.fontWeight.semibold,
	'--color': colors.text,
}

const [listHeadingClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_lg)',
	'--font-weight': 'var(--weight_semibold)',
	'--color': 'var(--color_text)',
})()

const [cardTitleClass] = css.compose({
	'--color': 'var(--color_text)',
	'--font-weight': 'var(--weight_semibold)',
	'--overflow-wrap': 'anywhere',
})()
