// effect-edge: Promise callbacks and execution context handoffs
import * as Cause from 'effect/Cause'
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
import {
	computeMailboxRetentionReschedule,
	deleteMailboxRetentionCandidate,
	enforceMailboxRetention,
	mailboxRetentionAlarmAtMs,
	nextMailboxRetentionDueAtMs,
	selectMailboxRetentionCandidate,
	selectMailboxRetentionWriteAlarm,
	type MailboxRetentionMessageDeleteResult,
} from './mailbox-retention.ts'
import {
	getMailboxProviderIndexRepairStatus,
	nextMailboxProviderIndexRepairDueAtMs,
	repairPendingMailboxProviderIndexes,
} from './mailbox-provider-index-repair.ts'
import {
	getMailboxInboundDueAt,
	replaceInboundDueOwnerHint,
} from './inbound-due-owners.ts'
import { syncProviderIndexRepairOwnerHealth } from './provider-index-repair-health.ts'
import type { MailboxStore } from './mailbox-store.ts'
import type { MailboxRunRetentionNowResult } from './mailbox-types.ts'

export class MailboxMaintenanceCommands {
	private alarmArmed = false
	private idleConfirmed = false
	private readonly ctx: DurableObjectState
	private readonly env: Env
	private readonly store: MailboxStore

	constructor(ctx: DurableObjectState, env: Env, store: MailboxStore) {
		this.ctx = ctx
		this.env = env
		this.store = store
	}

	initializeAlarmState() {
		return Effect.gen({ self: this }, function* () {
			this.alarmArmed =
				(yield* durableObject(
					'mailbox-maintenance-commands.initializeAlarmState.storage-getAlarm',
					() => this.ctx.storage.getAlarm(),
				).pipe(Effect.mapError(outboundCause))) != null
		})
	}

	/**
	 * Schedule at most one alarm for the earliest retention, provider repair, or
	 * inbound coordination due-time. A write never postpones an earlier alarm.
	 */
	private ensureAlarm() {
		return Effect.gen({ self: this }, function* () {
			if (this.alarmArmed || this.idleConfirmed) return
			const proposedAtMs = mailboxRetentionAlarmAtMs({
				dueAtMs: this.nextAlarmDueAtMs(yield* Clock.currentTimeMillis),
				nowMs: yield* Clock.currentTimeMillis,
			})
			const existingAtMs = yield* durableObject(
				'mailbox-maintenance-commands.ensureAlarm.storage-getAlarm',
				() => this.ctx.storage.getAlarm(),
			).pipe(Effect.mapError(outboundCause))
			const selection = selectMailboxRetentionWriteAlarm({
				proposedAtMs,
				existingAtMs,
			})
			switch (selection.action) {
				case 'idle':
					this.idleConfirmed = true
					this.alarmArmed = false
					return
				case 'keep-existing':
					this.idleConfirmed = false
					this.alarmArmed = true
					return
				case 'set':
					this.idleConfirmed = false
					yield* durableObject(
						'mailbox-maintenance-commands.ensureAlarm.storage-setAlarm',
						() => this.ctx.storage.setAlarm(selection.atMs),
					).pipe(Effect.mapError(outboundCause))
					this.alarmArmed = true
					return
				default: {
					const exhaustive: never = selection
					return yield* Effect.fail(
						new Error(
							`Unhandled Mailbox write-alarm selection: ${String(exhaustive)}`,
						),
					)
				}
			}
		})
	}

	markDirtyAndEnsure() {
		return Effect.gen({ self: this }, function* () {
			this.idleConfirmed = false
			this.alarmArmed = false
			yield* this.ensureAlarm()
		})
	}

	private nextAlarmDueAtMs(nowMs: number) {
		const inboundDueAt = getMailboxInboundDueAt(
			this.ctx.storage.sql,
			new Date(nowMs),
		)
		const inboundDueAtMs =
			inboundDueAt == null ? null : Date.parse(inboundDueAt)
		const dueTimes = [
			nextMailboxRetentionDueAtMs(this.store, nowMs),
			nextMailboxProviderIndexRepairDueAtMs(this.ctx.storage.sql, nowMs),
			...(inboundDueAtMs != null && Number.isFinite(inboundDueAtMs)
				? [inboundDueAtMs]
				: []),
		].filter((value): value is number => value != null)
		return dueTimes.length > 0 ? Math.min(...dueTimes) : null
	}

	private syncInboundDueOwnerHint() {
		return Effect.gen({ self: this }, function* () {
			const ownerId = this.store.getOwnerId()
			if (!ownerId) return
			yield* Effect.gen({ self: this }, function* () {
				yield* replaceInboundDueOwnerHint({
					db: this.env.APP_DB,
					userId: ownerId,
					dueAt: getMailboxInboundDueAt(
						this.ctx.storage.sql,
						new Date(yield* Clock.currentTimeMillis),
					),
					reason: 'mailbox-due-work',
				})
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.sync(() => {
						const error = Cause.squash(cause)

						console.warn('mailbox-inbound-due-owner-hint-repair-failed', {
							error,
						})
					}),
				),
			)
		})
	}

