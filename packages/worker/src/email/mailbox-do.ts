// effect-edge: Cloudflare Mailbox Durable Object RPC and lifecycle callbacks
import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	durableObject,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import * as Sentry from '@sentry/cloudflare'
import { DurableObject } from 'cloudflare:workers'
import { getRecoveryBookmark, restoreToBookmark } from '#worker/dr/do-pitr.ts'
import { buildSentryOptions } from '#worker/sentry-options.ts'
import type { EmailDeliveryEventType, EmailDeliveryStatus } from './types.ts'
import {
	canonicalMailboxMessageBlobReferences,
	deleteMailboxBlobKeys,
} from './mailbox-retention.ts'
import { MailboxMaintenanceCommands } from './mailbox-maintenance-commands.ts'
import { MailboxGraphCommitCommands } from './mailbox-graph-commit-commands.ts'
import { parseMailboxInboundDetail } from './mailbox-inbound-ledger-shared.ts'
import { MailboxInboundCommands } from './mailbox-inbound-commands.ts'
import { MailboxStore } from './mailbox-store.ts'
import {
	deleteMailboxDeliveryEvent,
	deleteMailboxThreadIfEmpty,
	setMailboxMessageClassification,
	touchMailboxThread,
	updateMailboxMessageDelivery,
} from './mailbox-mutations.ts'
import { findDeliveryEventByProviderEventId } from './mailbox-delivery-events.ts'
import {
	deleteMailboxMessageMetadataWithTombstone,
	tombstoneMissingMailboxMessage,
} from './mailbox-message-deletion-tombstones.ts'
import { upsertMailboxDeliveryEvents } from './mailbox-delivery-event-upsert.ts'
import { shouldSkipMailboxDeliveryEventWrite } from './mailbox-inbound-bootstrap.ts'
import type {
	MailboxInboundDeliveryInsertInput,
	MailboxInboundDeliverySnapshot,
} from './mailbox-inbound-ledger.ts'
import {
	assertMailboxNonEmptyString,
	type MailboxAttachmentInput,
	type MailboxAttachmentRecord,
	type MailboxBlobReferencePage,
	type MailboxCountMessagesInput,
	type MailboxCountResult,
	type MailboxCommitInboundMessageGraphResult,
	type MailboxCommitOutboundTerminalInput,
	type MailboxDeleteDeliveryEventInput,
	type MailboxDeleteMessageWithBlobsResult,
	type MailboxDeleteMessageMetadataInput,
	type MailboxDeleteResult,
	type MailboxDeleteThreadIfEmptyInput,
	type MailboxDeliveryEventInput,
	type MailboxDeliveryEventRecord,
	type MailboxExportResult,
	type MailboxInboundDeliveryState,
	type MailboxListMessagesInput,
	type MailboxMessageInput,
	type MailboxMessageRecord,
	type MailboxPartialMutationResult,
	type MailboxRpc,
	type MailboxRunRetentionNowResult,
	type MailboxSearchMessagesInput,
	type MailboxSetMessageClassificationInput,
	type MailboxThreadInput,
	type MailboxThreadRecord,
	type MailboxTombstoneMissingMessageResult,
	type MailboxTouchThreadInput,
	type MailboxUpdateMessageDeliveryInput,
	type MailboxUpsertDeliveryEventsResult,
	type MailboxUpsertMessageGraphInput,
	type MailboxUpsertMessageGraphResult,
} from './mailbox-types.ts'

/**
 * Per-owner Mailbox Durable Object: SQLite metadata for threads, messages,
 * attachments, and delivery events. Object identity is ownership — no
 * `user_id` columns on data rows. Owner binding for blob-key validation is
 * a singleton identity row (DO name is not introspectable). Raw MIME /
 * external attachment bytes stay in `EMAIL_BLOBS`; rows retain keys.
 * `system:email` stays in D1 by design.
 *
 * USER graph reads/writes and inbound ledger/effect transitions are
 * authoritative here; `system:email` remains on its dedicated D1 graph.
 */

