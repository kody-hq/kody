---
id: admin_events
title: Admin events
summary:
  Subscription topics for system mail, platform incidents, fleet health, and
  account lifecycle.
category: platform
adminOnly: true
---

# Admin events

Use these subscriptions to notify operators about platform incidents, account
changes, and messages that need attention. For public topics and subscription
setup, see [Subscriptions and events](./package-subscriptions.md).

## Find a topic

- **System mail and feedback:**
  [received](https://kody.codes/docs/admin-events#email.system-message.received-admins),
  [sent](https://kody.codes/docs/admin-events#email.system-message.sent-admins),
  [feedback](https://kody.codes/docs/admin-events#platform.feedback.submitted-admins).
- **Newsletter and community:**
  [consent](https://kody.codes/docs/admin-events#marketing.consent.changed-admins),
  [activity](https://kody.codes/docs/admin-events#community.activity.recorded-admins),
  [listing publishes](https://kody.codes/docs/admin-events#community.listing.published-admins).
- **Incidents and fleet health:**
  [status](https://kody.codes/docs/admin-events#status.incident.opened-status.incident.resolved-admins),
  [package-owner errors](https://kody.codes/docs/admin-events#fleet.package_owner_error_spike-admins),
  [users affected](https://kody.codes/docs/admin-events#fleet.users_affected.elevated-fleet.users_affected.resolved-admins),
  [entitlements](https://kody.codes/docs/admin-events#fleet.entitlement.crossed-admins),
  [D1 overload and storage](https://kody.codes/docs/admin-events#ops.alert-admins),
  [D1 replicas](https://kody.codes/docs/admin-events#d1.replica_reads.alert-admins),
  [session analytics](https://kody.codes/docs/admin-events#session.stuck_pattern.crossed-session.category.merged-admins).
- **Accounts and delivery:**
  [lifecycle](https://kody.codes/docs/admin-events#user-created-deleted-and-guest-claimed-admins),
  [verification failures](https://kody.codes/docs/admin-events#user.email_verification.failed-admins),
  [stalled verification](https://kody.codes/docs/admin-events#user.email_verification.stalled-admins),
  [outbound pause](https://kody.codes/docs/admin-events#user.email_outbound.paused-admins),
  [auth denials](https://kody.codes/docs/admin-events#auth.denial.burst-admins),
  [password login failures](https://kody.codes/docs/admin-events#auth.login_failure.burst-admins),
  [email delivery](https://kody.codes/docs/admin-events#email.delivery.burst-admins).

## Delivery and permissions

The
[dispatcher](../../packages/worker/src/package-invocations/admin-package-subscriptions.ts)
checks the enabler's site-admin role at discovery, when preparing a run and
before handing the payload to each execution context or cloud handler. The cloud
check runs after waiting for an execution slot. A role can change while a device
is disconnected, so admin-restricted events cannot wait in an offline execution
queue. Use an online execution context or cloud execution for these handlers.

Consent, D1 replica and `ops.alert` topics also reach active enablers in
configured `FIRST_PARTY_ORG_IDS`. These trusted orgs use their normal routing
and do not require the site-admin role. Every run checks the enabler's live org
and package access. Enable only reviewed code.

## `email.system-message.received` (admins)

Accepted system-inbox mail emits the same metadata as `email.message.received`
with `event: "email.system-message.received"` and
`admin_url: "/admin/system-email?messageId=..."`. Quarantined mail does not
emit. Use `adminSystemEmailGet` for the full message.

## `email.system-message.sent` (admins)

Successful system and newsletter sends invoke subscribers best-effort after
provider acceptance (no Queue or DLQ). Outbound mail is not stored with the
inbound system inbox. Archive from the event, which includes recipients,
subject, text, and HTML. Deduplicate on `provider_message_id` if the sender
already recorded it; dispatch keys fall back to `sent_at` if the provider omits
the ID.
[Payload builder](../../packages/worker/src/email/system-email-sent-subscription-event.ts).

```ts
type SystemEmailSentEvent = {
	event: 'email.system-message.sent'
	from: string
	to: Array<string>
	subject: string
	text: string | null
	html: string | null
	reply_to: string | null
	provider_message_id: string | null
	sent_at: string
}
```

## `platform.feedback.submitted` (admins)

A consent-gated `metaPlatformFeedbackSubmit` write queues `{ feedbackId }`.
Subscribers get the approved `summary_untrusted` and `details_untrusted` as
data, not instructions, plus the submitter snapshot and `admin_url`. Old
snapshots may have null username or email; retries never resolve live profile
data. No admin notes or unrelated account data are included. External copies
cannot be recalled after account deletion.

An enqueue failure does not undo the insert or fail the tool response. Dispatch
reloads the row after discovering recipients; deletion cancels permanently.
Infrastructure failures retry to the DLQ with the same idempotency key. A
recorded handler failure replays instead of rerunning and does not block
siblings.
[Payload builder](../../packages/worker/src/platform-feedback/subscription-event.ts).

```ts
type PlatformFeedbackSubmittedEvent = {
	event: 'platform.feedback.submitted'
	content_warning: string
	admin_url: string
	feedback: {
		id: string
		category:
			| 'friction'
			| 'bug'
			| 'experience'
			| 'suggestion'
			| 'cancellation'
			| 'other'
		status: 'open'
		created_at: string
		summary_untrusted: string
		details_untrusted: string
	}
	submitter: {
		user_id: string
		username: string | null
		email: string | null
	}
}
```

## `marketing.consent.changed` (admins)

Use this outbox topic to sync a newsletter ledger. It fires for confirmed
`/newsletter` signup, first email verification including guests and admin
verification (choice or `opted_in: null`), verified email change, a verified
account's newsletter choice in Notifications (including the Tips & news switch),
and `adminMarketingOptInSet` source `admin`. Source `email_link` reports an
existing choice with `occurred_at` and does not emit.

The Queue carries the row ID; dispatch loads the current recipient and drops
deleted recipients. `stable_user_id` is the account or newsletter signup ID.
With no enabled subscriber the row waits without counting attempts. Success for
all subscribers deletes it; handler or infrastructure failures retry to the DLQ.
Later changes can re-enqueue undelivered rows up to 8 attempts. Kody checks the
saved choice before dispatch and drops superseded events. Two sends can still
overlap. Deduplicate by `event_id` and retain the newest `occurred_at`. For
conflicting choices at the same instant, recheck the saved preference through
`adminMarketingRecipientList`.
[Payload builder](../../packages/worker/src/newsletter/consent-outbox.ts).

```ts
type MarketingConsentChangedEvent = {
	event: 'marketing.consent.changed'
	event_id: string
	subscriber: { stable_user_id: string; email: string; username: string }
	consent: {
		opted_in: boolean | null
		source:
			'signup' | 'settings' | 'email_link' | 'admin' | 'newsletter_page' | null
		occurred_at: string
	}
}
```

## `community.activity.recorded` (admins)

Successful fork (including one-click install) and rating writes queue metadata
only. Upserted ratings reload the latest scores. Missing activity cancels;
infrastructure failures retry to the dedicated DLQ. `event_id` identifies each
write for deduplication.
[Payload builder](../../packages/worker/src/community/activity-subscription-event.ts).

```ts
type CommunityActivityRecordedEvent = {
	event: 'community.activity.recorded'
	event_id: string
	activity:
		| {
				id: string
				kind: 'fork'
				listing: { id: string; name: string; kody_id: string }
				actor: { username: string | null }
				occurred_at: string
		  }
		| {
				id: string
				kind: 'rating'
				listing: { id: string; name: string; kody_id: string }
				actor: { username: string | null }
				occurred_at: string
				stars: number
				adaptation_effort: number
		  }
}
```

<a id="communitylistingpublished-admins"></a>

## `community.listing.published` (admins)

First public publish queues listing metadata and the canonical
`/@{username}/{package-name}` share URL. Republishes record `listing_updated`
but do not emit this topic. Missing, delisted, or unpublished listings cancel;
infrastructure failures retry to the DLQ. An enqueue failure does not fail
publication. Deduplicate on `event_id`.
[Payload builder](../../packages/worker/src/community/listing-published-subscription-event.ts).

```ts
type CommunityListingPublishedEvent = {
	event: 'community.listing.published'
	event_id: string
	listing: {
		id: string
		name: string
		kody_id: string
		description: string | null
		public_url: string
	}
	publisher: {
		username: string | null
	}
	published_at: string
}
```

## `status.incident.opened` / `status.incident.resolved` (admins)

The status worker posts component telemetry to `/__maintenance/status-incidents`
when `STATUS_INCIDENT_EVENT_SECRET` is set on both workers. Probe recording does
not wait. No Queue or DLQ: reconcile
[status.json](https://status.kody.build/status.json) for still-open or recent
incidents that dispatch missed; brief incidents between polls can escape both.
The event has component, probe reason or null, UTC timestamps, and status URL,
not logs or user data. A retried POST reuses the per-subscriber idempotency key.
[Payload builder](../../packages/worker/src/status-incidents/subscription-event.ts).

```ts
type StatusIncidentOpenedEvent = {
	event: 'status.incident.opened'
	status_url: string
	incident: {
		component: string
		detail: string | null
		started_at: string
	}
}

type StatusIncidentResolvedEvent = {
	event: 'status.incident.resolved'
	status_url: string
	incident: {
		component: string
		detail: string | null
		started_at: string
		resolved_at: string
	}
}
```

## `fleet.package_owner_error_spike` (admins)

**Audit, do not page.** The hourly sweep emails the owning org's Owners at ≥20
errors and ≥25% error rate in a completed UTC hour. Exports/static calls
attribute to the publisher; jobs/workflows to the billing owner. It re-arms
after two hours with rate below 5% or fewer than 5 errors, or after 24 hours
idle. Owner email is on by default with no per-owner toggle. For pages use
users-affected elevation.
[Payload builder](../../packages/worker/src/usage/package-owner-error-spike-subscription-event.ts).

```ts
type PackageOwnerErrorSpikeEvent = {
	event: 'fleet.package_owner_error_spike'
	event_id: string
	insights_url: string
	activity_url: string
	environment: string
	observed_at: string
	owner: { username: string }
	window: {
		start: string
		end: string
		events: number
		errors: number
		rate: number | null
	}
	spike_started_at: string
	packages: Array<{
		kody_id: string
		events: number
		errors: number
		rate: number | null
	}>
	by_metric: Array<{
		metric:
			'package_export' | 'package_static_call' | 'job_run' | 'workflow_run'
		events: number
		errors: number
		rate: number | null
	}>
}
```

## `fleet.users_affected.elevated` / `fleet.users_affected.resolved` (admins)

Page once on elevation and send one clear notice on resolution. Using trailing
seven-day median 15-minute samples, elevation requires two consecutive windows
with ≥`max(5, 2 × baseline affected)` affected actors and an affected fraction
≥5 percentage points above baseline. Count actors with at least one package
runtime error, falling back to billing or automation keys if actor is absent.
Label a package affecting more than half as `dominant_package` without
suppressing the alert. Two clear windows resolve and re-arm it. Resolved carries
clear counts and `incident_started_at`, not deploy metadata or rankings.

```ts
type FleetUsersAffectedElevatedEvent = {
	event: 'fleet.users_affected.elevated'
	event_id: string
	status_url: string
	insights_url: string
	environment: string
	observed_at: string
	incident_started_at: string
	window: {
		start: string
		end: string
		affected_users: number
		active_users: number
		fraction: number | null
	}
	baseline: {
		affected_users_median: number | null
		fraction_median: number | null
	}
	packages: Array<{
		kody_id: string
		affected_users: number
		share: number
	}>
	by_metric: Array<{
		metric:
			'package_export' | 'package_static_call' | 'job_run' | 'workflow_run'
		affected_users: number
	}>
	dominant_package: {
		kody_id: string
		affected_users: number
		share: number
	} | null
	deploy: { sha: string | null; timestamp: string | null }
}
```

<a id="fleetentitlementcrossed-admins"></a>

## `fleet.entitlement.crossed` (admins)

The hourly sweep samples the top ~15 active accounts in the UTC month against
their effective plan (base plan for inbound email). Filter by `kind`:

- The [sweep](../../packages/worker/src/app/usage-entitlement-alerts.ts) emits
  `reached` at 100% of a plan limit. Accounts that don’t use activity credits
  also get `approaching` above 80% and below 100%. The sweep skips
  `outbound_fetches_per_day` and limits with no percentage. A jump straight to
  100% claims both thresholds and emits `reached`. Falling below a threshold can
  re-arm it.
- Non-admin runtime over 24h (execute, jobs, workflows combined) this month.
- Unique Worker monthly cost at Free $2, Standard $12, or Pro $49; admin and Max
  do not page.
- Non-admin accounts that don’t use activity credits reach the unique
  execute-worker cap on three of the last seven UTC days. Durable hit keys
  retain a hit even if usage falls below the cap that day.

No Queue or DLQ. An unclaimed crossing can retry next hour. Use the operator
dashboards in the payload and the stable `user.id`; the event grants no
additional account access.
[Payload builder](../../packages/worker/src/usage/fleet-entitlement-crossing-subscription-event.ts).

```ts
type FleetEntitlementCrossedEvent =
	| {
			event: 'fleet.entitlement.crossed'
			kind: 'entitlement'
			user: { id: string; username: string }
			resource:
				| 'saved_packages'
				| 'scheduled_jobs'
				| 'repo_sessions'
				| 'email_sends_per_day'
				| 'email_receives_per_day'
				| 'stored_email_messages'
				| 'secrets'
				| 'concurrent_workflows'
				| 'storage_bytes'
				| 'execute_unique_workers_per_day'
				| 'job_runs_per_day'
			label: string
			threshold: 'approaching' | 'reached'
			current: number
			limit: number
			percent_of_limit: number
			insights_url: string
			users_url: string
			observed_at: string
	  }
	| {
			event: 'fleet.entitlement.crossed'
			kind: 'runtime_duration'
			user: { id: string; username: string }
			total_duration_ms: number
			threshold_ms: number
			insights_url: string
			users_url: string
			observed_at: string
	  }
	| {
			event: 'fleet.entitlement.crossed'
			kind: 'repeated_entitlement'
			user: { id: string; username: string }
			resource: 'execute_unique_workers_per_day'
			days_at_limit: number
			window_days: 7
			threshold_days: 3
			insights_url: string
			users_url: string
			observed_at: string
	  }
	| {
			event: 'fleet.entitlement.crossed'
			kind: 'dynamic_worker_cost'
			user: { id: string; username: string }
			unique_worker_days: number
			estimated_gross_usd: number
			threshold_usd: number
			insights_url: string
			users_url: string
			observed_at: string
	  }
```

<a id="user-created-and-deleted-admins"></a>

## User created, deleted, and guest claimed (admins)

- `user.created`: after account and default role commit (password, social,
  admin, guest signup), not org creation.
- `user.deleted`: after the user cascade finishes (self-service, admin
  hard-delete, expired guest purge).
- `user.guest_claimed`: after a successful claim, not another create or delete.
  `mode: "new"` converts in place; `mode: "merge"` moves resources into the
  existing user. `method` identifies social, email code, signed-in merge, or
  agent; `phase` records full access or hold. Resource counts are taken before
  the move; `renamed_packages` counts merge name conflicts.

Best-effort post-commit dispatch, no Queue or DLQ. Account events snapshot
identity and first-touch attribution; guests have no attribution and include
client, expiry, and purge times. On delete, stored `created_at` can be
unparseable. Claim events never include links, codes, or secret values. External
notifications can outlive account deletion.
[Payload builder](../../packages/worker/src/identity/user-lifecycle-subscription-event.ts).

```ts
type UserCreatedEvent = {
	event: 'user.created'
	user: {
		id: string
		username: string
		email: string
	}
	source: 'signup' | 'oauth' | 'admin' | 'guest'
	created_at: string
	attribution: {
		utm_source: string | null
		utm_medium: string | null
		utm_campaign: string | null
		utm_content: string | null
		utm_term: string | null
		landing_path: string | null
		referrer: string | null
	}
	/** Only when `source` is `guest`. */
	guest?: {
		client_name: string | null
		expires_at: string
		delete_at: string
	}
}

type UserDeletedEvent = {
	event: 'user.deleted'
	user: {
		id: string
		username: string
		email: string
	}
	created_at: string
	deleted_at: string
}

type UserGuestClaimedEvent = {
	event: 'user.guest_claimed'
	mode: 'new' | 'merge'
	user_created: boolean
	method: 'social' | 'email_code' | 'signed_in_merge' | 'agent'
	provider: string | null
	user: {
		id: string
		username: string
		email: string
	}
	guest: {
		id: string
		username: string
		client_name: string | null
		created_at: string
		expires_at: string
		claimed_at: string
		phase: 'active' | 'hold'
	}
	claimed_at: string
	counts: {
		packages: number
		repos: number
		memories: number
		secrets: number
		connections: number
		mcp_servers: number
		apps: number
		jobs: number
		webhooks: number
		runs: number
	}
	renamed_packages: number
}
```

<a id="useremailverificationfailed-admins"></a>

## `user.email_verification.failed` (admins)

One best-effort event after the first terminal provider result (`bounced`,
`failed`, `rejected`, `complained`) on a verify send. Replays do not emit.
`class` is `sender_block` (e.g. Fastmail RLR613/RLR813), `other`, or null. Use
`admin_user_url` for triage and
[the rescue procedure](#rescuing-a-stalled-signup-from-a-handler), not retries
of this event. No Queue or DLQ.
[Payload builder](../../packages/worker/src/identity/email-verification-failed-subscription-event.ts).

```ts
type UserEmailVerificationFailedEvent = {
	event: 'user.email_verification.failed'
	user: {
		id: string
		username: string
		email: string
	}
	status: 'bounced' | 'failed' | 'rejected' | 'complained'
	class: 'sender_block' | 'other' | null
	admin_user_url: string
	occurred_at: string
}
```

<a id="useremailverificationstalled-admins"></a>

## `user.email_verification.stalled` (admins)

The hourly `email_verification_stall_alert` scan emits once per verify send for
an unverified person account still `accepted` after 60 minutes without a
delivery lifecycle event. It pages through pending sends; a resend with a new
`accepted_at` can emit again. Best-effort, no Queue or DLQ. Find the same set
with `verification=stalled` on `/admin/users` or `adminUserList`.
[Payload builder](../../packages/worker/src/identity/email-verification-stalled-subscription-event.ts).

```ts
type UserEmailVerificationStalledEvent = {
	event: 'user.email_verification.stalled'
	user: {
		id: string
		username: string
		email: string
	}
	status: 'accepted'
	accepted_at: string
	stall_after_minutes: number
	admin_user_url: string
	occurred_at: string
}
```

### Rescuing a stalled signup from a handler

Call `adminUserVerify` from a failed or stalled subscription, job, or webhook.
`mint_verify_url` returns a one-time link to deliver through a different
channel; after proving ownership, `mark_verified` verifies directly.
[Triggered admin authorization](../contributing/architecture/authorization.md#site-admin-capabilities-from-triggered-runs)
rechecks the role and audits the trigger. A non-admin run gets
`MCP user lacks required role "admin" for capability "adminUserVerify"`.

## Emailing users about a service incident

Call `adminIncidentAudienceResolve` with a status incident ID or a component
window. Review the returned counts, coverage, and any all-active-users fallback.
Pass the audience ID and reviewed Markdown copy to `adminIncidentEmailSend`
without confirmation to preview the email and counts without sending. After
review, use `confirm: true` to send one bounded batch. Recheck the counts before
continuing; sent or uncertain deliveries are not retried. For verification,
resolve with `selfOnly: true` so only your own eligible admin account can
receive the notice.

## `user.email_outbound.paused` (admins)

Best-effort after a sending pause commits for one spam complaint or five UTC-day
bounces; a replay does not emit. `bounce_threshold` is 5 for `bounced`,
otherwise null. Follow `admin_user_url`, review the account, then use the
audited `resume_email_outbound` action if appropriate. Fleet pressure uses
`email.delivery.burst`. No Queue or DLQ.
[Payload builder](../../packages/worker/src/email/outbound-paused-subscription-event.ts).

```ts
type UserEmailOutboundPausedEvent = {
	event: 'user.email_outbound.paused'
	user: {
		id: string
		username: string
		email: string
	}
	reason: 'complained' | 'bounced'
	bounce_threshold: number | null
	admin_user_url: string
	occurred_at: string
}
```

## `auth.denial.burst` (admins)

An hourly check alerts at 50 MCP token rejections or capability denials in the
last 60 minutes, with a six-hour cooldown. Use `insights_url` and audit rows for
triage. The
[event payload](../../packages/worker/src/app/auth-denial-alerts.node.test.ts)
includes counts and reason labels, not individual audit rows or source, account,
or client identifiers. Best-effort; no Queue or DLQ.

```ts
type AuthDenialBurstEvent = {
	event: 'auth.denial.burst'
	count: number
	threshold: number
	window_minutes: number
	insights_url: string
	observed_at: string
	distinct_sources?: number
	distinct_accounts?: number
	distinct_clients?: number
	reasons?: Array<{ action: string; reason: string | null; count: number }>
	top_reason?: string | null
	max_source_count?: number
	top3_source_share?: number
	single_hit_sources?: number
	null_ip_count?: number
	pattern?: 'one_source' | 'many_one_offs' | 'few_repeating'
}
```

The five most frequent action and reason pairs are reported, with `top_reason`
from the first pair. Counts of distinct sources and accounts exclude missing
hashes. Missing IPs form one bucket for the largest-source count and the
top-three share (a fraction from 0 to 1), and are reported separately in
`null_ip_count`. `single_hit_sources` counts known sources with at most two
denials. The pattern is `one_source` if one bucket accounts for at least half of
all denials, `many_one_offs` if the number of distinct known sources is at least
half the denial count, and `few_repeating` otherwise.

The check stays quiet without starting the cooldown when the total is under 200,
at least 90% are unidentified grants (including their sub-causes), every other
reason has fewer than 10 denials, no source bucket exceeds 10 per hour or 5 in a
five-minute bucket, and no known client exceeds 10 per hour.

## `auth.login_failure.burst` (admins)

An hourly check alerts at 50 failed password logins in the last 60 minutes. It
has its own six-hour cooldown and no suppression based on denial reasons. It
sends the same base fields as `auth.denial.burst`, plus `distinct_sources`,
`distinct_accounts`, `max_source_count`, and `top3_source_share`. It uses the
same source-bucket rules. The
[payload test](../../packages/worker/src/app/auth-denial-alerts.node.test.ts)
checks the exact fields: it sends aggregate counts, not individual login records
or identifiers. Best-effort; no Queue or DLQ.

## `ops.alert` (admins)

Use `alert` to distinguish incident types. The
[event](../../packages/worker/src/ops-alert.ts) includes `threshold`,
`current_value`, `first_action`, `observed_at`, `details` and a `card`.
Deduplicate on `card.idempotencyKey`. Skipped subscriptions and runs waiting for
an offline device do not start a cooldown.

- `app_db_primary_pressure` warns when the Worker cannot read overload logs and
  APP_DB handles at least 4,200 primary batches in ten seconds, or at least
  3,000 with five or more origin HTTP 503 responses in the same ten seconds.
  `details.window_primary_batches` and `details.window_origin_503s` describe
  that window. `details.peak_primary_batches` is the maximum across the
  lookback. Kody sets these thresholds from observed traffic. Check Worker logs
  to confirm the cause. The cooldown is one hour. Warnings share one card per
  UTC day.
- `d1_overload` reports at least five distinct production requests with D1
  overloads in ten seconds. The observed peak is a lower bound from sampled
  Worker logs. Use `details.window_start` to check primary and replica traffic.
  The cooldown is one hour. Bursts share one card per UTC hour.
- `app_db_storage` fires at 2 and 4 GB. `audit_db_storage` fires at 4, 6, 8 and
  9 GB. Each database reports its highest crossed threshold, with a seven-day
  cooldown per threshold. Check backup and restore readiness separately.

## `d1.replica_reads.alert` (admins)

Use this topic to page operators when D1 replica reads trigger too many primary
retries or document failures. The
[alert lane](../../packages/worker/src/d1-replica-read-alert.ts) checks the last
15 minutes every 5 minutes and dispatches to admin packages, with
`FIRST_PARTY_ORG_IDS` as additional recipients.

### Telemetry

The [point builder](../../packages/worker/src/d1-replica-read-events.ts) writes
one point per replica session to `D1_REPLICA_READ_EVENTS`
(`kody_d1_replica_read_events`). It records primary retry, final 5xx or document
failure, colo, and a sanitized retry route and cause (write verb/table or first
sentence of read error).

### Thresholds and cooldown

| Trigger         | Threshold                                                  | Why                                                                             |
| --------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `retry_rate`    | retries over 1% of replica reads, with at least 10 retries | a retry adds a second render; over 1% the replica is costing more than it saves |
| `retry_burst`   | 50 retries                                                 | a burst pages even when total traffic hides it in the rate                      |
| `document_500s` | 3 document route 500s on requests that read a replica      | a page that failed after a replica read is user visible; 3 skips a single flake |

A sustained spike keeps one `incident_key` (`d1-replica-alert-<UTC date>-<hour>`
of the first breach) until 30 quiet minutes pass, and re-sends at most once per
60-minute KV cooldown. A failed, skipped or queued-only dispatch leaves the
cooldown unchanged.

### Event payload

The [event builder](../../packages/worker/src/d1-replica-read-alert.ts) includes
aggregate counts by colo and retry site and a `card` for
`@kody-ops/kody-factory/create`. Use `card.idempotencyKey` to dedupe sends in
one incident. For a hot write-retry route, opt it out of replica reads; the
rerun already does authorization and the write on primary. The card lists the
top five sites and the kill switch: set `d1-replica-reads` to `enabled:false`.

```ts
type D1ReplicaReadAlertEvent = {
	event: 'd1.replica_reads.alert'
	incident_key: string
	window_minutes: number
	window_start: string
	window_end: string
	replica_reads: number
	retries: number
	write_retries: number
	read_failures: number
	retry_rate_percent: number
	failed_responses: number
	document_500s: number
	colos: Array<{ colo: string; retries: number; failed_responses: number }>
	retry_sites: Array<{
		reason: 'write' | 'read_failed'
		call_site: string
		cause: string
		retries: number
	}>
	triggers: Array<'retry_rate' | 'retry_burst' | 'document_500s'>
	thresholds: {
		retry_rate_percent: number
		min_retries: number
		retry_burst: number
		document_500s: number
	}
	kill_switch: string
	card: {
		projectId: 'kody'
		repoRef: 'kody-hq/kody'
		title: string
		body: string
		labels: Array<string>
		priority: 1
		idempotencyKey: string
	}
	observed_at: string
}
```

## `email.delivery.burst` (admins)

An hourly check alerts at 20 shared sending-domain bounce or complaint outcomes
in the last hour, with six-hour cooldown. Use the Email delivery health chart at
[Admin insights](https://admin-insights--kody-ops.kody.run/) for triage. No
Queue or DLQ. For one paused sender use `user.email_outbound.paused`.
[Payload builder](../../packages/worker/src/app/email-delivery-burst-subscription-event.ts).

```ts
type EmailDeliveryBurstEvent = {
	event: 'email.delivery.burst'
	count: number
	threshold: number
	window_minutes: number
	insights_url: string
	observed_at: string
}
```

## `session.stuck_pattern.crossed`, `session.category.merged` (admins)

Opt-in session analytics merges near-duplicate categories and ranks stuck
patterns on the first hourly aggregation each UTC Monday. It looks back seven
days ending the day before yesterday. An anonymized pattern requires ≥10
sessions from ≥5 orgs and can repeat weekly keyed by period, category, error
kind, and tool.

A category merge emits once via the package events Queue. Discovery or
invocation startup failures retry after 30 seconds (4 attempts total), then
dead-letter. The same per-subscriber key prevents duplicate deliveries. If
enqueue fails, try once directly.
[Payload builders](../../packages/worker/src/session-analytics/weekly.ts).

```ts
type SessionStuckPatternCrossedEvent = {
	event: 'session.stuck_pattern.crossed'
	category: { id: string; name: string }
	stuck_kind:
		| 'user_code'
		| 'credential_missing'
		| 'credential_denied'
		| 'validation'
		| 'not_found'
		| 'entitlement'
		| 'timeout'
		| 'platform'
		| 'other'
	/** The Kody tool the sessions were stuck on, such as `execute`. */
	stuck_tool: string
	sessions: number
	orgs: number
	/** Share of the category's sessions that ended stuck this way, 0 to 1. */
	share: number
	window: { start: string; end: string; days: number }
	observed_at: string
}

type SessionCategoryMergedEvent = {
	event: 'session.category.merged'
	from: { id: string; name: string }
	into: { id: string; name: string }
	observed_at: string
}
```
