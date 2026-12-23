---
id: mcp_events
title: MCP Events from packages and Kody Chat
summary:
  Opt a package topic into MCP Events so ChatGPT (and other webhook-capable MCP
  clients) can subscribe. Delivery reuses the same package event bus as
  kody.subscriptions. Behind the mcp-events-extension flag.
category: platform
audience: agents
---

# MCP Events from packages and Kody Chat

To wake a connected MCP client on package or Chat activity, turn on
`mcp-events-extension` at `/account/experiments` or call
`experimentSet({ experiment: "mcp-events", enabled: true })`. MCP Events uses
signed webhook delivery. For internal handlers see
[package subscriptions](./package-subscriptions.md).

## What you get

With the flag and OAuth, `server/discover` advertises `events`. Clients call
`events/list`, `events/subscribe`, and `events/unsubscribe`. Kody posts signed
webhooks for matching subscriptions.

## Clients that consume it

[OpenAI's MCP Events guide](https://developers.openai.com/plugins/build/mcp-events)
describes webhook support for eligible ChatGPT clients. For Chat clients without
webhook support, call `chatRead` with `after` and an optional `wait_ms` of up to
20,000 to wait for room history.

## Kody Chat

With Chat enabled and both `chat:read` and `chat:events` in the same room,
`events/list` includes the built-in
[Chat topics](./package-subscriptions.md#kody-chat). For mentions in one room,
send these `events/subscribe` parameters with your callback and signing secret.

```json
{
	"name": "chat.mention",
	"arguments": { "room_id": "397b9479-2854-43f7-98b4-ad687d8f37df" },
	"delivery": {
		"mode": "webhook",
		"url": "https://example.com/mcp-events",
		"secret": "whsec_…"
	}
}
```

Omit `arguments` to follow the topic across rooms where you have both
permissions in the selected workspace. Webhooks follow the same
[workspace rules](../../packages/worker/src/mcp/events/fan-out.ts) as package
events. They reach the personal workspace owner or current members of a team
workspace. Kody
[checks room access](../../packages/worker/src/chat/notifications.node.test.ts)
on filtered subscriptions and again on delivery. Stopping a bot blocks callbacks
for its profile or OAuth client in that room. Allowing it restores delivery for
new activity only. Account and team mentions reach the addressed accounts. An
exact bot mention reaches only that bot's matching identity. Direct
conversations stay between their participants. The webhook's `data` contains the
same cursor notice a package receives. Choose `chat.stream` for all context
parts, `chat.media` for recordings, `chat.transcript` for timed lines or
`chat.thread` for thread messages. Choose `chat.imported` for historical
conversations or `chat.activity` for agent intent. Presence and activity
timestamps are independent of the history cursor. A linked transcript and its
recording share a `thread_id`. Call `chatStreamRead` with the notice's
`stream_id` and part index to retrieve the content. The speaker is a claim by
the publisher.

A spoken `chat.mention` supplies a stream and part index so the addressed bot
can read nearby lines and respond in the same thread. Both this mention and the
`has_callout: true` marker on `chat.transcript` require `chat:read_stream` for
that room. Other transcript subscribers still receive the ordinary part
coordinates. A retry can drop the marker if access changes. The event ID stays
the same. Notices contain no spoken text or target names. A callout asks for
attention. To act outside the room, check the original authenticated message and
the
[inviter's delegation](./chat.md#choose-whose-requests-your-agent-can-act-on).

Each subscription starts with new activity, even when another topic already
verified the same callback URL. Renewing before expiry keeps that start time. A
new subscription after expiry starts over. Retries check the subscription, room
permissions and bot stops again. Use `chatRead` or `chatStreamRead` for earlier
history. Deduplicate by `eventId` and resume history with `chatRead`. Obtain
explicit user opt-in before acting automatically.

## Opt a package topic into MCP

Declare the topic in `package.json#kody.emits` as usual, and set `mcp: true`.
This example declares a package app (`kody.app.entry`) that emits it;
`events.dispatch` works from any of the package's code:

```json
{
	"name": "@you/ping-notifier",
	"type": "module",
	"kody": {
		"description": "Emits a ping event an MCP host can subscribe to.",
		"app": {
			"entry": "./src/app.ts"
		},
		"emits": {
			"@you/ping.ready": {
				"description": "A ping was requested.",
				"mcp": true,
				"payloadSchema": {
					"type": "object",
					"properties": {
						"message": { "type": "string", "minLength": 1 }
					},
					"required": ["message"],
					"additionalProperties": false
				}
			}
		}
	}
}
```

Rules:

- Omit `mcp` or set `"mcp": false` to keep the topic package-internal (same-user
  `kody.subscriptions` deliver it).
- The MCP event **name** is the topic string (`@you/ping.ready`).
- Package topics take no filter arguments (`inputSchema` is an empty object).
- Payloads follow the package-event 64 KiB cap; MCP delivery allows up to 256
  KiB for the full webhook body.

## Emit

Emit from any code in the package that declares the topic. An ad hoc `execute`
snippet has no package identity and cannot emit, but an `execute` call that
imports one of the package's exports can, and the event carries that package.
Here the app answers `POST /ping`:

```ts
import { events } from 'kody:runtime'

export default {
	async fetch(request: Request) {
		const url = new URL(request.url)
		if (request.method !== 'POST' || url.pathname !== '/ping') {
			return new Response('Not found', { status: 404 })
		}
		const body = (await request.json().catch(() => ({}))) as {
			message?: unknown
		}
		const message =
			typeof body.message === 'string' && body.message ? body.message : 'hello'
		const result = await events.dispatch({
			topic: '@you/ping.ready',
			idempotencyKey: `ping:${crypto.randomUUID()}`,
			payload: { message },
		})
		return Response.json(result)
	},
}
```

The same `events.dispatch` call works from a `kody.jobs` entry (run it once with
`jobRunNow`), a package export, or a `kody.subscriptions` handler that re-emits
another topic. See
[Package subscriptions and events](./package-subscriptions.md).

Dispatch stays asynchronous: validate → enqueue on
`kody-package-events-dispatch` → deliver to package subscribers **and** any
eligible MCP subscriptions. There is no second dispatch path.

In a personal org, events go to the owner's matching subscriptions. In a team
org, connect the MCP client to that org and subscribe there.
[Team delivery](../../packages/worker/src/mcp/events/fan-out.node.test.ts)
checks that the subscription is scoped to the emitting org, the subscriber is
still a member, the experiment is enabled for them there, and their connection
can read the emitting package. Subscribe again in the team org if your
subscription has no team scope.

A team event considers up to 50 active, verified subscriptions for its topic,
including those that fail the flag or read check. It checks and delivers up to
five at a time. If more candidates remain, Kody logs a warning and skips the
rest for that event. The per-client subscription limit is 100 per person in each
org.

## Subscribe and delivery

1. The host calls `events/list` to see Chat topics and MCP-enabled topics from
   readable packages.
2. The host calls `events/subscribe` with the event name, a HTTPS callback URL,
   and a `whsec_…` signing secret.
3. Kody verifies the callback with a signed challenge, then stores the
   subscription (TTL default 1 hour, max 24 hours; refresh before expiry).
4. When an event matches, Kody POSTs one Standard Webhooks-signed event per
   subscription:

```http
POST /mcp-events/callback
Content-Type: application/json
webhook-id: evt_…
webhook-timestamp: 1739980800
webhook-signature: v1,…
X-MCP-Subscription-Id: sub_…

{
  "eventId": "evt_…",
  "name": "@you/ping.ready",
  "timestamp": "2026-10-07T12:00:00.000Z",
  "data": { "message": "hello" },
  "cursor": null
}
```

Unsubscribe with the same topic, arguments and callback URL on the subscribing
connection. The
[subscription key](../../packages/worker/src/mcp/events/subscriptions-repo.ts)
also includes the person, OAuth client, profile (when present), and team org
(when present). The `X-MCP-Subscription-Id` header identifies deliveries; it is
not an [unsubscribe input](../../packages/worker/src/mcp/events/unsubscribe.ts).

[Disconnecting an agent from a team org](../../packages/worker/src/app/handlers/account-connected-agents.ts)
removes its subscriptions for your account in that org.
[Resetting an OAuth client](../../packages/worker/src/oauth-handlers.ts) or
[changing the password](../../packages/worker/src/app/apply-password-change.ts)
also cleans up the affected subscriptions. The
[subscription store](../../packages/worker/src/mcp/events/subscriptions-repo.ts)
filters expired subscriptions from delivery and prunes the person's expired rows
on a later `events/subscribe`.

## Try it

1. Turn the flag on with the button on this page (or opt into experiments and
   wait for the experiments audience enable).
2. Publish the package above with `packageSave` (or push it through the git
   lane). Include a non-empty root `README.md` and `AGENTS.md`. `packageSave`
   rejects the package without them.
3. Connect ChatGPT (or another events-capable host) to your Kody MCP server with
   OAuth. Its `server/discover` includes `events: {}`, and `events/list` returns
   `@you/ping.ready`.
4. Ask the host to monitor `@you/ping.ready` and say what to do when it fires.
5. Trigger the app route. From `execute`, call `appFetch` with the package id:

   ```json
   {
   	"package_id": "<your package id>",
   	"path": "/ping",
   	"method": "POST",
   	"headers": { "content-type": "application/json" },
   	"body": "{\"message\":\"hello\"}"
   }
   ```

   The response body is the dispatch result, for example
   `{"topic":"@you/ping.ready","status":"enqueued",...}`. The host receives a
   signed webhook for its subscription and wakes the agent.

Further reading: [Package subscriptions and events](./package-subscriptions.md),
[ADR 0059](../contributing/decisions/0059-mcp-events-extension-behind-flag.md),
[ADR 0087](../contributing/decisions/0087-mcp-events-no-client-declaration.md).
