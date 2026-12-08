---
title: Kody weekly: Merge requests for packages, apps act as publishers
date: 2026-12-04
description: Protected main with merge requests, apps that act as their publisher, runs that stay on your machines, plus 5 more features and many fixes.
order: 1
category: updates
---

Here is what shipped in Kody from November 28 to December 4, 2026. This week is
about trust and control: package changes get a review before they publish, apps
act as the person who published them, and your runs stay on your own machines.
Several changes need action: see Breaking changes below.

## Review package changes with protected main and merge requests

### What shipped

Published packages now have a protected `main`. Pushes to a protected `main` are
refused with guidance to push a branch, and changes land through a lightweight
merge request instead. You can open, list, show, merge, or reject a request with
`kody package mr` or from the website, where each request shows a diff of what
is live against the merge result. Saving or publishing a protected package from
a repo session opens a merge request instead of publishing. A merge publishes as
the person who merged it, and codemods go through the same flow, so they can no
longer publish past a package lock. The waiting queue lists a merge-request card
only for packages with an open request you can merge, and website Merge on a
locked package publishes the merged commit and closes the request, or says why
the publish failed.

### Why it matters

A package that runs your automations or serves your app should not change
because someone pushed straight to `main`. Now every change to a protected
package gets a real review, and the person who approves it is the person it
publishes as.

### Example

```sh
git push origin my-fix
kody package mr open my-package-id --branch my-fix --title "Fix the export"
kody package mr list my-package-id
```

