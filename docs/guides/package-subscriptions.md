---
id: package_subscriptions
title: Package subscriptions and events
summary:
  Use package.json#kody.subscriptions for package-owned event handlers; discover
  subscribers with packageSubscriptionsList; smoke-test one handler from
  interactive MCP with packageSubscriptionDispatch; follow metadata-first email,
  run.error.recorded activity notifiers, integration.auth.failed /
  integration.auth.succeeded reconnect notifiers, mcp.server.disconnected /
  mcp.server.reconnected connection episodes, follow.published / follow.pushed
  follow notifiers, community.fork.upstream_updated fork notifiers, resource
  change events (credentials, packages, jobs, triggers, membership, memories),
  and repo / package lifecycle topics.
category: platform
---

# Package subscriptions and events

A saved package reacts to Kody event topics through handlers declared in its
manifest. This page is the event contract reference: manifest shape, testing,
package-emitted topics, then one section per built-in topic. Choosing between
subscriptions, jobs, workflows and webhooks: [Triggers](./triggers.md). Videos:
[subscriptions](https://www.youtube.com/watch?v=8Tx8YpLh2y8),
[triggers by example](https://www.youtube.com/watch?v=Atn8dO_ZGs0).

## Manifest shape

```json
{
	"name": "@scope/email-automation",
	"exports": {
		".": "./src/index.ts"
	},
	"kody": {
		"description": "Automates stored inbound email.",
		"subscriptions": {
			"email.message.received": {
				"handler": "./src/on-email-message-received.ts",
				"description": "Process stored inbound mail."
			}
		}
	}
}
```

- `handler` (required): package-local module path.
- `description` (optional): shown in package detail and listings.
- `filters` (optional): topic-specific dispatcher metadata.

Checks normalize handler paths and build handler artifacts. Dispatch runs the
handler on the normal package path with context, storage, secrets and
`kody:runtime`.

## Discovery

`packageSubscriptionsList({ "topic": "email.message.received" })` lists scoped
`name`, `package_id`, topic, handler, description and filters for the signed-in
user. Check it before debugging dispatch or adding fan-out.

Wake paths read a per-user KV cache of the topic-to-package map, refreshed on
publish and unpublish; the manifest stays the source of truth. Prefer that
pattern (normalized source, computed cache invalidated on write, no TTL) over a
denormalized index table.

## Local testing before publish

`npx @kodycodes/cli@latest dev emit email.message.received --body ./fixtures/event.json`
delivers the subscription envelope (`synthetic: true`, plus an `idempotency_key`
when the body has none) to the local handler. On mock any declared topic is
allowed. MCP-only agents: `repoRunChecks`, publish, then
[synthetic dispatch](#synthetic-dispatch). All surfaces:
[Validate and test before publish](./package-lifecycle.md#validate-and-test-before-publish).

## Synthetic dispatch

`packageSubscriptionDispatch` runs **one** declared handler on **one**
owner-scoped saved package after publish, as a real run with real side effects.
Use the scoped name from `packageSubscriptionsList` (or `package_id`). Fields:
[Synthetic event dispatch](../use/synthetic-event-dispatch.md).

```json
{
	"package_id": "550e8400-e29b-41d4-a716-446655440000",
	"topic": "email.message.received",
	"params": {}
}
```

Pass exactly one of `params` or `email_message_id` (replays stored inbound
mail). There is no caller `idempotency_key`. Final `published` and
`already_published` publish results include `test_hints.subscriptions[]` with a
starter per topic; poll a `dispatched` publish to completion first.

### Handler guidance

- The platform sets `synthetic: true` (and `replay_of` for mail replay) and
  strips caller-supplied copies on real dispatch.
- `params` merge into the envelope before markers; `email_message_id` rebuilds
  the stored envelope from D1.
- Run the same code path for synthetic and production unless a visible guard
  protects an irreversible effect.
- Start with `{}` or the smallest accepted object, then add fields.
- Filters are not applied: synthetic dispatch always runs the named package, so
  put filter-matching fields in `params`.
- Admin-only topics gate production fan-out on admin role; synthetic dispatch
  still runs the handler.
- Synthetic runs show on the `subscription` surface; handler failures do not
  emit `run.error.recorded` (recursion guard).

## Package-emitted topics (`@scope/...`)

A package can emit its own topics; other packages saved by the same user that
subscribe receive them. No cross-user delivery.

### Declaring emitted topics

Declare `package.json#kody.emits` with `@{username}/topic.name` (lower-dot-case,
scope matching the package). `"mcp": true` also exposes a topic over
[MCP Events](./mcp-events.md) (flag-gated).

```json
{
	"name": "@scope/discord-gateway",
	"kody": {
		"description": "Discord gateway.",
		"emits": {
			"@scope/discord.message.created": {
				"description": "A Discord message was created.",
				"payloadSchema": {
					"type": "object",
					"properties": {
						"messageId": { "type": "string", "minLength": 1 },
						"channelId": { "type": "string" }
					},
					"required": ["messageId", "channelId"],
					"additionalProperties": false
				}
			}
		}
	}
}
```

Optional `payloadSchema` is a JSON Schema subset with root `"type": "object"`:
`type`, `description`, `properties`, `required`, `additionalProperties`
(boolean), `items`, `enum`, `const`, `minLength`, `maxLength`, `minimum`,
`maximum`, `minItems`, `maxItems`. Other keywords fail checks. Schemas appear in
search and detail.

### Emitting

Jobs, exports, subscription and webhook handlers, apps and `execute` calls that
import a package export can emit. Kody uses the emitting package's identity and
`kody.emits`, even when another package calls its code
([tests](../../packages/worker/src/package-runtime/package-events-surfaces.workers.test.ts)):

```ts
import { events } from 'kody:runtime'

await events.dispatch({
	topic: '@scope/discord.message.created',
	idempotencyKey: `discord:message-create:${message.id}`,
	payload: { messageId: message.id, channelId: message.channelId },
})
```

- The topic must be in the package's `kody.emits`.
- `idempotencyKey` is required; payloads are JSON objects, validated against
  `payloadSchema`, capped at 64 KiB (store large data and emit a reference).
- Ad hoc snippets have no package identity, so direct `events.dispatch` fails.
  Put the emit in a saved export and call it (static
  `import postMessage from 'kody:@scope/rooms/post-message'`).
- The
  [local runtime rejects `events.dispatch`](../../packages/worker/src/package-runtime/local-execute-runtime-support.ts);
  emit from a hosted run.

### Delivery semantics

`events.dispatch` enqueues on `kody-package-events-dispatch` (with DLQ) and
returns `{ topic, source, idempotencyKey, status: "enqueued" }`. Without the
Queue binding (local, preview) or on enqueue failure it
[delivers inline](../../packages/worker/src/package-invocations/subscription-dispatch.ts)
with `status: "delivered_inline"`. Status is the path, not handler success;
check subscriber runs.

The consumer resolves the emitting org's subscribers at delivery time and calls
each `subscription:@scope/topic` handler with:

```ts
type PackageEventEnvelope = {
	event: string
	source: { type: 'package'; package_id: string; kody_id: string }
	idempotency_key: string
	payload: Record<string, unknown>
}
```

- Exactly once per
  `(source package, subscriber package, topic, idempotencyKey)`; redelivery
  replays stored results.
- At most 4 package events deliver per account at a time; others wait (a few
  seconds up to 5 minutes) without using retries or delaying other accounts.
- Infrastructure failures before handler code retry 3 times, then go to
  `kody-package-events-dispatch-dlq`. Handler failures do not retry and stay in
  run records.
- Chains have a depth budget of 8 hops, so emit cycles end.

### Filters on package-emitted topics

Every filter key must be in the payload with an equal JSON value, or the
subscriber is skipped:

```json
{
	"kody": {
		"subscriptions": {
			"@scope/discord.message.created": {
				"handler": "./src/on-general-chat-message.ts",
				"filters": { "channelId": "1470913684598423592" }
			}
		}
	}
}
```

Platform-owned topics define their own filter behavior.

## `email.message.received`

Accepted stored inbound email dispatches `email.message.received` after Kody
stores the message and attachment metadata. Quarantined mail uses
`email.message.quarantined` instead.

Dispatch is asynchronous: once the message is stored, Kody enqueues its delivery
effects on the `kody-package-events-dispatch` Queue, and the consumer invokes
subscribers within seconds, outside the Email Routing invocation. The sender's
SMTP acknowledgement never waits on handlers. Each delivery is independent, so
handlers for separate messages run concurrently and may start in any order; use
`message.received_at` when order matters. A delivery whose dispatch hits an
infrastructure failure is retried by the inbound reconciliation sweep.

Handlers receive a metadata-first payload:

```ts
type EmailMessageReceivedEvent = {
	event: 'email.message.received'
	message: {
		id: string
		inbox_id: string | null
		from_address: string | null
		envelope_from: string | null
		to_addresses: Array<string>
		cc_addresses: Array<string>
		reply_to_addresses: Array<string>
		subject: string | null
		message_id_header: string | null
		in_reply_to_header: string | null
		references: Array<string>
		processing_status: 'stored' | 'sent' | 'failed'
		received_at: string | null
		created_at: string
	}
	attachments: Array<{
		id: string
		filename: string | null
		content_type: string | null
		content_id: string | null
		disposition: string | null
		size: number
		storage_kind: string
		storage_key: string | null
		created_at: string
	}>
}
```

Do not expect parsed bodies or attachment bytes in the event. Fetch full message
bodies, parsed headers beyond the event metadata, or attachment bytes only when
the handler needs them with `emailMessageGet`, `emailAttachmentGet`, or the
package runtime `email` helper.

## `email.message.quarantined`

Quarantined stored inbound email dispatches `email.message.quarantined` instead
of `email.message.received`. The payload matches `email.message.received` with
`event: 'email.message.quarantined'`. Reclassifying a message later does not
retroactively dispatch either topic. `email.reply` refuses that message
(`quarantined_inbound_reply`) until it is released with `emailMessageClassify`
(`classification: "accepted"`) or Not spam on `/@<slug>/-/email`.

## `email.message.delivery.updated`

Outbound Email Sending lifecycle changes dispatch
`email.message.delivery.updated`. The payload contains metadata for the owned
Kody message plus the provider event id, delivery status, terminal flag,
recipient, SMTP delivery fields, optional bounce/failure/rejection/complaint
details, and provider event timestamp.

Use this topic for delivery notifications and bounce or complaint workflows. Do
not resend on `deferred`: Cloudflare still has provider retries pending.
Provider event ids are stored idempotently, so duplicate Queue delivery does not
dispatch duplicate package invocations. Out-of-order events remain available in
delivery history but do not dispatch after a newer status.

## `run.error.recorded`

When a user-scoped Activity / run record finishes with `status: 'error'`, Kody
dispatches `run.error.recorded` to packages saved by that same user that declare
the topic. A child run (one with a parent run, such as the run an execution
context did for a job) does not dispatch: its parent's record fails with the
same outcome, so each failed run dispatches once. Delivery is best-effort after
a successful run-record Durable Object write — there is no Queue / DLQ for this
topic. Failures during subscriber discovery or package-invocation infrastructure
are logged and do not fail the observed run.

Handlers receive a metadata-first payload:

```ts
type RunErrorRecordedEvent = {
	event: 'run.error.recorded'
	run: {
		id: string
		surface: string
		name: string | null
		package_id: string | null
		kody_id: string | null
		source_id: string | null
		published_commit: string | null
		storage_id: string | null
		job_id: string | null
		workflow_id: string | null
		invocation_id: string | null
		session_id: string | null
		parent_run_id: string | null
		started_at: string
		finished_at: string | null
		duration_ms: number | null
		error_name: string | null
		error_message: string | null
	}
	activity_url: string
}
```

`activity_url` is built from the trusted deployment origin and links to
`/@<slug>/-/activity/<runId>`. The event deliberately omits log lines and the
full run `metadata` blob — fetch detail with `runGet` when needed. Error name
and message use the same truncation budget as the stored run record.

Recursion guard: runs whose surface is `subscription` never emit this event.
Subscription-handler failures themselves create run records; emitting again
would recurse. Successful runs and `execute` successes (which are not persisted)
never emit. Failed `execute` calls do persist and do emit.

Use this topic for notifier packages that email, write to Sheets, spawn an
agent, or otherwise react when something in the user's account fails.

## `integration.auth.failed`

When host-side OAuth token refresh fails with reconnectable caller state —
missing refresh token on a sign-in that expires, provider HTTP 4xx /
`invalid_grant` (except 429), missing secrets, host-approval gaps, or invalid
connection config — Kody dispatches `integration.auth.failed` to packages saved
by that same user that declare the topic. Every classified reconnectable attempt
emits. The platform does not coalesce repeats; notifier packages decide how
often to ping, typically by pairing this topic with `integration.auth.succeeded`
and storing last-known health in package storage. Provider HTTP 5xx, provider
HTTP 429 (rate limit; not a dead grant), and missing connections do not emit.
Neither does a non-expiring grant (no refresh token and no access-token expiry
at connect): refresh returns `refreshed: false` and emits neither auth topic.

Delivery is best-effort after the refresh caller error is classified — there is
no Queue / DLQ for this topic. Failures during subscriber discovery or
package-invocation infrastructure are logged and do not change the refresh error
the caller sees.

Handlers receive a metadata-first payload:

```ts
type IntegrationAuthFailedEvent = {
	event: 'integration.auth.failed'
	event_id: string
	integration: {
		name: string
		lane: 'user' | 'platform'
		account_label: string | null
		description: string | null
		provider: string | null
		platform_app_slug: string | null
		scopes: Array<string>
		connected_at: string | null
		token_refreshed_at: string | null
	}
	reason:
		| 'missing_refresh_token'
		| 'provider_rejected'
		| 'missing_secret'
		| 'host_not_approved'
		| 'invalid_config'
	provider: {
		error: string | null
		error_description: string | null
		http_status: number | null
	}
	reconnect_url: string
	account_url: string
	occurred_at: string
}
```

`reconnect_url` is built from the trusted deployment origin and links to
`/connect/oauth?provider=<name>`. When `account_label` looks like an email it
also adds `loginHint` so Google/OIDC can preselect that account. `account_url`
is the connection detail page (`/@<slug>/-/integrations/<name>`). The event
deliberately omits token values, secret values, client secrets, and secret
names. A short-lived access token that refreshes cleanly never emits. Successful
Google refreshes persist `userinfo.email` onto an empty `account_label` so later
reconnect pings can name the account.

Use this topic for notifier packages that post to Discord, email, or otherwise
ask the owner to reconnect a dead grant.

## `integration.auth.succeeded`

When host-side OAuth token refresh persists a new access token, or
`/connect/oauth` finishes saving tokens for a connection, Kody dispatches
`integration.auth.succeeded` to packages saved by that same user that declare
the topic. Every successful refresh and every successful connect persist emits.
Sequential attempts are not coalesced; concurrent in-flight refreshes of the
same connection share one attempt. The platform does not track working ↔ failed
itself; notifier packages store that edge in package storage so a later failure
can notify only on the working → failed transition.

Delivery is best-effort after the tokens are written. Failures during subscriber
discovery or package-invocation infrastructure are logged and do not change the
refresh result or the connect response.

Handlers receive a metadata-first payload:

```ts
type IntegrationAuthSucceededEvent = {
	event: 'integration.auth.succeeded'
	event_id: string
	integration: {
		name: string
		lane: 'user' | 'platform'
		account_label: string | null
		description: string | null
		provider: string | null
		platform_app_slug: string | null
		scopes: Array<string>
		connected_at: string | null
		token_refreshed_at: string | null
	}
	source: 'refresh' | 'oauth_connect'
	account_url: string
	occurred_at: string
}
```

`source` is `refresh` for `refreshIntegrationTokens` and `oauth_connect` for the
`/connect/oauth` persist path. `account_url` is built from the trusted
deployment origin and links to `/@<slug>/-/integrations/<name>`. The event
deliberately omits token values, secret values, client secrets, and secret
names.

Use this topic with `integration.auth.failed` to flip stored health back to
working after a reconnect, or to send an all-clear.

## `mcp.server.disconnected` / `mcp.server.reconnected`

When a saved, enabled outbound MCP server leaves `ready` and stays unavailable
after the hub's lightweight reconnect (two `connectToServer` + discover
attempts, no OAuth restart), Kody dispatches `mcp.server.disconnected` to
packages saved by that same user that declare the topic. When that down episode
later observes `ready` again, Kody dispatches `mcp.server.reconnected` with the
same `server.episode_id`.

Never-ready servers (still `authenticating` after add, with no stored tokens and
no token-recovery `last_error`), disabled servers, and in-flight `connecting` /
`connected` / `discovering` states do not emit. A durable token-recovery park
(`authenticating` plus “no refresh token” / phase token exchange) is a working →
failed flip: the hub infers previously-ready when the episode bit is missing,
stamps `last_error`, and queues `mcp.server.disconnected` without the
lightweight retry. Waiting and search peeks, account-page snapshots, and hub
mutations dispatch that pending event to same-user packages that declare the
topic (for example a Discord notifier). Those requests pass `waitUntil` so the
package invoke can finish after the response; the hub acks only the dispatched
event ids after fan-out returns complete. Incomplete discovery, retryable invoke
failures, and a failed enabled-server lookup leave the event pending instead of
acking it. `mcpServerReconnect` tries stored refresh first, then mints a new
authorization URL; listener packages should not call it on every event.

Delivery is best-effort after the hub observes the transition — there is no
Queue / DLQ for these topics. Failures during subscriber discovery or
package-invocation infrastructure are logged and do not fail the MCP tool call
or snapshot that noticed the change.

Handlers receive a metadata-first payload:

```ts
type McpServerConnectionEvent = {
	event: 'mcp.server.disconnected' | 'mcp.server.reconnected'
	event_id: string
	server: {
		id: string
		name: string
		state: string
		previous_state: string
		episode_id: string
	}
	observed_at: string
	account_url: string
}
```

`account_url` is built from the trusted deployment origin and links to
`/@<slug>/-/mcp-servers/<id>`. The event omits server URLs, OAuth tokens, bearer
headers, auth URLs, and discovered tool lists. Fetch live status with
`mcpServerList` when needed. Idempotency keys include the topic, episode id, and
subscriber package id, so one disconnected and one reconnected invoke per
episode.

Use these topics for notifier packages that post to Discord or otherwise tell
the owner an MCP server (for example `home`) dropped or came back. Do not scrape
run-error strings for connection health.

## `repo.pushed`

When Cloudflare Artifacts reports commits pushed to a Kody-managed Artifacts
repo (plain repo or package), Kody dispatches `repo.pushed` to packages saved by
that same user that declare the topic. Delivery is durable via the
`kody-artifacts-repo-events` Queue (with DLQ). Session fork repos, session
workspace branch pushes (`sessions/<id>`), and publish git-notes
(`refs/notes/commits`) never emit. Opening a repo session git-pushes the session
ref, and delivering it as `repo.pushed` would let a handler that opens another
session loop. Publish attaches a metadata note after the source-branch push;
that second git update is not a content push. Events for other
`ARTIFACTS_NAMESPACE` values are ignored. Handlers that only care about default
branch content should still check `push.ref`.

Handlers receive a metadata-first payload:

```ts
type RepoPushedEvent = {
	event: 'repo.pushed'
	repo: {
		source_id: string
		repo_id: string
		entity_kind: 'repo' | 'package'
		entity_id: string
		name: string | null
		kody_id: string | null
	}
	push: {
		ref: string
		before: string
		after: string
		total_commits_count: number
		commits_truncated: boolean
		commits: Array<{
			id: string
			message: string
			message_truncated: boolean
			timestamp: string
			author: { name: string; email: string }
			committer: { name: string; email: string }
			parents: Array<string>
		}>
	}
	artifacts: {
		namespace: string
		event_timestamp: string
		event_subscription_id: string
	}
}
```

`repo_id` is the Artifacts repo name (also stored on `entity_sources.repo_id`).
`name` is the user-facing plain-repo name or package npm name when known; The
package name leaf is set for packages. For `entity_kind: 'package'`, a push
updates live HEAD but does not mean the package published commit advanced — use
publish / external-push / reconcile for activation.

Idempotency keys include the after commit, ref, and subscriber package id, so
Queue redelivery is safe.

## `repo.created` / `repo.deleted`

Account-level Artifacts create/delete events map to `repo.created` and
`repo.deleted` with the same `repo` entity block plus Artifacts metadata
(`default_branch`, `description`, Cloudflare `cloudflare_repo_id`). Same-user
fan-out and Queue delivery match `repo.pushed`. Unmatched deletes (D1 row
already gone) are acknowledged without retry.

## `follow.published`

`follow.published` fires when a package's live version moves: `published_commit`
advanced. Followers of that package who still have create-level access receive
the event on packages in **their** org that declare the topic. Filters narrow
which of those handlers run; a filter never grants a topic the manifest does not
declare.

Anyone signed in can follow a public package (`is_private = 0`). A private
package requires `package:read` on that package (a `use` grant includes read;
`package:execute` alone does not). Losing that access pauses the follow. At zero
credits the handler is skipped, the skip is stored on the follow, and nothing is
queued.

```ts
type FollowPublishedEvent = {
	event: 'follow.published'
	event_id: string
	target: { kind: 'package'; name: string }
	previous_commit: string | null
	published_commit: string
	published_at: string
}
```

`target.name` is `@handle/name`. The payload does not include internal ids.
Create, list, and remove follows with `followAdd` / `followList` /
`followRemove` (`kody follow add` / `kody follow list` on the CLI), or with
**Follow** on the package or repo page. Each follow chooses its events
(`published`, `pushed`, or both); a follow only delivers the events it chose.
The workspace's Follows page (`/@<slug>/-/follows`) lists them with status and
pause reason.

When no package subscription in the follower org has an enablement turned on for
the topic, the event is not lost: after the same access recheck, Kody stores it
as a **Recent update** on that follow (one entry per published version or per
coalesced push window, latest 20 per follow, kept 30 days, zero credits). The
Follows page and the package Follow panel say which selected events nothing
handles and list those entries; `followList` returns them as `recent_updates`.
Handled events, events a subscription's filters drop, zero-credit skips, failed
handlers or incomplete subscription discovery, paused follows, and pushes the
follower cannot read are not recorded. See
[decision 0081](../contributing/decisions/0081-follow-recent-updates-default-delivery.md).
See the [follow CLI contract](../contributing/contracts/follow-cli.md).

## `follow.pushed`

`follow.pushed` fires when the target's default branch moves. Pushes inside a
five-minute window collapse into one pending record (one row per target) and
flush on the scheduled follow-maintenance lane. Each event carries at most 20
commits; `push.commits_truncated` is true when `total_commits_count` is larger.

Push delivery is stricter than create. A package follow also needs
`package:read` on that package. A plain-repo follow needs org-wide
`package:read` in the owner org. A package grant is not enough for a repo, and a
grant preset name is never the check. If the follow exists but push is not
allowed, the push is skipped and the follow stays active so `follow.published`
can still fire. Owners cannot turn push follows off.

```ts
type FollowPushedEvent = {
	event: 'follow.pushed'
	event_id: string
	target: { kind: 'package' | 'repo'; name: string }
	push: {
		ref: string
		before: string | null
		after: string | null
		commits: Array<{
			id: string
			message: string
			message_truncated: boolean
			timestamp: string
			author: { name: string; email: string }
			committer: { name: string; email: string }
			parents: Array<string>
		}>
		total_commits_count: number
		commits_truncated: boolean
	}
	window_started_at: string
}
```

## `community.fork.upstream_updated`

This topic is deprecated and will be removed. Subscribe to `follow.published`
instead: it fires once per active follow and names the upstream package in
`target.name`. Its payload has no `fork`, `listing`, `previous`, or `current`
fields, so update your handler when you switch. Delivery also needs an active
follow on the upstream package in the subscribing org with `published` among its
events. Forking a listing creates that follow. If it was paused, removed, or set
to `pushed` only, call `followAdd` with `events` that include `published` (list
`pushed` too if you want to keep it), or nothing is delivered.

When a public package you forked is republished and the listing pin moves, Kody
delivers `community.fork.upstream_updated` to packages saved by the forking
account that declare the topic. The event is a compatibility alias emitted from
the follow pipeline in the same turn as `follow.published`, with the payload
shape below. Emission walks every fork of the listing that is still behind the
new pin (forking the same listing twice produces two events). A paused follow
still leaves those fork subscribers receiving the alias. Republishes that keep
the same pinned commit do not emit, and forks already at the new pinned commit
are skipped. Forking the listing also follows the upstream package for the org
the fork landed in (the forker's personal org, or the active org when the fork
is made into a team org). Watching a public package without forking it is
supported: `followAdd` on `@handle/name` delivers `follow.published` (and
`follow.pushed` when you can read the target). The alias itself still requires a
fork, because its payload names that fork.

The alias runs on the follow publish path. Subscriber discovery and invocation
failures are logged and do not fail the publish. Idempotency keys include the
listing id, the new pinned commit, the fork id, and the subscriber package id,
so a repeated notify replays stored results instead of re-running handlers.

Handlers receive a metadata-only payload:

```ts
type CommunityForkUpstreamUpdatedEvent = {
	event: 'community.fork.upstream_updated'
	event_id: string
	listing: {
		id: string
		name: string
		kody_id: string
		public_url: string
	}
	publisher: {
		username: string | null
	}
	fork: {
		id: string
		package_id: string
		kody_id: string
		origin_commit: string
		forked_at: string
	}
	previous: { pinned_commit: string; package_version: string | null }
	current: { pinned_commit: string; package_version: string | null }
	published_at: string
}
```

`fork.package_id` and `fork.kody_id` identify your forked package (it may still
be an inert fork with no live saved package). `fork.origin_commit` is the
listing commit your fork last absorbed. `previous` and `current` are the
listing's pinned commit and author-supplied `package.json#version` before and
after the republish. `listing` and `publisher` are read when the event is
delivered, so if the listing republished again before delivery they describe the
newer release; key rebase logic on `current.pinned_commit`. The event omits
listing source and the publisher's account identifiers. Read upstream files from
`listing.public_url` or the community capabilities. When your changes are
ported, publish with `repoPublishSession` and `absorbed_upstream_commit` (see
[Community packages](../use/community-packages.md)).

Use this topic for packages that auto-rebase a fork, open a review session, or
post a Discord ping when an upstream package changes.

## `package.codemod.applied`

After a successful package codemod **apply**, Kody dispatches
`package.codemod.applied` to packages saved by the **owning user** of the
migrated package that declare the topic. Delivery follows the same best-effort
host dispatch path as `run.error.recorded` — there is no Queue / DLQ for this
topic. Failures during subscriber discovery or package-invocation infrastructure
are logged and do not fail the codemod apply.

Handlers receive a metadata-first payload:

```ts
type PackageCodemodSubscriptionEnvelope = {
	event: 'package.codemod.applied'
	codemod: {
		id: string
		description: string
	}
	package: {
		package_id: string
		kody_id: string
	}
	run: {
		run_id: string
		item_id: string
	}
	changed_paths: Array<string>
	before_commit: string | null
	after_commit: string | null
}
```

`changed_paths` lists published-tree paths the codemod transform modified.
`before_commit` and `after_commit` are the package's published commit before and
after apply. The event deliberately omits file contents — fetch the current
published source with repo or package capabilities when a handler needs diffs or
full files. Apply does not rewrite community listing snapshots; only the owning
saved package advances. `run.item_id` is the apply ledger item id.

Use this topic for notifier packages that record migrations, ping owners, or
trigger follow-up automation when platform codemods rewrite user package source.

## `package.codemod.reverted`

After a successful package codemod **revert**, Kody dispatches
`package.codemod.reverted` to packages saved by the **owning user** of the
restored package that declare the topic. Delivery semantics match
`package.codemod.applied` and `run.error.recorded`.

Handlers receive the same envelope shape with
`event: 'package.codemod.reverted'`:

```ts
type PackageCodemodSubscriptionEnvelope = {
	event: 'package.codemod.reverted'
	codemod: {
		id: string
		description: string
	}
	package: {
		package_id: string
		kody_id: string
	}
	run: {
		run_id: string
		item_id: string
	}
	changed_paths: Array<string>
	before_commit: string | null
	after_commit: string | null
}
```

For revert, `before_commit` is the post-codemod published commit (the source
apply item's `afterCommit`) and `after_commit` is the restored pre-codemod
commit. `changed_paths` is copied from the source apply item (paths the codemod
originally changed), not recomputed at revert time. `run.item_id` is the new
revert-run ledger item id. Revert snapshots expire from KV after 90 days, so
revert and this event are unavailable once the snapshot is gone.

Use this topic when automation must react to an operator or user undoing a prior
codemod apply.

## Resource change events

When something in an org changes, Kody sends one event to the org's packages
that subscribe to its topic. Every event comes from a successful change that the
org audit log recorded, so a change that is not audited does not emit, and a
failed or denied change never emits.

| Resource                                             | Topics                                                                                                            |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Credentials (keys, logins, connections, MCP servers) | `credential.created`, `credential.updated`, `credential.deleted`, `credential.rotated`, `credential.disconnected` |
| Packages                                             | `package.created`, `package.updated`, `package.deleted`, `package.published`                                      |
| Jobs                                                 | `job.created`, `job.updated`, `job.deleted`                                                                       |
| Triggers                                             | `trigger.updated` (turned on or off)                                                                              |
| Org membership                                       | `membership.created`, `membership.updated`, `membership.deleted`                                                  |
| Memories                                             | `memory.created`, `memory.updated`, `memory.deleted`                                                              |

`credential.rotated` means a credential got a new value. `package.created` is a
package's first publish, and later publishes are `package.published`. Access
changes (grants) are `<resource>.updated` with `changed_fields: ['access']`.

```ts
type ResourceChangeEvent = {
	event: string // one of the topics above
	event_id: string
	resource: {
		kind: 'credential' | 'package' | 'job' | 'trigger' | 'membership' | 'memory'
		name: string | null
		credential_kind?: string | null // credentials only
	}
	org: { slug: string | null }
	changed_fields: Array<string>
	changes: {
		role?: { before: unknown; after: unknown }
		visibility?: { before: unknown; after: unknown }
		enabled?: { before: unknown; after: unknown }
		disabled_reason?: { before: unknown; after: unknown }
	}
	actor?: { kind: 'person' | 'automation'; username: string | null }
	occurred_at: string
}
```

- **Values.** Only fixed-option fields (`role`, `visibility`, `enabled`,
  `disabled_reason`) carry before and after values. Every other change sends the
  changed field name only, never the value. Events never include credential
  values or internal ids.
- **Who receives it.** A handler runs once per enablement whose enabler can see
  the resource, checked at every delivery. Membership events need `member:read`.
  Memory events reach Owners only, so in a personal org only the memory's owner
  receives them.
- **Actor.** `actor` is present only when the enabler can read the org's audit
  log (`audit:read`), checked again at every delivery.
- **Loops.** A package never receives an event about a change it made itself,
  and a chain of events started by package changes stops after 3 hops. When Kody
  drops an event for either reason, it writes a warning in the package's
  activity naming the event and why.
- **Billing.** Like follows, Kody pays for routing. Handler runs count toward
  the subscribing org's automation limits and credits.
- **Delivery.** Best effort, once per audited change.