class MailboxBase extends DurableObject<Env> implements MailboxRpc {
	private readonly store: MailboxStore
	private readonly maintenance: MailboxMaintenanceCommands
	private readonly graphCommits: MailboxGraphCommitCommands
	private readonly inbound: MailboxInboundCommands

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env)
		this.store = new MailboxStore(ctx.storage)
		this.maintenance = new MailboxMaintenanceCommands(ctx, env, this.store)
		this.graphCommits = new MailboxGraphCommitCommands(
			ctx,
			this.store,
			this.maintenance,
		)
		this.inbound = new MailboxInboundCommands(ctx, this.store, this.maintenance)
		this.ctx.blockConcurrencyWhile(() =>
			runEdge(
				Effect.gen({ self: this }, function* () {
					this.store.initializeSchema()
					yield* this.maintenance.initializeAlarmState()
				}),
			),
		)
	}

	private assertReadable(): void {
		this.store.assertReadable()
	}

	alarm(): Promise<void> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<void, unknown> {
				yield* this.maintenance.blockConcurrencySafely(() =>
					Effect.gen({ self: this }, function* () {
						if (this.store.isRestorePending()) return
						yield* this.maintenance.alarm()
					}),
				)
			}),
		)
	}

	getRecoveryBookmark(input: {
		timestampMs: number
	}): Promise<{ bookmark: string }> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				{ bookmark: string },
				unknown
			> {
				return yield* legacy('getRecoveryBookmark', () =>
					getRecoveryBookmark(this.ctx, input, {
						environment: this.env,
					}),
				)
			}),
		)
	}

	restoreToBookmark(input: {
		bookmark: string
	}): Promise<{ undoBookmark: string }> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				{ undoBookmark: string },
				unknown
			> {
				return yield* legacy('restoreToBookmark', () =>
					restoreToBookmark(this.ctx, input, {
						objectKind: 'mailbox',
						environment: this.env,
					}),
				)
			}),
		)
	}

	/**
	 * Owner-bound retention pass (natural cutoffs only). Same scheduling as
	 * `alarm`; returns before/after counts with no row ids or content.
	 */
	runRetentionNow(input: {
		ownerId: OwnerId
	}): Promise<MailboxRunRetentionNowResult> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				MailboxRunRetentionNowResult,
				unknown
			> {
				this.assertReadable()
				return yield* this.maintenance.runRetentionNow(input.ownerId)
			}),
		)
	}

	upsertMessageGraph(
		input: MailboxUpsertMessageGraphInput,
	): Promise<MailboxUpsertMessageGraphResult> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				MailboxUpsertMessageGraphResult,
				unknown
			> {
				return yield* this.graphCommits.upsertMessageGraph(input)
			}),
		)
	}

	commitInboundMessageGraph(input: {
		ownerId: OwnerId
		deliveryId: string
		storageLease: string
		thread: MailboxThreadInput
		message: MailboxMessageInput
		attachments: Array<MailboxAttachmentInput>
	}): Promise<MailboxCommitInboundMessageGraphResult> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				MailboxCommitInboundMessageGraphResult,
				unknown
			> {
				this.assertReadable()
				return yield* this.graphCommits.commitInboundMessageGraph(input)
			}),
		)
	}

	commitOutboundTerminal(
		input: MailboxCommitOutboundTerminalInput,
	): Promise<{ message: MailboxMessageRecord; eventInserted: boolean }> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				{ message: MailboxMessageRecord; eventInserted: boolean },
				unknown
			> {
				this.assertReadable()
				return yield* this.graphCommits.commitOutboundTerminal(input)
			}),
		)
	}

	completeOutboundProviderIndexRepair(input: {
		ownerId: OwnerId
		provider: string
		providerMessageId: string
	}): Promise<{ cleared: boolean }> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				{ cleared: boolean },
				unknown
			> {
				this.assertReadable()
				return yield* this.graphCommits.completeOutboundProviderIndexRepair(
					input,
				)
			}),
		)
	}

	getOutboundProviderIndexRepairStatus(input: { ownerId: OwnerId }) {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.graphCommits.getOutboundProviderIndexRepairStatus(
					input.ownerId,
				)
			}),
		)
	}

	recordBoundedRejection(input: {
		ownerId: OwnerId
		inboxId: string
		recipient: string
		reason: string
		phase: string
		day: string
		now: string
		detailLimit: number
		detailEventId: string
	}): Promise<{ count: number; detailed: boolean }> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				{ count: number; detailed: boolean },
				unknown
			> {
				this.assertReadable()
				let count = 0
				let detailed = false
				this.ctx.storage.transactionSync(() => {
					this.store.assertOwner(input.ownerId)
					const aggregateId = `email-rejections:${input.inboxId}:${input.day}`
					const existing = this.ctx.storage.sql
						.exec<{ detail_json: string }>(
							`SELECT detail_json FROM email_delivery_events
					WHERE id = ?
					LIMIT 1`,
							aggregateId,
						)
						.toArray()[0]
					const detail = existing
						? parseMailboxInboundDetail(existing.detail_json)
						: {}
					const priorCount = typeof detail.count === 'number' ? detail.count : 0
					count = priorCount + 1
					const event = (
						id: string,
						detailJson: string,
					): MailboxDeliveryEventInput => ({
						id,
						messageId: null,
						inboxId: input.inboxId,
						eventType: 'rejected',
						provider: 'cloudflare-email-routing',
						providerMessageId: null,
						providerEventId: null,
						detailJson,
						needsEffectReconcile: false,
						state: null,
						fingerprint: null,
						storageLease: null,
						storageLeaseAt: null,
						cleanupLease: null,
						cleanupLeaseAt: null,
						cleanupRetryAt: null,
						expectedAttachmentCount: null,
						finalizationToken: null,
						reconcileAfter: null,
						dedupeExpiresAt: null,
						usageEffectRecordedAt: null,
						usageEffectSuppressedAt: null,
						usageStartedAt: null,
						usageMonth: null,
						usageBytes: null,
						usageDurationMs: null,
						usageEffectRetryAt: null,
						usageEffectLease: null,
						usageEffectLeaseAt: null,
						subscriptionEffectState: null,
						subscriptionEffectLease: null,
						subscriptionEffectLeaseAt: null,
						subscriptionEffectRetryAt: null,
						subscriptionEffectAttemptCount: null,
						subscriptionEffectDeadLetterAt: null,
						subscriptionEffectLastError: null,
						createdAt: input.now,
						updatedAt: input.now,
					})
					this.store.writeDeliveryEventRow(
						event(
							aggregateId,
							JSON.stringify({
								aggregate: true,
								day: input.day,
								count,
								last_reason: input.reason,
								last_phase: input.phase,
								last_at: input.now,
							}),
						),
					)
					if (count <= Math.max(0, Math.trunc(input.detailLimit))) {
						detailed = this.store.writeDeliveryEventRow(
							event(
								input.detailEventId,
								JSON.stringify({
									recipient: input.recipient,
									reason: input.reason,
									phase: input.phase,
								}),
							),
						).inserted
					}
				})
				yield* this.maintenance.markDirtyAndEnsure()
				return { count, detailed }
			}),
		)
	}

	upsertDeliveryEvent(input: {
		ownerId: OwnerId
		event: MailboxDeliveryEventInput
		latestDeliveryStatus?: {
			messageId: string
			deliveryStatus: EmailDeliveryStatus
			deliveryStatusAt: string
		} | null
	}): Promise<{
		inserted: boolean
		accepted: boolean
		updatedLatestStatus: boolean
	}> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				{
					inserted: boolean
					accepted: boolean
					updatedLatestStatus: boolean
				},
				unknown
			> {
				this.assertReadable()
				let inserted = false
				let accepted = false
				let updatedLatestStatus = false
				this.ctx.storage.transactionSync(() => {
					this.store.assertOwner(input.ownerId)
					if (
						shouldSkipMailboxDeliveryEventWrite(this.ctx.storage.sql, {
							event: input.event,
						})
					) {
						return
					}
					const write = this.store.writeDeliveryEventRow(input.event)
					inserted = write.inserted
					accepted = write.accepted
					if (accepted && input.latestDeliveryStatus) {
						const eventId = assertMailboxNonEmptyString(
							input.event.id,
							'event.id',
						)
						const messageId = assertMailboxNonEmptyString(
							input.latestDeliveryStatus.messageId,
							'latestDeliveryStatus.messageId',
						)
						if (this.store.deliveryEventOwnsMessage(eventId, messageId)) {
							updatedLatestStatus = this.store.updateLatestDeliveryStatus(
								input.latestDeliveryStatus,
							)
						}
					}
				})
				yield* this.maintenance.markDirtyAndEnsure()
				return { inserted, accepted, updatedLatestStatus }
			}),
		)
	}

	upsertDeliveryEvents(input: {
		ownerId: OwnerId
		events: Array<MailboxDeliveryEventInput>
		restore?: true
	}): Promise<MailboxUpsertDeliveryEventsResult> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				MailboxUpsertDeliveryEventsResult,
				unknown
			> {
				if (!input.restore) this.assertReadable()
				let result: MailboxUpsertDeliveryEventsResult | undefined
				this.ctx.storage.transactionSync(() => {
					this.store.assertOwner(input.ownerId)
					result = upsertMailboxDeliveryEvents(
						this.ctx.storage.sql,
						input.events,
						{
							restore: input.restore,
						},
					)
				})
				if (!result)
					return yield* Effect.fail(
						new Error('Mailbox upsert transaction did not run.'),
					)
				if (!input.restore) yield* this.maintenance.markDirtyAndEnsure()
				return result
			}),
		)
	}

	/**
	 * Advance thread activity without a full snapshot. Equal/newer `updatedAt`
	 * only; `last_message_at` never moves backward.
	 */
	touchThread(
		input: MailboxTouchThreadInput,
	): Promise<MailboxPartialMutationResult> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				let result: MailboxPartialMutationResult = { status: 'missing' }
				this.ctx.storage.transactionSync(() => {
					this.store.assertOwner(input.ownerId)
					const { ownerId: _ownerId, ...mutationInput } = input
					result = touchMailboxThread(this.ctx.storage.sql, mutationInput)
				})
				return result
			}),
		)
	}

	/**
	 * Partial authoritative delivery/processing update. Equal/newer `updatedAt`
	 * only.
	 */
	updateMessageDelivery(
		input: MailboxUpdateMessageDeliveryInput,
	): Promise<MailboxPartialMutationResult> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				let result: MailboxPartialMutationResult = { status: 'missing' }
				this.ctx.storage.transactionSync(() => {
					this.store.assertOwner(input.ownerId)
					const { ownerId: _ownerId, ...mutationInput } = input
					result = updateMailboxMessageDelivery(
						this.ctx.storage.sql,
						mutationInput,
					)
				})
				return result
			}),
		)
	}

	/**
	 * Partial authoritative classification and/or archive update. Equal/newer
	 * `updatedAt` only.
	 */
	setMessageClassification(
		input: MailboxSetMessageClassificationInput,
	): Promise<MailboxPartialMutationResult> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				let result: MailboxPartialMutationResult = { status: 'missing' }
				this.ctx.storage.transactionSync(() => {
					this.store.assertOwner(input.ownerId)
					const { ownerId: _ownerId, ...mutationInput } = input
					result = setMailboxMessageClassification(
						this.ctx.storage.sql,
						mutationInput,
					)
				})
				return result
			}),
		)
	}

	/**
	 * Metadata-only delete (null delivery-event message_id + attachments +
	 * message). Never deletes R2 or empty threads.
	 */
	deleteMessageMetadata(
		input: MailboxDeleteMessageMetadataInput,
	): Promise<MailboxDeleteResult> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				let result: MailboxDeleteResult = { status: 'missing' }
				this.ctx.storage.transactionSync(() => {
					this.store.assertOwner(input.ownerId)
					const { ownerId: _ownerId, ...mutationInput } = input
					result = deleteMailboxMessageMetadataWithTombstone(
						this.ctx.storage.sql,
						mutationInput,
					)
				})
				return result
			}),
		)
	}

	/**
	 * Delete canonical owner-safe R2 objects before atomically deleting one
	 * message graph. Blocking input concurrency prevents an update from
	 * interleaving across the asynchronous R2 delete boundary.
	 */
	deleteMessageWithBlobs(input: {
		ownerId: OwnerId
		messageId: string
	}): Promise<MailboxDeleteMessageWithBlobsResult> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				MailboxDeleteMessageWithBlobsResult,
				unknown
			> {
				this.assertReadable()
				return yield* this.maintenance.blockConcurrencySafely(() =>
					Effect.gen({ self: this }, function* () {
						const ownerId = this.store.assertOwner(input.ownerId)
						const messageId = assertMailboxNonEmptyString(
							input.messageId,
							'messageId',
						)
						const message = this.store.getMessage(messageId)
						if (!message) {
							return {
								status: 'missing' as const,
								tombstoned: this.store.isMessageTombstoned(messageId),
							}
						}

						const attachments = this.store.listAttachmentsForMessage(messageId)
						const blobReferences = canonicalMailboxMessageBlobReferences({
							ownerId,
							messageId,
							direction: message.direction,
							attachments: attachments.map((attachment) => ({
								id: attachment.id,
								storage_key: attachment.storageKey,
							})),
						})
						yield* deleteMailboxBlobKeys(
							this.env.EMAIL_BLOBS,
							blobReferences.map((reference) => reference.key),
						)

						this.store.tombstoneAndDeleteMessage({
							messageId,
							deletedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
						})
						return {
							status: 'deleted' as const,
							providerMessageId: message.providerMessageId,
							attachmentsSeen: attachments.length,
							externalAttachmentsSeen: attachments.filter(
								(attachment) => attachment.storageKind === 'external',
							).length,
							blobReferences,
						}
					}),
				)
			}),
		)
	}

	tombstoneMissingMessage(input: {
		ownerId: OwnerId
		messageId: string
		deletedAt: string
	}): Promise<MailboxTombstoneMissingMessageResult> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				let result: MailboxTombstoneMissingMessageResult = {
					status: 'message-present',
				}
				this.ctx.storage.transactionSync(() => {
					this.store.assertOwner(input.ownerId)
					result = tombstoneMissingMailboxMessage(this.ctx.storage.sql, input)
				})
				return result
			}),
		)
	}

	/**
	 * Metadata-only delivery-event delete. Distinguishes missing (idempotent)
	 * from stale (newer `updated_at` retained).
	 */
	deleteDeliveryEvent(
		input: MailboxDeleteDeliveryEventInput,
	): Promise<MailboxDeleteResult> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				let result: MailboxDeleteResult = { status: 'missing' }
				this.ctx.storage.transactionSync(() => {
					this.store.assertOwner(input.ownerId)
					const { ownerId: _ownerId, ...mutationInput } = input
					result = deleteMailboxDeliveryEvent(
						this.ctx.storage.sql,
						mutationInput,
					)
				})
				return result
			}),
		)
	}

	/**
	 * Deferred empty-thread cleanup. Stale-safe by `thread.updated_at`.
	 */
	deleteThreadIfEmpty(
		input: MailboxDeleteThreadIfEmptyInput,
	): Promise<MailboxDeleteResult> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				let result: MailboxDeleteResult = { status: 'missing' }
				this.ctx.storage.transactionSync(() => {
					this.store.assertOwner(input.ownerId)
					const { ownerId: _ownerId, ...mutationInput } = input
					result = deleteMailboxThreadIfEmpty(
						this.ctx.storage.sql,
						mutationInput,
					)
				})
				return result
			}),
		)
	}

	getThread(input: { threadId: string }): Promise<MailboxThreadRecord | null> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.store.getThread(input.threadId)
			}),
		)
	}

	findThreadForInboundMessage(input: {
		inboxId?: string | null
		references: Array<string>
		inReplyToHeader?: string | null
	}): Promise<MailboxThreadRecord | null> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.store.findThreadForInboundMessage(input)
			}),
		)
	}

	getMessage(input: {
		messageId: string
	}): Promise<MailboxMessageRecord | null> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.store.getMessage(input.messageId)
			}),
		)
	}

	getMessageByMessageIdHeader(input: {
		messageIdHeader: string
	}): Promise<MailboxMessageRecord | null> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.store.getMessageByMessageIdHeader(input.messageIdHeader)
			}),
		)
	}

	getOutboundMessageByProviderMessageId(input: {
		providerMessageId: string
	}): Promise<MailboxMessageRecord | null> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.store.getOutboundMessageByProviderMessageId(
					input.providerMessageId,
				)
			}),
		)
	}

	listMessages(input: MailboxListMessagesInput): Promise<{
		messages: Array<MailboxMessageRecord>
		nextCursor: string | null
	}> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.store.listMessages(input)
			}),
		)
	}

	searchMessages(input: MailboxSearchMessagesInput): Promise<{
		messages: Array<MailboxMessageRecord>
	}> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.store.searchMessages(input)
			}),
		)
	}

	countMessages(input: MailboxCountMessagesInput): Promise<{ total: number }> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.store.countMessages(input)
			}),
		)
	}

	getAttachment(input: {
		attachmentId: string
	}): Promise<MailboxAttachmentRecord | null> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.store.getAttachment(input.attachmentId)
			}),
		)
	}

	listAttachmentsForMessage(input: {
		messageId: string
	}): Promise<Array<MailboxAttachmentRecord>> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.store.listAttachmentsForMessage(input.messageId)
			}),
		)
	}

	listDeliveryEvents(input: {
		messageId?: string | null
		eventType?: EmailDeliveryEventType | null
		limit?: number
	}): Promise<Array<MailboxDeliveryEventRecord>> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.store.listDeliveryEvents(input)
			}),
		)
	}

	countDeliveryEvents(input: {
		ownerId: OwnerId
		eventType: EmailDeliveryEventType
		provider: string
		createdAtGte: string
	}): Promise<{ count: number }> {
		return runEdge(
			Effect.sync(() => {
				this.store.assertOwner(input.ownerId)
				this.assertReadable()
				const row = this.ctx.storage.sql
					.exec<{ count: number }>(
						`SELECT COUNT(*) AS count
				FROM email_delivery_events
				WHERE event_type = ?
					AND provider = ?
					AND created_at >= ?`,
						input.eventType,
						input.provider,
						input.createdAtGte,
					)
					.one()
				return { count: Number(row.count) }
			}),
		)
	}

	getDeliveryEventByProviderEventId(input: {
		providerEventId: string
	}): Promise<MailboxDeliveryEventRecord | null> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return findDeliveryEventByProviderEventId(
					this.ctx.storage.sql,
					input.providerEventId,
				)
			}),
		)
	}

	countMailbox(input?: { restore?: true }): Promise<MailboxCountResult> {
		return runEdge(
			Effect.sync(() => {
				if (!input?.restore) this.assertReadable()
				return this.store.countMailbox()
			}),
		)
	}

	inspectRestoreState(input: { ownerId: OwnerId }) {
		return runEdge(
			Effect.sync(() => {
				this.store.assertOwner(input.ownerId)
				return this.store.inspectRestoreState()
			}),
		)
	}

	beginRestore(input: { ownerId: OwnerId }): Promise<{ ok: true }> {
		return runEdge(
			Effect.sync(() => {
				this.store.beginRestore(input.ownerId)
				return { ok: true }
			}),
		)
	}

	finalizeRestore(input: { ownerId: OwnerId }): Promise<{ ok: true }> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				{ ok: true },
				unknown
			> {
				this.store.finalizeRestore(input.ownerId)
				yield* this.maintenance.markDirtyAndEnsure()
				return { ok: true }
			}),
		)
	}

	readDrillResult(input: {
		ownerId: OwnerId
	}): Promise<MailboxCountResult | null> {
		return runEdge(
			Effect.sync(() => {
				this.store.assertOwner(input.ownerId)
				return this.store.readDrillResult()
			}),
		)
	}

	completeDrill(input: {
		ownerId: OwnerId
		result: MailboxCountResult
	}): Promise<{ ok: true }> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				{ ok: true },
				unknown
			> {
				yield* this.maintenance.blockConcurrencySafely(() =>
					Effect.gen({ self: this }, function* () {
						yield* durableObject(
							'mailbox-do.operation.storage-deleteAlarm',
							() => this.ctx.storage.deleteAlarm(),
						)
							.pipe(Effect.mapError(outboundCause))
							.pipe(
								Effect.catchCause(() =>
									Effect.sync(() => {
										return undefined
									}),
								),
							)
						this.store.completeDrill(input.ownerId, input.result)
					}),
				)
				return { ok: true }
			}),
		)
	}

	exportMailbox(input: {
		pageSize?: number
		startAfter?: string | null
	}): Promise<MailboxExportResult> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.store.exportMailbox(input)
			}),
		)
	}

	listBlobReferences(input: {
		pageSize?: number
		startAfter?: string | null
	}): Promise<MailboxBlobReferencePage> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.store.listBlobReferences(input)
			}),
		)
	}

	getInboundDelivery(input: {
		ownerId: OwnerId
		deliveryId: string
	}): Promise<MailboxInboundDeliverySnapshot | null> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.inbound.getInboundDelivery(input)
			}),
		)
	}

	getInboundDeliveryWindow(input: {
		ownerId: OwnerId
		fingerprint: string
		now?: string
	}): Promise<MailboxInboundDeliverySnapshot | null> {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.inbound.getInboundDeliveryWindow(input)
			}),
		)
	}

	claimInboundDeliveryWindow(input: {
		ownerId: OwnerId
		delivery: MailboxInboundDeliveryInsertInput
		now?: string
	}): Promise<MailboxInboundDeliverySnapshot> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				MailboxInboundDeliverySnapshot,
				unknown
			> {
				this.assertReadable()
				return yield* this.inbound.claimInboundDeliveryWindow(input)
			}),
		)
	}

	insertChargedPendingInboundDelivery(input: {
		ownerId: OwnerId
		delivery: MailboxInboundDeliveryInsertInput
		now?: string
	}) {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				this.assertReadable()
				return yield* this.inbound.insertChargedPendingInboundDelivery(input)
			}),
		)
	}

	claimInboundDeliveryStorage(input: {
		ownerId: OwnerId
		deliveryId: string
		expectedAttachmentCount: number
		usageStartedAt?: string | null
		now?: string
	}) {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				this.assertReadable()
				return yield* this.inbound.claimInboundDeliveryStorage(input)
			}),
		)
	}

	releaseInboundDeliveryStorage(input: {
		ownerId: OwnerId
		deliveryId: string
		storageLease: string
		now?: string
	}) {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				this.assertReadable()
				return yield* this.inbound.releaseInboundDeliveryStorage(input)
			}),
		)
	}

	markInboundDeliveryRejected(input: {
		ownerId: OwnerId
		deliveryId: string
		reason: string
		expectedStorageLease?: string | null
		expectedState?: MailboxInboundDeliveryState
		now?: string
	}) {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				this.assertReadable()
				return yield* this.inbound.markInboundDeliveryRejected(input)
			}),
		)
	}

	markInboundDeliveryReceived(input: {
		ownerId: OwnerId
		deliveryId: string
		storageLease: string
		usageDurationMs: number
		usageMonth: string
		usageBytes: number
		now?: string
	}) {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				this.assertReadable()
				return yield* this.inbound.markInboundDeliveryReceived(input)
			}),
		)
	}

	pruneExpiredInboundDedupePointers(input: {
		ownerId: OwnerId
		now?: string
		limit?: number
	}) {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				this.assertReadable()
				return yield* this.inbound.pruneExpiredInboundDedupePointers(input)
			}),
		)
	}

	deferInboundDeliveryReconciliation(input: {
		ownerId: OwnerId
		deliveryId: string
		now?: string
	}) {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				this.assertReadable()
				return yield* this.inbound.deferInboundDeliveryReconciliation(input)
			}),
		)
	}

	claimInboundDeliveryCleanup(input: {
		ownerId: OwnerId
		deliveryId: string
		expectedState: MailboxInboundDeliveryState
		expectedUpdatedAt: string
		staleBefore: string
		now?: string
	}) {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.inbound.claimInboundDeliveryCleanup(input)
			}),
		)
	}

	releaseInboundDeliveryCleanup(input: {
		ownerId: OwnerId
		deliveryId: string
		cleanupLease: string
		now?: string
	}) {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.inbound.releaseInboundDeliveryCleanup(input)
			}),
		)
	}

	markInboundDeliveryOrphanCleaned(input: {
		ownerId: OwnerId
		deliveryId: string
		cleanupLease: string
		outcome: 'deleted' | 'delete-failed'
		now?: string
	}) {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.inbound.markInboundDeliveryOrphanCleaned(input)
			}),
		)
	}

	claimInboundUsageEffect(input: {
		ownerId: OwnerId
		deliveryId: string
		expectedFinalizationToken?: string | null
		now?: string
	}) {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.inbound.claimInboundUsageEffect(input)
			}),
		)
	}

	completeInboundUsageEffect(input: {
		ownerId: OwnerId
		deliveryId: string
		usageEffectLease: string
		expectedFinalizationToken: string
		mode: 'recorded' | 'suppressed'
		usageMonth: string
		usageBytes: number
		usageDurationMs: number
		now?: string
	}) {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.inbound.completeInboundUsageEffect(input)
			}),
		)
	}

	claimInboundSubscriptionEffect(input: {
		ownerId: OwnerId
		deliveryId: string
		expectedFinalizationToken?: string | null
		now?: string
	}) {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.inbound.claimInboundSubscriptionEffect(input)
			}),
		)
	}

	completeInboundSubscriptionEffect(input: {
		ownerId: OwnerId
		deliveryId: string
		subscriptionEffectLease: string
		expectedFinalizationToken: string
		mode: 'complete' | 'suppressed'
		suppressionReason?: string | null
		now?: string
	}) {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.inbound.completeInboundSubscriptionEffect(input)
			}),
		)
	}

	failInboundSubscriptionEffect(input: {
		ownerId: OwnerId
		deliveryId: string
		subscriptionEffectLease: string
		expectedFinalizationToken: string
		error: string
		now?: string
	}) {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.inbound.failInboundSubscriptionEffect(input)
			}),
		)
	}

	listDueStaleInboundDeliveries(input: {
		ownerId: OwnerId
		now?: string
		limit?: number
	}) {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.inbound.listDueStaleInboundDeliveries(input)
			}),
		)
	}

	listDueInboundEffectWork(input: {
		ownerId: OwnerId
		now?: string
		limit?: number
	}) {
		return runEdge(
			Effect.sync(() => {
				this.assertReadable()
				return this.inbound.listDueInboundEffectWork(input)
			}),
		)
	}

	getInboundDueWorkHint(input: {
		ownerId: OwnerId
		now?: string
	}): Promise<{ dueAt: string | null }> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				{ dueAt: string | null },
				unknown
			> {
				this.assertReadable()
				return this.inbound.getInboundDueWorkHint(
					input,
					new Date(yield* Clock.currentTimeMillis),
				)
			}),
		)
	}

	purge(input: { ownerId: OwnerId }): Promise<{ ok: true }> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				{ ok: true },
				unknown
			> {
				yield* outbound(
					'mailbox-do.purge.block-concurrency',
					() =>
						this.ctx.blockConcurrencyWhile(() =>
							runEdge(
								Effect.gen({ self: this }, function* () {
									this.store.assertOwner(input.ownerId)
									yield* durableObject(
										'mailbox-do.operation.storage-deleteAlarm',
										() => this.ctx.storage.deleteAlarm(),
									)
										.pipe(Effect.mapError(outboundCause))
										.pipe(
											Effect.catchCause(() =>
												Effect.sync(() => {
													return undefined
												}),
											),
										)
									yield* durableObject(
										'mailbox-do.operation.storage-deleteAll',
										() => this.ctx.storage.deleteAll(),
									).pipe(Effect.mapError(outboundCause))
									this.maintenance.resetAfterPurge()
									this.store.initializeSchema()
								}),
							),
						),
					{ timeout: Duration.seconds(30) },
				).pipe(Effect.mapError(outboundCause))
				return { ok: true }
			}),
		)
	}
}

