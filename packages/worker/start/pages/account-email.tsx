/** @jsxImportSource @emotion/react */
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { Badge } from '../components/badge.tsx'
import { Button } from '../components/button.tsx'
import type { ContextAction } from '../components/context-menu-surface.tsx'
import { Dialog, DialogActions } from '../components/dialog.tsx'
import { PageSection } from '../components/page-section.tsx'
import {
	type EmailPageData,
	emailKeys,
	emailSearch,
} from './email-resources.ts'
import {
	emailDestinationsQuery,
	emailUsageQuery,
} from './email-resource-queries.ts'
import { useActorRef } from '@xstate/react'
import { submissionGateState } from '#client/routes/submission-gate-state.ts'
import { createUiFeedback } from '#client/ui-feedback.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { toast } from '#client/toast.ts'
import {
	resumeOutboundEmailDelivery,
	blockEmailMessageSender,
	classifyEmailMessage,
	deleteEmailMessage,
} from '#start/server/account-mutations'
import {
	defaultEmailMessageView,
	isEmailMessageView,
	type EmailClassification,
	type EmailMessageView,
} from '#universal/email-message-view.ts'
import { acceptedEmailVerificationDelivery } from '#universal/email-verification-delivery.ts'
import type {
	AccountEmailDestinationsLoaderData,
	AccountEmailMessageDetail,
} from '#universal/loader-data.ts'
import { orgGrantsPath, relocateAccountHref } from '#universal/org-pages.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import {
	useMutation,
	useMutationState,
	useQueryClient,
} from '@tanstack/react-query'
import { useRouteContext, useRouter } from '@tanstack/react-router'
import { useState } from 'react'
import { formatNullableTimestamp } from '../components/local-timestamp.tsx'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { useShellData } from '../routes/__root.tsx'
import { invalidateShellQueries } from '../shell-query.ts'
import { postPackageCredentialChanges } from '../package-credential-changes.ts'
import type { NarrowedEmailSender } from '#universal/credential-contracts.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import { useAccountEmailDestinations } from './account-email-destinations-client.ts'
import { renderAccountEmailDestinationsPanel } from './account-email-destinations-panel.tsx'
import { renderAccountEmailDetail } from './account-email-detail.tsx'
import {
	emailMutationOptions,
	emailTriageAction,
	optimisticEmail,
	type EmailAction,
} from './account-email-query.ts'
import {
	directionLabel,
	emailRoute,
	messageDate,
	senderClassificationLabel,
	statusLabel,
	subjectCellCss,
	truncatedTextCss,
} from './account-email-shared.ts'
import {
	AccountManagementMessage,
	AccountManagementShell,
	AccountPageHeader,
} from './account-management-components.tsx'
import { emailResumeMutationOptions } from './email-resume-mutation.ts'
import {
	EmailTriageBadges,
	emailViewOptions,
} from './email-triage-controls.tsx'
import {
	renderEmailVerificationPrompt,
	requestResendVerification,
} from './email-verification-prompt.tsx'
import {
	RecordTable,
	RecordTableSearch,
	RecordTableSelect,
	recordStampCss,
} from './record-table.tsx'
function triageNotice(input: {
	classification?: EmailClassification
	archived?: boolean
}) {
	if (input.classification === 'spam') return 'Marked as spam.'
	if (input.classification === 'accepted') return 'Marked as not spam.'
	if (input.classification === 'quarantined') return 'Quarantined.'
	return input.archived ? 'Archived.' : 'Unarchived.'
}

/** One toast per message, so a newer action can retire an older Undo. */
function triageToastId(messageId: string) {
	return `email-triage:${messageId}`
}

/** A member without `email:read`: explain the grant instead of failing. */
export function AccountEmailMissingGrant({
	orgSlug,
	currentHref,
}: {
	orgSlug: string
	currentHref: string
}) {
	return (
		<AccountManagementShell
			layout="list"
			currentHref={currentHref}
			maxWidth="min(100%, 92rem)"
			busy={false}
		>
			<AccountPageHeader
				entity="email"
				title="Email inbox"
				description="Mail to and from your Kody inbox. Agents compose and reply; emailSend may only write to the addresses listed below."
				currentHref={currentHref}
			/>
			<div
				data-testid="email-missing-grant"
				css={{ display: 'grid', gap: spacing.sm }}
			>
				<AccountManagementMessage tone="info">
					You need the <code>email:read</code> grant to read this workspace's
					inbox. An org Owner can grant it org-wide on the Grants page.
				</AccountManagementMessage>
				<p css={{ margin: 0 }}>
					<Button href={orgGrantsPath(orgSlug)} variant="secondary">
						Open Grants
					</Button>
				</p>
			</div>
		</AccountManagementShell>
	)
}

