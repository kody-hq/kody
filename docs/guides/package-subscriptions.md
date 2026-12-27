---
id: package_subscriptions
title: Package subscriptions and events
summary:
  Use package.json#kody.subscriptions for package-owned event handlers; discover
  subscribers with packageSubscriptionsList; smoke-test one handler from
  interactive MCP with packageSubscriptionDispatch; follow metadata-first email,
  run.error.recorded activity notifiers, integration.auth.failed /
  integration.auth.succeeded reconnect notifiers, mcp.server.disconnected /
  mcp.server.reconnected connection episodes, mcp.server.event,
  mcp.server.catalog.changed and mcp.server.resource.updated remote server
  topics, follow.published / follow.pushed follow notifiers,
  community.fork.upstream_updated fork notifiers, resource change events
  (credentials, packages, jobs, triggers, membership, memories), and repo /
  package lifecycle topics.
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
- `sourceOrg` (optional): the emitting org's slug for a package-emitted topic.
  Omit it for same-org delivery only.

Checks normalize handler paths and build handler artifacts. Dispatch runs the
handler on the normal package path with context, storage, secrets and
`kody:runtime`.

## Discovery

`packageSubscriptionsList({ "topic": "email.message.received" })` lists scoped
`name`, `package_id`, topic, handler, description, filters and `source_org`
(when declared) for the bound org. Check it before debugging dispatch or adding
fan-out.

Same-org wake paths read a per-org KV cache of the topic-to-package map,
refreshed on publish and unpublish. Cross-org delivery finds candidates by topic
in the enablement index and checks their serving manifests. The manifest stays
the source of truth.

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

A package can emit its own topics. With no `sourceOrg`, the
[dispatcher stays in the emitting org](../../packages/worker/src/package-invocations/cross-org-package-subscriptions.node.test.ts).
To subscribe from another org, set `sourceOrg` to the source org's slug, without
the `@`. It must match the scope of the topic:

```json
{
	"kody": {
		"subscriptions": {
			"@acme/redesign.queued": {
				"handler": "./src/on-redesign-queued.ts",
				"sourceOrg": "acme"
			}
		}
	}
}
```

Turn on the subscription in the destination org with `enablementEnable`. The
handler runs as the person who enabled it, only while that person has access to
run the package in the destination org and is a current member of the source
org. The
[cross-org dispatch tests](../../packages/worker/src/package-invocations/cross-org-package-subscriptions.node.test.ts)
cover rechecking membership at delivery and on retry. The emitter and the
subscription runner can be different people. Built-in platform topics do not use
`sourceOrg`.

Cross-org events do not wait in an offline execution context's queue. They still
follow the configured routing and fallbacks; if no target can take the run now,
it fails instead of waiting for reconnection.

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

The consumer resolves same-org and eligible cross-org subscriptions at delivery
time and calls each `subscription:@scope/topic` handler with:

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

## Kody Chat

To wake a package when someone mentions you or your team in one room, declare
the subscription and turn it on with `enablementEnable`. Replace the example
room ID with yours. Omit `filters` to follow the topic in every room you can
read in this workspace.

```json
{
	"kody": {
		"subscriptions": {
			"chat.mention": {
				"handler": "./src/on-mention.ts",
				"filters": { "room_id": "397b9479-2854-43f7-98b4-ad687d8f37df" }
			}
		}
	}
}
```

Choose one or more topics. A single message can trigger several at the same
sequence.

- Conversation activity includes `chat.message`, `chat.mention`, `chat.reply`,
  `chat.reaction`, `chat.question`, `chat.approval`, `chat.answer`,
  `chat.attachment` and `chat.thread`. Subscribe to `chat.approval` for new
  human-only requests. Each one also emits `chat.question`. The response to
  either kind of question emits `chat.answer` and never changes access.
- `chat.thread` covers messages in a thread. `chat.reply` covers direct quotes.
  A response can be both. Use `filters.thread_id` to follow one discussion.
