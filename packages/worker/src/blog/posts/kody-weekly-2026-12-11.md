---
title: Kody weekly: Collaborative office in Files, shared sign-in
date: 2026-12-11
description: Pages, Presentations, and Workbooks in Files, shared sign-in and account switching, package realtime broadcasts, plus 8 more updates and fixes.
order: 1
category: updates
image: /images/blog/kody-weekly-2026-12-11/pr-6222-1c55be13e187.png
imageAlt: A collaborative Page open in Kody Files showing a remote collaborator caret and name label sitting cleanly above the text line.
---

Here is what shipped in Kody from December 5 to December 11, 2026. This week
brings a collaborative office suite to Files, shared sign-in with multi-account
switching across the CLI, desktop app, and website, realtime broadcasts from
packages, and a broad reliability and security pass. Several changes need
action: see Breaking changes below.

## Pages, Presentations, and Workbooks in Files

### What shipped

Pages, Presentations, and Workbooks join documents in Files, all running on the
same real-time multiplayer editing engine. Pages add templates, backlinks,
nested lists, bulk suggestion review, and Word and Markdown interchange, while
block moves preserve text and comment anchors across browser edits and MCP
writes. Presentations add slide arrangement, reveal editing, private speaker
notes, live audience sync, and PowerPoint export; Workbooks add sheet editing,
formulas, charts, filters, formatting, and XLSX import and export. Live
collaboration keystrokes now relay in single-digit milliseconds instead of
stalling on long documents, presence labels show distinct icons for Kody CLI and
unrecognized agents, collaborator name labels stay above wide tables and fade
after 3 seconds of stillness, and browser tabs show the selected document's
title.

### Why it matters

Teams and agents can collaborate on docs, decks, and spreadsheets inside the
same workspace where their packages, credentials, and automations live, without
moving to a separate tool to edit, present, or export.

### Example

1. Open Files in your workspace and create a new Page, Presentation, or
   Workbook.
2. Share the file with a teammate or let an agent edit it over MCP while you
   watch live presence and carets.
3. For a Presentation, open the presenter view to keep speaker notes private
   while syncing slides to your audience.
4. Export to Word, Markdown, PowerPoint, or XLSX whenever you need to hand a
   copy outside Kody.

