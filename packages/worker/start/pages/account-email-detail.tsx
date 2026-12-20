import { css } from '@tokenami/css'
import { PageSection } from '../components/page-section.tsx'
import { useState } from 'react'
import {
	emailDeliveryEventsQuery,
	emailSenderOptionsQuery,
	emailTextQuery,
} from './email-resource-queries.ts'
import { Badge } from '../components/badge.tsx'
import { Button } from '../components/button.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { buildCredentialApprovalHref } from '#universal/credential-contracts.ts'
import { formatNullableTimestamp } from '../components/local-timestamp.tsx'

import { EmailMessageBody } from '../components/email-message-body.tsx'
import {
	MetadataGrid,
	TimestampValue,
} from './account-management-components.tsx'
import { recordBodyCss } from './record-table.tsx'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import type { EmailClassification } from '#universal/email-message-view.ts'
import type { AccountEmailMessageDetail } from '#universal/loader-data.ts'
import { EmailTriageBadges } from './email-triage-controls.tsx'
import {
	type ClassifyState,
	type DeleteState,
	directionLabel,
	messageDate,
	senderClassificationLabel,
} from './account-email-shared.ts'
import { Input, Select } from '../components/input.tsx'

export type AccountEmailDetailProps = {
	actorKey: string | null
	org: string | null
	selectedMessage: AccountEmailMessageDetail
	classifyState: ClassifyState
	deleteState: DeleteState
	deleteArmed: boolean
	onDeleteArm: () => void
	onDeleteReset: () => void
	onTriage: (input: {
		classification?: EmailClassification
		archived?: boolean
	}) => void
	/** Shown only after this person marks the message as spam. */
	blockOffer: boolean
	blockState: 'idle' | 'blocking'
	onBlockSender: () => void
	onDismissBlockOffer: () => void
	onNavigate: (href: string) => void
	narrowState: { pendingId: string | null; error: string | null }
	narrowArmedId: string | null
	onNarrowArm: (enablementId: string | null) => void
	onNarrowCatchAll: (input: { kodyId: string; enablementId: string }) => void
	onDelete: () => void
}