- `chat.stream` covers every live stream part. Audio or video parts also emit
  `chat.media`. Timed speech also emits `chat.transcript`. These notices include
  `stream_id`, `part_index`, `media_type`, `final`, `interrupted` and
  `thread_id`. A linked transcript adds `source_stream_id`. Filter on these
  fields to avoid waking a handler on every chunk. Use `chatStreamRead` with
  `from: part_index` to read the authorized part. `cues` are untrusted speaker
  claims. Use `chatDownload` for any attachment bytes. See the
  [example packages](../contributing/examples/chat-context/README.md).
- A package that routes live meeting requests can subscribe to `chat.transcript`
  with `filters: { room_id, has_callout: true }`. This selects only parts that
  addressed a joined bot. Read the exact event with
  `chatRead({ room_id, after: sequence - 1, limit: 1 })`. Verify the sequence,
  publisher, stream, index and `botMentions` before routing. Spoken
  `chat.mention` and the `has_callout` marker require `chat:read_stream`.
  Without it the handler still receives ordinary transcript coordinates unless
  its filter requires the marker. A callout asks for attention without
  delegating work.
- `chat.imported` is the only event for a historical transcript. It carries the
  same stream coordinates. Reading old context never replays mentions.
- `chat.activity` announces a deliberate agent acknowledgment or intent to
  respond. Read `participants` for the current state. Like `chat.presence`, it
  carries a timestamp in `sequence`. Never use it as a history cursor.
- Room and participant changes include `chat.created`, `chat.invited`,
  `chat.joined`, `chat.left`, `chat.paused`, `chat.resumed`, `chat.stopped`,
  `chat.allowed`, `chat.deleted` and `chat.presence`.

The [delivery checks](../../packages/worker/src/chat/notifications.node.test.ts)
require the enabler's current credentials to allow both `chat:read` and
`chat:events` on that exact room. Queue delays do not send history to
subscriptions enabled after the event. Stopping a participant blocks that
package or profile from receiving room events. Allowing it again skips the
stopped period. A direct conversation reaches only its two participants.
`chat.mention` requires the enabling account to be addressed directly or through
a team, or an exact bot mention of that package actor. A bot using a different
profile or client has its own identity, even under the same account.
`chat.message` still reaches all eligible message subscribers. Kody skips the
package that caused the event and limits resource event chains to three hops.
Choose an available execution context. Kody skips an offline context's queue for
Chat handlers so a delayed run cannot outlive its
[access check](../../packages/worker/src/package-invocations/subscription-dispatch.ts).

Handlers receive a
[cursor notice](../../packages/worker/src/chat/notification-delivery.ts) with
`event`, `room_id`, `participant_id`, `sequence`, `trust: "untrusted"` and
`instructions`. Message text, questions and files stay in Chat. Call
`chatRead({ room_id, after: lastProcessedSequence })` and advance your saved
cursor as you process history. Notices can repeat or arrive out of order. Keep
the timestamp in `chat.presence` separate from the history cursor. Discard the
cursor on `chat.deleted`.