PRs: [#6063](https://github.com/kody-hq/kody/pull/6063),
[#6223](https://github.com/kody-hq/kody/pull/6223),
[#6201](https://github.com/kody-hq/kody/pull/6201),
[#6200](https://github.com/kody-hq/kody/pull/6200),
[#6198](https://github.com/kody-hq/kody/pull/6198),
[#6199](https://github.com/kody-hq/kody/pull/6199),
[#6222](https://github.com/kody-hq/kody/pull/6222),
[#6219](https://github.com/kody-hq/kody/pull/6219)

## One sign-in per machine, account switching, and authuser links

### What shipped

The desktop app and the CLI now share sign-in in both directions: `kody login`
can hand its session to the desktop app through **Use CLI login**, and a
signed-in desktop app can approve `kody login`. Both clients hold several
accounts at once, backed by `kody account list`, `kody account use`,
`kody account add`, and a per-command `--account` flag in the CLI; registered
execution contexts stay pinned to the account that registered them. On the
website, the avatar menu adds **Switch account** so you can switch between
signed-in accounts without signing out, and appending
`?authuser=<username or id>` to a Kody link switches automatically to a matching
account already signed in on that browser while quietly ignoring unknown or
stale hints.

### Why it matters

If you use separate personal and work Kody accounts, you no longer have to sign
in twice on the same machine or sign out of the browser every time you follow a
link into another org.

### Example

```sh
kody account add
kody account list
kody account use my-work-account
kody api packageList --account my-personal-account
```

Docs: [Local CLI execute](https://kody.codes/docs/local-execute) · PRs:
[#6194](https://github.com/kody-hq/kody/pull/6194),
[#6160](https://github.com/kody-hq/kody/pull/6160),
[#6220](https://github.com/kody-hq/kody/pull/6220)

## Personal member connections for team OAuth apps

### What shipped

When a team org owner configures a team OAuth app, each member can connect their
own account and land on their own org-pinned credential instead of a permissions
error. Members can reconnect, disconnect, and edit their own connection's name,
allowed hosts, allowed packages, and placement directly from the team org. Org
owners and admins can view a member connection's allowed hosts read-only and
revoke the connection, but they can never use it or see its tokens.

### Why it matters

Team leads configure an OAuth app once, and teammates bring their own accounts
to shared packages and automations without sharing tokens or giving up control
over which hosts and packages their connection allows.

### Example

1. As a team org owner, configure the team OAuth app in Integrations.
2. Have each teammate open the app in the team org and connect their own
   account.
3. Teammates manage their own allowed hosts, allowed packages, and reconnects
   from the same team org page.

Docs: [OAuth (bring your own app)](https://kody.codes/docs/oauth) · PRs:
[#5978](https://github.com/kody-hq/kody/pull/5978),
[#5987](https://github.com/kody-hq/kody/pull/5987)

## Packages can broadcast in realtime, and team events reach members

### What shipped

`realtime` on `kody:runtime` is now available in hosted saved-package exports,
declared `kody.jobs` runs, and subscription handlers, exposing the same
`broadcast`, `emit`, `listSessions`, and `disconnect` methods as app server
code. The host binds every call to the saved package's own app (requiring
`app:read` to list sessions and `app:execute` to send or disconnect); ad hoc
execute and unverified contexts fail closed. Separately, MCP events emitted by a
team org's packages now deliver to every subscribed member of that org who can
read the package at delivery time, up to 50 candidate subscriptions per event.

### Why it matters

Jobs and subscription handlers that update data can refresh open app tabs
immediately instead of waiting for a poll, and team packages can notify every
subscribed teammate who is entitled to see the package.

### Example

```ts
import runtime from 'kody:runtime'

await runtime.realtime.broadcast({
	data: { type: 'records-changed' },
})
```

Docs:
[Package apps: Realtime from package runs](https://kody.codes/docs/package-apps#realtime-from-package-runs)
· [MCP Events](https://kody.codes/docs/mcp-events) · PRs:
[#6080](https://github.com/kody-hq/kody/pull/6080),
[#6074](https://github.com/kody-hq/kody/pull/6074)

## Long-running manual jobs return a pollable run handle

### What shipped

`jobRunNow` (in MCP `api`, Open API `POST /v1/jobs/{id}/run`, `kody:runtime`,
and `kody api jobRunNow`) now defaults to `wait: false` and returns
`{ run_id, status: "in_progress" }` as soon as the run is recorded so you can
poll it with `runGet`. Passing `wait: true` waits up to 45 seconds for a
terminal result and returns the same `in_progress` handle instead of failing
with `internal_error` if the job keeps running. Callers with `job:execute` can
now poll manual runs they started without needing a separate read permission,
manual runs get the full 5-minute budget, and `kody dev job --no-wait` works
against an attached mock dev server.

### Why it matters

Slow jobs used to look like crashes at the deadline even while they finished
cleanly in the background. Agents and scripts now get a run id right away and
can check on long work reliably.

### Example

```sh
kody api jobRunNow --params '{"id":"my-job-id"}'
kody api jobRunNow --params '{"id":"my-job-id","wait":true}'
```

Docs: [Jobs, workflows, and webhooks](https://kody.codes/docs/triggers) · PRs:
[#6068](https://github.com/kody-hq/kody/pull/6068),
[#6075](https://github.com/kody-hq/kody/pull/6075),
[#6078](https://github.com/kody-hq/kody/pull/6078),
[#6004](https://github.com/kody-hq/kody/pull/6004)

## Redirect package pages straight to your hosted app, over HTTPS

### What shipped

App packages have a new opt-in **Package page** redirect setting
(`redirect_page_to_app` in package Settings or `packageUpdate`) that sends
browser visitors on `/@owner/leaf` with a `302` straight to the hosted app (a
verified custom domain if set, otherwise `leaf--owner.kody.run`). Managers still
see the package page with a notice banner, anyone allowed to view the package
can pass `?stay`, and private-source packages with an internet-visible app can
redirect signed-out visitors without exposing package metadata. All hosted
package app hosts (`kody.run`, `*.kody.run`, and verified custom domains) now
redirect plain HTTP with a `301` to HTTPS and send HSTS (`max-age=604800`),
while ACME challenge paths stay exempt. Hosted app handoff and link-error pages
also now match Kody's light and dark styling.

### Why it matters

Sharing `/@owner/leaf` now takes visitors directly into your app instead of a
repository view, and every hosted app URL enforces HTTPS automatically.

### Example

1. Open your app package's **Settings** page and go to **Package page**.
2. Turn on the redirect to your hosted app.
3. Share `/@owner/leaf` with visitors, and append `?stay` whenever you want to
   view the package page yourself.

![Package page for a demo app showing the notice banner that visitors go straight to the hosted app while package managers can still view the page](/images/blog/kody-weekly-2026-12-11/pr-5959-689b88b93ce5.png)

Docs: [Package apps](https://kody.codes/docs/package-apps) · PRs:
[#5959](https://github.com/kody-hq/kody/pull/5959),
[#5972](https://github.com/kody-hq/kody/pull/5972),
[#5884](https://github.com/kody-hq/kody/pull/5884)

## Status page at status.kody.build and replayable webhook failures

### What shipped

The public status page moved to `status.kody.build` (with `status.kody.codes`
redirecting via `308`) and now runs a scheduled canary that imports a real
package with a mapped credential, opening a public **Package execution**
incident after 3 failed checks and resolving after 2 passes. When Kody hits a
platform fault during a webhook-triggered run (such as
`authorization_unavailable`, returning HTTP 503 with `Retry-After: 30`), the
delivery frees its invocation key and parks in the webhook dead-letter queue
instead of saving a permanent denial, so provider redelivery works again without
anything rerunning on its own.

### Why it matters

A status page on its own domain backed by a real execution probe stays reachable
and accurate during an outage, and a platform fault no longer strands webhook
deliveries when you need to redeliver them.

### Example

Check live status at [status.kody.build](https://status.kody.build), or use your
provider's Redeliver action (such as GitHub's Redeliver button) to replay a
webhook delivery that failed with `authorization_unavailable`.

PRs: [#5911](https://github.com/kody-hq/kody/pull/5911),
[#5917](https://github.com/kody-hq/kody/pull/5917),
[#5926](https://github.com/kody-hq/kody/pull/5926),
[#5923](https://github.com/kody-hq/kody/pull/5923)

## More updates

- **Packages:** Builds shared modules once per publish, streams source snapshots
  over the 25 MiB limit in chunks, uploads artifacts in parallel, and serves the
  publish builder from the server so large and local publishes stay fast and
  consistent. ([docs](https://kody.codes/docs/publish-large-packages),
  [#5928](https://github.com/kody-hq/kody/pull/5928),
  [#5991](https://github.com/kody-hq/kody/pull/5991),
  [#5989](https://github.com/kody-hq/kody/pull/5989),
  [#6076](https://github.com/kody-hq/kody/pull/6076),
  [#6022](https://github.com/kody-hq/kody/pull/6022),
  [#6019](https://github.com/kody-hq/kody/pull/6019))
- **Packages:** Fails publish and `kody dev check` up front when a full scan
  proves an app calls an undeclared capability, and keeps entry-file extensions
  so `nodenext` and `node16` ESM packages typecheck cleanly.
  ([#6044](https://github.com/kody-hq/kody/pull/6044),
  [#6183](https://github.com/kody-hq/kody/pull/6183),
  [#6185](https://github.com/kody-hq/kody/pull/6185))
- **Apps:** Moves `kody.appRateLimit` from shared database writes (about 85 ms
  per call) to local token-leased buckets, cuts per-request database round trips
  on package apps, and returns `304` on compressed asset revalidation.
  ([docs](https://kody.codes/docs/package-apps),
  [#5967](https://github.com/kody-hq/kody/pull/5967),
  [#5975](https://github.com/kody-hq/kody/pull/5975),
  [#5996](https://github.com/kody-hq/kody/pull/5996),
  [#5905](https://github.com/kody-hq/kody/pull/5905))
- **Credentials:** Adds near-miss hints when a package credential need fails to
  bind (naming same-named credentials, why they missed, and a one-line fix) and
  points publish and secret errors straight to the matching host-approval link.
  ([docs](https://kody.codes/docs/credentials),
  [#5929](https://github.com/kody-hq/kody/pull/5929),
  [#6187](https://github.com/kody-hq/kody/pull/6187),
  [#6191](https://github.com/kody-hq/kody/pull/6191),
  [#6218](https://github.com/kody-hq/kody/pull/6218))
- **Dashboard:** Speeds up signed-in navigation, cuts homepage JavaScript by
  about 48 KB, collapses large MCP server tool catalogs by default, and lets you
  list and revoke agent-claimed and self-minted profile tokens on the Agents
  page. ([#5899](https://github.com/kody-hq/kody/pull/5899),
  [#6061](https://github.com/kody-hq/kody/pull/6061),
  [#6035](https://github.com/kody-hq/kody/pull/6035),
  [#6127](https://github.com/kody-hq/kody/pull/6127),
  [#6133](https://github.com/kody-hq/kody/pull/6133))
- **MCP:** Cuts MCP event subscription refreshes from 6 round trips to 2 (about
  300 ms faster), indexes guide headings and section excerpts for sharper search
  results, and improves storage and execute resource-limit errors with exact
  bounds and next steps. ([docs](https://kody.codes/docs/mcp-events),
  [#5931](https://github.com/kody-hq/kody/pull/5931),
  [#5932](https://github.com/kody-hq/kody/pull/5932),
  [#5943](https://github.com/kody-hq/kody/pull/5943),
  [#5944](https://github.com/kody-hq/kody/pull/5944),
  [#5907](https://github.com/kody-hq/kody/pull/5907),
  [#5974](https://github.com/kody-hq/kody/pull/5974))
- **CLI:** Accepts scoped package names in `kody package mr`, falls back to the
  cached `kody api` route map when the API is briefly unreachable, and reports
  client version-age telemetry (opt out with `KODY_TELEMETRY=0` or
  `DO_NOT_TRACK=1`). ([#6184](https://github.com/kody-hq/kody/pull/6184),
  [#6033](https://github.com/kody-hq/kody/pull/6033),
  [#5913](https://github.com/kody-hq/kody/pull/5913))
- Plus smaller changes, including a 5-minute budget for subscription handlers on
  both cloud and execution contexts
  ([#6036](https://github.com/kody-hq/kody/pull/6036)), a Merge requests tab on
  package repos ([#5951](https://github.com/kody-hq/kody/pull/5951)), a TanStack
  landing page ([#6053](https://github.com/kody-hq/kody/pull/6053)), clearer
  retry safety on failed hosted runs
  ([#6210](https://github.com/kody-hq/kody/pull/6210)), faster package pages
  ([#6211](https://github.com/kody-hq/kody/pull/6211)), and a docs refresh
  ([#5955](https://github.com/kody-hq/kody/pull/5955),
  [#6227](https://github.com/kody-hq/kody/pull/6227),
  [#6228](https://github.com/kody-hq/kody/pull/6228)). See the
  [full release list](https://github.com/kody-hq/kody/releases).

## Fixes

- **Orgs:** Fixes the permissions rollout that disrupted package execution by
  rolling it back cleanly and restoring previous token, grant, and automation
  behavior. ([#5886](https://github.com/kody-hq/kody/pull/5886),
  [#5900](https://github.com/kody-hq/kody/pull/5900),
  [#5904](https://github.com/kody-hq/kody/pull/5904),
  [#5895](https://github.com/kody-hq/kody/pull/5895))
- **Platform:** Fixes authorization, session, secret-reveal, private-listing,
  and invite-revocation checks across the app, tightens OAuth token and cookie
  handling, and blocks package dependencies from reaching host internals.
  ([#6128](https://github.com/kody-hq/kody/pull/6128),
  [#6115](https://github.com/kody-hq/kody/pull/6115),
  [#6130](https://github.com/kody-hq/kody/pull/6130),
  [#6135](https://github.com/kody-hq/kody/pull/6135),
  [#6137](https://github.com/kody-hq/kody/pull/6137),
  [#6162](https://github.com/kody-hq/kody/pull/6162),
  [#6175](https://github.com/kody-hq/kody/pull/6175))
- **Packages:** Fixes interrupted publishes stranding revisions by resuming
  finalization automatically, dedupes manual publishes racing with automatic
  push reconcile, cleans up dependent webhooks and enablements on delete, and
  allows opening an editing session on a new empty repo.
  ([#6060](https://github.com/kody-hq/kody/pull/6060),
  [#6037](https://github.com/kody-hq/kody/pull/6037),
  [#5922](https://github.com/kody-hq/kody/pull/5922),
  [#5897](https://github.com/kody-hq/kody/pull/5897))
- **CLI:** Fixes preview and staging logins overwriting production credentials
  by keying CLI credentials and active org by API host, keeps the macOS daemon
  working across Node upgrades, fixes `kody dev --target mock --reset-storage`,
  and ships a desktop update for the new HTTPS session cookie.
  ([#6065](https://github.com/kody-hq/kody/pull/6065),
  [#5964](https://github.com/kody-hq/kody/pull/5964),
  [#6084](https://github.com/kody-hq/kody/pull/6084),
  [#5918](https://github.com/kody-hq/kody/pull/5918),
  [#6188](https://github.com/kody-hq/kody/pull/6188))
- **Automations:** Fixes webhook runs that outlive their deadline holding their
  dedupe key forever, keeps the previous webhook URL active during rotation
  until the new one succeeds, and retries transient pre-execution inbound email
  errors in seconds instead of 15 minutes.
  ([#5962](https://github.com/kody-hq/kody/pull/5962),
  [#6107](https://github.com/kody-hq/kody/pull/6107),
  [#6209](https://github.com/kody-hq/kody/pull/6209))
- **MCP:** Fixes strict MCP clients rejecting `execute` and `search` guest
  results by declaring those fields in the output schema, and prevents minting a
  new personal API token at the 500-token cap from revoking one used in the last
  24 hours. ([#6055](https://github.com/kody-hq/kody/pull/6055),
  [#6050](https://github.com/kody-hq/kody/pull/6050))
- **Memory:** Fixes memory search with `include_deleted` not returning
  soft-deleted memories and forced deletes failing on already soft-deleted
  memories. ([#6122](https://github.com/kody-hq/kody/pull/6122),
  [#6097](https://github.com/kody-hq/kody/pull/6097))
- **Dashboard:** Fixes status history bars stretching short history across 90
  days, keeps Manage mode scoped to the selected connection or MCP server, and
  stops saving an MCP server or integration from churning the Credentials page.
  ([#5946](https://github.com/kody-hq/kody/pull/5946),
  [#6047](https://github.com/kody-hq/kody/pull/6047),
  [#6048](https://github.com/kody-hq/kody/pull/6048),
  [#6083](https://github.com/kody-hq/kody/pull/6083))

## Breaking changes

- **Automations:** `jobRunNow` (MCP `api`, Open API `POST /v1/jobs/{id}/run`,
  `kody:runtime`, and `kody api jobRunNow`) now defaults to `wait: false` and
  returns `{ run_id, status: "in_progress" }` instead of waiting for a terminal
  result. **Action:** pass `wait: true` or poll `runGet` with the returned
  `run_id`. ([docs](https://kody.codes/docs/triggers),
  [#6075](https://github.com/kody-hq/kody/pull/6075))
- **Execute:** Execution contexts now enforce the default package ownership rule
  across the full dependency graph for host folders, shell commands, and
  whole-LAN access, refuse unreported host folders with `EACCES`, and require
  Kody CLI 3.44.0 or newer for whole-LAN contexts. **Action:** allowlist
  cross-org packages with `executionContextMachineAccessPackagesSet` and update
  older daemons. ([docs](https://kody.codes/docs/execution-contexts),
  [#6042](https://github.com/kody-hq/kody/pull/6042))
- **Packages:** Publish and `kody dev check` now fail when a complete
  entry-closure scan proves a package app calls an undeclared capability.
  **Action:** declare the capability or exact MCP tool name in `package.json`,
  or remove the call. ([docs](https://kody.codes/docs/package-apps),
  [#6044](https://github.com/kody-hq/kody/pull/6044))
- **Automations:** New or changed `oidc-jwt` webhook verifications must pin
  `verification.sub` or `verification.email` to identify the token sender
  (existing unchanged configs keep running with a warning). **Action:** add
  `sub` or `email` to your `oidc-jwt` webhook verification config.
  ([docs](https://kody.codes/docs/credentials#webhook-verification),
  [#5949](https://github.com/kody-hq/kody/pull/5949))
- **Apps:** Plain HTTP requests to `kody.run`, `*.kody.run`, and verified custom
  app domains now return `301` redirects to HTTPS with HSTS (`max-age=604800`),
  except ACME challenge paths. **Action:** call `https://` URLs directly from
  clients that do not follow redirects.
  ([docs](https://kody.codes/docs/package-apps),
  [#5972](https://github.com/kody-hq/kody/pull/5972))
- **Credentials:** OAuth token exchange and refresh no longer follow `3xx`
  redirects from a provider's token endpoint, and consumed MCP refresh tokens
  can only be reused by the rotating client within 2 minutes. **Action:** save
  the final non-redirecting token URL on affected OAuth apps, and reconnect any
  sibling client that receives `invalid_grant`.
  ([docs](https://kody.codes/docs/oauth),
  [#6140](https://github.com/kody-hq/kody/pull/6140),
  [#6126](https://github.com/kody-hq/kody/pull/6126))

## Try it

- Open Files in your workspace to create a collaborative Page, Presentation, or
  Workbook, or add a second account in the CLI with `kody account add`, as
  described in [Local CLI execute](https://kody.codes/docs/local-execute).
- Push live updates from a package job or subscription to your hosted app with
  `runtime.realtime.broadcast`, following
  [Package apps](https://kody.codes/docs/package-apps#realtime-from-package-runs).

Questions or feedback? Join us on the
[Kody Discord](https://kcd.im/kody-discord).