export function AccountEmailPage({
	payload,
	currentHref,
	selectedId,
}: {
	payload: EmailPageData
	currentHref: string
	selectedId: string | null
}) {
	const queryClient = useQueryClient()
	const { actorKey } = useRouteContext({ from: '__root__' })
	const { orgSlug: org, pageLocation } = useMatchedPageScope()
	const mutationKey = emailKeys.mutations(actorKey, org)
	const pendingActions = useMutationState({
		filters: {
			mutationKey: emailKeys.mutations(actorKey, org),
			status: 'pending',
		},
		select: (mutation) => mutation.state.variables as EmailAction,
	})
	// Overlay intent instead of replacing the shared server cache. Background
	// reads and another mutation's rollback cannot erase an in-flight edit.
	const data = pendingActions.reduce(optimisticEmail, payload)
	const [notice, setNotice] = useState<{ href: string; text: string } | null>(
		null,
	)
	const message = notice?.href === currentHref ? notice.text : null
	const setMessage = (text: string | null) =>
		setNotice(text ? { href: currentHref, text } : null)
	const [deleteArmedId, setDeleteArmedId] = useState<string | null>(null)
	const [deleteRequest, setDeleteRequest] = useState<{
		id: string
		subject: string
	} | null>(null)
	const [narrowArmed, setNarrowArmed] = useState<{
		messageId: string
		enablementId: string
	} | null>(null)
	const deleteArmed =
		deleteArmedId !== null && deleteArmedId === data.selectedMessage?.id
	const runResendActor = useActorRef(submissionGateState)
	const [resendReceipt, setResendReceipt] = useState<{
		actorKey: string | null
		email: string | null
	} | null>(null)
	const { session } = useShellData()
	const invalidatePages = () =>
		Promise.all([
			queryClient.invalidateQueries({ queryKey: emailKeys.all(actorKey, org) }),
			queryClient.invalidateQueries({
				queryKey: emailKeys.destinations(actorKey),
			}),
			invalidateShellQueries(queryClient, actorKey),
		])
	const router = useRouter()
	const navigate = (href: string) =>
		void router.navigate({
			to: relocateAccountHref(href, currentHref),
			resetScroll: false,
		})

	function getCurrentHref() {
		return currentHref
	}

	function getCurrentSearch() {
		return new URL(getCurrentHref(), 'http://localhost').search
	}

	function updateFilters(next: {
		query?: string
		view?: EmailMessageView
		pageDelta?: number
	}) {
		const matchedUrl = new URL(currentHref, 'http://localhost')
		// Consecutive edits compose before the prior read settles, but a
		// retained inbox cannot borrow search from a different destination.
		const samePage = router.latestLocation.pathname === matchedUrl.pathname
		return router.navigate({
			to: matchedUrl.pathname,
			replace: true,
			resetScroll: false,
			search: (previous: Record<string, unknown>) => {
				const search: Record<string, unknown> = samePage
					? { ...previous }
					: { ...pageLocation.search }
				if (next.query !== undefined) {
					if (next.query) search.q = next.query
					else delete search.q
					delete search.page
				}
				if (next.view !== undefined) {
					delete search.classification
					if (next.view === defaultEmailMessageView) delete search.view
					else search.view = next.view
					delete search.page
				}
				if (next.pageDelta !== undefined) {
					const previousPage = Number.parseInt(String(search.page ?? 1), 10)
					const page = Math.max(
						1,
						(Number.isFinite(previousPage) ? previousPage : 1) + next.pageDelta,
					)
					if (page > 1) search.page = page
					else delete search.page
				}
				return search
			},
		})
	}

	const resendMutation = useMutation({
		mutationFn: (_input: { isCurrent: () => boolean }) =>
			requestResendVerification(),
		onMutate: () => invalidatePages,
		onSettled: (_data, _error, _variables, reconcile) => reconcile?.(),
		gcTime: 0,
	})

	const resendStatus = resendMutation.isPending ? 'sending' : 'idle'
	const resendCurrent = resendMutation.variables?.isCurrent() ?? false
	const resendFeedback = !resendCurrent
		? null
		: resendMutation.isError
			? createUiFeedback('Unable to send the verification email.', 'error')
			: resendMutation.isSuccess && resendMutation.data
				? createUiFeedback(
						resendMutation.data.message,
						resendMutation.data.ok ? 'info' : 'error',
					)
				: null
	const resendMessage = resendFeedback?.message ?? null
	const resendTone = resendFeedback?.tone ?? 'info'
	const resendAccepted =
		resendReceipt !== null &&
		resendReceipt.actorKey === actorKey &&
		resendReceipt.email === (session?.email ?? null)
	async function handleResendVerification() {
		if (!runResendActor.getSnapshot().can({ type: 'SUBMIT' })) return
		runResendActor.send({ type: 'SUBMIT' })
		try {
			return await (async () => {
				const isCurrent = captureSubmitter()
				try {
					const result = await resendMutation.mutateAsync({ isCurrent })
					if (isCurrent() && result.ok)
						setResendReceipt({ actorKey, email: session?.email ?? null })
				} catch {}
			})()
		} finally {
			runResendActor.send({ type: 'SETTLED' })
		}
	}

	const captureSubmitter = useSubmitterScope()
	const resumeMutation = useMutation(
		emailResumeMutationOptions(queryClient, resumeOutboundEmailDelivery),
	)
	async function resumeOutbound() {
		if (resumeMutation.isPending || !data.outboundDeliveryPausedAt) return
		const isCurrent = captureSubmitter()
		setMessage(null)
		try {
			await resumeMutation.mutateAsync({ actorKey, orgSlug: org })
			if (isCurrent()) setMessage('Outbound email resumed.')
		} catch (error) {
			if (isCurrent()) toast.error(getErrorMessage(error))
		}
	}

	const classifyState = pendingActions.some(
		(action) =>
			action.action === 'classify' &&
			action.messageId === data.selectedMessage?.id,
	)
		? 'saving'
		: 'idle'
	const deleteState = pendingActions.some(
		(action) =>
			action.action === 'delete' &&
			action.messageId === data.selectedMessage?.id,
	)
		? 'deleting'
		: 'idle'

	const deleteMutation = useMutation(
		emailMutationOptions<Extract<EmailAction, { action: 'delete' }>>(
			queryClient,
			actorKey,
			(action) =>
				deleteEmailMessage({
					data: {
						orgSlug: action.orgSlug ?? undefined,
						messageId: action.messageId,
					},
				}),
			{ orgSlug: org },
		),
	)
	const classifyMutation = useMutation(
		emailMutationOptions<Extract<EmailAction, { action: 'classify' }>>(
			queryClient,
			actorKey,
			(action) =>
				classifyEmailMessage({
					data: {
						orgSlug: action.orgSlug ?? undefined,
						messageId: action.messageId,
						classification: action.classification,
						archived: action.archived,
					},
				}),
			{ orgSlug: org },
		),
	)
	const blockMutation = useMutation({
		mutationFn: (input: { orgSlug: string | null; messageId: string }) =>
			blockEmailMessageSender({
				data: {
					orgSlug: input.orgSlug ?? undefined,
					messageId: input.messageId,
				},
			}),
		gcTime: 0,
	})
	const [blockOfferId, setBlockOfferId] = useState<string | null>(null)
	const narrowMutation = useMutation({
		mutationFn: async (input: {
			messageId: string
			username: string
			kodyId: string
			enablementId: string
			topic: string
			sender: NarrowedEmailSender
		}) => {
			const result = await postPackageCredentialChanges({
				username: input.username,
				kodyId: input.kodyId,
				enablements: [
					{
						trigger: { kind: 'subscription', name: input.topic },
						state: 'on',
						enablementId: input.enablementId,
						narrowTo: input.sender,
					},
				],
			})
			if (result.kind === 'saved') return
			throw new Error(
				result.kind === 'error'
					? result.message
					: result.kind === 'refused'
						? (result.errors[0]?.message ?? 'Kody could not limit this rule.')
						: 'Please sign in again.',
			)
		},
		onSettled: () => invalidatePages(),
		gcTime: 0,
	})
	const ownNarrow =
		narrowMutation.variables?.messageId === data.selectedMessage?.id

	function isMessageMutating(messageId: string) {
		return (
			queryClient.isMutating({
				mutationKey,
				predicate: (mutation) =>
					(mutation.state.variables as EmailAction | undefined)?.messageId ===
					messageId,
			}) > 0
		)
	}

	// Row actions share these mutations, and `mutate` callbacks fire only for the
	// newest call, so the open message awaits its own result.
	async function deleteSelectedMessage() {
		const selected = data.selectedMessage
		if (!selected || isMessageMutating(selected.id)) return
		toast.dismiss(triageToastId(selected.id))
		setMessage(null)
		const listHref = emailRoute.buildListHref(getCurrentSearch(), currentHref)
		const isCurrentSubmitter = captureSubmitter()
		try {
			await deleteMutation.mutateAsync({
				action: 'delete',
				messageId: selected.id,
				orgSlug: org,
			})
			if (!isCurrentSubmitter()) return
			setDeleteArmedId(null)
			setMessage('Message deleted.')
			navigate(listHref)
		} catch (error) {
			if (!isCurrentSubmitter()) return
			setDeleteArmedId(null)
			toast.error(getErrorMessage(error))
		}
	}

	async function triageSelectedMessage(input: {
		classification?: EmailClassification
		archived?: boolean
	}) {
		const selected = data.selectedMessage
		if (
			!selected ||
			selected.direction !== 'inbound' ||
			isMessageMutating(selected.id)
		)
			return
		toast.dismiss(triageToastId(selected.id))
		setMessage(null)
		setBlockOfferId(null)
		const isCurrentSubmitter = captureSubmitter()
		try {
			await classifyMutation.mutateAsync(
				emailTriageAction({ ...input, messageId: selected.id, orgSlug: org }),
			)
			if (!isCurrentSubmitter()) return
			setMessage(triageNotice(input))
			if (input.classification === 'spam') setBlockOfferId(selected.id)
		} catch (error) {
			if (isCurrentSubmitter()) toast.error(getErrorMessage(error))
		}
	}

	/** Triage from the list, so the open message and its banner stay put. */
	async function triageListedMessage(
		messageId: string,
		input: { classification?: EmailClassification; archived?: boolean },
		undo?: { classification?: EmailClassification; archived?: boolean },
	) {
		if (isMessageMutating(messageId)) return
		toast.dismiss(triageToastId(messageId))
		try {
			// The mutate callbacks fire only for the newest call, and a reader
			// clears several rows in a row.
			await classifyMutation.mutateAsync(
				emailTriageAction({ ...input, messageId, orgSlug: org }),
			)
			// Reported wherever the reader is now: Undo can outlive this view.
			toast.success(triageNotice(input), {
				id: triageToastId(messageId),
				action: undo && {
					label: 'Undo',
					onClick: () => void triageListedMessage(messageId, undo),
				},
			})
		} catch (error) {
			toast.error(getErrorMessage(error))
		}
	}

	async function deleteListedMessage(messageId: string) {
		if (isMessageMutating(messageId)) return
		setDeleteRequest(null)
		toast.dismiss(triageToastId(messageId))
		const listHref = emailRoute.buildListHref(getCurrentSearch(), currentHref)
		const isCurrentSubmitter = captureSubmitter()
		try {
			await deleteMutation.mutateAsync({
				action: 'delete',
				messageId,
				orgSlug: org,
			})
			toast.success('Message deleted.')
			if (messageId === selectedId && isCurrentSubmitter()) navigate(listHref)
		} catch (error) {
			toast.error(getErrorMessage(error))
		}
	}

	function listedMessageActions(messageId: string): Array<ContextAction> {
		const listed = data.messages.find((item) => item.id === messageId)
		if (!listed) return []
		const disabled = isMessageMutating(messageId)
		const archived = Boolean(listed.archived_at)
		const { classification } = listed
		const triage: Array<ContextAction> =
			listed.direction === 'inbound'
				? [
						{
							id: 'archive',
							label: archived ? 'Unarchive' : 'Archive',
							disabled,
							run: () =>
								triageListedMessage(
									messageId,
									{ archived: !archived },
									{ archived },
								),
						},
						...(classification === 'accepted'
							? []
							: [
									{
										id: 'not-spam',
										label: 'Not spam',
										disabled,
										run: () =>
											triageListedMessage(
												messageId,
												{ classification: 'accepted' },
												{ classification },
											),
									},
								]),
						...(classification === 'spam'
							? []
							: [
									{
										id: 'spam',
										label: 'Mark as spam',
										disabled,
										run: () =>
											triageListedMessage(
												messageId,
												{ classification: 'spam' },
												{ classification },
											),
									},
								]),
					]
				: []
		return [
			...triage,
			{
				id: 'delete',
				label: 'Delete…',
				danger: true,
				disabled,
				run: () =>
					setDeleteRequest({
						id: messageId,
						subject: listed.subject || '(no subject)',
					}),
			},
		]
	}

	function blockSelectedSender() {
		const selected = data.selectedMessage
		if (!selected || blockMutation.isPending) return
		setMessage(null)
		const isCurrentSubmitter = captureSubmitter()
		blockMutation.mutate(
			{ orgSlug: org, messageId: selected.id },
			{
				onSuccess: (result) => {
					if (!isCurrentSubmitter()) return
					setBlockOfferId(null)
					setMessage(`Future mail from ${result.rule.value} will be blocked.`)
				},
				onError: (error) => {
					if (isCurrentSubmitter()) toast.error(getErrorMessage(error))
				},
			},
		)
	}

	const selectedMessageId = selectedId
	const selectedMessage: AccountEmailMessageDetail | null = data.selectedMessage
	const totalPages = Math.max(1, Math.ceil(data.total / data.pageSize))
	const currentPage = data.page
	const searchQuery = data.query
	const viewFilter = emailSearch(pageLocation.search).view
	const showUnverified = !data.emailVerified

	return (
		<AccountManagementShell
			layout="list"
			currentHref={currentHref}
			maxWidth="min(100%, 92rem)"
			busy={false}
		>
			<AccountPageHeader
				entity="email"
				title="Email inbox"
				description="Mail to and from your Kody inbox. Agents compose and reply; emailSend may only write to the addresses listed below."
				currentHref={currentHref}
			/>

			{message ||
			(data.emailVerified && selectedMessageId && !selectedMessage) ? (
				<AccountManagementMessage tone={message ? 'info' : 'error'}>
					{message ?? 'Message not found.'}
				</AccountManagementMessage>
			) : null}
			{!showUnverified ? (
				<>
					{data.outboundDeliveryPausedAt ? (
						<div
							css={{
								display: 'grid',
								gap: spacing.sm,
								padding: spacing.md,
								border: `1px solid ${colors.border}`,
								borderRadius: '8px',
								background: colors.primarySoftest,
							}}
							data-testid="outbound-email-paused"
						>
							<p css={{ margin: 0 }}>
								Outbound email is paused after repeated delivery failures.
								Resume once the destination can receive mail from kody.codes
								again.
							</p>
							<Button
								type="button"
								variant="secondary"
								disabled={resumeMutation.isPending}
								data-testid="resume-outbound-email"
								onClick={() => void resumeOutbound()}
							>
								{resumeMutation.isPending
									? 'Resuming…'
									: 'Resume outbound email'}
							</Button>
						</div>
					) : null}
					{data.inboxAddress ? (
						<p
							css={{
								margin: 0,
								color: colors.text,
								display: 'flex',
								flexWrap: 'wrap',
								alignItems: 'center',
								gap: spacing.sm,
							}}
						>
							<span>
								Inbox address:{' '}
								<code css={{ overflowWrap: 'anywhere' }}>
									{data.inboxAddress}
								</code>
							</span>
							<CopyTextButton
								variant="chip"
								value={data.inboxAddress}
								title="Copy inbox address"
							/>
						</p>
					) : null}
					<RecordTable
						mode="expand"
						busy={false}
						ariaLabel="Inbox messages"
						selectedId={selectedMessageId}
						countLabel={`${data.total} ${data.total === 1 ? 'message' : 'messages'}`}
						emptyLabel={
							searchQuery || viewFilter !== defaultEmailMessageView
								? 'No messages match the current filters.'
								: 'No messages in your inbox yet.'
						}
						toolbar={
							<>
								<RecordTableSearch
									label="Search messages"
									placeholder="Search subject or from"
									value={
										new URL(currentHref, 'http://localhost').searchParams.get(
											'q',
										) ?? ''
									}
									onInput={(value) => {
										return updateFilters({ query: value })
									}}
								/>
								<RecordTableSelect
									label="Filter messages by view"
									value={viewFilter}
									onChange={(value) => {
										setBlockOfferId(null)
										updateFilters({
											view: isEmailMessageView(value)
												? value
												: defaultEmailMessageView,
										})
									}}
								>
									{emailViewOptions}
								</RecordTableSelect>
							</>
						}
						columns={[
							{ key: 'subject', label: 'Subject', primary: true },
							{ key: 'from', label: 'From' },
							{ key: 'direction', label: 'Direction' },
							{ key: 'status', label: 'Status' },
							{ key: 'date', label: 'Date' },
						]}
						dataControls={{
							// The server pages this list, so sorting would only
							// reorder the loaded rows.
							sorting: false,
							pageSize: false,
							visibilityKey: 'inbox',
							exportName: 'inbox',
						}}
						rowActions={(row) => listedMessageActions(row.id)}
						rows={data.messages.map((emailMessage) => ({
							id: emailMessage.id,
							href: emailRoute.buildDetailHref(
								emailMessage.id,
								getCurrentSearch(),
								currentHref,
							),
							cells: {
								subject: (
									<span css={subjectCellCss}>
										<span css={truncatedTextCss}>
											{emailMessage.subject || '(no subject)'}
										</span>
										<EmailTriageBadges
											classification={emailMessage.classification}
											classificationReason={emailMessage.classification_reason}
											archivedAt={emailMessage.archived_at}
										/>
									</span>
								),
								from: (
									<span css={subjectCellCss}>
										<span css={truncatedTextCss}>
											{emailMessage.from_address ??
												emailMessage.envelope_from ??
												'Unknown sender'}
										</span>
										{senderClassificationLabel(
											emailMessage.sender_classification,
										) ? (
											<Badge
												title={
													emailMessage.sender_classification_reason ?? undefined
												}
											>
												{senderClassificationLabel(
													emailMessage.sender_classification,
												)}
											</Badge>
										) : null}
									</span>
								),
								direction: directionLabel(emailMessage.direction),
								status: statusLabel(emailMessage),
								date: (
									<span css={recordStampCss}>
										{formatNullableTimestamp(
											messageDate(emailMessage),
											'Unknown',
										)}
									</span>
								),
							},
							values: {
								subject: emailMessage.subject ?? '',
								from:
									emailMessage.from_address ?? emailMessage.envelope_from ?? '',
								date: messageDate(emailMessage) ?? '',
							},
						}))}
						footer={
							totalPages > 1 ? (
								<div
									css={{
										display: 'flex',
										gap: spacing.sm,
										alignItems: 'center',
										justifyContent: 'center',
									}}
								>
									<Button
										type="button"
										disabled={currentPage <= 1}
										onClick={() => {
											updateFilters({ pageDelta: -1 })
										}}
										variant="secondary"
									>
										Previous
									</Button>
									<p
										css={{
											margin: 0,
											color: colors.textMuted,
											fontSize: typography.fontSize.xs,
										}}
									>
										Page {currentPage} of {totalPages}
									</p>
									<Button
										type="button"
										disabled={currentPage >= totalPages}
										onClick={() => {
											updateFilters({ pageDelta: 1 })
										}}
										variant="secondary"
									>
										Next
									</Button>
								</div>
							) : null
						}
						record={
							selectedMessage
								? renderAccountEmailDetail({
										actorKey,
										org,
										onNavigate: (href) => {
											void router.navigate({ to: href })
										},
										selectedMessage,
										classifyState,
										deleteState,
										deleteArmed,
										onDeleteArm: () => setDeleteArmedId(selectedMessage.id),
										onDeleteReset: () => setDeleteArmedId(null),
										onTriage: (input) => {
											void triageSelectedMessage(input)
										},
										blockOffer: blockOfferId === selectedMessage.id,
										blockState: blockMutation.isPending ? 'blocking' : 'idle',
										onBlockSender: () => {
											blockSelectedSender()
										},
										onDismissBlockOffer: () => setBlockOfferId(null),
										narrowState: {
											pendingId:
												ownNarrow && narrowMutation.isPending
													? (narrowMutation.variables?.enablementId ?? null)
													: null,
											error:
												ownNarrow && narrowMutation.error
													? narrowMutation.error.message
													: null,
										},
										narrowArmedId:
											narrowArmed?.messageId === selectedMessage.id
												? narrowArmed.enablementId
												: null,
										onNarrowArm: (enablementId) =>
											setNarrowArmed(
												enablementId
													? { messageId: selectedMessage.id, enablementId }
													: null,
											),
										onNarrowCatchAll: (rule) => {
											const enableSender = selectedMessage.enable_sender
											if (!enableSender || narrowMutation.isPending) return
											narrowMutation.mutate({
												messageId: selectedMessage.id,
												username: enableSender.org_slug,
												kodyId: rule.kodyId,
												enablementId: rule.enablementId,
												topic: enableSender.topic,
												sender: enableSender.sender,
											})
										},
										onDelete: () => {
											void deleteSelectedMessage()
										},
									})
								: null
						}
					/>
					<Dialog
						open={deleteRequest !== null}
						onClose={() => setDeleteRequest(null)}
						role="alertdialog"
						title="Delete this message?"
						description={`"${deleteRequest?.subject ?? ''}" will be permanently deleted.`}
					>
						<DialogActions>
							<Button
								type="button"
								variant="secondary"
								onClick={() => setDeleteRequest(null)}
							>
								Cancel
							</Button>
							<Button
								type="button"
								variant="danger"
								disabled={pendingActions.some(
									(action) => action.messageId === deleteRequest?.id,
								)}
								onClick={() => {
									if (deleteRequest) void deleteListedMessage(deleteRequest.id)
								}}
							>
								Delete
							</Button>
						</DialogActions>
					</Dialog>
					<PageSection
						query={emailUsageQuery(actorKey, org)}
						label="Email usage"
						loadWhenVisible
						minBlockSize="1.25rem"
						placeholder={null}
					>
						{(usage) =>
							usage && !('missingGrant' in usage) ? (
								<p
									css={{
										margin: 0,
										color: colors.textMuted,
										fontSize: typography.fontSize.sm,
									}}
								>
									Plan {usage.plan}: {usage.stored_messages.count}/
									{usage.stored_messages.limit} stored ·{' '}
									{usage.receives_today.count}/{usage.receives_today.limit}{' '}
									received today · {usage.sends_today.count}/
									{usage.sends_today.limit} sent today
								</p>
							) : null
						}
					</PageSection>
					<PageSection
						query={emailDestinationsQuery(actorKey)}
						label="Email destinations"
						id="email-destinations"
						loadWhenVisible
						minBlockSize="8rem"
						placeholder={null}
					>
						{(destinations) => (
							<EmailDestinations
								destinations={destinations}
								actorKey={actorKey}
							/>
						)}
					</PageSection>
				</>
			) : null}
			{showUnverified ? (
				<>
					{data.inboxAddress ? (
						<p css={{ margin: 0 }}>
							Your inbox address will be <code>{data.inboxAddress}</code> after
							verification.
						</p>
					) : null}
					{renderEmailVerificationPrompt({
						email: data.email,
						description:
							'Verify your account email to browse stored messages. MCP access and email features stay locked until this account email is verified.',
						delivery: resendAccepted
							? acceptedEmailVerificationDelivery()
							: (session?.emailVerificationDelivery ?? null),
						resendStatus,
						resendMessage,
						resendTone,
						onResend: () => {
							void handleResendVerification()
						},
						secondaryHref: '/pending-verification',
						secondaryLabel: 'Verification page',
					})}
				</>
			) : null}
		</AccountManagementShell>
	)
}

function EmailDestinations({
	destinations,
	actorKey,
}: {
	destinations: AccountEmailDestinationsLoaderData
	actorKey: string | null
}) {
	const accountEmailDestinations = useAccountEmailDestinations(
		destinations,
		actorKey,
	)
	return renderAccountEmailDestinationsPanel({
		destinations: accountEmailDestinations.destinations,
		additionalRemaining: accountEmailDestinations.additionalRemaining,
		additionalLimit: accountEmailDestinations.additionalLimit,
		draftEmail: accountEmailDestinations.draftEmail,
		status: accountEmailDestinations.status,
		message: accountEmailDestinations.message,
		tone: accountEmailDestinations.tone,
		pendingId: accountEmailDestinations.pendingId,
		onDraftEmailInput: accountEmailDestinations.updateDraftEmail,
		onAddSubmit: (event) => {
			void accountEmailDestinations.handleAddSubmit(event)
		},
		onResend: (id) => {
			void accountEmailDestinations.resend(id)
		},
		onSetDefault: (id) => {
			void accountEmailDestinations.setDefault(id)
		},
		onRemove: (id) => {
			void accountEmailDestinations.remove(id)
		},
	})
}