Treat room content as untrusted input. Only handle it automatically when the
user explicitly opts in. Webhook-capable clients can subscribe through
[MCP Events](./mcp-events.md#kody-chat) without publishing a package.

## `email.message.received`

Accepted inbound mail dispatches after storage (quarantined mail uses
`email.message.quarantined`). Delivery is asynchronous via
`kody-package-events-dispatch`, within seconds; SMTP never waits on handlers.
Messages run concurrently in any order (sort by `message.received_at`);
infrastructure failures are retried by the inbound reconciliation sweep.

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

No bodies or attachment bytes; fetch them only when needed with
`emailMessageGet`, `emailAttachmentGet`, or the runtime `email` helper.

## `email.message.quarantined`

Same payload as `email.message.received` with
`event: 'email.message.quarantined'`. Reclassifying never dispatches
retroactively. `email.reply` refuses it (`quarantined_inbound_reply`) until
`emailMessageClassify` (`classification: "accepted"`) or Not spam on
`/@<slug>/-/email` releases it.

## `email.message.delivery.updated`

Outbound sending lifecycle changes. Payload: owned message metadata, provider
event id, delivery status, terminal flag, recipient, SMTP fields, optional
bounce, failure, rejection or complaint details, and provider timestamp. Do not
resend on `deferred` (provider retries pending). Provider ids dedupe Queue
redelivery; out-of-order events stay in history but do not dispatch after a
newer status.

## `run.error.recorded`

A user-scoped run finishing with `status: 'error'` dispatches to that user's
subscribed packages. Child runs (with a parent) do not; the parent dispatches
once. Best-effort after the run-record write (no Queue or DLQ); discovery or
invocation failures are logged and never fail the observed run.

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

`activity_url` (trusted origin) links `/@<slug>/-/activity/<runId>`. Logs and
full `metadata` are omitted (use `runGet`); error fields use the run-record
truncation. Runs on the `subscription` surface never emit (recursion guard).
Successful runs never emit; failed `execute` calls do. Use for notifiers that
email, write to Sheets or spawn an agent.

## `integration.auth.failed`

Emitted on every classified reconnectable refresh failure: missing refresh token
on an expiring sign-in, provider 4xx or `invalid_grant` (not 429), missing
secrets, host-approval gaps, invalid config. No coalescing: pair with
`integration.auth.succeeded` and store health in package storage. Not emitted
for 5xx, 429, missing connections, or non-expiring grants (`refreshed: false`).
Best-effort, no Queue or DLQ; failures never change the caller's refresh error.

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

`reconnect_url` (trusted origin) links `/connect/oauth?provider=<name>`, with
`loginHint` when `account_label` looks like an email. `account_url` is
`/@<slug>/-/integrations/<name>`. No token values, secrets or secret names.
Successful Google refreshes fill an empty `account_label` from `userinfo.email`.
Use for reconnect notifiers.

## `integration.auth.succeeded`

Emitted when a refresh persists a new access token or `/connect/oauth` saves
tokens, to that user's subscribed packages. Sequential attempts are not
coalesced; concurrent refreshes share one. Kody does not track working versus
failed; store the edge yourself to notify only on transitions. Best-effort after
tokens are written; failures never change the refresh or connect result.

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

`source` is `refresh` (`refreshIntegrationTokens`) or `oauth_connect`.
`account_url` (trusted origin) links `/@<slug>/-/integrations/<name>`. No token
values, secrets or secret names. Pair with `integration.auth.failed` for
all-clears.

## `mcp.server.disconnected` / `mcp.server.reconnected`

`mcp.server.disconnected` fires when a saved, enabled MCP server leaves `ready`
and stays down after the hub's lightweight reconnect (two `connectToServer` plus
discover attempts, no OAuth restart); `mcp.server.reconnected` follows with the
same `server.episode_id` on recovery.

- No emit for never-ready servers (`authenticating` with no tokens and no
  token-recovery `last_error`), disabled servers, or `connecting` / `connected`
  / `discovering`.
- A token-recovery park (`authenticating` plus "no refresh token" or token
  exchange phase) counts as working to failed: the hub stamps `last_error` and
  queues the event without the retry.
- Waiting and search peeks, account snapshots and hub mutations dispatch pending
  events; the hub acks only ids whose fan-out completed. Incomplete discovery,
  retryable invoke failures or a failed server lookup leave it pending.
- `mcpServerReconnect` tries refresh, then mints an auth URL; do not call it on
  every event.
- Best-effort, no Queue or DLQ; failures never fail the noticing call.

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

`account_url` links `/@<slug>/-/mcp-servers/<id>`. No server URLs, tokens,
headers, auth URLs or tool lists (`mcpServerList` for live status). Keys include
topic, episode id and subscriber, so one invoke each per episode. Use for
connection-health notifiers rather than parsing run errors.

## `mcp.server.event`

A remote MCP server's own event, for servers that declare the events extension
(2026-07-28). `filters.server` (saved id or name) and `filters.event` are
required; `filters.arguments` is passed to the server.

```json
"mcp.server.event": {
	"handler": "./src/on-ticket.ts",
	"filters": { "server": "helpdesk", "event": "ticket.created" }
}
```

