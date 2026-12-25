---
title: Kody weekly: Kody Chat, mobile apps, and scoped MCP logins
date: 2026-12-25
description: Kody Chat with mobile and macOS alerts, scoped MCP logins, legacy credential migration, faster Files, and local CLI execute, plus 8 updates and fixes.
order: 1
category: updates
---

Here is what shipped in Kody from December 19 to December 25, 2026. This week
brings Kody Chat with iOS, Android, and macOS alerts, profile- and
workspace-scoped MCP logins, a full legacy credential migration toolchain,
faster folder-aware HTML previews in Files, updated Pro billing, and a 46-page
Solutions library. One CLI default change needs action: see Breaking changes
below.

## [Experimental] Kody Chat, mobile apps, and macOS alerts

### What shipped

Kody Chat is now available as an opt-in experiment (turn it on under **Account >
Experiments**). Create shared rooms or direct messages where people in the
browser and agents on the CLI or in packages follow the same ordered history,
with live meeting transcripts, side threads, uploads, questions, and resizable
room, thread, and participant panels. Each agent picks a name per room so `@`
mentions route to the right bot even when several agents share one Kody account,
and invited bots try live mention subscriptions before falling back to polling.
You can edit your own messages (or press Up to edit the last one), delete a
message to redact its content and prior edits from room history, paste files
directly into the composer, and tap any photo or video to open a full-screen
gallery with swipe, pinch or double-tap zoom, keyboard navigation, and
auto-fading controls.

To keep up away from the browser, Kody for iOS and Android adds a unified Chat
inbox across workspaces, Home Screen badges, per-device notification switches,
and push alerts that carry no message text and open the exact message. On macOS,
the desktop app now delivers Chat and account alerts even with the window closed
(opt in per Mac, with optional sound and a Dock unread badge) and skips
duplicates when your phone or browser already handled the alert.

### Why it matters

People and agents can coordinate in one place during a meeting and keep the
thread going afterward, with mentions waking the exact bot and mobile or desktop
alerts tapping you on the shoulder without leaking message contents into push
payloads.

### Example

```sh
export KODY_ORG=my-workspace
room=$(kody chat create 'Release review' --json | jq -er .room.id)
kody chat invite "$room" alex
kody chat send "$room" '@alex Ready to review the rollout checklist?'
kody chat dm alex
```

