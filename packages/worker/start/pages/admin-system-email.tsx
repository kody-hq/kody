/** @jsxImportSource @emotion/react */
import { Button } from '../components/button.tsx'
import { EmailMessageBody } from '../components/email-message-body.tsx'
import {
	blockAdminSystemEmailSender,
	classifyAdminSystemEmail,
	deleteAdminSystemEmail,
} from '#start/server/admin-mutations'
import {
	defaultEmailMessageView,
	isEmailMessageView,
	type EmailClassification,
	type EmailMessageView,
} from '#universal/email-message-view.ts'
import type { AdminSystemEmailLoaderData } from '#universal/loader-data.ts'
import { cardCss } from '#universal/styles/style-primitives.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { css } from '@emotion/react'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { toast } from '#client/toast.ts'
import {
	useIsMutating,
	useMutation,
	useQueryClient,
} from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { useState } from 'react'
import { formatNullableTimestamp } from '../components/local-timestamp.tsx'
import { loadAdminSystemEmailText } from '#start/server/admin-system-email'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { usePageInvalidation } from '../page-invalidation.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import {
	AccountManagementStatusToast,
	AccountManagementPanel,
	AccountManagementShell,
	AdminPageHeader,
	MetadataGrid,
	TimestampValue,
} from './account-management-components.tsx'
import {
	EmailDeleteDialog,
	emailRowActions,
	EmailTriageBadges,
	emailViewOptions,
	triageNotice,
	triageToastId,
	type EmailDeleteRequest,
	type EmailTriage,
} from './email-triage-controls.tsx'
import {
	RecordTable,
	RecordTableSelect,
	recordBodyCss,
	recordCellClamp,
	recordStampCss,
} from './record-table.tsx'
const clampedCellCss = css(recordCellClamp(30))
const subjectCellCss = css({
	display: 'inline-flex',
	alignItems: 'center',
	gap: spacing.xs,
	minWidth: 0,
})
const actionRowCss = css({
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.xs,
	alignItems: 'center',
})
const blockOfferCss = css({
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
	alignItems: 'center',
	padding: spacing.sm,
	border: `1px solid ${colors.border}`,
	borderRadius: radius.md,
	background: colors.primarySoftest,
})
function formatByteCount(value: number) {
	return new Intl.NumberFormat().format(value)
}
function systemEmailHref(input: {
	view: EmailMessageView
	messageId?: string | null
}) {
	const search = new URLSearchParams()
	if (input.view !== defaultEmailMessageView) search.set('view', input.view)
	if (input.messageId) search.set('messageId', input.messageId)
	const query = search.toString()
	return query ? `/admin/system-email?${query}` : '/admin/system-email'
}
type TriageInput = {
	messageId: string
	classification?: EmailClassification
	archived?: boolean
}
export function AdminSystemEmailPage({
	payload: data,
	currentHref,
}: {
	payload: AdminSystemEmailLoaderData
	currentHref: string
}) {
	const router = useRouter()
	const { actorKey } = useMatchedPageScope()
	const captureSubmitter = useSubmitterScope()
	const invalidate = usePageInvalidation(['loadAdminSystemEmail'])
	const queryClient = useQueryClient()
	const mutationKey = ['admin-system-email', actorKey]
	const mutation = useMutation({
		mutationKey,
		gcTime: 0,
		mutationFn: (input: { messageId: string }) =>
			deleteAdminSystemEmail({ data: input }),
		onMutate: () => invalidate,
		// A lost reply can follow a committed deletion. Reconcile the submitting actor.
		onSettled: (_data, _error, _input, reconcile) => reconcile?.(),
	})
	const triageMutation = useMutation({
		mutationKey,
		gcTime: 0,
		mutationFn: (input: TriageInput) =>
			classifyAdminSystemEmail({ data: input }),
		onMutate: () => invalidate,
		onSettled: (_data, _error, _input, reconcile) => reconcile?.(),
	})
	const blockMutation = useMutation({
		mutationKey,
		gcTime: 0,
		mutationFn: (input: { messageId: string }) =>
			blockAdminSystemEmailSender({ data: input }),
		onMutate: () => invalidate,
		onSettled: (_data, _error, _input, reconcile) => reconcile?.(),
	})
	const [armedId, setArmedId] = useState<string | null>(null)
	const [message, setMessage] = useState<{
		tone: 'error' | 'info'
		text: string
		messageId: string
	} | null>(null)
	/** Row actions replace what the open message last reported about itself. */
	function clearMessageFeedback(messageId: string) {
		setMessage((current) => (current?.messageId === messageId ? null : current))
		setBlockOfferId((current) => (current === messageId ? null : current))
	}
	const [deleteRequest, setDeleteRequest] = useState<EmailDeleteRequest | null>(
		null,
	)
	const [blockOfferId, setBlockOfferId] = useState<string | null>(null)
	// Counts every save, because each hook reports only its newest one.
	const pending = useIsMutating({ mutationKey }) > 0
	/** Reads live state: an Undo toast keeps its function from an older render. */
	function isMessageMutating(messageId: string) {
		return (
			queryClient.isMutating({
				mutationKey,
				predicate: (item) =>
					(item.state.variables as { messageId: string } | undefined)
						?.messageId === messageId,
			}) > 0
		)
	}
	const view = isEmailMessageView(data.view)
		? data.view
		: defaultEmailMessageView
	async function triageMessage(input: TriageInput) {
		if (pending) return
		toast.dismiss(triageToastId(input.messageId))
		const isCurrent = captureSubmitter()
		setMessage(null)
		setBlockOfferId(null)
		try {
			await triageMutation.mutateAsync(input)
			if (!isCurrent()) return
			setMessage({
				tone: 'info',
				text: triageNotice(input),
				messageId: input.messageId,
			})
			if (input.classification === 'spam') setBlockOfferId(input.messageId)
		} catch (error) {
			if (!isCurrent()) return
			setMessage({
				tone: 'error',
				messageId: input.messageId,
				text:
					error instanceof Error
						? error.message
						: 'Unable to update system email.',
			})
		}
	}
	async function blockSender(messageId: string) {
		if (pending) return
		const isCurrent = captureSubmitter()
		setMessage(null)
		try {
			const result = await blockMutation.mutateAsync({ messageId })
			if (!isCurrent()) return
			setBlockOfferId(null)
			setMessage({
				tone: 'info',
				messageId,
				text: `Future mail from ${result.rule.value} will be blocked.`,
			})
		} catch (error) {
			if (!isCurrent()) return
			setMessage({
				tone: 'error',
				messageId,
				text:
					error instanceof Error ? error.message : 'Unable to block sender.',
			})
		}
	}
	async function deleteMessage(id: string) {
		if (pending) return
		if (armedId !== id) {
			setArmedId(id)
			return
		}
		toast.dismiss(triageToastId(id))
		const isCurrent = captureSubmitter()
		setMessage(null)
		try {
			await mutation.mutateAsync({ messageId: id })
			if (!isCurrent()) return
			setArmedId(null)
			await router.navigate({
				href: systemEmailHref({ view }),
				resetScroll: false,
			})
		} catch (error) {
			if (!isCurrent()) return
			setArmedId(null)
			setMessage({
				tone: 'error',
				messageId: id,
				text:
					error instanceof Error
						? error.message
						: 'Unable to delete system email.',
			})
		}
	}
	async function triageListedMessage(
		messageId: string,
		input: EmailTriage,
		undo?: EmailTriage,
	) {
		if (isMessageMutating(messageId)) return
		toast.dismiss(triageToastId(messageId))
		clearMessageFeedback(messageId)
		try {
			await triageMutation.mutateAsync({ ...input, messageId })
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
		clearMessageFeedback(messageId)
		const isCurrent = captureSubmitter()
		try {
			await mutation.mutateAsync({ messageId })
			toast.success('Message deleted.')
			if (messageId === selectedMessage?.id && isCurrent())
				await router.navigate({
					href: systemEmailHref({ view }),
					resetScroll: false,
				})
		} catch (error) {
			toast.error(getErrorMessage(error))
		}
	}
	function listedMessageActions(messageId: string) {
		const listed = data.messages.find((item) => item.id === messageId)
		if (!listed) return []
		return emailRowActions({
			message: listed,
			disabled: isMessageMutating(messageId),
			triage: (next, undo) => triageListedMessage(messageId, next, undo),
			requestDelete: () =>
				setDeleteRequest({
					id: messageId,
					subject: listed.subject || '(no subject)',
				}),
		})
	}
	const totalPages = data
		? Math.max(1, Math.ceil(data.total / data.pageSize))
		: 1
	const selectedMessage = data?.selectedMessage ?? null
	return (
		<AccountManagementShell
			layout="list"
			currentHref={currentHref}
			maxWidth="min(100%, 92rem)"
			busy={pending}
		>
			<AdminPageHeader
				title="Admin system email"
				description="Operator-owned inboxes for reserved platform addresses. These messages are not user account data."
				currentHref={currentHref}
			/>

			<AccountManagementStatusToast
				tone={message?.tone}
				onDismiss={() => setMessage(null)}
			>
				{message?.text}
			</AccountManagementStatusToast>
			{data ? (
				<>
					<AccountManagementPanel
						title="System inbox messages"
						description={`Addresses: ${data.systemLocals
							.map((local) => `${local}@<platform domain>`)
							.join(
								', ',
							)}. Retention keeps ${data.limits.retentionDays} days and at most ${data.limits.maxStoredMessages} stored messages.`}
					>
						<RecordTable
							mode="expand"
							busy={pending}
							ariaLabel="System inbox messages"
							selectedId={selectedMessage?.id ?? null}
							countLabel={`${data.total} stored`}
							emptyLabel={
								view === defaultEmailMessageView
									? 'No system mail in the inbox.'
									: 'No system mail matches this view.'
							}
							toolbar={
								<RecordTableSelect
									label="Filter system mail by view"
									value={view}
									onChange={(value) => {
										setBlockOfferId(null)
										void router.navigate({
											resetScroll: false,
											href: systemEmailHref({
												view: isEmailMessageView(value)
													? value
													: defaultEmailMessageView,
											}),
										})
									}}
								>
									{emailViewOptions}
								</RecordTableSelect>
							}
							columns={[
								{ key: 'subject', label: 'Subject', primary: true },
								{ key: 'inbox', label: 'Inbox' },
								{ key: 'to', label: 'To' },
								{ key: 'from', label: 'From' },
								{ key: 'bytes', label: 'Bytes', align: 'end' },
								{ key: 'received', label: 'Received' },
							]}
							rowActions={(row) => listedMessageActions(row.id)}
							rows={data.messages.map((systemMessage) => ({
								id: systemMessage.id,
								href: systemEmailHref({ view, messageId: systemMessage.id }),
								cells: {
									subject: (
										<span css={subjectCellCss}>
											<span css={clampedCellCss}>
												{systemMessage.subject || '(no subject)'}
											</span>
											<EmailTriageBadges
												classification={systemMessage.classification}
												classificationReason={
													systemMessage.classification_reason
												}
												archivedAt={systemMessage.archived_at}
											/>
										</span>
									),
									inbox: systemMessage.inbox_local_part,
									to: (
										<span css={clampedCellCss}>
											{systemMessage.to_addresses.join(', ') || 'None'}
										</span>
									),
									from: (
										<span css={clampedCellCss}>
											{systemMessage.from_address ??
												systemMessage.envelope_from ??
												'Unknown'}
										</span>
									),
									bytes: formatByteCount(systemMessage.raw_size),
									received: (
										<span css={recordStampCss}>
											{formatNullableTimestamp(
												systemMessage.received_at ?? systemMessage.created_at,
												'Unknown',
											)}
										</span>
									),
								},
								values: {
									subject: systemMessage.subject || '(no subject)',
									to: systemMessage.to_addresses.join(', ') || 'None',
									from:
										systemMessage.from_address ??
										systemMessage.envelope_from ??
										'Unknown',
									bytes: systemMessage.raw_size,
									received:
										systemMessage.received_at ??
										systemMessage.created_at ??
										null,
								},
							}))}
							dataControls={{
								// Server-paged: sorting or paging here would only reorder
								// the current page.
								pageSize: false,
								sorting: false,
								visibilityKey: 'admin-system-email',
								exportName: 'system-email',
							}}
							footer={
								totalPages > 1 ? (
									<p
										css={{
											margin: 0,
											textAlign: 'center',
											color: colors.textMuted,
											fontSize: typography.fontSize.xs,
										}}
									>
										Page {data.page} of {totalPages}
									</p>
								) : null
							}
							record={
								selectedMessage ? (
									<div css={recordBodyCss}>
										<div css={{ display: 'grid', gap: spacing.xs }}>
											<div
												css={{
													display: 'flex',
													flexWrap: 'wrap',
													gap: spacing.sm,
													alignItems: 'center',
													justifyContent: 'space-between',
												}}
											>
												<h2
													css={{
														margin: 0,
														fontSize: typography.fontSize.lg,
														fontWeight: typography.fontWeight.semibold,
														color: colors.text,
													}}
												>
													{selectedMessage.subject || '(no subject)'}
												</h2>
												<div css={actionRowCss}>
													<EmailTriageBadges
														classification={selectedMessage.classification}
														classificationReason={
															selectedMessage.classification_reason
														}
														archivedAt={selectedMessage.archived_at}
													/>
													{selectedMessage.direction === 'inbound' ? (
														<>
															{selectedMessage.classification === 'accepted' ? (
																<Button
																	type="button"
																	variant="secondary"
																	disabled={pending}
																	onClick={() =>
																		void triageMessage({
																			messageId: selectedMessage.id,
																			classification: 'spam',
																		})
																	}
																>
																	Mark as spam
																</Button>
															) : (
																<Button
																	type="button"
																	variant="secondary"
																	disabled={pending}
																	onClick={() =>
																		void triageMessage({
																			messageId: selectedMessage.id,
																			classification: 'accepted',
																		})
																	}
																>
																	Not spam
																</Button>
															)}
															<Button
																type="button"
																variant="secondary"
																disabled={pending}
																onClick={() =>
																	void triageMessage({
																		messageId: selectedMessage.id,
																		archived: !selectedMessage.archived_at,
																	})
																}
															>
																{selectedMessage.archived_at
																	? 'Unarchive'
																	: 'Archive'}
															</Button>
														</>
													) : null}
													<Button
														type="button"
														variant="danger"
														disabled={pending}
														aria-label={`${armedId === selectedMessage.id ? 'Confirm delete' : 'Delete'} message "${selectedMessage.subject || '(no subject)'}"`}
														title={
															armedId === selectedMessage.id
																? 'Click again to permanently delete this system email message'
																: 'Delete this system email message and its attachments'
														}
														onBlur={() => setArmedId(null)}
														onClick={() =>
															void deleteMessage(selectedMessage.id)
														}
														pending={mutation.isPending}
														pendingLabel="Deleting…"
													>
														{armedId === selectedMessage.id
															? 'Confirm delete'
															: 'Delete'}
													</Button>
												</div>
											</div>
											<p
												css={{
													margin: 0,
													color: colors.textMuted,
												}}
											>
												Admin reads, spam and archive changes, and deletes of
												message content are audit logged. Spam and archive never
												delete mail.
											</p>
											{selectedMessage.direction === 'inbound' &&
											blockOfferId === selectedMessage.id &&
											selectedMessage.classification === 'spam' &&
											selectedMessage.from_address ? (
												<div css={blockOfferCss} role="status">
													<span>
														Also block future mail from{' '}
														<code>{selectedMessage.from_address}</code>?
													</span>
													<Button
														type="button"
														variant="secondary"
														disabled={pending}
														onClick={() => void blockSender(selectedMessage.id)}
														pending={blockMutation.isPending}
														pendingLabel="Blocking…"
													>
														Block sender
													</Button>
													<Button
														type="button"
														variant="secondary"
														disabled={pending}
														onClick={() => setBlockOfferId(null)}
													>
														No thanks
													</Button>
												</div>
											) : null}
										</div>
										<MetadataGrid
											items={[
												{
													label: 'Inbox',
													value: selectedMessage.inbox_local_part,
												},
												{
													label: 'From',
													value:
														selectedMessage.from_address ??
														selectedMessage.envelope_from ??
														'Unknown',
												},
												{
													label: 'Received',
													value: (
														<TimestampValue
															value={
																selectedMessage.received_at ??
																selectedMessage.created_at
															}
															fallback="Unknown"
														/>
													),
												},
												{
													label: 'To',
													value:
														selectedMessage.to_addresses.join(', ') || 'None',
												},
												{
													label: 'Reply-To',
													value:
														selectedMessage.reply_to_addresses.join(', ') ||
														'None',
												},
												{
													label: 'Attachments',
													value: String(selectedMessage.attachment_count),
												},
												{
													label: 'Classification',
													value: selectedMessage.classification_reason
														? `${selectedMessage.classification} (${selectedMessage.classification_reason})`
														: selectedMessage.classification,
												},
												{
													label: 'Archived',
													value: selectedMessage.archived_at ? (
														<TimestampValue
															value={selectedMessage.archived_at}
															fallback="No"
														/>
													) : (
														'No'
													),
												},
											]}
										/>
										<section css={cardCss}>
											<h3
												css={{
													margin: 0,
													fontSize: typography.fontSize.base,
												}}
											>
												Message body
											</h3>
											<EmailMessageBody
												key={selectedMessage.id}
												html={selectedMessage.html_body}
												textQuery={{
													queryKey: [
														'page',
														actorKey,
														'loadAdminSystemEmail',
														'text',
														selectedMessage.id,
													],
													queryFn: ({ signal }) =>
														loadAdminSystemEmailText({
															data: { messageId: selectedMessage.id },
															signal,
														}),
													meta: { actorKey },
													gcTime: 0,
												}}
											/>
										</section>
									</div>
								) : null
							}
						/>
					</AccountManagementPanel>
					<EmailDeleteDialog
						request={deleteRequest}
						disabled={pending}
						onClose={() => setDeleteRequest(null)}
						onDelete={(messageId) => void deleteListedMessage(messageId)}
					/>
				</>
			) : null}
		</AccountManagementShell>
	)
}
