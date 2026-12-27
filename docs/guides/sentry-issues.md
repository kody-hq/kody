---
id: sentry_issues
title: Sentry Issues
summary:
  Homepage webhook example: a package-owned inbound URL that accepts a Sentry
  issue POST, verifies HMAC on the platform, and starts triage without a model
  in the request path. Load this when someone asks how Sentry Issues works or
  how to hang a vendor webhook on a package they own.
category: platform
---

# Sentry Issues

Verify a Sentry webhook and dispatch the new issue to a package export. Search
Community for `sentry-triage` to reuse a handler. See
[Inbound webhooks](../use/webhooks.md) for HMAC, minting, and rotation.

## The knock

A new issue in a configured Sentry project POSTs to a minted URL. Kody verifies
the HMAC against a named secret, then invokes the package export declared on
that webhook. Fast skips stay synchronous. Durable triage (Discord status, Seer
RCA, waking an agent) is extra work the package chooses to stage after the ack.

The example can wake an agent per issue, keeps one Discord status message per
issue, and never auto-spawns Cursor from the webhook path. Cole may spawn Cursor
later when isolated repo work is the right tool. Your fork can stop at "verify,
store, notify" if you do not want an agent in the loop. Either way the package,
not a model, receives every delivery; an agent wakes only when the package
decides to stage that work.

Sentry event text is untrusted data. Treat titles, breadcrumbs, and request
bodies as attacker-controlled.

## Package shape

Declare the webhook in `package.json#kody.webhooks`. One name binds one export.
Follow the setup steps below to register the URL with Sentry and enable
deliveries.

```json
{
	"name": "@you/sentry-triage",
	"exports": {
		"./handle-sentry-webhook": "./src/handle-sentry-webhook.ts"
	},
	"kody": {
		"webhooks": [
			{
				"name": "sentry",
				"export": "./handle-sentry-webhook",
				"responseMode": "ack",
				"verification": {
					"type": "hmac-sha256",
					"header": "sentry-hook-signature",
					"secretName": "sentryWebhookSecret",
					"encoding": "hex"
				}
			}
		]
	}
}
```

The handler sees the validated request, not a chat transcript:

```ts
export default async function handleSentryWebhook(input: {
	request: { json?: Record<string, unknown> }
}) {
	const action = input.request.json?.action
	const issue = (
		input.request.json?.data as { issue?: { id?: string; title?: string } }
	)?.issue
	if (!issue?.id) return { ok: true, skipped: 'no-issue' }
	// Stage durable work; ack stays fast.
	return { ok: true, issueId: issue.id, action }
}
```

Setup, in order:

1. Save the signing secret with `secretSet` under `sentryWebhookSecret`. The
   platform resolves it at delivery time. Do not paste the value into chat.
2. Publish the package.
3. Mint with `webhookUrlMint` (`kody_id` + `webhookName: "sentry"`). The
   [mint response includes a `handle`, `url_host`, and `approval_url`, but not the URL or its secret](../../packages/worker/src/mcp/capabilities/webhooks/webhook-capabilities.node.test.ts#L269-L276).
4. For Sentry, the owner copies the URL from the package settings page
   (`/@<username>/<packageKodyId>/settings#webhooks`) and pastes it into the
   Sentry internal integration.
5. Open the `approval_url` and click **Approve** to enable deliveries. See
   [Inbound webhooks](../use/webhooks.md) for registration and approval.
6. Smoke-test before you trust production: send yourself one delivery, or invoke
   the export from `execute` with a `kodyDryRun` payload.

The example handler acknowledges quickly, stages the full body in
`packageStorage()`, and dispatches `./process-sentry-webhook` through
`workflows.create` with a bounded `{ payloadKey, issueId, resource, action }`
object. A late, large Sentry POST does not have to finish triage inside the
webhook budget.

Rotate, reveal, and the cross-package index live on the package settings
**Webhooks** section and `/@<slug>/-/webhooks`. The rotate overlap window is in
[Inbound webhooks](../use/webhooks.md).

## Example prompts

> Fork a Sentry triage package and run `./adapt` first. Set my project filters,
> channel, and Keys. Dry-run `action: "created"` with a representative issue and
> `kodyDryRun: true`; show the routing result without waking anyone.

## What you see

Check status on **Webhooks**, invocations in **Activity**, and the triage
message on the configured channel. Mint, rotate, or revoke URLs from the
package's **Webhooks** controls.

## Where to go next

- [Inbound webhooks](../use/webhooks.md) - HMAC, replay windows, mint/rotate,
  trusted clients.
- [Jobs, workflows, and webhooks](./triggers.md) - when a webhook is the right
  door versus a cron or a subscription.
- [Agent inbox](./agent-inbox.md) - the email sibling on the same homepage row.
- [Package authoring](./package-authoring.md) - README Intent, AGENTS.md, and
  publish checks.