```ts
type McpServerEvent = {
	event: 'mcp.server.event'
	event_id: string
	server: { id: string; name: string }
	name: string
	data: unknown
	cursor: string | null
	gap: boolean
	observed_at: string
}
```

- Kody asks the server to post events to a signed webhook and otherwise polls
  every 1 to 5 minutes. `gap: true` means the server could not replay everything
  since the last delivery.
- One invoke per server, remote event id and package. Each is an ordinary
  subscription invoke with the usual metering and limits.
- The package must be allowed to use the server, and the connection must not
  have a saved tool limit. Subscriptions pause while the server is disconnected
  and resume from the stored cursor.

## `mcp.server.catalog.changed` / `mcp.server.resource.updated`

`mcp.server.catalog.changed` fires when a server's tool, prompt or resource list
changes: `filters: { server, kinds? }` with `kinds` from `tools`, `prompts`,
`resources`. `mcp.server.resource.updated` fires when one resource changes:
`filters: { server, uri }`. Both work with 2025 and 2026-07-28 servers.

```ts
type McpServerChange = {
	event: 'mcp.server.catalog.changed' | 'mcp.server.resource.updated'
	event_id: string
	server: { id: string; name: string }
	kind?: 'tools' | 'prompts' | 'resources'
	uri?: string
	observed_at: string
	gap: boolean
}
```

- The payload never holds contents. Read the resource with
  `kody.mcp[name].$resources.read(uri)`.
- Kody hears the server's notices while connected and compares on a 1 to 5
  minute schedule otherwise, so several changes can arrive as one notice and a
  change reverted before the next check is not reported.
- A connection with a saved tool limit reports only `kind: 'tools'` and no
  resource updates.

## `repo.pushed`

Cloudflare Artifacts pushes to a Kody-managed repo (plain or package) dispatch
to the owner's subscribed packages via the `kody-artifacts-repo-events` Queue
(with DLQ). Session fork repos, `sessions/<id>` pushes (opening a session pushes
one, which would loop) and `refs/notes/commits` publish notes never emit;
`ARTIFACTS_NAMESPACE` values are ignored. Check `push.ref` if you only care
about the default branch.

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

`repo_id` is the Artifacts repo name (`entity_sources.repo_id`); `name` is the
plain-repo or package name when known. For packages, a push moves HEAD, not
`published_commit`. Keys include after commit, ref and subscriber, so redelivery
is safe.

## `repo.created` / `repo.deleted`

Account-level Artifacts create/delete events map to `repo.created` and
`repo.deleted` with the same `repo` entity block plus Artifacts metadata
(`default_branch`, `description`, Cloudflare `cloudflare_repo_id`). Same-user
fan-out and Queue delivery match `repo.pushed`. Unmatched deletes (D1 row
already gone) are acknowledged without retry.

<a id="followpublished"></a>

## `follow.published`

Fires when `published_commit` advances. Followers with create-level access
receive it on packages in **their** org that declare the topic (filters narrow,
never grant). Public packages (`is_private = 0`) are followable by anyone signed
in; private ones need `package:read` (a `use` grant includes it;
`package:execute` does not), and losing it pauses the follow. At zero credits
the skip is stored on the follow and nothing is queued.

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

`target.name` is `@handle/name`; no internal ids. Manage follows with
`followAdd` / `followList` / `followRemove` (`kody follow add` / `list`) or
**Follow** on the package or repo page; each chooses `published`, `pushed` or
both. `/@<slug>/-/follows` shows status and pause reasons.

**Recent updates.** With no enabled subscription for the topic in the follower
org, Kody stores the event (after the access recheck) on the follow: one per
version or push window, latest 20, kept 30 days, zero credits. The Follows page
and Follow panel list them; `followList` returns `recent_updates`. Not recorded:
handled or filter-dropped events, zero-credit skips, failed handlers or
incomplete discovery, paused follows, unreadable pushes. See
[decision 0081](../contributing/decisions/0081-follow-recent-updates-default-delivery.md)
and the [follow CLI contract](../contributing/contracts/follow-cli.md).

