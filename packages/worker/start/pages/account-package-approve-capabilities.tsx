/** @jsxImportSource @emotion/react */
import { Badge, type BadgeTone } from '../components/badge.tsx'
import { Button } from '../components/button.tsx'
import { Inline, Stack, stackCss } from '../components/layout.tsx'
import {
	approvePackageCapabilities,
	approvePackageCapabilitiesAndGoPublic,
	approvePackageCredentialNeeds,
	approvePackageWentPublic,
} from '#start/server/package-mutations'
import {
	approveCapabilitiesPageCopy,
	capabilityListLede,
	credentialSummary,
	credentialVisitorsNote,
	credentialEntryKey,
	decisionHeading,
	declaredFieldSummary,
	manifestFieldLabel,
	noCapabilitiesMessage,
	reachingDependency,
	selfPublishReasonText,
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
import type { CSSObject } from '@emotion/react'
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
				<IdValue value={payload.publishedCommit} label="published commit" />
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
				<IdValue value={approval.pendingCommit} label={label.toLowerCase()} />
			),
		})
	}
	const listedCredentialIds = new Set<string>()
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
	const pageCopy = approveCapabilitiesPageCopy(payload)
	const hasWentPublicPending = pendingApprovals.some(
		(approval) => approval.reason === 'went_public',
	)
	const hasCredentialNeedsPending = pendingApprovals.some(
		(approval) => approval.reason === 'credential_needs_changed',
	)
	const [message, setMessage] = useState<string | null>(null)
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
		setMessage(null)
		try {
			const input = { packageId: payload.package.id, requestId: approval.id }
			if (approval.approveAction === 'approve-credential-needs')
				await credentials.submit(input)
			else await wentPublic.submit(input)
			if (isCurrent()) await router.invalidate({ sync: true })
		} catch (error) {
			if (!isCurrent()) return
			if (isApprovalTimeout(error)) {
				const fresh = await rereadAfterTimeout()
				if (
					isCurrent() &&
					!(fresh && pendingApprovalLanded(fresh, approval.id))
				)
					setMessage(approvalStillRunningMessage)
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
		setMessage(null)
		try {
			const input = {
				packageId: payload.package.id,
				fingerprint: payload.fingerprint,
			}
			if (goPublicRequestId)
				await goPublic.submit({ ...input, requestId: goPublicRequestId })
			else await capabilities.submit(input)
			if (isCurrent()) {
				if (payload.package.isInternetVisible || goPublicRequestId)
					await router.navigate({ to: payload.settingsHref })
				else await router.invalidate({ sync: true })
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
	const restingApproveLabel = goPublicRequestId
		? 'Approve and make internet-visible'
		: payload?.package.isInternetVisible
			? 'Re-approve capability set'
			: 'Approve capability set'
	const approveActionLabel = approvingCapabilities
		? 'Approving…'
		: restingApproveLabel

	const showCapabilityApprove = pageCopy.mentionInternet
	const capabilityWaiting =
		showCapabilityApprove &&
		(goPublicRequestId !== null || !payload.fingerprintMatchesApproval)
	const waitingCount = pendingApprovals.length + (capabilityWaiting ? 1 : 0)
	const decisionCount =
		pendingApprovals.length + (showCapabilityApprove ? 1 : 0)
	const status = decisionStatus({
		mentionInternet: pageCopy.mentionInternet,
		isInternetVisible: payload.package.isInternetVisible,
	})
	const blocker = payload.selfPublishBlocker
	const waitingLine =
		hasWentPublicPending || goPublicRequestId
			? 'Internet-visible serving stays off until you approve.'
			: hasCredentialNeedsPending
				? 'The previously published version keeps running until you approve.'
				: null
	const capabilityButton = showCapabilityApprove ? (
		<Button
			type="button"
			disabled={busy || !payload.publishedCommit}
			data-testid="package-approve-capabilities"
			variant="primary"
			mobileFullWidth
			onClick={() => void approveCapabilities()}
		>
			{approveActionLabel}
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
				onClick={() => void approvePending(approval)}
			>
				{approvingRequestId === approval.id
					? 'Approving…'
					: approval.reason === 'went_public'
						? 'Approve and make internet-visible'
						: 'Approve and publish'}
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
						css={packageContextCss}
					>
						{payload.package.name}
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

			<section
				data-testid="package-approve-decision"
				aria-labelledby="package-approve-decision-heading"
				css={decisionBarCss}
			>
				<Inline gap="sm" align="center" justify="between">
					<h2 id="package-approve-decision-heading" css={decisionHeadingCss}>
						{decisionHeading(waitingCount)}
					</h2>
					<Badge tone={status.tone} data-testid="package-approve-status">
						{status.label}
					</Badge>
				</Inline>
				{blocker ? (
					<p data-testid="package-self-publish-blocker" css={smallMutedCss}>
						{blocker.reasons.length > 0 ? (
							<>
								Agents cannot make this internet-visible without you.{' '}
								<span data-testid="package-self-publish-blocker-reasons">
									{blocker.reasons.map((reason, index) => (
										<Fragment key={`${reason.kind}-${String(index)}`}>
											{index > 0 ? ' ' : null}
											<span data-reason-kind={reason.kind}>
												{selfPublishReasonText(
													reason,
													payload.package.sourceId,
												)}
											</span>
										</Fragment>
									))}
								</span>
							</>
						) : (
							blocker.message
						)}
					</p>
				) : waitingLine ? (
					<p css={smallMutedCss}>{waitingLine}</p>
				) : null}
				{!payload.publishedCommit && pageCopy.mentionInternet ? (
					<p css={smallMutedCss}>
						Publish this package before approving internet-visible capabilities.
					</p>
				) : null}
				{payload.fingerprintMatchesApproval && !hasCredentialNeedsPending ? (
					<p css={smallMutedCss}>
						This capability set is already approved
						{payload.latestApprovedAt ? ` (${payload.latestApprovedAt})` : ''}
						{payload.package.isInternetVisible
							? '. Approving again keeps internet-visible on for the same set.'
							: '.'}
					</p>
				) : null}
				{decisionCount > 1 ? (
					<Stack as="ul" gap="sm">
						{pendingApprovals.map((approval) => (
							<li
								key={approval.id}
								data-testid="package-pending-approval"
								css={cardCss}
							>
								<strong css={cardTitleCss}>{approval.reasonLabel}</strong>
								{approval.changes.map((change) => (
									<p key={change} css={smallMutedCss}>
										{change}
									</p>
								))}
								<Inline gap="sm">{pendingButton(approval)}</Inline>
							</li>
						))}
						{showCapabilityApprove ? (
							<li
								data-testid="package-approve-capabilities-decision"
								css={cardCss}
							>
								<strong css={cardTitleCss}>Capability set</strong>
								<p css={smallMutedCss}>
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
						css={listHeadingCss}
					>
						What this package may do
					</h2>
					{hasCapabilities ? (
						<>
							<p css={smallMutedCss}>
								{capabilityListLede({
									isInternetVisible: payload.package.isInternetVisible,
									mentionInternet: pageCopy.mentionInternet,
									hasUnboundNeeds: unboundNeeds.length > 0,
								})}
							</p>
							<Stack as="ul" gap="sm">
								{credentialEntries.map((entry) => {
									const visitorsNote = credentialVisitorsNote(entry)
									return (
										<CapabilityCard
											key={credentialEntryKey(entry)}
											testId="package-approve-capabilities-credential"
											title={entry.name ?? 'Unnamed credential'}
											kind="Credential"
										>
											<p css={smallMutedCss}>
												{`${credentialSummary(entry)}. ${
													entry.hosts.length > 0
														? `Can only be sent to ${entry.hosts.join(', ')}.`
														: 'No hosts approved yet.'
												}`}
											</p>
											{visitorsNote ? (
												<p
													data-testid="package-approve-capabilities-credential-visitors"
													css={noteCss}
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
									>
										<p css={smallMutedCss}>
											{unboundNeedSummary(need)}.{' '}
											<span data-testid="package-approve-capabilities-unbound-need-state">
												{unboundNeedState(need)}.
											</span>
										</p>
										{need.description.trim() ? (
											<p css={smallMutedCss}>{need.description}</p>
										) : null}
									</CapabilityCard>
								))}
								{storageEntries.map((entry) => (
									<CapabilityCard
										key={entry.storageId}
										testId="package-approve-capabilities-storage"
										title={storageTitle(entry)}
										kind={
											entry.storageAccess === 'read' ? 'Read only' : 'Storage'
										}
									>
										<p css={smallMutedCss}>{storageSummary(entry)}</p>
									</CapabilityCard>
								))}
								{realtimeEntries.map((entry) => (
									<CapabilityCard
										key={`realtime:${entry.anonymousRealtime ?? ''}`}
										testId="package-approve-capabilities-realtime"
										title="Anonymous realtime"
										kind="Realtime"
									>
										<p css={smallMutedCss}>
											{entry.anonymousRealtime === 'two-way'
												? 'Visitors who are not signed in can open live connections and send messages to the app realtime code (kody.app.realtime.anonymous: "two-way").'
												: 'Visitors who are not signed in can open live connections that receive broadcasts. App code never runs for their messages (kody.app.realtime.anonymous: "receive").'}
										</p>
									</CapabilityCard>
								))}
								{profileGrantEntries.map((entry) => (
									<CapabilityCard
										key={`profile-grant:${entry.profileGrant?.resourceType ?? ''}:${entry.profileGrant?.resourceId ?? ''}`}
										testId="package-approve-capabilities-profile-grant"
										title="App access"
										kind="Access"
									>
										<p css={smallMutedCss}>
											{`The app may use ${(entry.profileGrant?.permissions ?? []).join(', ')} on ${entry.profileGrant?.resourceType ?? 'resource'} ${entry.profileGrant?.resourceId ?? ''}, while its publisher still has that access.`}
										</p>
									</CapabilityCard>
								))}
								{declaredFields.map((item) => (
									<CapabilityCard
										key={`${item.field}:${item.via.join('/')}`}
										testId="package-approve-capabilities-declared-field"
										title={manifestFieldLabel(item.field)}
										kind="Declared"
									>
										<p css={smallMutedCss}>{declaredFieldSummary(item)}</p>
									</CapabilityCard>
								))}
							</Stack>
						</>
					) : (
						<p
							data-testid="package-approve-capabilities-empty"
							css={smallMutedCss}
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
				css={accountDisclosureCss}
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
}): { label: string; tone: BadgeTone } {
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
	children: ReactNode
}) {
	return (
		<li data-testid={props.testId} css={cardCss}>
			<Inline gap="sm" align="baseline" justify="between">
				<strong css={cardTitleCss}>{props.title}</strong>
				<Badge tone={props.tone}>{props.kind}</Badge>
			</Inline>
			{props.children}
		</li>
	)
}

const packageContextCss: CSSObject = {
	margin: 0,
	width: 'fit-content',
	maxWidth: '100%',
	overflowWrap: 'anywhere',
	fontSize: typography.fontSize.sm,
	fontWeight: typography.fontWeight.semibold,
	color: colors.primaryText,
	backgroundColor: colors.primarySoft,
	borderRadius: radius.full,
	padding: `${spacing.xs} ${spacing.sm}`,
}

const smallMutedCss: CSSObject = {
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
}

const noteCss: CSSObject = {
	...smallMutedCss,
	color: colors.text,
	fontWeight: typography.fontWeight.semibold,
}

const cardCss: CSSObject = {
	...stackCss('xs'),
	padding: spacing.md,
	borderRadius: radius.md,
	border: `1px solid ${colors.border}`,
	backgroundColor: colors.surface,
	minWidth: 0,
}

const decisionBarCss: CSSObject = {
	...stackCss('sm'),
	padding: spacing.md,
	borderRadius: radius.md,
	border: `1px solid ${colors.border}`,
	backgroundColor: colors.surface,
}

const decisionHeadingCss: CSSObject = {
	margin: 0,
	fontSize: typography.fontSize.base,
	fontWeight: typography.fontWeight.semibold,
	color: colors.text,
}

const listHeadingCss: CSSObject = {
	margin: 0,
	fontSize: typography.fontSize.lg,
	fontWeight: typography.fontWeight.semibold,
	color: colors.text,
}

const cardTitleCss: CSSObject = {
	color: colors.text,
	fontWeight: typography.fontWeight.semibold,
	overflowWrap: 'anywhere',
}