export function renderAccountEmailDetail(props: AccountEmailDetailProps) {
	const {
		selectedMessage,
		classifyState,
		deleteState,
		deleteArmed,
		onDeleteArm,
		onDeleteReset,
		onTriage,
		blockOffer,
		blockState,
		onBlockSender,
		onDismissBlockOffer,
		onDelete,
	} = props
	const isMutating =
		classifyState !== 'idle' || deleteState !== 'idle' || blockState !== 'idle'
	const classification = selectedMessage.classification

	return (
		<div {...css(recordBodyCss)}>
			<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
				<div
					{...css({
						'--display': 'flex',
						'--flex-wrap': 'wrap',
						'--gap': spacing.sm,
						'--align-items': 'center',
					})}
				>
					<h2
						{...css({
							'--margin': 0,
							'--font-size': typography.fontSize.lg,
							'--font-weight': typography.fontWeight.semibold,
							'--color': colors.text,
							'--overflow-wrap': 'anywhere',
						})}
					>
						{selectedMessage.subject || '(no subject)'}
					</h2>
					<EmailTriageBadges
						classification={classification}
						classificationReason={selectedMessage.classification_reason}
						archivedAt={selectedMessage.archived_at}
					/>
					{senderClassificationLabel(selectedMessage.sender_classification) ? (
						<Badge
							title={selectedMessage.sender_classification_reason ?? undefined}
						>
							{senderClassificationLabel(selectedMessage.sender_classification)}
						</Badge>
					) : null}
				</div>
				<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
					{directionLabel(selectedMessage.direction)} message
				</p>
				{classification !== 'accepted' &&
				selectedMessage.classification_reason ? (
					<p
						{...css({
							'--margin': 0,
							'--color': colors.textMuted,
							'--font-size': typography.fontSize.sm,
						})}
					>
						{selectedMessage.classification_reason}
					</p>
				) : null}
			</div>
			<div
				{...css({
					'--display': 'flex',
					'--flex-wrap': 'wrap',
					'--gap': spacing.sm,
				})}
			>
				{selectedMessage.direction === 'inbound' &&
				classification !== 'accepted' ? (
					<Button
						type="button"
						disabled={isMutating}
						onClick={() => {
							onTriage({ classification: 'accepted' })
						}}
						variant="secondary"
					>
						{classifyState === 'saving' ? 'Updating…' : 'Not spam'}
					</Button>
				) : null}
				{selectedMessage.direction === 'inbound' &&
				classification !== 'spam' ? (
					<Button
						type="button"
						disabled={isMutating}
						onClick={() => {
							onTriage({ classification: 'spam' })
						}}
						variant="danger"
					>
						{classifyState === 'saving' ? 'Updating…' : 'Mark as spam'}
					</Button>
				) : null}
				{selectedMessage.direction === 'inbound' ? (
					<Button
						type="button"
						disabled={isMutating}
						onClick={() => {
							onTriage({ archived: !selectedMessage.archived_at })
						}}
						variant="secondary"
					>
						{selectedMessage.archived_at ? 'Unarchive' : 'Archive'}
					</Button>
				) : null}
				<Button
					type="button"
					disabled={isMutating}
					aria-label={
						deleteArmed
							? `Confirm delete message "${selectedMessage.subject || '(no subject)'}"`
							: `Delete message "${selectedMessage.subject || '(no subject)'}"`
					}
					title={
						deleteArmed
							? 'Click again to permanently delete this message'
							: 'Delete this message and free a stored-message slot'
					}
					variant="danger"
					onBlur={onDeleteReset}
					onClick={() => {
						if (deleteArmed) onDelete()
						else onDeleteArm()
					}}
				>
					{deleteState === 'deleting'
						? 'Deleting…'
						: deleteArmed
							? 'Confirm delete'
							: 'Delete'}
				</Button>
			</div>
			{blockOffer &&
			classification === 'spam' &&
			selectedMessage.from_address ? (
				<div
					role="status"
					{...css({
						'--display': 'flex',
						'--flex-wrap': 'wrap',
						'--gap': spacing.sm,
						'--align-items': 'center',
						'--padding': spacing.sm,
						'--border': `1px solid ${colors.border}`,
						'--border-radius': radius.md,
						'--background': colors.primarySoftest,
					})}
				>
					<span>
						Also block future mail from{' '}
						<code {...css({ '--overflow-wrap': 'anywhere' })}>
							{selectedMessage.from_address}
						</code>
						?
					</span>
					<Button
						type="button"
						disabled={isMutating}
						onClick={onBlockSender}
						variant="secondary"
					>
						{blockState === 'blocking' ? 'Blocking…' : 'Block sender'}
					</Button>
					<Button
						type="button"
						disabled={isMutating}
						onClick={onDismissBlockOffer}
						variant="secondary"
					>
						No thanks
					</Button>
				</div>
			) : null}
			{selectedMessage.enable_sender ? (
				<EmailSenderOptions
					key={selectedMessage.id}
					{...props}
					enableSender={selectedMessage.enable_sender}
				/>
			) : null}
			{selectedMessage.enable_sender ? null : selectedMessage.direction ===
					'inbound' &&
			  selectedMessage.sender_classification === 'unverified' ? (
				<p
					{...css({
						'--margin': 0,
						'--color': colors.textMuted,
						'--font-size': typography.fontSize.sm,
					})}
				>
					Packages cannot run for an unverified sender.
				</p>
			) : null}
			<MetadataGrid
				items={[
					{
						label: 'From',
						value:
							selectedMessage.from_address ??
							selectedMessage.envelope_from ??
							'Unknown',
					},
					{
						label: 'To',
						value: selectedMessage.to_addresses.join(', ') || 'None',
					},
					{
						label: 'Date',
						value: (
							<TimestampValue
								value={messageDate(selectedMessage)}
								fallback="Unknown"
							/>
						),
					},
					{
						label: 'Direction',
						value: directionLabel(selectedMessage.direction),
					},
					{
						label: 'Processing',
						value: selectedMessage.processing_status,
					},
					{
						label: 'Delivery',
						value: selectedMessage.delivery_status ?? 'None',
					},
					{
						label: 'Classification',
						value: selectedMessage.classification,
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
					{
						label: 'CC',
						value: selectedMessage.cc_addresses.join(', ') || 'None',
					},
					{
						label: 'Reply-To',
						value: selectedMessage.reply_to_addresses.join(', ') || 'None',
					},
					{
						label: 'Attachments',
						value: String(selectedMessage.attachments.length),
					},
				]}
			/>
			{selectedMessage.attachments.length > 0 ? (
				<section {...css({ '--display': 'grid', '--gap': spacing.sm })}>
					<h3
						{...css({ '--margin': 0, '--font-size': typography.fontSize.base })}
					>
						Attachments
					</h3>
					<ul
						{...css({
							'--margin': 0,
							'--padding-left': spacing.lg,
							'--display': 'grid',
							'--gap': spacing.xs,
						})}
					>
						{selectedMessage.attachments.map((attachment) => (
							<li key={attachment.id}>
								{attachment.filename || '(unnamed)'}
								{attachment.content_type ? ` · ${attachment.content_type}` : ''}
								{attachment.size != null ? ` · ${attachment.size} bytes` : ''}
							</li>
						))}
					</ul>
				</section>
			) : null}
			<section {...css({ '--display': 'grid', '--gap': spacing.sm })}>
				<h3
					{...css({ '--margin': 0, '--font-size': typography.fontSize.base })}
				>
					Message body
				</h3>
				<EmailMessageBody
					key={selectedMessage.id}
					html={selectedMessage.html_body}
					textQuery={emailTextQuery(
						props.actorKey,
						props.org,
						selectedMessage.id,
					)}
				/>
			</section>
			<PageSection
				key={selectedMessage.id}
				query={emailDeliveryEventsQuery(
					props.actorKey,
					props.org,
					selectedMessage.id,
				)}
				label="Delivery events"
				loadWhenVisible
				minBlockSize="2rem"
				placeholder={null}
			>
				{(events) =>
					events.length > 0 ? (
						<section {...css({ '--display': 'grid', '--gap': spacing.sm })}>
							<h3
								{...css({
									'--margin': 0,
									'--font-size': typography.fontSize.base,
								})}
							>
								Delivery events
							</h3>
							<ul
								{...css({
									'--margin': 0,
									'--padding-left': spacing.lg,
									'--display': 'grid',
									'--gap': spacing.xs,
								})}
							>
								{events.map((event) => (
									<li key={event.id}>
										{event.event_type} ·{' '}
										{formatNullableTimestamp(event.created_at, 'Unknown')}
										{event.provider ? ` · ${event.provider}` : ''}
									</li>
								))}
							</ul>
						</section>
					) : null
				}
			</PageSection>
		</div>
	)
}

function EmailSenderOptions(
	props: AccountEmailDetailProps & {
		enableSender: NonNullable<AccountEmailMessageDetail['enable_sender']>
	},
) {
	const [open, setOpen] = useState(false)
	const { enableSender, selectedMessage } = props
	return (
		<details onToggle={(event) => setOpen(event.currentTarget.open)}>
			<summary>Package rules for this sender</summary>
			{open ? (
				<PageSection
					query={emailSenderOptionsQuery(
						props.actorKey,
						props.org,
						selectedMessage.id,
					)}
					label="Package rules for this sender"
					minBlockSize="2rem"
					placeholder={null}
				>
					{(options) =>
						options ? (
							<div
								{...css({
									'--display': 'grid',
									'--gap': spacing.sm,
									'--margin-top': spacing.sm,
								})}
							>
								<form
									onSubmit={(event) => {
										event.preventDefault()
										const form = event.currentTarget
										if (!(form instanceof HTMLFormElement)) return
										const kodyId = new FormData(form).get('kodyId')
										if (typeof kodyId !== 'string' || !kodyId.trim()) return
										props.onNavigate(
											buildCredentialApprovalHref({
												username: enableSender.org_slug,
												kodyId: kodyId.trim(),
												changes: [],
												enable: [
													{ kind: 'subscription', name: enableSender.topic },
												],
												sender: enableSender.sender,
											}),
										)
									}}
									{...css({
										'--display': 'flex',
										'--flex-wrap': 'wrap',
										'--gap': spacing.sm,
										'--align-items': 'center',
									})}
								>
									{options.packages.length > 0 ? (
										<Select
											size="sm"
											name="kodyId"
											aria-label="Package to enable for this sender"
										>
											{options.packages.map((pkg) => (
												<option key={pkg.kody_id} value={pkg.kody_id}>
													{pkg.kody_id}
												</option>
											))}
										</Select>
									) : (
										<Input
											size="sm"
											name="kodyId"
											required
											aria-label="Package to enable for this sender"
											placeholder="Package name"
										/>
									)}
									<Button type="submit" variant="secondary">
										Enable a package for this sender
									</Button>
									<SiteLink
										href={enableSender.packages_href}
										{...css({
											'--color': colors.textMuted,
											'--font-size': typography.fontSize.sm,
										})}
									>
										Browse packages
									</SiteLink>
								</form>
								{options.rules.length > 0 ? (
									<div
										data-testid="email-narrow-catch-alls"
										{...css({ '--display': 'grid', '--gap': spacing.sm })}
									>
										{options.rules.map((rule) => (
											<div
												key={rule.enablement_id}
												{...css({
													'--display': 'flex',
													'--flex-wrap': 'wrap',
													'--gap': spacing.sm,
													'--align-items': 'center',
												})}
											>
												<p
													{...css({
														'--margin': 0,
														'--font-size': typography.fontSize.sm,
													})}
												>
													{rule.kody_id} runs for mail from any authenticated
													sender.
												</p>
												{props.narrowArmedId === rule.enablement_id ? (
													<>
														<p
															{...css({
																'--margin': 0,
																'--font-size': typography.fontSize.sm,
															})}
														>
															This rule will stop running for mail from anyone
															else.
														</p>
														<Button
															type="button"
															size="sm"
															disabled={props.narrowState.pendingId !== null}
															aria-busy={
																props.narrowState.pendingId ===
																rule.enablement_id
															}
															onClick={() =>
																props.onNarrowCatchAll({
																	kodyId: rule.kody_id,
																	enablementId: rule.enablement_id,
																})
															}
														>
															Limit to this sender
														</Button>
														<Button
															type="button"
															variant="secondary"
															size="sm"
															autoFocus
															disabled={props.narrowState.pendingId !== null}
															onClick={() => props.onNarrowArm(null)}
														>
															Cancel
														</Button>
													</>
												) : (
													<Button
														type="button"
														variant="secondary"
														size="sm"
														disabled={props.narrowState.pendingId !== null}
														onClick={() =>
															props.onNarrowArm(rule.enablement_id)
														}
													>
														Only run it for this sender
													</Button>
												)}
											</div>
										))}
										{props.narrowState.error ? (
											<p
												role="alert"
												{...css({
													'--margin': 0,
													'--color': colors.danger,
													'--font-size': typography.fontSize.sm,
												})}
											>
												{props.narrowState.error}
											</p>
										) : null}
									</div>
								) : null}
							</div>
						) : null
					}
				</PageSection>
			) : null}
		</details>
	)
}
