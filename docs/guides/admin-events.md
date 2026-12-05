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
  [received](./admin-events.md#email.system-message.received-admins),
  [sent](./admin-events.md#email.system-message.sent-admins),
  [feedback](./admin-events.md#platform.feedback.submitted-admins).
- **Newsletter and community:**
  [consent](./admin-events.md#marketing.consent.changed-admins),
  [activity](./admin-events.md#community.activity.recorded-admins),
  [listing publishes](./admin-events.md#community.listing.published-admins).
- **Incidents and fleet health:**
  [status](./admin-events.md#status.incident.opened-status.incident.resolved-admins),
  [package-owner errors](./admin-events.md#fleet.package_owner_error_spike-admins),
  [users affected](./admin-events.md#fleet.users_affected.elevated-fleet.users_affected.resolved-admins),
  [entitlements](./admin-events.md#fleet.entitlement.crossed-admins),
  [D1 replicas](./admin-events.md#d1.replica_reads.alert-admins),
  [session analytics](./admin-events.md#session.stuck_pattern.crossed-session.category.merged-admins).
- **Accounts and delivery:**
  [lifecycle](./admin-events.md#user-created-deleted-and-guest-claimed-admins),
  [verification failures](./admin-events.md#user.email_verification.failed-admins),
  [stalled verification](./admin-events.md#user.email_verification.stalled-admins),
  [outbound pause](./admin-events.md#user.email_outbound.paused-admins),
  [auth denials](./admin-events.md#auth.denial.burst-admins),
  [email delivery](./admin-events.md#email.delivery.burst-admins).

## Delivery and permissions

The
[dispatcher](../../packages/worker/src/package-invocations/admin-package-subscriptions.ts)
looks up current site admins on each dispatch and selects packages, in any org,
where one of them turned on a subscription to the topic. Only those admins'
enablements run; another member's enablement on the same package does not. The
consent and D1 replica topics also include packages saved under the configured
`FIRST_PARTY_ORG_IDS`.

Removing someone's admin role excludes their enablements on the next dispatch,
except where the topic includes the org through `FIRST_PARTY_ORG_IDS`. The
[run gate](../../packages/worker/src/enablements/run-gate.ts) pauses an
enablement if its enabler loses access to the owning org or Run on the package.

Kody
[runs the handler as the enabler](../../packages/worker/src/package-invocations/subscription-dispatch.ts)
for each active subscription enablement in scope. Enable subscriptions on an
admin account only for code you trust.

## `email.system-message.received` (admins)

Accepted mail stored in the operator-owned system inbox (`kody@<apex>`,
`support@<apex>`, and the other reserved system locals) dispatches
`email.system-message.received` to packages saved by users who hold the admin
role at dispatch time. Quarantined system-inbox mail is stored but never
dispatched. Non-admin subscribers never receive system mail.

The payload matches `email.message.received` (with
`event: 'email.system-message.received'`) plus an `admin_url` string linking to
the stored message in the admin interface (`/admin/system-email?messageId=...`).
Handlers
[run as the subscription enabler](../../packages/worker/src/package-invocations/subscription-dispatch.ts),
not as the system inbox owner. Use the metadata and `admin_url` for
notifications, and the `adminSystemEmailGet` capability for full contents.

## `email.system-message.sent` (admins)

A successful `adminSystemEmailSend` / `sendSystemEmail` or
`adminMarketingEmailSend` / `sendNewsletterEmail` fans
`email.system-message.sent` to packages saved by users who hold the admin role
at dispatch time. This includes sends from the `@kentcdodds/system-email`
utility and raw capability calls. A non-admin package may declare the topic, but
it never receives the event. Role revocation stops delivery on the next send.

There is no Queue / DLQ for this topic. Dispatch is best-effort after the
provider send already succeeded: a failed invoke is logged and does not fail the
send or refund the daily cap.

Outbound system mail is not stored on the dedicated inbound `system_email_*`
graph (that graph refuses provider-message-id rows), so this topic carries the
sent correspondence itself — recipients, subject, text, and HTML — for admin
archive packages. It is the documented exception to metadata-only admin topics.

Handlers receive:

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

Idempotency keys include the topic, provider message id (or `sent_at` when the
provider omitted one), and subscriber package id. Deduplicate in package storage
on `provider_message_id` when a utility already recorded the same send.

## `platform.feedback.submitted` (admins)

A successful, consent-gated `metaPlatformFeedbackSubmit` insert enqueues a
durable `platform.feedback.submitted` attempt. The Queue consumer dispatches to
packages saved by users who hold the admin role when the message is processed. A
non-admin package may declare the topic, but it never receives the event. Admin
roles are read fresh for every attempt, so revocation stops delivery on the next
processed submission.

Handlers receive the explicitly approved feedback and attributed submitter
identity:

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

`summary_untrusted` and `details_untrusted` are the exact feedback the user
explicitly approved. They remain user-authored untrusted data, and
`content_warning` tells handlers to treat them as feedback rather than
instructions. `admin_url` is built from the trusted deployment origin and links
to `/admin/platform-feedback?feedbackId=<encoded id>`, making it suitable for an
admin notifier. The event also includes the submitter's account user id,
username, and email snapshot stored with the submission. Retries never resolve
mutable live profile data, so an intervening account profile change cannot alter
the payload or its request hash. Rows without submitter snapshots retain null
`username`/`email`.

The event deliberately omits admin notes, reviewer fields, revision and update
metadata, roles, plan, and unrelated account content. This narrow delivery
exception applies only to the exact feedback the user approved after an agent
showed the proposed summary and details and asked first. Receiving the event
grants no role or user-data access beyond what the admin owner already holds.
Notification copies already delivered outside Kody cannot be recalled and may
remain after Kody account deletion under the deployment operator's retention and
deletion controls. Such copies contain only the exact approved feedback and
attribution, never unrelated account content.

The feedback row is durable before Kody awaits the small Queue enqueue. Enqueue
failure is logged but does not change the successful MCP response, avoiding a
duplicate submission when a client retries. Queue bodies remain opaque
`{ feedbackId }` messages. After admin subscribers are discovered, lazy
parameter construction reloads the feedback immediately before any invocation.
If deletion removed the row, dispatch throws a typed permanent cancellation and
the Queue consumer acknowledges it without invoking or retrying. Other lookup,
discovery, or package-invocation wrapper infrastructure failures retry before
eventually routing exhausted messages to the DLQ. The same idempotency key makes
redelivery safe, but a stored failed invocation replays rather than
automatically rerunning; the DLQ is the recovery surface. Terminal handler
execution failures are isolated without preventing attempts for sibling
subscribers.

## `marketing.consent.changed` (admins)

Every marketing opt-in or recipient change made on the site writes a
`marketing_consent_outbox` row and enqueues a durable
`marketing.consent.changed` attempt, so a newsletter package can keep its own
consent ledger current without polling.

The payload carries subscriber addresses. The Queue consumer selects packages
where a current site admin turned the subscription on, or owned by orgs in
`FIRST_PARTY_ORG_IDS`, as enforced by the
[outbox dispatch](../../packages/worker/src/newsletter/consent-outbox.ts) and
covered by the
[first-party delivery tests](../../packages/worker/src/newsletter/consent-outbox-first-party-orgs.node.test.ts).

Sources that emit it:

- a confirmed `/newsletter` sign-up (`newsletter_page`)
- an account whose address was just verified, with its sign-up checkbox choice
  (`signup`) or no choice (`opted_in: null`): password sign-up, OAuth sign-up, a
  claimed guest, and an admin marking an address verified
- `adminMarketingOptInSet` with source `admin`
- a verified email change, with the account's current choice, so the
  subscriber's address stays current

`adminMarketingOptInSet` with source `email_link` does not emit: that call is
the newsletter package reporting a choice it already recorded. It passes
`occurred_at` so the site keeps the time the person made the choice.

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

`stable_user_id` is the account id, or the `newsletter_signups` id for an
address with no account. Queue messages contain only the outbox row id; the
address is loaded at dispatch, and a row whose recipient no longer exists is
dropped. The row is deleted once every subscriber handled the event. While no
package subscribes, or none has the subscription turned on, the row is kept and
does not count an attempt. A failed handler or infrastructure error retries and
can reach the DLQ; each attempt uses a fresh idempotency key, so handlers must
dedupe on `event_id`. A row that was never delivered is enqueued again by the
next change, up to 8 attempts. Recording never fails the change that caused it.

## `community.activity.recorded` (admins)

Successful community fork and rating writes enqueue a durable
`community.activity.recorded` attempt. The Queue consumer dispatches only to
packages saved by users who hold the admin role when the message is processed.
Non-admin declarations are inert, and role revocation applies to the next
attempt.

Handlers receive activity metadata only:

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

The event omits stable user ids, email, forked package/source ids, target kody
ids, rating notes, package source, secrets, and unrelated account content.
One-click installs and ordinary forks both appear as `fork` because they share
the same existing `community_forks` row shape. Rating records are upserts, so
the reloaded activity contains the latest scores.

Queue messages contain only `{ eventId, kind, activityId }`. Dispatch reloads
the metadata projection after admin subscriber discovery. Missing activity is a
permanent cancellation; transient lookup, discovery, and package-invocation
infrastructure failures retry and can reach the dedicated DLQ. `event_id`
provides a distinct package-invocation idempotency key for every recorded write.

## `community.listing.published` (admins)

The first successful publish of a public package to Community enqueues a durable
`community.listing.published` attempt. Republishes record `listing_updated` in
the activity timeline but do **not** enqueue this subscription topic. The Queue
consumer dispatches only to packages saved by users who hold the admin role when
the message is processed. Non-admin declarations are inert, and role revocation
applies to the next attempt.

Handlers receive listing metadata only:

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

`public_url` is the canonical shareable URL
(`{base}/@{username}/{package-name}`), never `/community/{listing_id}`. The
event omits stable user ids, email, package source, secrets, and unrelated
account content.

Queue messages contain only `{ eventId, listingId }`. Dispatch reloads the
metadata projection after admin subscriber discovery. Missing, delisted, or
unpublished listings are a permanent cancellation; transient lookup, discovery,
and package-invocation infrastructure failures retry and can reach the dedicated
DLQ. `event_id` provides a distinct package-invocation idempotency key for every
first-publish enqueue. Enqueue failures are logged and never fail
`communityPublish`.

## `status.incident.opened` / `status.incident.resolved` (admins)

When the isolated status worker opens or resolves a component incident, it
best-effort POSTs a metadata-only payload to the main worker
(`POST /__maintenance/status-incidents`, shared bearer
`STATUS_INCIDENT_EVENT_SECRET`). The main worker fans out immediately to
packages saved by users who hold the admin role at dispatch time. A non-admin
package may declare the topic, but it never receives the event. Role revocation
stops delivery on the next incident.

There is no Queue / DLQ for these topics. A missing secret, a down main worker,
or a failed invoke is logged and skipped. Packages that also reconcile
`https://status.kody.build/status.json` can catch an incident that is still
open, or still listed in recent history, on the next sweep. An incident that
opens and resolves between polls can be missed. Probe recording never waits on
fan-out.

Handlers receive operator telemetry only:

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

`status_url` is the public status page (`https://status.kody.build`).
`component` is a status-page card id such as `app_db` or `app`. `detail` is the
probe reason (`timeout`, `error`, …) or `null`. Timestamps are ISO-8601 UTC. The
event omits probe logs, health-check bodies, user identities, secrets, and
unrelated account content. Idempotency keys include the topic, component,
timestamps, and package id so a retried POST does not double-invoke.

## `fleet.package_owner_error_spike` (admins)

The hourly `usage_aggregation` lane also evaluates each package **owner** (the
account/org that publishes the package) for a concentrated error spike.
`package_export` and `package_static_call` errors attribute to the package
publisher (any caller). `job_run` and `workflow_run` errors attribute to the
billing owner that ran them. When an owner has ≥20 errored events and an error
rate ≥25% in the last completed UTC hour, Kody emails the org owners once
(holdable transactional mail, kind `package_owner_error_spike`) and fans
`fleet.package_owner_error_spike` to admin-owned packages for audit.

State is per-owner in KV (`ops-alert:package-owner-error-spike:v1:{ownerId}`):
`ok` → `alerted` on the first crossing (one email). No repeats while `alerted`.
Re-arm to `ok` when the owner's rate stays below 5% (or errors under 5) for two
consecutive hourly windows, or when they have no activity for 24 hours. A later
spike emails again.

**Do not page on this topic.** The owner already received mail. Operator
notifier packages (for example `@kentcdodds/admin-event-notify`) should treat it
as audit/triage only — subscribe for history, not for paging Kent. Prefer
`fleet.users_affected.elevated` for platform pages.

Handlers receive:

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

The event omits user ids, package UUIDs, emails, error strings, and logs.
Idempotency keys include the topic, event id, and subscriber package id.

Owner emails for this event are on by default. There is no per-owner toggle in
Account settings.

## `fleet.users_affected.elevated` / `fleet.users_affected.resolved` (admins)

Every 15 minutes the `fleet_users_affected_alert` lane counts distinct
**actors** (`blob10`, falling back to billing id / automation keys) who ran
package-runtime metrics (`package_export`, `package_static_call`, `job_run`,
`workflow_run`) in the last completed window, and how many of those actors had
≥1 `error` outcome. Baseline is the median of those metrics over the trailing ~7
days of 15-minute samples stored in KV.

The lane elevates when, for **two consecutive** windows:

- affected users ≥ `max(5, 2 × baseline median)`, and
- affected/active fraction is at least 5 percentage points above the baseline
  fraction median.

A single owner's broken package that only hurts that owner (1 affected user)
cannot clear the volume floor. When one package still accounts for more than
half of affected users in a true multi-user incident, the payload labels
`dominant_package` but the event still fires.

One `fleet.users_affected.elevated` fan-out per incident (no repeats while
firing). After two consecutive clear windows, one
`fleet.users_affected.resolved` fan-out re-arms the incident. Operator notifier
packages (for example `@kentcdodds/admin-event-notify`) should **page on
elevated** and send a single resolved notice on resolved. It replaced the
retired `fleet.package_error_rate.elevated` page.

Handlers receive (elevated):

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

Resolved omits package rankings and deploy metadata; it carries the clear window
counts plus `incident_started_at` from the episode that just ended. Payloads
omit user ids, package UUIDs, emails, error strings, and logs. Idempotency keys
include the topic, event id, and subscriber package id.

## `fleet.entitlement.crossed` (admins)

The hourly `usage_entitlement_alert` lane sweeps the top ~15 active accounts
this UTC month (scored against each account's effective plan, including
temporary Pro gift / referral overlays; inbound `email_receives_per_day` uses
the base plan, matching inbound mail enforcement) and fans
`fleet.entitlement.crossed` to packages saved by users who hold the admin role
at dispatch time. A non-admin package may declare the topic, but it never
receives the event. Role revocation stops delivery on the next crossing.

One event fires per crossing of 80% (`approaching`) or 100% (`reached`) on a
specific entitlement, when a non-admin account first exceeds 24h of combined
execute / job / workflow runtime in the UTC month, when a non-admin account
first reaches a plan-aware unique Dynamic Worker cost threshold this UTC month
(Free $2, Standard $12, Pro $49; `max` and admin accounts do not page), or when
a non-admin account first hits 100% of `execute_unique_workers_per_day` on three
of the last seven UTC days. Staying over the same threshold does not emit again.
A later drop below that threshold, then a climb back over it, is a new instance.
A same-hour jump to 100% emits `reached` only and claims the 80% crossing so a
later drop into the 80–99% band stays silent. Execute-cap days are recorded on
durable hit keys so a later drop below 100% the same day does not erase the
train.

There is no Queue / DLQ for this topic. A missed invoke is logged and does not
fail the hourly sweep. Retry happens on the next hour if the crossing is still
unclaimed.

Handlers receive operator telemetry only:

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
				| 'outbound_fetches_per_day'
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

`user.id` is the stable account user id. `insights_url` and `users_url` are
operator dashboards. Timestamps are ISO-8601 UTC. The event omits emails, plan
names, secrets, package source, and unrelated account content. Idempotency keys
include the topic, user id, crossing kind, threshold or UTC month, resource, UTC
day for `*_per_day` resources and `repeated_entitlement`, and subscriber package
id.

Use this topic for notifier packages that send an operator message (for example
Discord) when an account first crosses a plan limit, repeats an execute cap, or
crosses the unique-worker cost line. Filter on `kind` if a busy-day 80% crossing
is too noisy. Do not treat this topic as permission to read another user's
packages, secrets, or Activity.

## User created, deleted, and guest claimed (admins)

Password signup, social-login signup, admin-created person accounts, and guest
accounts (the OAuth screen's Try it out) dispatch `user.created` after the
account row and default `user` role exist. Self-service account deletion at
`/account`, admin hard-delete, and the hourly purge of guests whose hold ended
without a claim dispatch `user.deleted` after the per-user cascade finishes.
Creating an org (`orgCreate`) does not emit `user.created`.

Each person gets one `user.created`. Claiming a guest never emits a second
`user.created`, and merging a guest into an existing account never emits
`user.deleted` for the guest; both emit one `user.guest_claimed` instead.

Production fan-out selects only packages whose owners hold the admin role at
dispatch time. A non-admin package may declare the topic, but it never receives
the event. Role revocation stops delivery on the next create, delete, or claim.

There is no Queue / DLQ for these topics. Dispatch is best-effort after the
account change commits (`waitUntil`): a failed or slow invoke is logged and
never fails or delays signup, guest creation, a guest claim, admin create, or
account deletion.

Handlers receive a metadata-only identity snapshot:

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

A guest `user.created` has a `guest-…` username, a `@guest.kody.invalid` email,
null attribution, and `guest` with the requesting OAuth client name, when full
access ends (`expires_at`), and when the unclaimed guest is deleted
(`delete_at`). A purged guest's `user.deleted` carries the guest identity and
the guest's `created_at`.

`user.guest_claimed` fires once per successful claim, after it commits, from
every entry point: social sign-in on the claim page (`method: 'social'`,
`provider` such as `github`), the claim page email code (`email_code`), merging
into the signed-in account on the claim page (`signed_in_merge`), and the agent
`guestClaimFinish` capability (`agent`). `mode: 'new'` means the claim created a
new account (the guest converted in place, so `user.id` equals `guest.id` and
`user_created` is true); `mode: 'merge'` means it moved everything into an
existing account, and `user` is that account. `guest.created_at` to `claimed_at`
is how long the person took to claim, and `phase` says whether the guest was
still in full access or already in its read-only hold. `counts` are non-deleted
rows the guest's personal org owned, read before anything moved: saved packages,
plain repos, memories, stored secrets, OAuth connections, remote MCP servers,
packages that declare an app, jobs, webhook endpoints, and run history.
`renamed_packages` is how many guest packages a merge renamed to avoid a name
clash (always 0 for `new`). The event never includes claim links or codes,
tokens, or secret values.

`user.id` is the stable account user id. `source` is the create path that
committed. On `user.deleted`, `created_at` is the account's signup time (read
from the account row before admin hard-delete removes it), so handlers can
compare it with `deleted_at` to spot quick deletes. `attribution` is first-touch
marketing UTMs and landing path/referrer persisted on the account at signup (all
null when absent). Timestamps are ISO-8601 UTC. `user.deleted` `created_at` is
normalized from the stored signup value on a best-effort basis: if that value
cannot be parsed, it is sent unchanged, so handlers should not assume it always
parses. The event omits passwords, roles, plan, secrets, packages, and unrelated
account content. Notification copies already delivered outside Kody cannot be
recalled after account deletion. Idempotency keys include the topic, user id,
timestamp, and package id; `user.guest_claimed` keys use the guest id and
`claimed_at`.

## `user.email_verification.failed` (admins)

The first terminal Cloudflare lifecycle event on a signup/verify send
(`bounced`, `failed`, `rejected`, or `complained`) fans
`user.email_verification.failed` to packages saved by users who hold the admin
role at dispatch time. A later replay of the same terminal state does not emit
again. A non-admin package may declare the topic, but it never receives the
event. Role revocation stops delivery on the next failure.

There is no Queue / DLQ for this topic. Dispatch is best-effort after the user
row already carries the bounce: a failed invoke is logged and does not fail
delivery-event processing.

Handlers receive a metadata-only operator snapshot:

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

`user.id` is the stable account user id. `class` is `sender_block` for
Fastmail-style domain/IP blocks (`RLR613`, `RLR813`, blacklist language),
`other` for generic terminal failures, or `null` when the event is not
classified. `admin_user_url` is the operator page for that account. Timestamps
are ISO-8601 UTC. The event omits SMTP transcripts, verification tokens,
passwords, roles, plan, secrets, and unrelated account content. Idempotency keys
include the topic, user id, timestamp, and subscriber package id.

Use this topic for notifier packages that email or page an operator when
signup/verify mail bounces or otherwise fails at the provider. Silent drops that
stay `accepted` use `user.email_verification.stalled`. `user.created` still
fires for every new person account, including accounts that later verify
themselves. To rescue the signup from a handler, see
[Rescuing a stalled signup from a handler](#rescuing-a-stalled-signup-from-a-handler).

## `user.email_verification.stalled` (admins)

The hourly `email_verification_stall_alert` lane lists unverified person
accounts whose latest signup/verify send is still `accepted` after 60 minutes
with no Cloudflare lifecycle event (`delivered`, `bounced`, `failed`,
`rejected`, or `complained`). Each matching send fans
`user.email_verification.stalled` to packages saved by users who hold the admin
role at dispatch time. The scan walks that derived set in pages of 50 using a KV
watermark so later sends are not starved behind the oldest unresolved rows. A
later hourly scan of the same accepted timestamp does not emit again. A resend
that stamps a new `accepted` time can emit again after another hour. A non-admin
package may declare the topic, but it never receives the event. Role revocation
stops delivery on the next scan.

There is no Queue / DLQ for this topic. Dispatch is best-effort after the user
row already carries `accepted`: a failed invoke is logged and does not fail the
hourly cron.

Handlers receive a metadata-only operator snapshot:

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

`user.id` is the stable account user id. `accepted_at` is
`users.email_verification_delivery_at` for that send. `stall_after_minutes` is
the scan threshold (60). `occurred_at` is the scan time. `admin_user_url` is the
operator page for that account. Timestamps are ISO-8601 UTC. The event omits
SMTP transcripts, verification tokens, passwords, roles, plan, secrets, and
unrelated account content. Idempotency keys include the topic, user id, accepted
timestamp, and subscriber package id.

Use this topic for notifier packages that email or page an operator when a
signup is stranded without a bounce. SimpleLogin-style aliases can drop `kody@`
mail without a terminal Cloudflare event. Terminal failures still use
`user.email_verification.failed`. `/admin/users` and `adminUserList` accept
`verification=stalled` for the same derived set.

### Rescuing a stalled signup from a handler

A subscription handler for this topic (or for `user.email_verification.failed`)
may call `adminUserVerify`: `mint_verify_url` returns a one-time link to send
over a path that is not `kody.codes`, and `mark_verified` verifies the account
outright once ownership is proven. A job or webhook may do the same. Like every
site-admin capability, it runs only when the person the run acts for holds the
site `admin` role at call time (read fresh, so a revoked admin is refused at
once), and each call writes an extra audit row naming the trigger type and id
(see
[Site-admin capabilities from triggered runs](../contributing/architecture/authorization.md#site-admin-capabilities-from-triggered-runs)).
A non-admin automation is refused with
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

The delivery-queue abuse lane pauses outbound sending after one spam complaint
or five bounced sends in a UTC day, then fans `user.email_outbound.paused` to
packages saved by users who hold the admin role at dispatch time. A later replay
of the same pause write does not emit again. A non-admin package may declare the
topic, but it never receives the event. Role revocation stops delivery on the
next pause.

There is no Queue / DLQ for this topic. Dispatch is best-effort after the pause
is already committed: a failed invoke is logged and does not fail delivery-event
processing.

Handlers receive a metadata-only operator snapshot:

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

`user.id` is the stable account user id. `bounce_threshold` is the daily bounce
count that triggered the pause (`5`) when `reason` is `bounced`, otherwise
`null`. `admin_user_url` is the operator page for that account. Timestamps are
ISO-8601 UTC. The event omits SMTP transcripts, message bodies, passwords,
roles, plan, secrets, and unrelated account content. Idempotency keys include
the topic, user id, timestamp, and subscriber package id.

Use this topic for notifier packages that email or page an operator when one
account's outbound sending is paused. Do not treat this topic as permission to
clear the pause — call the audited `resume_email_outbound` admin action after
review. Shared-domain pressure uses `email.delivery.burst`.

## `auth.denial.burst` (admins)

The hourly `auth_denial_alert` lane counts MCP auth failures
(`mcp_token_rejected`, `mcp_capability_denied`) in the last 60 minutes. When the
count crosses 50, it fans `auth.denial.burst` to packages saved by users who
hold the admin role at dispatch time. A six-hour KV cooldown suppresses repeat
pages on the same sustained spike. A non-admin package may declare the topic,
but it never receives the event.

There is no Queue / DLQ for this topic. A missed invoke is logged and does not
fail the hourly cron. Audit rows and `/admin/insights` remain the browse
surface.

Handlers receive operator telemetry only:

```ts
type AuthDenialBurstEvent = {
	event: 'auth.denial.burst'
	count: number
	threshold: number
	window_minutes: number
	insights_url: string
	observed_at: string
}
```

`insights_url` is the operator insights dashboard. The event omits user ids,
token ids, capability names, request bodies, and unrelated account content.
Idempotency keys include the topic, observed timestamp, and subscriber package
id.

Use this topic for notifier packages that page an operator when permission
probing or a compromised account is likely. Do not treat this topic as
permission to suspend an account.

## `d1.replica_reads.alert` (admins)

Use this topic to page operators when D1 replica reads trigger too many primary
retries or document failures. The
[alert lane](../../packages/worker/src/d1-replica-read-alert.ts) checks the last
15 minutes every 5 minutes and dispatches to admin packages, with
`FIRST_PARTY_ORG_IDS` as additional recipients.

### Telemetry

Every request that reads a D1 replica session writes one point to the
`D1_REPLICA_READ_EVENTS` Analytics Engine dataset
(`kody_d1_replica_read_events`). The
[point builder](../../packages/worker/src/d1-replica-read-events.ts) records
whether it ran again on the primary (after a write or a failed replica read),
whether the final response was a 5xx, whether a document route failed, and the
Cloudflare colo. A point that retried also names its call site (method and route
with owner and package names replaced, such as `GET /@:owner/-/billing` or
`GET /_serverFn/b45a311a9b99`) and its cause (the write's verb and table, such
as `UPDATE orgs`, or the replica error's first sentence, such as
`Network connection lost`).

### Thresholds and cooldown

| Trigger         | Threshold                                                  | Why                                                                             |
| --------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `retry_rate`    | retries over 1% of replica reads, with at least 10 retries | a retry adds a second render; over 1% the replica is costing more than it saves |
| `retry_burst`   | 50 retries                                                 | a burst pages even when total traffic hides it in the rate                      |
| `document_500s` | 3 document route 500s on requests that read a replica      | a page that failed after a replica read is user visible; 3 skips a single flake |

A 15-minute window holds a median of about 50 replica reads, so a rate needs a
count under it. In the first week of full rollout (late November 2026) no window
had more than 6 retries, the primary rerun absorbed every one (no 5xx), and the
two cards that fired on 4 and 6 retries were noise. Of the 56 retries that week,
40 followed a write (28 from the billing page's Stripe refresh) and 16 followed
transient replica errors (`Network connection lost`, one `D1 DB is overloaded`
burst).

A sustained spike keeps one `incident_key` (`d1-replica-alert-<UTC date>-<hour>`
of the first breach) until 30 quiet minutes pass, and re-sends at most once per
60-minute KV cooldown. A failed dispatch does not start the cooldown.

### Event payload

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

`card` is ready for `@kody/kody-factory/create`: its `body` starts with
`D1 replica alert:` and ends with the kill switch (set feature flag
`d1-replica-reads` to `enabled:false`). The body lists the top five retry sites
(`retry_sites`). A write retry is a request that opted in to replica reads and
then wrote; its rerun keeps the permission checks and the write on the primary,
so a stale replica grant never decides a write. Pages that sync on view (the
billing page's Stripe refresh, a merge request's head refresh) produce a few; a
hot call site among them should read the primary from the start. A read failure
is the replica erroring. `idempotencyKey` is the incident key, so a re-send
during one incident can use the same key. The
[event builder](../../packages/worker/src/d1-replica-read-alert.ts) includes
aggregate counts by colo and retry site, alert metadata, and a card stub, not
raw request paths, SQL values, or user, org, or package records.

## `email.delivery.burst` (admins)

The hourly `email_delivery_alert` lane counts platform-wide Cloudflare Email
Sending outcomes of `complained` or `bounced` in the last 60 minutes. When the
count crosses 20, it fans `email.delivery.burst` to packages saved by users who
hold the admin role at dispatch time. A six-hour KV cooldown suppresses repeat
pages. A non-admin package may declare the topic, but it never receives the
event.

There is no Queue / DLQ for this topic. A missed invoke is logged and does not
fail the hourly cron. Thin `email_delivery_alert_events` rows and the Email
delivery health chart on `/admin/insights` remain the browse surface.

Handlers receive operator telemetry only:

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

`insights_url` is the operator insights dashboard. The event omits user ids,
recipients, message bodies, SMTP transcripts, and unrelated account content.
Idempotency keys include the topic, observed timestamp, and subscriber package
id.

Use this topic for notifier packages that page an operator when the shared
sending domain is under platform-wide pressure. The per-user
`user.email_outbound.paused` topic still fires when one account is paused.

## `session.stuck_pattern.crossed`, `session.category.merged` (admins)

Session analytics is opt-in per organization. Once a week (the first hourly
`usage_aggregation` run of each UTC Monday) Kody merges near-duplicate category
names and ranks where agent sessions got stuck over the seven days ending the
day before yesterday (a day back, so late-closing sessions are counted). It
dispatches both topics to packages saved by users who hold the admin role at
dispatch time. Both are metadata only: they never carry an organization, person,
package, or session, and a stuck pattern is sent only when it covers at least 10
sessions from at least 5 organizations.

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

A pattern that stays over the minimum is sent again each week, with an
idempotency key of the week's end day, category, error kind, and tool, so a
subscriber can track it over time.

A merge is sent once. It goes through the package events Queue: if finding
subscribers or starting a subscriber fails, Kody tries again 30 seconds later,
up to 3 retries (4 attempts in total), and then dead-letters the message. Every
attempt uses the same idempotency key (the merged category and the package), so
a subscriber that already handled the merge is not run again. If the merge
cannot be put on the Queue at all, Kody delivers it once directly, with no
retry.