export const Mailbox = Sentry.instrumentDurableObjectWithSentry(
	(env: Env) => buildSentryOptions(env),
	MailboxBase,
)
export type Mailbox = InstanceType<typeof Mailbox>

export type { MailboxRpc } from './mailbox-types.ts'
export {
	mailboxDeliveryEventRetentionDays,
	mailboxMessageRetentionDays,
	mailboxRetentionContinuationDelayMs,
	mailboxRetentionRetryDelayMs,
	type MailboxAttachmentInput,
	type MailboxAttachmentRecord,
	type MailboxBlobReference,
	type MailboxBlobReferencePage,
	type MailboxCountResult,
	type MailboxDeleteDeliveryEventInput,
	type MailboxDeleteMessageMetadataInput,
	type MailboxDeleteResult,
	type MailboxDeleteThreadIfEmptyInput,
	type MailboxDeliveryEventInput,
	type MailboxDeliveryEventRecord,
	type MailboxExportResult,
	type MailboxExportRow,
	type MailboxMessageInput,
	type MailboxMessageRecord,
	type MailboxPartialMutationResult,
	type MailboxRunRetentionNowResult,
	type MailboxRestoreStatus,
	type MailboxSetMessageClassificationInput,
	type MailboxThreadInput,
	type MailboxThreadRecord,
	type MailboxTouchThreadInput,
	type MailboxUpdateMessageDeliveryInput,
	type MailboxUpsertMessageGraphInput,
} from './mailbox-types.ts'
export {
	computeMailboxRetentionReschedule,
	selectMailboxRetentionWriteAlarm,
} from './mailbox-retention.ts'