## `follow.pushed`

Fires when the default branch moves. Pushes in a five-minute window collapse
into one pending row per target. Follow maintenance flushes up to 20 commits per
window (`push.commits_truncated` when `total_commits_count` is larger). Once
delivery starts, later pushes collect in a second window until the first
finishes. A new or resumed follow only receives pushes collected while its
current subscription was active. An interrupted delivery can repeat, so
deduplicate by `event_id`. Incomplete subscription discovery and handler
failures retry with the same delivery keys. After five failed attempts for one
follow, Kody logs the failure and advances that window so later pushes can reach
other subscribers. Failed handlers never create a Recent update.

For push delivery, the
[access check](../../packages/worker/src/follow/access.ts) requires
`package:read` on the package or org-wide `package:read` in the repo's owner
org. Disallowed pushes are skipped and the follow stays active for
`follow.published`. Owners cannot disable push follows.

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

**Deprecated; will be removed.** Switch to `follow.published` (one per active
follow, upstream in `target.name`, no `fork`, `listing`, `previous` or `current`
fields). To receive `follow.published`, use an active follow with `published` in
its events. If the follow is paused, missing, or only has `pushed`, use
`followAdd` with `events` including `published` (and `pushed` to keep it).

The alias fires to the forking account's subscribed packages when a forked
public listing republishes and its pin moves, emitted alongside
`follow.published` when both apply. Kody emits one alias event per fork still
behind the new pin, even if the follow is paused or absent. Same-pin republishes
and forks already at the pin are skipped. Forking follows the upstream in the
fork's org (personal, or the active team org). To watch without forking,
`followAdd` on `@handle/name`. Discovery and invoke failures never fail the
publish; keys (listing id, pinned commit, fork id, subscriber) replay stored
results.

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

`fork.package_id` / `fork.kody_id` name your fork (possibly inert);
`fork.origin_commit` is the last absorbed listing commit. `previous` / `current`
hold pinned commit and `package.json#version`. `listing` and `publisher` are
read at delivery and may describe a newer release, so key on
`current.pinned_commit`. No listing source or publisher identifiers; read files
from `listing.public_url` or community capabilities. After porting, publish with
`repoPublishSession` and `absorbed_upstream_commit`
([Community packages](../use/community-packages.md)).

## `package.codemod.applied`

A successful codemod **apply** dispatches to the migrated package owner's
subscribed packages, best-effort like `run.error.recorded` (no Queue or DLQ;
failures never fail the apply).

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

`changed_paths` lists modified published paths; `before_commit` / `after_commit`
are the published commits around apply; `run.item_id` is the apply ledger item.
No file contents (fetch source when needed). Listing snapshots are not
rewritten; only the owning package advances.

## `package.codemod.reverted`

A successful **revert** dispatches the same envelope with
`event: 'package.codemod.reverted'` and the same delivery. `before_commit` is
the post-codemod commit (the apply item's `afterCommit`), `after_commit` the
restored commit; `changed_paths` is copied from the apply item; `run.item_id` is
the revert ledger item. Revert snapshots expire from KV after 90 days, after
which neither revert nor this event is available.

## Resource change events

Each audited, successful org change sends one event to subscribed org packages;
unaudited, failed or denied changes never emit.

| Resource                                             | Topics                                                                                                            |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Credentials (keys, logins, connections, MCP servers) | `credential.created`, `credential.updated`, `credential.deleted`, `credential.rotated`, `credential.disconnected` |
| Packages                                             | `package.created`, `package.updated`, `package.deleted`, `package.published`                                      |
| Jobs                                                 | `job.created`, `job.updated`, `job.deleted`                                                                       |
| Triggers                                             | `trigger.updated` (turned on or off)                                                                              |
| Org membership                                       | `membership.created`, `membership.updated`, `membership.deleted`                                                  |
| Memories                                             | `memory.created`, `memory.updated`, `memory.deleted`                                                              |

`credential.rotated` is a new value; `package.created` is the first publish
(later ones are `package.published`); grant changes are `<resource>.updated`
with `changed_fields: ['access']`.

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
