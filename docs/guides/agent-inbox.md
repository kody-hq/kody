---
id: agent_inbox
title: Agent inbox
summary:
  Homepage email example: every account has a platform inbox, inbound mail
  emits email.message.received, and a package can wake work from a plus-tag
  without a model reading the mailbox. Load this when someone asks how Agent
  inbox works or how to treat email as a trigger.
category: platform
---

# Agent inbox

Route mail sent to a tagged Kody inbox address into a package subscription.
Store the mail first, then let an enabled handler decide whether to brief an
agent, extract a fact, or do nothing.

Search Community for `grok-bot` to inspect an example that handles
`./handle-email-message-received`. See
[Email primitives](../use/email-primitives.md) for delivery and
[Subscriptions](./package-subscriptions.md) for the event contract.

## The address

- Default inbox: `{username}@<platform domain>`. On production that is
  `{username}@inbox.kody.codes`.
- Plus-tags work: `{username}+invoices@inbox.kody.codes` and
  `{username}+patch@inbox.kody.codes` both land in `{username}`'s inbox. The
  full tagged address is preserved on the stored message, so a handler can
  dispatch on the tag.
- The inbox is provisioned automatically. There is nothing to create.
- `emailSend` from a job or export only mails verified destinations on the
  account. The From address is `{username}@<platform domain>`, or a plus alias
  of it when you pass `from` (for example
  `examplebot+support@inbox.kody.codes`).
- In a team org, a job, webhook, or subscription sends as the person who enabled
  it: the From address and verified destinations are that person's, their
  account email must be verified, and the copy lands in the team's inbox.
- `emailReply` answers from the exact alias the original was sent to, with
  `Reply-To` on that alias and the thread headers kept, so a bot reached at
  `{username}+support@` stays on `+support` for the whole conversation.
- `emailReply` with `reply_all: true` answers everyone on the message (To and Cc
  kept, the inbox itself removed), but only on threads you put the inbox on from
  one of your verified addresses. See
  [Reply-all](../use/email-primitives.md#reply-all).

Forward a thread, mail a plus-tag from a form, or BCC the inbox from a system
that already speaks SMTP. Kody stores the message, then subscribers run.

## Package shape

Subscribe in `package.json#kody.subscriptions`:

```json
{
	"name": "@you/inbox-router",
	"kody": {
		"subscriptions": {
			"email.message.received": {
				"handler": "./src/on-email-message-received.ts",
				"description": "Route stored inbound mail by plus-tag."
			}
		}
	}
}
```

The handler receives metadata, not the full body:

```ts
type EmailMessageReceivedEvent = {
	event: 'email.message.received'
	message: {
		id: string
		from_address: string | null
		to_addresses: Array<string>
		subject: string | null
	}
}

export default async function onEmailMessageReceived(
	event: EmailMessageReceivedEvent,
) {
	const to = event.message.to_addresses.join(',')
	if (!to.includes('+patch@')) return { handled: false }
	// Fetch the body only when this tag should act.
	return { handled: true, messageId: event.message.id }
}
```

Call `emailMessageGet` (or the package runtime `email` helper) only when the tag
or sender says the message is yours to handle. Do not pull every body on every
delivery.

After publish, smoke-test from interactive MCP with
`packageSubscriptionDispatch`:

```json
{
	"kody_id": "@you/inbox-router",
	"topic": "email.message.received",
	"email_message_id": "00000000000000000000000000000001"
}
```

Replay uses a stored inbound id. Fixture `params` are for synthetic envelopes.
Pass exactly one of `params` or `email_message_id`.

Example handler:

- Wakes on `you+patch@…` when the owner is on the thread (as sender or on To/Cc,
  or a later reply on an opened thread).
- Ignores cold mail from strangers.
- Returns `{ handled: false }` for unaliased mail so the Discord inbox
  subscriber still runs.
- Accepts `{ dryRun: true }` so you can prove routing without a wake.

## Example prompts

> Build an inbox handler for `{my-username}+todo@inbox.kody.codes`. For enabled,
> authenticated senders, store a one-line summary. For `+patch`, brief my agent
> with the thread. Return `{ handled: false }` for unrelated tags. Add and run a
> `dryRun` check without waking anyone.

## What you see

Read stored messages in **Email**, approvals in **Waiting**, and actual handler
runs in **Activity**. Use the package's **Triggers** tab to inspect sender
rules.

## Where to go next

- [Wake your agent](./wake-your-agent.md) - pick MCP Events, a webhook POST, or
  email wake from what the agent's client supports.
- [Email primitives](../use/email-primitives.md) - addressing, plus-tags,
  quotas, `emailSend` / `emailReply`. `emailReply` will not answer quarantined
  mail until you release it.
- [Subscriptions and events](./package-subscriptions.md) - payload shape and
  synthetic dispatch.
- [Email and memories](./first-win.md) - optional welcome-email loop. That
  playbook does not create packages.
- [Purchase thanks](./purchase-thanks.md) - the event sibling on the same
  homepage row.
