# Delivery and recovery

The [local runner](./README.md#local-regression-checks) reads
[115 configurations](./expectations/delivery.txt) for the models below. Each row
describes a schedule and the guard that handles it. The 27 guarded
configurations should pass. The 88 controls each change one assumption or guard
and must fail on the property named in the register. The controls include
alternative implementations as well as historical bugs.

For example, an invoice arrives before both people have verified their
addresses. The last person verifies while the handler is waiting to save the
invoice. With a late hold, neither side sees the other and the reward can wait
indefinitely. The `CheckBeforeHold` trace allows the first invoice to be the
only one. To compare it with the fixed order, run the following.

```sh
TRACE=1 bash docs/models/check.sh --both referrals
```

## Invoices and consent

| Model                                             | Failure order                                                                                                                              | Implementation                                                                                                                                                                                                                                                  |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [FirstPayment](./referrals/FirstPayment.tla)      | Invoice A starts a slow provider lookup. B completes first and supplies a different period.                                                | [The webhook](../../packages/worker/src/billing/stripe-webhooks.ts) records A's ID and period, including a null period, with the first-payment marker before that lookup.                                                                                       |
| [HeldInvoice](./referrals/HeldInvoice.tla)        | Verification finds no held invoice just after the webhook observed an unverified person.                                                   | [The referral service](../../packages/worker/src/entitlements/referral-program.ts) stores the hold before checking verification. A later payment keeps the first pair.                                                                                          |
| [RewardBatch](./referrals/RewardBatch.tla)        | Two retries see an incomplete grant, a different invoice arrives or a participant leaves.                                                  | [The grant](../../packages/worker/src/entitlements/referral-program.ts) checks the invoice, live organizations, owner and referee in its conditional update. Only a successful claim can credit the two organizations in the same D1 batch.                     |
| [ConfirmBatch](./newsletter/ConfirmBatch.tla)     | Two confirmations read the token. The outbox or preference write fails, or queue submission fails after commit.                            | [Confirmation](../../packages/worker/src/newsletter/signup.ts) consumes the token, records the event and applies the preference in one transaction. An enqueue error leaves a durable event.                                                                    |
| [OrderedChoice](./newsletter/OrderedChoice.tla)   | Verification happens on either side of a repeated signup. An older opt-out arrives afterward, or a new settings change uses the same time. | [Recipient updates](../../packages/worker/src/admin/marketing.ts) preserve the latest dated choice. [Preferences](../../packages/worker/src/notifications/preferences.ts) mirror opt-outs even on a timestamp tie. An explicit account choice keeps its source. |
| [OriginalChoice](./newsletter/OriginalChoice.tla) | A dated public opt-in repeats after an independent account choice. A delayed account opt-out follows.                                      | [Marketing](../../packages/worker/src/admin/marketing.ts) carries a repeat to a verified account only while its preference still matches the public signup.                                                                                                     |
| [SettingsNotice](./newsletter/SettingsNotice.tla) | A verified account changes newsletter settings before a verification notice arrives.                                                       | [Preferences](../../packages/worker/src/notifications/preferences.ts) records the new choice and its outbox row together. The [consumer tests](../../packages/worker/src/newsletter/consent-outbox.node.test.ts) exercise reordered delivery.                   |
| [ConsentQueue](./newsletter/ConsentQueue.tla)     | A newer opt-out finishes and its event is deleted before an older event is recorded or retried.                                            | [Dispatch](../../packages/worker/src/newsletter/consent-outbox.ts) checks the saved choice and pending events together, including conflicts at the same timestamp.                                                                                              |

The account and signup distinguish an inherited choice by its source and
timestamp. An independent email-link choice at precisely the same instant as the
public choice is indistinguishable in the existing rows.

Here, first means the first qualifying invoice recorded locally. Stripe
notifications can arrive out of order. The examples assume eventual success of
required provider reads and verification callbacks. The
[webhook regressions](../../packages/worker/src/billing/stripe-webhooks.workers.test.ts)
use simulated provider replies. The outbox sweep is triggered by later changes.
Subscribers must handle duplicate or overlapping sends using the
[consent event contract](../guides/admin-events.md#marketingconsentchanged-admins).

## Follow notifications

| Model                                                  | Failure order                                                                                                                                         | Implementation                                                                                                                                                                                                                                              |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [WindowWrite](./follow-window/WindowWrite.tla)         | A writer reads revision zero, another flushes the row, and a new window starts again at zero.                                                         | [Ingress](../../packages/worker/src/follow/push-ingress.ts) matches generation and revision. [The audience write](../../packages/worker/src/follow/repo.ts) carries a tag from the successful update.                                                       |
| [FrozenSuccessor](./follow-window/FrozenSuccessor.tla) | A flush of A overlaps B, then C arrives while promotion is pending.                                                                                   | [Coalescing](../../packages/worker/src/follow/coalesce.ts) freezes A and buffers later pushes together. The completion transaction promotes the latest buffer.                                                                                              |
| [FollowSuffix](./follow-window/FollowSuffix.tla)       | A follow pauses and resumes within a window, or only its published notifications change.                                                              | [Recipient rows](../../packages/worker/src/follow/repo.ts) track the part of the capped history belonging to each active revision. Changing only published delivery preserves that history.                                                                 |
| [PushLease](./follow-window/PushLease.tla)             | A replacement starts after a lease expires. The original worker returns and tries to write a Recent update, release the lease or retire the row.      | [Window settlement](../../packages/worker/src/follow/repo.ts) leases one owner, renews per recipient and checks that owner on progress and completion.                                                                                                      |
| [PushProgress](./follow-window/PushProgress.tla)       | A handler finishes, a credit skip needs recording or a Recent write fails. A target rename or a new subscription intervenes.                          | [Delivery](../../packages/worker/src/follow/deliver.ts) pins the name and records each outcome so retrying unfinished bookkeeping does not redispatch completed work.                                                                                       |
| [OtherSetting](./follow-window/OtherSetting.tla)       | A follow changes its push setting while a publication is in flight. A later pause or change to published delivery invalidates the original selection. | [Follow writes](../../packages/worker/src/follow/repo.ts) retain the first revision in a continuous series of push-only edits.                                                                                                                              |
| [PushFailures](./follow-window/PushFailures.tla)       | A handler fails after another succeeded, or discovery returns a partial result. The delivery owner may change before the failure is saved.            | [Push flushing](../../packages/worker/src/follow/push-ingress.ts) records failures only for the current lease and bounds retries. The model uses two attempts. [Tests](../../packages/worker/src/follow/recent-updates.node.test.ts) cover the full budget. |
| [MixedRollout](./follow-window/MixedRollout.tla)       | A worker running the previous code tries to delete, append to or replace a frozen row.                                                                | [The migration](../../packages/worker/migrations/0476-follow-push-successor.sql) protects stored successors and allows the new worker to reconstruct the audience of older windows.                                                                         |

One target holds at most two windows of 20 retained commits apiece. Recipients
have per-window counts and progress. Older rows lack the audience snapshot, so
adoption uses follows active since the window started.
[The D1 test](../../packages/worker/src/follow/push-window.workers.test.ts) runs
the real migrations and checks both windows.
[The handoff tests](../../packages/worker/src/follow/follows-migration.node.test.ts)
exercise older SQL against the new schema.

The examples start with accepted pushes. Ingress can still exhaust its five
attempts under contention. An external handler already invoked when ownership
changes relies on its idempotency key. The flusher retries incomplete discovery
and handler errors for up to five attempts per recipient. An exhausted recipient
is logged and skipped so the successor can progress. Credit skips and failed
handlers cannot create
[Recent updates](../guides/package-subscriptions.md#followpushed). Very large
audiences may require several maintenance passes.

## Moderation and feedback

| Model                                                            | Failure order                                                                                                                                            | Implementation                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [ModerationRollback](./community-reports/ModerationRollback.tla) | A publish tries to release the URL of a listing whose package is gone. A moderator can reserve or finish a delist before release or rollback.            | [The URL handoff](../../packages/worker/src/community/service.ts) attempts rollback only after a successful release. [Both listing writes](../../packages/worker/src/community/repo.ts) check for pending actions and changes in the resolved report count.                                                                                                                                            |
| [Relisting](./community-reports/Relisting.tla)                   | A publish tries to displace a reactivated listing and then fails. Another moderation action can finish after the resolved report count is read.          | [The URL handoff](../../packages/worker/src/community/service.ts) snapshots the resolved report count, not the absence of prior decisions. [The listing writes](../../packages/worker/src/community/repo.ts) compare that count at release and rollback.                                                                                                                                               |
| [ReportDecision](./community-reports/ReportDecision.tla)         | A failed delist or delete leaves the report open with an action reserved. Another reviewer tries to dismiss the report or substitute a different action. | [The service](../../packages/worker/src/community/service.ts) reserves the action before changing the listing. [The report writes](../../packages/worker/src/community/repo.ts) preserve the choice for a same-action retry. [The review page](../../packages/worker/start/pages/admin-community-reports.tsx) explains when a removed listing must be restored or permanently deleted before retrying. |
| [FeedbackRetry](./feedback/FeedbackRetry.tla)                    | A report closes while a triage request waits. Another reviewer reopens it or closes it again before a retry.                                             | [The admin operation](../../packages/worker/src/mcp/capabilities/admin/admin-platform-feedback-update.ts) carries the original intent into [conditional updates](../../packages/worker/src/platform-feedback/service.ts). A losing reopen retains the winning note.                                                                                                                                    |
| [FeedbackNotice](./feedback/FeedbackNotice.tla)                  | A second resolution after a reopen collides with the first email claim.                                                                                  | [Email keys](../../packages/worker/src/platform-feedback/outcome-email.ts) distinguish closures while keeping the first closure's key.                                                                                                                                                                                                                                                                 |
| [LiveOutcome](./feedback/LiveOutcome.tla)                        | Another reviewer reopens, removes or edits a report during thread lookup.                                                                                | [The last read](../../packages/worker/src/platform-feedback/outcome-email.ts) verifies the current status, cycle, note and URLs before mailing. Failed reads release the claim for a retry.                                                                                                                                                                                                            |

The notice model assumes a retry can observe the earlier KV claim. Concurrent KV
reads and changes after the final D1 read can still race a provider send. These
checks cannot establish exactly-once email delivery.

## Alarms and inbound mail

| Model                                                    | Failure order                                                                                                                               | Implementation                                                                                                                                                                                                             |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [DueWake](./job-delivery/DueWake.tla)                    | Repeated sync calls push an overdue job's alarm into the future.                                                                            | [Job manager](../../packages/jobs-worker/src/manager-do.ts) keeps the earlier wake for overdue work. A fresh future schedule can still replace it.                                                                         |
| [PointerCharge](./inbound-effects/PointerCharge.tla)     | A delayed receive crosses deletion and a window rollover. A pending window can now belong to a different delivery.                          | [System inbound mail](../../packages/worker/src/email/system-inbound-delivery-store.ts) checks the delivery ID and deadline in the quota write. A prior charge can still resume.                                           |
| [SuppressMissing](./inbound-effects/SuppressMissing.tla) | A message disappears and another worker reclaims its subscription effect before suppression finishes.                                       | [Inbound effects](../../packages/worker/src/email/inbound-effects.ts) report when the old lease lost its write.                                                                                                            |
| [DeliveryPoll](./mailbox/DeliveryPoll.tla)               | A status read ignores cancellation or a later navigation fails.                                                                             | The [delivery timer](../../packages/worker/start/verification-delivery-poll.ts) releases the wait on abort. The [page](../../packages/worker/start/pages/pending-verification.tsx) ends polling after navigation succeeds. |
| [MailboxWake](./mailbox/MailboxWake.tla)                 | An alarm drains ten repairs and one remains. Another message expires during blob deletion. A stale inbound hint can mask a future deadline. | [Mailbox maintenance](../../packages/worker/src/email/mailbox-maintenance-commands.ts) schedules a continuation for overdue local work and keeps provider backoff separate from the external sweep.                        |

The time buckets represent ordering. The progress checks assume the clock
advances, scheduled alarms eventually fire and retries can finish. The page
check allows one failed navigation or stalled read while the page is visible.

## Deployment and rollback

These examples assume atomic D1 statements and batches. Apply the additive
schema before the new writers. Allow old dispatches and report actions to finish
during rollout. An older worker can still start an external operation before it
reaches a database guard.

Before rolling back, pause new follow ingress and moderation. Finish pending
actions with the same intent, and drain pending push windows including their
successors. Keep the columns and recipient table in place. Workers from before
the migration cannot interpret the new progress records.
