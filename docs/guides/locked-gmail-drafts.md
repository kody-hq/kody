---
id: locked_gmail_drafts
title: Gmail drafts without send
summary:
  Google has gmail.send but no drafts-only scope. gmail.compose can manage
  drafts and send. Publish a drafts-only package, lock it, then resourceLock the
  connection so execute cannot use the token.
category: platform
image: /images/kody-gmail-drafts-lock.webp
imageAlt:
  Kody locking a sealed envelope with a gold padlock while a paper airplane sits
  tied with a gold ribbon
ogImage: /images/kody-gmail-drafts-lock-og.jpg
---

# Gmail drafts without send

Google's Gmail API has a send-only scope and no drafts-only scope. Creating a
draft requires
[`gmail.compose`](https://developers.google.com/workspace/gmail/api/auth/scopes)
("Manage drafts and send emails") or a wider write grant. The token can send. A
locked Kody package is the grant that cannot.

This is the usual complaint: an assistant should prepare the reply to an invoice
or a support thread and leave it in Drafts. The human opens Gmail, edits, and
sends. OAuth cannot say that. The published export can. The publish lock keeps a
later agent from changing what this package runs, and the integration usage lock
keeps a later agent from handing the token to another package without the
owner's approval
([test](../../packages/worker/src/mcp/capabilities/secrets/resource-lock.node.test.ts)).

> [!WATCH] https://www.youtube.com/watch?v=_EJTrJFLa3g Watch: Make your agent
> safe and autonomous

## What lock does

**Publish lock** protects the default branch and freezes `published_commit`,
including against the five-minute reconcile job. Set `changes: { locked: true }`
with `packageUpdate` and `package:publish`. Owners merge requests or unlock on
the website. This does not narrow Google's token.

**Integration usage lock:**
`resourceLock({ kind: 'integration', name, package_id })` returns `locked` for
the first allowlist; ad hoc and other packages lose use. Additional packages
return `approval_required` and `approval_url` under
`/@<slug>/-/integrations/approve`; wait for the owner. Revoke or unlock at
`/@<slug>/-/integrations/:name`. See
[enforcement](../../packages/worker/src/mcp/capabilities/secrets/resource-lock.node.test.ts),
[MCP locks](./locked-mcp-server.md), and
[Key approval](./credentials.md#package-approval).

## The loop

1. State "Create a draft reply. Never send." in README `## Intent` and the
   export Purpose.
2. [Connect Google](./providers/google.md) with
   `https://www.googleapis.com/auth/gmail.compose` and
   `allowedHosts=gmail.googleapis.com`. Add
   `https://www.googleapis.com/auth/gmail.readonly` only to read the inbox;
   avoid `https://mail.google.com/` and `gmail.modify`.
3. Smoke-test `users.drafts.create` and confirm the draft in Gmail. Do not call
   `users.messages.send` or `users.drafts.send`.
4. Publish a drafts-only package; do not lock a helper fork with send exports.
   After `published_commit` advances, apply both [locks](#what-lock-does) and
   tell the owner how to approve changes.

## Draft-create export

This is the write the package is allowed to perform. Encode an RFC 2822 message
as `raw` and `POST` it to
`https://gmail.googleapis.com/gmail/v1/users/me/drafts`. Never add
`/messages/send` or `/drafts/send`.

```ts
import { createAuthenticatedFetch } from 'kody:runtime'

function toBase64Url(text: string): string {
	const bytes = new TextEncoder().encode(text)
	let binary = ''
	for (const byte of bytes) {
		binary += String.fromCharCode(byte)
	}
	return btoa(binary)
		.replaceAll('+', '-')
		.replaceAll('/', '_')
		.replace(/=+$/g, '')
}

function rfc2822Raw(input: {
	to: string
	subject: string
	body: string
}): string {
	const message = [
		`To: ${input.to}`,
		`Subject: ${input.subject}`,
		'MIME-Version: 1.0',
		'Content-Type: text/plain; charset="UTF-8"',
		'',
		input.body,
	].join('\r\n')
	return toBase64Url(message)
}

/**
 * Create a Gmail draft. Use when the human will review and send in Gmail.
 * Does not send.
 *
 * @param input - Recipients, subject, and plain-text body
 * @returns Gmail draft id
 *
 * @example
 * import createDraft from 'kody:@scope/gmail-drafts/create-draft'
 *
 * const draft = await createDraft({
 *   to: 'billing@acme.example',
 *   subject: 'Re: Invoice 1842',
 *   body: 'Thanks - I will review and reply today.',
 * })
 */
export default async function createDraft(input: {
	to: string
	subject: string
	body: string
}): Promise<{ draftId: string }> {
	const googleFetch = await createAuthenticatedFetch('google')
	const response = await googleFetch(
		'https://gmail.googleapis.com/gmail/v1/users/me/drafts',
		{
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				message: { raw: rfc2822Raw(input) },
			}),
		},
	)
	if (!response.ok) {
		throw new Error(
			`Gmail draft create failed: ${response.status} ${await response.text()}`,
		)
	}
	const data = (await response.json()) as { id?: string }
	if (!data.id) {
		throw new Error('Gmail draft create returned no draft id.')
	}
	return { draftId: data.id }
}
```

A job that drafts overnight follows the same rule: the scheduled wrapper calls
this export only. It does not grow a send path "for convenience."

## Later publishes

Push changes to a topic branch, then open a merge request. The owner reviews and
merges it on the website. Protected changes do not advance the default branch
until the merge completes.

If an agent needs the lock off, it sends the owner to
`/@{username}/{package-name}/settings`. It does not pass `locked: false`.

## Same pattern on other coarse tokens

Use this guide whenever a provider token can do more than the published surface
should. Slack workspace tokens, GitHub PATs with `repo`, and Drive-wide scopes
have the same shape: grant the token you must, publish only the call you mean,
lock so the creature cannot quietly grow.

## When to load this guide

Use this pattern for a token broader than the package needs. For Google's
Testing-status refresh expiry, see [Google setup](./providers/google.md); for
package releases see [publish lock](../use/packages.md#publish-lock).
