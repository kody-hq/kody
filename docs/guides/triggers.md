---
id: triggers
title: Jobs, workflows, and webhooks
summary:
  How work runs when nobody is in the chat. Package-owned jobs for recurring
  schedules, workflows for deferred or long one-shot runs, inbound webhooks for
  provider events, subscriptions for events inside Kody, and the inbox: which
  to pick, how each is declared, and how to test one safely before enabling it.
  Load this when someone asks how to run something later, on a schedule, or when
  a provider knocks.
category: platform
---

# Jobs, workflows, and webhooks

Each trigger runs a package you own, with no model in the loop.

| You want to run…                                      | Use                    |
| ----------------------------------------------------- | ---------------------- |
| The same thing on a schedule                          | a **job**              |
| One thing later, or something longer than a request   | a **workflow**         |
| Something when Sentry, GitHub, Stripe, or a CLI POSTs | an inbound **webhook** |
| Something when Kody itself emits an event             | a **subscription**     |

Prefer the event that describes the moment (webhook or subscription); use a
schedule when no event exists. Test before enabling
([Choosing well](#choosing-well)).

> [!WATCH] https://www.youtube.com/watch?v=Atn8dO_ZGs0 Watch: Kody triggers by
> example: schedules, webhooks, email, and events

Also:
[Stripe webhook after a domain rename](https://www.youtube.com/watch?v=o5L5OprLhBg),
[automation from an INTENT.md](https://www.youtube.com/watch?v=OZKDO9Pzmo0),
[packages and credentials](https://www.youtube.com/watch?v=YlbJd-amFoQ).

## Jobs: recurring schedules that travel with the package

```json
{
	"kody": {
		"jobs": {
			"daily-digest": {
				"entry": "./src/daily-digest.ts",
				"schedule": { "type": "cron", "expression": "0 8 * * *" },
				"timezone": "America/Denver",
				"enabled": false
			}
		}
	}
}
```

- The entry is a package-local module whose default export receives the job's
  `params` (set with `jobUpdate`) as its first argument, usually a thin wrapper
  that calls an export and mails only when there is news.
- Publish with `"enabled": false`, run the wrapper once from `execute` with the
  job's `params` (or `kody dev job <name>`, which passes none), then enable.
- Runs get a job-scoped scratch bucket; cursors and shared state go in
  `packageStorage()`.
- `jobUpdate` changes schedule, timezone, enabled, params and `expires_at`;
  `jobRunNow` fires one run. Name and source change in the repo.
- An off job carries `disabled_reason` (the `jobUpdate` `reason`, or expiry, an
  uncomputable schedule, or its creator leaving the org), shown as **Why it is
  off** and cleared on re-enable.
- `enablementEnable` on a cron trigger also turns the job on if you hold
  `job:write`; otherwise the result's `job` says `state: "left_off"`,
  `missing_permission: "job:write"` (ask an Owner).

Jobs belong to a package, not an integration or MCP connection. Runs:
`/@<slug>/-/jobs`. Details:
[Package-owned jobs](../use/packages.md#package-owned-jobs).

**Usage** warns when scheduled jobs could spend the remaining credits or reach
the monthly cap within 24 hours. With zero credits and auto-refill off, jobs
marked **Hourly limit** skip scheduled starts less than an hour apart. The
[scheduler](../../packages/worker/src/jobs/cron-credits.ts) keeps the original
schedule so it can resume at the next slot after a refill.

If **Jobs** shows an inactivity warning for a package, a
[workspace owner](../../packages/worker/src/jobs/idle-job-controls.ts) can
choose **Keep running** before the pause or **Resume jobs** afterward.

## Workflows: deferred and durable one-shot work

Use a workflow instead of `execute` for work that runs **later** (`runAt`),
**longer** than execute's ~90 second budget (longer sandbox per step), or
**once** (`idempotencyKey` returns the existing run).

```ts
import { workflows } from 'kody:runtime'

export default async function main() {
	return await workflows.create({
		exportName: './rebuild-index',
		runAt: new Date(Date.now() + 15 * 60_000),
		idempotencyKey: 'rebuild-index:2026-09-08',
		params: {},
	})
}
```

Pass `code` (a module string) or `exportName`. `workflowRunList`,
`workflowRunCancel`, and `/@<slug>/-/workflows` (unnamed runs show as
`inline-code` with the key as subtitle). Recurring work is a job, not a
self-rescheduling workflow. Reference: [Workflows](../use/workflows.md).

## Inbound webhooks: the external HTTP knock

A webhook gives a package a credentialed ingress URL; Kody dispatches validated
requests to the bound export.

1. **Declare** in `package.json#kody.webhooks`: `name`, `export`, and
   `verification`. Use HMAC when the sender signs with a shared secret,
   `oidc-jwt` (issuer, JWKS URL, audience, and sender pin) for signed bearer
   tokens, or `{ "type": "url-secret" }` when it cannot sign. For OIDC, prefer
   `sub` or pin `email` if the issuer provides it. New or changed OIDC
   verification requires a sender pin. HMAC and `oidc-jwt` never fall back to
   the URL secret. See [signing presets](../use/webhooks.md#signing-presets).
   Omit `secretName` for GitHub-style hooks (mint stores package-owned HMAC);
   set it for provider-issued secrets (Sentry, Stripe) stored with `secretSet`.
   URL ownership quizzes (X CRC, WebSub, Meta, Slack) declare `challenge`. One
   name binds one export.
2. **Mint and apply.** `webhookUrlMint` returns a `handle` and `approval_url`,
   never the URL. `webhookUrlApply` registers it (`type: "http"` with
   `{{webhookUrl}}` after the owner approves at `/connect/webhook-apply`; GitHub
   repo hooks use the Hooks API with `{{webhookSecret}}` in `config.secret`).
   Otherwise the owner copies the URL from the package settings Webhooks section
   (`/@<username>/<packageKodyId>/settings`): reveal, rotate (old URL lives 24
   hours or until the new URL's first accepted delivery), disable, enable.
   `/@<slug>/-/webhooks` lists all.
3. **Approve.** Until a person approves, deliveries get 409 `enablement_not_on`
   with the link.

Default 60 deliveries per minute per webhook (max 600). Body-only HMAC is
replayable unless you opt into a timestamp window or delivery-id header.
Contract: [Inbound webhooks](../use/webhooks.md).

## Subscriptions: events from inside Kody

For inbox mail, repo pushes, run errors, auth failures and other Kody events,
declare a handler in `package.json#kody.subscriptions`; smoke it after publish
with `packageSubscriptionDispatch`. Topics and payloads:
[Subscriptions and events](./package-subscriptions.md).

## The inbox is a trigger too

Mail to the account address is stored and emits `email.message.received`, so
anything that can send email can trigger a package. `emailSend` mails only the
account's own address, which is how jobs report back
([Email primitives](../use/email-primitives.md)).

## Turning triggers on in an org

In an org, a trigger runs only for people who turned it on, as them (access,
bill, audit). Publishing never turns anything on.

- **Approve** turns triggers on with their credentials.
  `credentialMappingPropose` builds the link (`triggers` to map, `enable` for no
  mapping). After you approve, that agent may switch back to a value it proposed
  and you approved with `credentialTriggerPickSet`, nothing else.
- **`enablementEnable`** turns on a cron job (also its `enabled` flag and next
  tick) or subscription topic; needs execute access. A webhook's first turn-on
  goes through Approve (refused with the link). Pass `endpointId` when a name
  has several live URLs. One live enablement per URL, so a second person's
  Approve is refused.
- **Re-enable.** `enablementDisable` turns one off (webhooks then answer 404).
  The enabler can re-enable without Approve while URL, credential picks, apply
  destination, package capabilities and credential needs are unchanged and the
  scopes are at least as broad; same for inbound-email sender rules
  ([service](../../packages/worker/src/enablements/service.ts)). Otherwise the
  refusal names what changed (rotated or deleted URL, credentials, destination,
  a version asking for more). Approvals before recording began need Approve
  again.
- **Pauses.** Losing access to the package, org or a run credential pauses the
  enablement and drops events; it resumes on the next event. A mapped credential
  that is deleted, loses Use, or no longer fits after a republish also pauses it
  until remapped. Unusable defaults fall through instead.
- `enablementList` (`scope: "mine"`, Owners `scope: "org"`).
- `jobRunNow` does not fire in an org; invoke the wrapper from `execute`.

## Choosing well

- No time the person can name means no schedule; let them ask.
- Test first: the wrapper from `execute`, `packageSubscriptionDispatch`, or
  `webhookSyntheticDispatch` for a minted webhook (not a package `dryRun`
  field). Local:
  [Validate and test before publish](./package-lifecycle.md#validate-and-test-before-publish).
- Notify only when there is news.
- Failures and runs: `/@<slug>/-/activity`.

## Where to go next

- Worked examples: [Flake Hunter](./flake-hunter.md),
  [Sentry Issues](./sentry-issues.md), [Agent inbox](./agent-inbox.md),
  [Purchase thanks](./purchase-thanks.md).
- [How Kody works](./how-kody-works.md): from ad hoc question to a quiet daily
  email.