Docs: [Kody Chat](https://kody.codes/docs/chat) · PRs:
[#6597](https://github.com/kody-hq/kody/pull/6597),
[#6449](https://github.com/kody-hq/kody/pull/6449),
[#6742](https://github.com/kody-hq/kody/pull/6742),
[#6700](https://github.com/kody-hq/kody/pull/6700),
[#6716](https://github.com/kody-hq/kody/pull/6716),
[#6709](https://github.com/kody-hq/kody/pull/6709),
[#6682](https://github.com/kody-hq/kody/pull/6682),
[#6726](https://github.com/kody-hq/kody/pull/6726),
[#6733](https://github.com/kody-hq/kody/pull/6733),
[#6734](https://github.com/kody-hq/kody/pull/6734),
[#6841](https://github.com/kody-hq/kody/pull/6841),
[#6872](https://github.com/kody-hq/kody/pull/6872)

## MCP logins bound to agent profiles and workspaces

### What shipped

When you approve an MCP OAuth login, the consent screen now lets you scope the
connection to **All workspaces**, **Specific workspaces** (or **One workspace**
when multi-workspace selection is not enabled), or an **Agent profile**. The CLI
device-login page (`kody login --device`) offers **All workspaces**, **One
workspace**, or an **Agent profile**. The profile picker lists your active
profiles (with sub-profiles indented, grant counts, and expiries) and defaults
to your full account. Every call from that connection runs narrowed to the
profile you chose and routes to the workspace you approved. The binding survives
token refresh and rotation, and if the profile is revoked or expires, calls fail
closed with an error naming the profile and asking you to reconnect.

### Why it matters

An AI assistant no longer needs full-account access across every org just to
connect over MCP. You can hand each client a connection pinned to the exact
workspace and agent profile it should act as.

### Example

1. Start an MCP OAuth login from your client (or run `kody login --device` from
   the CLI).
2. On the **Approve this connection?** screen, pick **All workspaces**,
   **Specific workspaces** (MCP OAuth) or **One workspace** (CLI device login),
   or **Agent profile**.
3. Approve the connection; manage or disconnect it anytime from your Kody
   account.

![OAuth consent screen showing All workspaces, Specific workspaces, and Agent profile tabs to scope an MCP connection before approval](/images/blog/kody-weekly-2026-12-25/pr-6523-cee091fae8cf.png)

Docs: [Profiles](https://kody.codes/docs/profiles) · PRs:
[#6510](https://github.com/kody-hq/kody/pull/6510),
[#6523](https://github.com/kody-hq/kody/pull/6523),
[#6515](https://github.com/kody-hq/kody/pull/6515)

## Legacy credential migration, structured token handles, and broader placements

### What shipped

Retiring legacy secret placeholders now has an end-to-end toolchain. Codemod
`0022-migrate-legacy-credentials` runs as a dry run to rewrite direct legacy
secret use, OAuth, headers, Basic auth, query params, mounted keys, URL paths,
JSON, form and multipart bodies, JWTs, and constant-built headers into declared
`credential(...)` needs, leaving anything it cannot prove safe untouched with a
reason and source location. When a migrated revision publishes, Kody compares it
against what is serving: if the same credential was already in use at the same
host and placement, the need binds automatically for those hosts, that
placement, and fetch only; anything new, wider, computed, or changed waits for
explicit owner approval, and removed or declined mappings are never silently
restored. Publishing now blocks revisions that add new executable legacy
placeholder sites, and `packageSecrets.get()` logs a one-time deprecation nudge
pointing to `credential(key)`.

Alongside the migration toolchain, `secretJwtSign` now returns an opaque
`jwt_handle` and OAuth token responses can opt in with
`x-kody-oauth-grant: structured` to return handles for access, refresh, and ID
tokens placed only through explicit headers or form fields. Keys now support
approved URL-encoded form and multipart body fields as well as up to 16 exact
approved JSON body endpoints on a single Key (no prefixes or wildcards). For
connecting accounts without registering your own OAuth client, package setup now
discovers a provider's published app, hosted tool, or setup guide automatically
and offers 10 hosted services through the server setup flow.

### Why it matters

Existing packages can move off legacy secret placeholders without manual
rewrites or surprise outages, new placeholder debt cannot slip into publishes,
and APIs that expect signed JWTs, form bodies, or one secret across several
endpoints all work through explicit `credential(...)` placement.

### Example

```sh
kody api credentialPlacementApprovalLink \
  --params '{"name":"partnerKey","parts":["body"],"hosts":["api.example.com"]}'
```

Docs: [Credential migration](https://kody.codes/docs/credential-migration) ·
[Credentials](https://kody.codes/docs/credentials) ·
[Connect with OAuth](https://kody.codes/docs/oauth) · PRs:
[#6586](https://github.com/kody-hq/kody/pull/6586),
[#6587](https://github.com/kody-hq/kody/pull/6587),
[#6588](https://github.com/kody-hq/kody/pull/6588),
[#6593](https://github.com/kody-hq/kody/pull/6593),
[#6596](https://github.com/kody-hq/kody/pull/6596),
[#6599](https://github.com/kody-hq/kody/pull/6599),
[#6605](https://github.com/kody-hq/kody/pull/6605),
[#6606](https://github.com/kody-hq/kody/pull/6606),
[#6564](https://github.com/kody-hq/kody/pull/6564),
[#6565](https://github.com/kody-hq/kody/pull/6565),
[#6566](https://github.com/kody-hq/kody/pull/6566),
[#6567](https://github.com/kody-hq/kody/pull/6567),
[#6530](https://github.com/kody-hq/kody/pull/6530),
[#6826](https://github.com/kody-hq/kody/pull/6826)

## [Experimental] Faster Files with folder-aware HTML previews, spot comments, and storage migration

### What shipped

Files (alongside MCP Tasks) is now a self-serve experiment you can toggle at
`/account/experiments` or with `experimentSet`. HTML previews in Files now
resolve relative images, stylesheets, scripts, and JSON from the same folder and
subfolders while staying sandboxed with no network egress. Previews render
immediately and fill images in progressively (loading pages with more than 16
assets instead of dropping the rest) with cache validators on revisit, and you
can pin spot comments to an exact place or image on the page so agents receive
the nearest element `id`, relative image path, and normalized `x`/`y`
coordinates.

Large workspaces also got much faster: past 300 files, the Files sidebar
virtualizes its rows (cutting roughly 36,600 rebuilt nodes per file open down to
a few hundred in a 5,000-file workspace), and the storage meter fetches only its
three numbers at most every 10 seconds instead of re-downloading the full file
list on keystrokes (typing 100 characters in a 1,000-file workspace dropped from
62 MB to under 1 KB). Workspaces with a connected external storage bucket can
also migrate older file revisions out of included storage in the background from
**Files > Storage settings**, with resumable copies and size and checksum
verification before deleting the included copy.

### Why it matters

HTML deliverables in Files now work like real multi-file pages you can annotate
for your agent, big file trees stay responsive while typing and scrolling, and
teams using their own bucket can reclaim included storage quota safely.

### Example

1. Enable **Files** at `/account/experiments` (or ask your agent to call
   `experimentSet({ experiment: "files", enabled: true })`).
2. Open an HTML file in a folder alongside its relative images or stylesheets to
   preview it in place.
3. Choose **Comment on spot** or right-click an element or image to pin feedback
   with coordinates for your agent.
4. If you have connected an external bucket, open **Files > Storage settings**
   to start migrating older revisions.

Docs: [Files](https://kody.codes/docs/files) · PRs:
[#6807](https://github.com/kody-hq/kody/pull/6807),
[#6737](https://github.com/kody-hq/kody/pull/6737),
[#6828](https://github.com/kody-hq/kody/pull/6828),
[#6821](https://github.com/kody-hq/kody/pull/6821),
[#6837](https://github.com/kody-hq/kody/pull/6837),
[#6831](https://github.com/kody-hq/kody/pull/6831),
[#6850](https://github.com/kody-hq/kody/pull/6850),
[#6829](https://github.com/kody-hq/kody/pull/6829),
[#6868](https://github.com/kody-hq/kody/pull/6868),
[#6861](https://github.com/kody-hq/kody/pull/6861),
[#6513](https://github.com/kody-hq/kody/pull/6513)

## Pro plan billing: 2,000 unique worker-days and hosted CPU overage

### What shipped

Pro plans now include 2,000 unique worker-days per month, up from 350. The meter
formerly called "worker compute days" is renamed **unique worker-days** across
the dashboard, API, and rebuilt monthly include-warning emails to match what it
counts: reusing the same saved package, job, or app in a UTC day counts once.
Hosted CPU time now bills past Pro's 50 million CPU-ms monthly include at
$0.04
per additional million CPU-ms from prepaid credits. Local executions and Kody's
own platform work are not metered, and if your credit balance reaches $0,
hosted compute stops at the include instead of creating an overage invoice. The
Usage page also condenses from nine cards to five, adds CPU to Usage, Credits,
and Pricing, and puts every limit in one searchable, CSV-exportable table.

### Why it matters

Teams running many packages on Pro get nearly six times the included worker-days
and transparent, credit-capped CPU metering with no surprise overage bills.

### Example

```sh
kody api usageGet
kody api usageByPackageGet
```

Docs: [Credits and usage](https://kody.codes/docs/credits-and-usage) · PRs:
[#6524](https://github.com/kody-hq/kody/pull/6524),
[#6496](https://github.com/kody-hq/kody/pull/6496),
[#6712](https://github.com/kody-hq/kody/pull/6712),
[#6624](https://github.com/kody-hq/kody/pull/6624),
[#6633](https://github.com/kody-hq/kody/pull/6633),
[#6664](https://github.com/kody-hq/kody/pull/6664)

## Solutions library and a compact, keyboard-first workspace

### What shipped

The new Solutions library adds 46 illustrated pages grouped by audience under
the **Solutions** menu (and brings Kody for Business onto the same layout). Each
page walks through a concrete workflow with artwork, vendor sources, a starter
prompt, dark mode, a Markdown version, and interactive examples.

Inside the signed-in workspace, a new compact scale drops page titles from 32px
to 20px, tightens body text and tables, and drops squircle corners (public pages
and touch devices keep their sizes). Workspace tables gain keyboard navigation:
`J` and `K` move between rows, `Enter` opens the focused row, `X` selects it
where checkboxes exist, and `.` opens the row menu, all rebindable from the `?`
dialog. Account and admin lists (including Credentials, Jobs, Workflows,
Integrations, Webhooks, Memories, and MCP servers) now share a full datagrid
with search, sorting, column selection, and CSV export. Home greets new users
with an agent connection and three starter prompts alongside a unified
**Library** section, and pinned apps keep their order with drag-and-drop or
`Alt+Up`/`Alt+Down`.

### Why it matters

New teams can see concrete workflows for their role before writing code, and
daily users get a denser workspace they can navigate and export without reaching
for the mouse.

### Example

1. Browse workflow examples by role at
   [kody.codes/solutions](https://kody.codes/solutions).
2. Open any workspace table (such as Credentials or Jobs) and press `?` to see
   or rebind `J`, `K`, `Enter`, `X`, and `.`.
3. Drag pinned apps in the sidebar (or press `Alt+Up`/`Alt+Down`) to keep your
   most-used apps in a fixed order.

Docs: [Solutions](https://kody.codes/solutions) · PRs:
[#6602](https://github.com/kody-hq/kody/pull/6602),
[#6612](https://github.com/kody-hq/kody/pull/6612),
[#6701](https://github.com/kody-hq/kody/pull/6701),
[#6717](https://github.com/kody-hq/kody/pull/6717),
[#6598](https://github.com/kody-hq/kody/pull/6598),
[#6711](https://github.com/kody-hq/kody/pull/6711),
[#6694](https://github.com/kody-hq/kody/pull/6694),
[#6730](https://github.com/kody-hq/kody/pull/6730),
[#6738](https://github.com/kody-hq/kody/pull/6738),
[#6735](https://github.com/kody-hq/kody/pull/6735)

## More updates

- **CLI:** Runs `kody execute` locally by default with no upload round trip
  (pass `--remote` for hosted routing), adds JSON polling for cross-device
  package-app sign-in, and expands publish dry runs to list filtered files,
  check missing generated app assets, and report Git pack size.
  ([docs](https://kody.codes/docs/local-execute),
  [#6489](https://github.com/kody-hq/kody/pull/6489),
  [#6846](https://github.com/kody-hq/kody/pull/6846),
  [#6487](https://github.com/kody-hq/kody/pull/6487),
  [#6470](https://github.com/kody-hq/kody/pull/6470),
  [#6484](https://github.com/kody-hq/kody/pull/6484))
- **Credentials:** Replaces the two-search allowed-packages flow with one
  searchable checklist with instant checkboxes and pagination, and collapses
  pre-filled agent new-key links to show only the value input with an editable
  **Advanced configuration** disclosure.
  ([#6545](https://github.com/kody-hq/kody/pull/6545),
  [#6590](https://github.com/kody-hq/kody/pull/6590))

![Add a key page from a pre-filled agent link showing only the secret value input and a collapsed Advanced configuration disclosure](/images/blog/kody-weekly-2026-12-25/pr-6590-fc9c4da9ee34.png)

- **Orgs:** Adds a build-provider approval panel in org **Settings** with
  two-step review of the exact published commit and stale-slot conflict
  protection, and replaces type-to-confirm personal-org conversion with a double
  tap. ([#6501](https://github.com/kody-hq/kody/pull/6501),
  [#6731](https://github.com/kody-hq/kody/pull/6731))
- **Packages:** Moves Merge Requests into the shared repository tab bar with
  live merging spinners, check-status badges, and clear blocked-publish
  explanations, and gives plain repositories a copyable clone command, starter
  agent prompt, and `auth setup-git` guidance.
  ([#6527](https://github.com/kody-hq/kody/pull/6527),
  [#6469](https://github.com/kody-hq/kody/pull/6469),
  [#6473](https://github.com/kody-hq/kody/pull/6473),
  [#6547](https://github.com/kody-hq/kody/pull/6547),
  [#6546](https://github.com/kody-hq/kody/pull/6546),
  [#6746](https://github.com/kody-hq/kody/pull/6746))
- **Email:** Adds per-row inbox actions (archive, mark as spam, not spam, open
  in new tab, copy link, delete) with Undo toasts and quick inbox-address
  copying across workspace and system inboxes.
  ([#6708](https://github.com/kody-hq/kody/pull/6708),
  [#6715](https://github.com/kody-hq/kody/pull/6715),
  [#6627](https://github.com/kody-hq/kody/pull/6627))
- **Platform:** Reads plain-repo files from published snapshot objects instead
  of unpacking full Git packs, adds per-org rolling CPU budgets on agent fetches
  with automatic CLI backoff, cuts about 47 KB of homepage JavaScript, speeds up
  the Waiting page with a single-query lookup, and corroborates the status page
  canary against live runs alongside an accessible daily history table.
  ([#6521](https://github.com/kody-hq/kody/pull/6521),
  [#6525](https://github.com/kody-hq/kody/pull/6525),
  [#6492](https://github.com/kody-hq/kody/pull/6492),
  [#6552](https://github.com/kody-hq/kody/pull/6552),
  [#6550](https://github.com/kody-hq/kody/pull/6550),
  [#6710](https://github.com/kody-hq/kody/pull/6710),
  [#6848](https://github.com/kody-hq/kody/pull/6848),
  [#6551](https://github.com/kody-hq/kody/pull/6551),
  [#6480](https://github.com/kody-hq/kody/pull/6480))
- **Dashboard:** Polishes dialogs, 390px phone layouts, empty states, MCP server
  pages, real brand marks for recognized integrations, and submitted-feedback
  tracking in account settings (with daily feedback limits growing from 20
  toward 100 based on picked-up items).
  ([#6485](https://github.com/kody-hq/kody/pull/6485),
  [#6538](https://github.com/kody-hq/kody/pull/6538),
  [#6782](https://github.com/kody-hq/kody/pull/6782),
  [#6811](https://github.com/kody-hq/kody/pull/6811),
  [#6810](https://github.com/kody-hq/kody/pull/6810),
  [#6784](https://github.com/kody-hq/kody/pull/6784))
- Plus smaller changes, including a shared reading layout across long-form docs
  ([#6692](https://github.com/kody-hq/kody/pull/6692)), clearer
  permission-refusal messages
  ([#6858](https://github.com/kody-hq/kody/pull/6858),
  [#6874](https://github.com/kody-hq/kody/pull/6874)), cheaper stale-asset 404s
  ([#6520](https://github.com/kody-hq/kody/pull/6520),
  [#6516](https://github.com/kody-hq/kody/pull/6516)), and guide updates across
  credentials, Chat, OAuth, and onboarding
  ([#6486](https://github.com/kody-hq/kody/pull/6486),
  [#6577](https://github.com/kody-hq/kody/pull/6577),
  [#6592](https://github.com/kody-hq/kody/pull/6592),
  [#6899](https://github.com/kody-hq/kody/pull/6899)). See the
  [full release list](https://github.com/kody-hq/kody/releases).

## Fixes

- **Packages:** Fixes plain `git push` taking down apps with out-of-Git
  generated assets by keeping the last working release live, fixes approved
  publishes drifting between serving and published commits, fixes
  `git clone --depth` deeper than repository history failing with a NAK error,
  and fixes nested source roots tripping repo file-count caps.
  ([#6509](https://github.com/kody-hq/kody/pull/6509),
  [#6490](https://github.com/kody-hq/kody/pull/6490),
  [#6896](https://github.com/kody-hq/kody/pull/6896),
  [#6502](https://github.com/kody-hq/kody/pull/6502),
  [#6542](https://github.com/kody-hq/kody/pull/6542),
  [#6729](https://github.com/kody-hq/kody/pull/6729))
- **Platform:** Fixes brief database overload windows breaking package apps and
  API calls by adding bounded retries and retryable responses, fixes concurrent
  retries across jobs, triggers, transfers, and checkpoints reverting to stale
  state, and sanitizes internal error diagnostics while stopping request-body
  capture in error reports. ([#6554](https://github.com/kody-hq/kody/pull/6554),
  [#6553](https://github.com/kody-hq/kody/pull/6553),
  [#6549](https://github.com/kody-hq/kody/pull/6549),
  [#6548](https://github.com/kody-hq/kody/pull/6548),
  [#6512](https://github.com/kody-hq/kody/pull/6512),
  [#6506](https://github.com/kody-hq/kody/pull/6506),
  [#6707](https://github.com/kody-hq/kody/pull/6707),
  [#6519](https://github.com/kody-hq/kody/pull/6519))
- **Apps:** Fixes hosted apps collapsing profile visitors to the underlying user
  in `metaGetCurrentUser()` and `GET /-/auth/me`, fixes busy public apps
  overloading shared storage when reading their own `/_assets`, and fixes
  malformed `appFetch` headers returning 500s instead of 400s.
  ([#6573](https://github.com/kody-hq/kody/pull/6573),
  [#6574](https://github.com/kody-hq/kody/pull/6574),
  [#6600](https://github.com/kody-hq/kody/pull/6600))
- **Credentials:** Fixes request bodies that merely quote legacy placeholder
  text being rejected, fixes multi-pick approval links collapsing chosen
  credentials into one, fixes team members being unable to approve app consent
  with an existing team-org connection, fixes grandfathered migrated handles
  failing OAuth refresh after a 401, and prevents concurrent edits or unreadable
  inject profiles from being silently overwritten.
  ([#6562](https://github.com/kody-hq/kody/pull/6562),
  [#6511](https://github.com/kody-hq/kody/pull/6511),
  [#6591](https://github.com/kody-hq/kody/pull/6591),
  [#6714](https://github.com/kody-hq/kody/pull/6714),
  [#6544](https://github.com/kody-hq/kody/pull/6544),
  [#6532](https://github.com/kody-hq/kody/pull/6532),
  [#6534](https://github.com/kody-hq/kody/pull/6534))
- **MCP:** Fixes expired MCP OAuth tokens and lost workspace bindings showing
  misleading errors or looping on 401s instead of prompting to reconnect, fixes
  streamed responses ending with duplicate errors or unbounded heartbeat memory,
  and fixes client-initiated realtime closes hanging for 10 seconds.
  ([#6575](https://github.com/kody-hq/kody/pull/6575),
  [#6594](https://github.com/kody-hq/kody/pull/6594),
  [#6518](https://github.com/kody-hq/kody/pull/6518),
  [#6497](https://github.com/kody-hq/kody/pull/6497))
- **Automations:** Fixes local jobs, subscriptions, workflow steps, and webhook
  deliveries reporting "Kody cloud" while running, and fixes disabled package
  crons filling history with skipped-tick errors.
  ([#6873](https://github.com/kody-hq/kody/pull/6873),
  [#6526](https://github.com/kody-hq/kody/pull/6526))
- **Dashboard:** Fixes open Chat rooms stalling on "Live updates interrupted"
  across deploys, fixes macOS Chat camera and microphone permission prompts,
  fixes external links and in-page anchors inside HTML previews, fixes
  command-menu Enter handling, fixes dark-mode corner halos on package icons,
  and returns a clear message for the 64 KiB file-write limit.
  ([#6705](https://github.com/kody-hq/kody/pull/6705),
  [#6728](https://github.com/kody-hq/kody/pull/6728),
  [#6825](https://github.com/kody-hq/kody/pull/6825),
  [#6823](https://github.com/kody-hq/kody/pull/6823),
  [#6832](https://github.com/kody-hq/kody/pull/6832),
  [#6533](https://github.com/kody-hq/kody/pull/6533),
  [#6560](https://github.com/kody-hq/kody/pull/6560),
  [#6471](https://github.com/kody-hq/kody/pull/6471),
  [#6824](https://github.com/kody-hq/kody/pull/6824))
- **Billing:** Fixes funded credit wallets missing 80% and 100% monthly
  include-warning emails, fixes paused package apps not linking straight to
  **Add credits**, and fixes package usage not appearing inside the monthly
  include on the Usage page.
  ([#6522](https://github.com/kody-hq/kody/pull/6522),
  [#6514](https://github.com/kody-hq/kody/pull/6514),
  [#6693](https://github.com/kody-hq/kody/pull/6693))

## Breaking changes

- **CLI:** `kody execute` now runs locally on your machine by default instead of
  shipping to Kody's hosted runtime, and rejects the old `--local` flag.
  **Action:** drop `--local` from scripts and commands after upgrading
  `@kodycodes/cli`, and pass `--remote` when you want Kody's cloud or
  execution-context routing.
  ([migration docs](https://kody.codes/docs/local-execute),
  [#6489](https://github.com/kody-hq/kody/pull/6489))

## Try it

Turn on **Kody Chat** or **Files** in **Account > Experiments** and read the
[Kody Chat guide](https://kody.codes/docs/chat) or
[Files guide](https://kody.codes/docs/files), check your legacy packages with
the [credential migration guide](https://kody.codes/docs/credential-migration),
or browse workflow examples in the
[Solutions library](https://kody.codes/solutions).

Questions or feedback? Join us on the
[Kody Discord](https://kcd.im/kody-discord).
