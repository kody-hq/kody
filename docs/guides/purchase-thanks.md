---
id: purchase_thanks
title: Purchase thanks
summary:
  Homepage event example: a verified purchase becomes a fact your factory
  already knows, and a package drafts a thank-you without anyone typing.
  Load this when someone asks how Purchase thanks works or how to react to
  an event Kody (or a package you own) already emitted.
category: platform
---

# Purchase thanks

On a verified Stripe purchase, create a thank-you draft for the buyer, never
send it. Search Community for `stripe-purchase-thanks`, or use the two ingress
designs below.

Use [Inbound webhooks](../use/webhooks.md) for vendor delivery,
[Subscriptions](./package-subscriptions.md) for a verified event you own, and
[Gmail drafts without send](./locked-gmail-drafts.md) to lock Gmail to drafts.

## Two honest shapes

**One package, vendor ingress.** Stripe POSTs `checkout.session.completed`. The
handler fetch-back verifies the event id (the body is untrusted; only `id` is
used), keeps successful paid checkouts, and calls `thankPurchase`. That is the
Community example.

```ts
import handleStripeWebhook from 'kody:@you/stripe-purchase-thanks/handle-stripe-webhook'

export default async function main() {
	return await handleStripeWebhook({
		request: { json: { id: 'evt_1ABC', type: 'checkout.session.completed' } },
	})
}
```

**Two packages, an owned topic.** The Stripe (or commerce) package verifies the
payment, then emits. The thanks package subscribes. Other packages can listen
without sharing the webhook secret.

```ts
import { events } from 'kody:runtime'

await events.dispatch({
	topic: '@you/purchase.completed',
	idempotencyKey: `stripe:checkout:${eventId}`,
	payload: {
		eventId,
		product: 'Kody Standard',
		customerEmail: 'ada@example.com',
	},
})
```

```json
{
	"name": "@you/purchase-thanks",
	"kody": {
		"subscriptions": {
			"@you/purchase.completed": {
				"handler": "./src/on-purchase-completed.ts",
				"description": "Draft a thank-you after a verified purchase."
			}
		}
	}
}
```

Emit from any of the commerce package's code: a job, export, subscription
handler, webhook handler, or app, including an export you call from `execute`.
An ad hoc `execute` snippet outside any package cannot emit. Payloads are JSON
objects capped at 64 KiB. Store Gmail threads and draft ids in
`packageStorage()` and emit a reference when the thank-you record is large.

## Package shape

The thank-you export is the part you replay from chat after a payment is already
verified:

```ts
import { thankPurchase } from 'kody:@you/stripe-purchase-thanks/thank-purchase'

export default async function main() {
	return await thankPurchase({
		eventId: 'evt_1ABC',
		amount: 1200,
		currency: 'usd',
		product: 'Kody Standard',
		customerName: 'Ada',
		customerEmail: 'ada@example.com',
		livemode: true,
	})
}
```

Rules that keep this safe:

- Fetch-back verify. Do not trust the webhook JSON beyond the event id.
- Draft. Do not send. If the Google token can send, lock the published package
  and the integration so execute cannot widen it. See
  [Gmail drafts without send](./locked-gmail-drafts.md).
- Keep money alerts in a separate package; search Community for `stripe-alerts`.
- Never log customer email, checkout session ids, or receipt URLs in public
  channels.
- After publish, smoke-test the webhook export with a dry-run payload, or replay
  `thankPurchase` on facts you already verified. For the owned-topic shape, use
  `packageSubscriptionDispatch`.

## Example prompts

> Fork or build a purchase-thanks package. Connect my Stripe checkout, verify
> the purchase, and exercise one read-only or dry-run preview. Show which Gmail
> thread it picked and the draft ID. Keep Gmail drafts-only. Do not change
> another owner's live webhook.

## What you see

Use **Activity** for the invocation, **Gmail** to review the draft, and package
storage for dedupe and private references rather than posting buyer data in
notifications.

## Where to go next

- [Subscriptions and events](./package-subscriptions.md) - `kody.emits`,
  `events.dispatch`, filters, synthetic dispatch.
- [Inbound webhooks](../use/webhooks.md) - Stripe signature windows and mint /
  rotate.
- [Gmail drafts without send](./locked-gmail-drafts.md) - lock the package so a
  later agent cannot send.
- [Flake Hunter](./flake-hunter.md) - the cron sibling on the same homepage row.