	syncProviderRepairHealth() {
		return Effect.gen({ self: this }, function* () {
			const ownerId = this.store.getOwnerId()
			if (!ownerId) return
			yield* Effect.gen({ self: this }, function* () {
				yield* legacy('syncProviderIndexRepairOwnerHealth', () =>
					syncProviderIndexRepairOwnerHealth({
						db: this.env.APP_DB,
						userId: ownerId,
						status: getMailboxProviderIndexRepairStatus(this.ctx.storage.sql),
					}),
				)
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.sync(() => {
						const error = Cause.squash(cause)

						console.warn('mailbox-provider-index-repair-health-sync-failed', {
							error,
						})
					}),
				),
			)
		})
	}

	blockConcurrencySafely<T>(operation: () => Effect.Effect<T, unknown>) {
		return Effect.gen({ self: this }, function* (): Effect.fn.Return<
			T,
			unknown
		> {
			const outcome = yield* outbound(
				'mailbox-maintenance-commands.blockConcurrencySafely.block-concurrency',
				() =>
					this.ctx.blockConcurrencyWhile(() =>
						runEdge(
							Effect.gen(function* () {
								return yield* Effect.gen(function* () {
									return { ok: true as const, value: yield* operation() }
								}).pipe(
									Effect.catchCause((cause) =>
										Effect.sync(() => {
											const error = Cause.squash(cause)

											return { ok: false as const, error }
										}),
									),
								)
							}),
						),
					),
				{ timeout: Duration.seconds(30) },
			).pipe(Effect.mapError(outboundCause))
			if (!outcome.ok) return yield* Effect.fail(outcome.error)
			return outcome.value
		})
	}

	private deleteRetentionMessage(cutoff: string) {
		return Effect.gen({ self: this }, function* (): Effect.fn.Return<
			MailboxRetentionMessageDeleteResult | null,
			unknown
		> {
			return yield* this.blockConcurrencySafely(() =>
				Effect.gen({ self: this }, function* () {
					const candidate = selectMailboxRetentionCandidate(
						this.store,
						cutoff,
						new Date(yield* Clock.currentTimeMillis).toISOString(),
					)
					if (candidate == null) return null
					const ownerId = this.store.getOwnerId()
					if (ownerId == null) {
						return yield* Effect.fail(
							new Error('Mailbox retention candidate has no bound owner.'),
						)
					}
					return yield* deleteMailboxRetentionCandidate({
						store: this.store,
						blobs: this.env.EMAIL_BLOBS,
						ownerId,
						candidate,
						cutoff,
					})
				}),
			)
		})
	}

	private runRetentionPass() {
		return Effect.gen({ self: this }, function* (): Effect.fn.Return<
			MailboxRunRetentionNowResult,
			unknown
		> {
			const before = this.store.countMailbox()
			const result = yield* enforceMailboxRetention({
				store: this.store,
				deleteMessage: (cutoff) => this.deleteRetentionMessage(cutoff),
			})
			const after = this.store.countMailbox()
			const nowMs = yield* Clock.currentTimeMillis
			const nextDueAtMs = this.nextAlarmDueAtMs(nowMs)
			const reschedule = computeMailboxRetentionReschedule({
				nowMs,
				eligibleExpiredWorkRemaining: result.eligibleExpiredWorkRemaining,
				earliestRetryAtMs: result.earliestRetryAtMs,
				nextDueAtMs,
			})
			if (reschedule.atMs == null) {
				// runRetentionNow can finish work an earlier turn armed a continuation
				// for; clear it so idle really means no pending alarm. Overdue work
				// (nextDueAtMs <= now) keeps the alarm that is about to serve it.
				if (nextDueAtMs == null)
					yield* durableObject(
						'mailbox-maintenance-commands.runRetentionPass.storage-deleteAlarm',
						() => this.ctx.storage.deleteAlarm(),
					).pipe(Effect.mapError(outboundCause))
				this.alarmArmed = false
				this.idleConfirmed = true
			} else {
				const atMs = reschedule.atMs
				yield* durableObject(
					'mailbox-maintenance-commands.runRetentionPass.storage-setAlarm',
					() => this.ctx.storage.setAlarm(atMs),
				).pipe(Effect.mapError(outboundCause))
				this.alarmArmed = true
				this.idleConfirmed = false
			}
			return {
				before,
				after,
				blobDeleteFailures: result.hadBlobDeleteFailures,
				expiredRemaining: result.expiredWorkRemaining,
			}
		})
	}

	alarm() {
		return Effect.gen({ self: this }, function* () {
			yield* this.syncInboundDueOwnerHint()
			const ownerId = this.store.getOwnerId()
			if (ownerId) {
				yield* repairPendingMailboxProviderIndexes({
					sql: this.ctx.storage.sql,
					db: this.env.APP_DB,
					ownerId,
				})
				yield* this.syncProviderRepairHealth()
			}
			yield* this.runRetentionPass()
		})
	}

	runRetentionNow(ownerId: OwnerId) {
		return Effect.gen({ self: this }, function* (): Effect.fn.Return<
			MailboxRunRetentionNowResult,
			unknown
		> {
			this.store.assertOwner(ownerId)
			return yield* this.runRetentionPass()
		})
	}

	resetAfterPurge() {
		this.alarmArmed = false
		this.idleConfirmed = true
	}
}