Docs: [Package authoring](https://kody.codes/docs/package-authoring) · PRs:
[#5737](https://github.com/kody-hq/kody/pull/5737),
[#5807](https://github.com/kody-hq/kody/pull/5807),
[#5860](https://github.com/kody-hq/kody/pull/5860),
[#5866](https://github.com/kody-hq/kody/pull/5866)

## Every package app acts as its publisher

### What shipped

Profiles are on for everyone, with no opt-in. Every package app now runs through
a profile derived from the person who last published it, and the Owner's "runs
as" pick is gone: nobody chooses who an app acts as. Every publish builds the
app's profile, and if the app needs access its publisher does not hold, the
publish fails and names what is missing instead of leaving the app broken. When
a call from an app is denied, the org owner gets a waiting item listing the
calls denied over the last 7 days and what to do: approve the app's access, or
publish it again as the person it should act as.

### Why it matters

An app carries only what it touches, not a person's full access, and there is
one clear answer to "who is this app acting as?". When something is missing, you
find out at publish time or from a waiting item, not from a page full of denied
calls.

### Example

1. Publish your app as the person it should act as.
2. If the publish names missing access, grant it to that person or remove the
   need from the app.
3. Watch the waiting queue for an "app call denied" item, and follow its steps.

Docs: [Profiles](https://kody.codes/docs/profiles) · PRs:
[#5694](https://github.com/kody-hq/kody/pull/5694),
[#5689](https://github.com/kody-hq/kody/pull/5689),
[#5688](https://github.com/kody-hq/kody/pull/5688)

## Your runs stay on your machines by default

### What shipped

Automations, webhook deliveries, workflow steps, nested `execute` calls, and
publish builds with no placement set now follow the acting person's stored
execution-context chain instead of dropping to Kody cloud. Explicit pins and
overrides behave as before, and when every context in the chain is offline or
busy, the run falls back to cloud right away instead of queueing. Workspace
Overview and Activity now show whether each top-level run finished on Kody
cloud, on a specific execution context, or through `kody execute --local`. Runs
on contexts and `--local` also got faster: package graphs are revalidated by
revision instead of re-downloaded, `kody execute --local` gets a disk cache, and
each run shares one write lease instead of paying for each hop.

### Why it matters

If you set up an execution context, you expect your work to run there. Now it
does without pinning every automation, and you can see where each run happened.

### Example

Pin an automation to Kody cloud when you want it there:

```json
{ "context": "cloud" }
```

Docs:
[Execution contexts: The chain and cloud fallback](https://kody.codes/docs/execution-contexts#the-chain-and-cloud-fallback)
· PRs: [#5742](https://github.com/kody-hq/kody/pull/5742),
[#5782](https://github.com/kody-hq/kody/pull/5782),
[#5803](https://github.com/kody-hq/kody/pull/5803)

## Your agent can open a hosted app in its own browser

### What shipped

`appOpenLink` is the browser sibling of `appFetch`, in MCP, `execute`, the Open
API (`POST /v1/apps/open-link`), and the CLI (`kody app open-link`). With only a
token or profile, an agent gets a signed, single-use link valid for five
minutes, bound to one app on one exact host. The visit runs through the same
authorization and "Run as me" consent a browser visit does, on `kody.run` hosts,
path mounts, and verified custom domains. `appFetch` also reports redirects: the
final `url`, every hop, and a manual mode that hands back the 3xx and its
`Location`.

### Why it matters

Agents that test or screenshot an app needed a person signed in to Kody in the
browser first. Now the agent opens the app itself, with your access and your
consent, and can confirm that a form save redirected where it should.

### Example

```sh
kody app open-link @acme/board /cards
```

To check where a form post redirects, call `appFetch` with `redirect` set to
`manual`:

```json
{
	"app": "@acme/board",
	"path": "/cards",
	"method": "POST",
	"redirect": "manual"
}
```

Docs:
[Using apps as an agent](https://kody.codes/docs/agent-apps#open-an-app-in-your-browser)
· PRs: [#5627](https://github.com/kody-hq/kody/pull/5627),
[#5632](https://github.com/kody-hq/kody/pull/5632),
[#5792](https://github.com/kody-hq/kody/pull/5792)

## See what changed before you re-approve a package

### What shipped

The capability approval page now starts with "What changed since you last
approved" (or "First approval"). It lists added, removed, and changed
capabilities, credential grants and needs, allowed hosts, and app access, and
marks additions as New. Commits and ids sit in a collapsed Details section. The
old version keeps serving while you decide.

### Why it matters

Re-approving a newer version of an internet-visible package meant reading the
full capability set and guessing what was new. Now you review only the change.

### Example

1. Publish a new version that adds a credential need or an allowed host.
2. Open the approval from your waiting queue.
3. Read the New items under "What changed since you last approved", then approve
   or decline.

Docs: [Package apps](https://kody.codes/docs/package-apps) · PRs:
[#5850](https://github.com/kody-hq/kody/pull/5850)

## Choose which notifications reach you, and where

### What shipped

A new Notifications page on your Account decides which notifications reach you
on each channel: Email, App, Browser, and Agent. Browser notifications use real
web push, with a per-device switch. Every send path honors your choices, and
account and security notices (codes, reset links) can never be routed to an
agent.

### Why it matters

You could opt out of tips and the newsletter, and that was it. Now you can turn
off what you do not need, get the rest where you want it, and keep agents out of
security mail.

### Example

1. Open Account, then Notifications.
2. Turn on Browser for the kinds you want as push notifications, and allow
   notifications on this device.
3. Turn off Agent for anything your agent should not hear about.

PRs: [#5780](https://github.com/kody-hq/kody/pull/5780)

## All-or-nothing and read-only package storage

### What shipped

`packageStorage().sqlBatch()` takes up to 50 statements and runs them in one
transaction: if any one fails, every write rolls back, and you get one result
per statement, in order. A package app that only reads its storage can use
`readOnlyPackageStorage()` from `kody:runtime`, which offers `get`, `list`, and
`sql` on the same bucket, and its approval page offers read instead of read and
write. `storage.sql` also runs read-only `WITH ... SELECT` queries without write
access.

### Why it matters

Multi-step writes no longer leave half-applied state behind, and an app that
only reads data no longer asks owners for write access it never uses.

### Example

```ts
import { packageStorage } from 'kody:runtime'

const results = await packageStorage().sqlBatch([
	{ query: 'INSERT INTO orders (id, total) VALUES (?, ?)', params: ['o1', 42] },
	{ query: 'UPDATE stock SET count = count - 1 WHERE sku = ?', params: ['s1'] },
])
```

Docs: [Package apps](https://kody.codes/docs/package-apps) · PRs:
[#5826](https://github.com/kody-hq/kody/pull/5826),
[#5783](https://github.com/kody-hq/kody/pull/5783),
[#5740](https://github.com/kody-hq/kody/pull/5740)

## Verify webhooks from more providers

### What shipped

Package webhooks gained two verification options. The `url.form-sorted`
`signedPayload` mode verifies providers that sign the full request URL followed
by the form fields sorted by name (Twilio style), with the existing HMAC
algorithms. The `oidc-jwt` verification type checks an OIDC-signed push (such as
a Pub/Sub push with an OIDC token) against the issuer's keys, then issuer,
audience, expiry, and an optional email, before any package code runs. Webhook
secrets are now credential needs, visible in package credential settings and
Approve, and outbound `sign()` can reproduce the same messages. Webhook URLs a
package no longer declares show up in package settings under "No longer
declared" with a Remove button, and `webhookEndpointDelete` removes them from
code.

### Why it matters

Providers that sign this way could only be accepted with a URL secret. Now Kody
rejects unsigned or forged deliveries for them before your code runs.

### Example

```json
{
	"name": "pubsub-push",
	"export": "./handle-pubsub-push",
	"verification": {
		"type": "oidc-jwt",
		"issuer": "https://accounts.google.com",
		"jwksUrl": "https://www.googleapis.com/oauth2/v3/certs",
		"audience": "https://hooks.example.com/acme-pubsub-push",
		"email": "pubsub-push@acme-project.iam.gserviceaccount.com"
	}
}
```

Set `email` to the push subscription's service account. Google signs tokens for
every service account with whatever audience it asks for, so without `email` a
token minted for someone else's service account passes too.

Docs: [Triggers](https://kody.codes/docs/triggers) ·
[Credentials: Webhook verification](https://kody.codes/docs/credentials#webhook-verification)
· PRs: [#5830](https://github.com/kody-hq/kody/pull/5830),
[#5784](https://github.com/kody-hq/kody/pull/5784),
[#5847](https://github.com/kody-hq/kody/pull/5847),
[#5670](https://github.com/kody-hq/kody/pull/5670)

## More updates

- **Dashboard:** Adds an Apps rail of your most recently updated apps to
  Workspace Overview, and a storage meter to every Files location, with exact
  figures on hover. ([#5855](https://github.com/kody-hq/kody/pull/5855),
  [#5857](https://github.com/kody-hq/kody/pull/5857))

- **Dashboard:** Adds one keyboard layer: press `?` anywhere to see every
  shortcut, `/` focuses search, and `G` then a key jumps between pages. The
  video player answers standard media keys.
  ([#5735](https://github.com/kody-hq/kody/pull/5735))

- **MCP:** Makes ranked search return in roughly one second instead of 3 to 6
  seconds, with faster repeats.
  ([#5745](https://github.com/kody-hq/kody/pull/5745),
  [#5763](https://github.com/kody-hq/kody/pull/5763),
  [#5768](https://github.com/kody-hq/kody/pull/5768),
  [#5759](https://github.com/kody-hq/kody/pull/5759))
- **Apps:** Supports year-long caching for hashed assets under `"immutable"`
  prefixes in `kody.app.assets`, and custom domains for private apps with the
  same sign-in and access checks as the `kody.run` host.
  ([docs](https://kody.codes/docs/package-apps),
  [#5827](https://github.com/kody-hq/kody/pull/5827),
  [#5750](https://github.com/kody-hq/kody/pull/5750))
- **Orgs:** Lets you restore your own deleted account by signing back in inside
  the restore window. ([#5652](https://github.com/kody-hq/kody/pull/5652))
- **Billing:** Adds `billingCheckoutLink`, a link your agent can hand someone to
  start Pro checkout with any running sale or promo code applied, and
  `billingManageLink` for orgs already on a paid plan.
  ([docs](https://kody.codes/docs/organizations),
  [#5619](https://github.com/kody-hq/kody/pull/5619),
  [#5621](https://github.com/kody-hq/kody/pull/5621))
- **Dashboard:** Shows an agent's cursor and fades its edits in when it changes
  a collaborative file you have open, and lets Files columns resize one at a
  time like Finder. ([#5570](https://github.com/kody-hq/kody/pull/5570),
  [#5734](https://github.com/kody-hq/kody/pull/5734))
- **Orgs:** Adds opt-in session analytics, off by default, that keeps counts
  only and never what agents sent; turning it off deletes everything.
  ([#5623](https://github.com/kody-hq/kody/pull/5623))
- Plus smaller changes, including pages that arrive laid out instead of shifting
  ([#5806](https://github.com/kody-hq/kody/pull/5806)), execution context detail
  pages ([#5776](https://github.com/kody-hq/kody/pull/5776)), `--params-file` in
  the CLI ([#5708](https://github.com/kody-hq/kody/pull/5708)), graded package
  security audits ([#5706](https://github.com/kody-hq/kody/pull/5706)), and
  renaming OAuth connections and MCP servers in place
  ([#5647](https://github.com/kody-hq/kody/pull/5647)). See the
  [full release list](https://github.com/kody-hq/kody/releases).

## Fixes

- **Packages:** Fixes prebuilt apps a few megabytes in size failing under
  `kody dev serve` and on the cloud publish path.
  ([#5838](https://github.com/kody-hq/kody/pull/5838),
  [#5854](https://github.com/kody-hq/kody/pull/5854),
  [#5876](https://github.com/kody-hq/kody/pull/5876),
  [#5845](https://github.com/kody-hq/kody/pull/5845))
- **Packages:** Fixes publishes that clone too much or exceed the snapshot limit
  dying without a reason; they now name the largest files.
  ([docs](https://kody.codes/docs/publish-large-packages),
  [#5708](https://github.com/kody-hq/kody/pull/5708),
  [#5709](https://github.com/kody-hq/kody/pull/5709),
  [#5679](https://github.com/kody-hq/kody/pull/5679))
- **Packages:** Fixes a publish held for approval reading as live, and a plain
  `git push` to the Kody git remote not publishing on the next pass.
  ([#5620](https://github.com/kody-hq/kody/pull/5620),
  [#5798](https://github.com/kody-hq/kody/pull/5798))
- **Email:** Fixes schedules, webhooks, and inbound email in team orgs failing
  to send email with "Account email is not verified".
  ([#5716](https://github.com/kody-hq/kody/pull/5716))
- **Execute:** Fixes credential mappings and `packageStorage()` behaving
  differently on execution-context and local runs than on cloud.
  ([#5787](https://github.com/kody-hq/kody/pull/5787),
  [#5794](https://github.com/kody-hq/kody/pull/5794),
  [#5801](https://github.com/kody-hq/kody/pull/5801))
- **MCP:** Fixes "Unknown MCP tool" after a server restart, MCP event callbacks
  not delivering, and servers that skip the version probe connecting with zero
  tools. ([#5663](https://github.com/kody-hq/kody/pull/5663),
  [#5790](https://github.com/kody-hq/kody/pull/5790),
  [#5733](https://github.com/kody-hq/kody/pull/5733))
- **Apps:** Fixes app sign-in on verified custom hostnames other than the first
  one, and realtime hooks failing for team-org apps.
  ([#5852](https://github.com/kody-hq/kody/pull/5852),
  [#5667](https://github.com/kody-hq/kody/pull/5667))
- **CLI:** Fixes `kody dev` truncating crashes to one line, `--target mock` not
  serving the app's client module, and `kody app check` reporting a blocked
  accessibility audit as "None found".
  ([#5870](https://github.com/kody-hq/kody/pull/5870),
  [#5869](https://github.com/kody-hq/kody/pull/5869),
  [#5862](https://github.com/kody-hq/kody/pull/5862))

## Breaking changes

- **Packages:** Pushes to a protected `main` are refused, and `packageSave` and
  `repoPublishSession` on a protected package open a merge request instead of
  publishing. **Action:** push a branch and open a merge request with
  `kody package mr open`. ([docs](https://kody.codes/docs/package-authoring),
  [#5737](https://github.com/kody-hq/kody/pull/5737))
- **Apps:** An app whose Owner picked someone other than its publisher now acts
  as its publisher, and an app with no recorded publisher fails closed.
  `packageAppRunsAsSet` and `packageAppRunsAsGet` are removed. **Action:**
  publish the app again as the person it should act as.
  ([docs](https://kody.codes/docs/profiles),
  [#5689](https://github.com/kody-hq/kody/pull/5689),
  [#5694](https://github.com/kody-hq/kody/pull/5694))
- **Execute:** Automations, webhooks, workflow steps, nested `execute`, and
  publish builds with no placement set follow your execution-context chain
  instead of Kody cloud. **Action:** pin `{ "context": "cloud" }` on anything
  that must run on Kody cloud.
  ([docs](https://kody.codes/docs/execution-contexts#the-chain-and-cloud-fallback),
  [#5742](https://github.com/kody-hq/kody/pull/5742))
- **Platform:** Read-only and admin capabilities reject unknown input fields and
  name the closest known one. **Action:** remove the field or use the suggested
  name. Write capabilities follow on 2026-12-14.
  ([#5661](https://github.com/kody-hq/kody/pull/5661))
- **Automations:** A workflow step that fails after an external write now fails
  once instead of retrying. **Action:** set `safeToRepeat: true` on
  `workflows.create` for steps that are safe to rerun.
  ([#5804](https://github.com/kody-hq/kody/pull/5804))
- **Packages:** A held publish returns `status: "held_for_approval"` with no
  `published_commit`, and `kody package publish` exits 1 for it. **Action:**
  read the status in scripts that treated every non-error result as live.
  ([#5620](https://github.com/kody-hq/kody/pull/5620))
- **CLI:** `kody package publish --build local` from CLI 3.65.0 or older is
  rejected, and execution contexts on those versions stop receiving context
  publish builds. **Action:** update `@kodycodes/cli`, including on your
  contexts. ([#5844](https://github.com/kody-hq/kody/pull/5844))
- **Apps:** Realtime member sockets close with code 1008 when the visit that
  opened them loses access. **Action:** reconnect on close.
  ([#5633](https://github.com/kody-hq/kody/pull/5633))

## Try it

- Push a branch to one of your packages and open a merge request with
  `kody package mr open`, as described in
  [Package authoring](https://kody.codes/docs/package-authoring).
- Ask your agent to open one of your apps with `appOpenLink`, following
  [Using apps as an agent](https://kody.codes/docs/agent-apps).

Questions or feedback? Join us on the
[Kody Discord](https://kcd.im/kody-discord).
