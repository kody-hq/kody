---
title: Kody weekly: Hosted app previews and native macOS apps
date: 2026-12-18
description: Hosted previews for package apps, standalone macOS apps, cross-org event subscriptions, faster apps, WebAssembly GA, plus 8 updates and fixes.
order: 1
category: updates
image: /images/blog/kody-weekly-2026-12-18/pr-6276-072b4a64ba17.png
imageAlt: The Previews tab on a package page showing a mock preview with Create share link, Retry publish, and Delete preview actions.
---

Here is what shipped in Kody from December 12 to December 18, 2026. This week
brings hosted previews for unpublished package apps, standalone macOS desktop
apps, cross-org event subscriptions, major cold-start speedups, WebAssembly for
every org, and credential suppliers for everyone. Two credential changes need
action: see Breaking changes below.

## Hosted previews for full package apps

### What shipped

You can now deploy an unpublished package app to its own isolated URL with
`kody preview create`, running your real Worker, assets, capabilities, and
realtime without a Git branch or local dev server. Each preview gets its own
storage, cookies, and identity (default 7-day TTL, max 30 days; up to 5 previews
per app and 20 per org), and runs against `.kody/mocks.ts` by default so
unmatched outbound requests fail closed and no real credentials are reachable.
Agents can steer a preview in place with `kody preview update`,
`--reset-storage`, `kody preview status`, `kody preview fetch`,
`kody preview logs --follow`, export invocation, and synthetic job, webhook, and
event dispatch. Passing `--target prod` brings real integrations after an org
owner approves that exact revision and its grants, while still keeping storage
isolated and never registering production triggers. Expiring share links
(`kody preview share`) let anyone view the app's public HTTP surface without an
account, `kody preview promote` ships the exact reviewed revision (refusing if
`main` moved or new serving approval is needed), and the package page adds a
**Previews** tab.

### Why it matters

Reviewing an agent's app changes before publishing used to mean running a local
dev server or pushing straight to live. Now you can open a real hosted build,
share an expiring link with a reviewer, and promote the exact artifact you
checked.

### Example

```sh
kody preview create my-package-id
kody preview status my-preview-id
kody preview share my-preview-id create my-artifact-digest
kody preview promote my-preview-id my-artifact-digest
```

Docs:
[Hosted previews and share links](https://kody.codes/docs/package-apps#hosted-previews-and-share-links)
· PRs: [#6248](https://github.com/kody-hq/kody/pull/6248),
[#6266](https://github.com/kody-hq/kody/pull/6266),
[#6276](https://github.com/kody-hq/kody/pull/6276)

## Installed package apps run as standalone macOS apps

### What shipped

On macOS, each package app you install from Kody now runs as its own native app
bundle under `~/Applications/Kody Apps/`, with its own Dock icon, Cmd-Tab entry,
App Expose group, notification identity, and window. Sign-in uses a single-use,
short-lived grant instead of handing over your Kody session cookie, older
launchers migrate automatically on the next launch, and uninstalling cleans up
the bundle, registration, profile, and grants. Windows and Linux keep their
existing launcher path. Package authors can also configure `kody.app.desktop` in
`package.json` with a `name`, `window` bounds and `titleBarStyle`,
`backgroundColor`, and a declarative **Package** `menu` of up to 20 in-app
navigation items, separators, or built-in roles.

### Why it matters

Installed package apps no longer sit behind a single shared Kody window or show
raw `@owner/package` launcher names. They behave like first-class apps on your
Mac and open with the window layout and menu the author designed.

### Example

```json
{
	"kody": {
		"app": {
			"desktop": {
				"name": "Team Tracker",
				"backgroundColor": "#120a24",
				"window": {
					"width": 1100,
					"height": 760,
					"titleBarStyle": "hiddenInset"
				},
				"menu": [
					{ "label": "Board", "path": "/board" },
					{ "type": "separator" },
					{ "role": "reload" }
				]
			}
		}
	}
}
```

Docs:
[Package apps: Install as a desktop app](https://kody.codes/docs/package-apps#install-as-a-desktop-app)
· PRs: [#6403](https://github.com/kody-hq/kody/pull/6403),
[#6401](https://github.com/kody-hq/kody/pull/6401)

## Cross-org event subscriptions for package automations

### What shipped

`kody.subscriptions` entries now accept an optional `sourceOrg` (org slug
without `@`) alongside a fully scoped topic such as `@acme/redesign.queued`,
letting a package in one org subscribe to events emitted in another org its
runner can access. Access is re-checked right before every delivery, including
retries, so removing the runner from the source org cuts off delivery
immediately. Same-org delivery stays the default, cross-org deliveries share the
existing hop limit, and `packageSubscriptionsList` reports `source_org`.

### Why it matters

Automations in your personal org can now react to work queued in a team org
without duplicating packages across orgs or polling on a schedule.

### Example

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

Docs: [Package subscriptions](https://kody.codes/docs/package-subscriptions) ·
PRs: [#6348](https://github.com/kody-hq/kody/pull/6348)

## Faster published apps, opt-in prewarming, and edge rate limits

### What shipped

Published package apps shed more than 3.6 MB of cold-start weight (over 3 MB in
v2026.12.15 and another 600 KB in v2026.12.16) and overlap cold-path reads so
local cold template replays dropped from about 104 ms to about 28 ms. Anonymous
admission now answers in one round trip (about 80 ms off the median), and warm
anonymous visits skip writing a visit row to the database until the visit opens
a credential or starts background work (about 84 ms of a 95 ms warm request).
Approved, internet-visible apps can also opt in to
`"kody": { "app": { "prewarm": true } }` in `package.json` so Kody warms the app
runtime on a best-effort basis when a revision starts serving, skipping the 130
to 210 ms cold start without calling your fetch handler (this warms the location
handling the warmup, not every edge). For latency-sensitive throttling,
`kody.appRateLimit({ ..., edge: true })` now uses Cloudflare's native
per-location edge rate limiter for supported profiles (7, 20, or 500 requests
per 60 seconds; `remaining` is always `0` and `resetAt` is approximate).

### Why it matters

Visitors hit published apps with much less cold-start delay and fewer database
round trips, and apps with bursty public traffic can enforce rate limits at the
edge instead of paying a remote counter call on every miss.

### Example

```ts
const result = await kody.appRateLimit({
	key: 'public-submit',
	limit: 20,
	windowSeconds: 60,
	edge: true,
})
if (!result.allowed) {
	return new Response('Rate limit exceeded', {
		status: 429,
		headers: { 'Retry-After': String(result.retryAfterSeconds) },
	})
}
```

Docs:
[Package apps: App-owned limits and spend](https://kody.codes/docs/package-apps#app-owned-limits-and-spend)
· PRs: [#6309](https://github.com/kody-hq/kody/pull/6309),
[#6267](https://github.com/kody-hq/kody/pull/6267),
[#6285](https://github.com/kody-hq/kody/pull/6285),
[#6286](https://github.com/kody-hq/kody/pull/6286),
[#6291](https://github.com/kody-hq/kody/pull/6291),
[#6299](https://github.com/kody-hq/kody/pull/6299),
[#6320](https://github.com/kody-hq/kody/pull/6320),
[#6322](https://github.com/kody-hq/kody/pull/6322),
[#6360](https://github.com/kody-hq/kody/pull/6360),
[#6361](https://github.com/kody-hq/kody/pull/6361),
[#6367](https://github.com/kody-hq/kody/pull/6367),
[#6368](https://github.com/kody-hq/kody/pull/6368),
[#6370](https://github.com/kody-hq/kody/pull/6370),
[#6371](https://github.com/kody-hq/kody/pull/6371),
[#6373](https://github.com/kody-hq/kody/pull/6373)

## WebAssembly in packages is generally available

### What shipped

Every org can now use server-side `.wasm` imports, browser-side `.wasm?url`
imports, and `kody.wasm` externals in packages with no feature flag or
early-access gate. Publish checks (provenance, SHA-256 hashing, labels, and size
caps: 10 MiB per repo file, 16 MiB per module, and 32 MiB per package tallied
across all imports) run for everyone. WASI, shared memory, dynamic `.wasm`
imports, runtime `WebAssembly.compile`, and ad hoc `execute` `.wasm` imports
remain unsupported.

### Why it matters

Packages that need compiled codecs, parsers, or engines can ship WebAssembly in
any org with the same provenance and size checks as JavaScript modules.

### Example

```ts
import engine from './engine.wasm'

const { exports } = new WebAssembly.Instance(engine, {})
```

Docs:
[Package apps: WebAssembly](https://kody.codes/docs/package-apps#webassembly) ·
[Package authoring: kody.wasm](https://kody.codes/docs/package-authoring#kody.wasm-external-webassembly)
· PRs: [#6240](https://github.com/kody-hq/kody/pull/6240)

## Credential suppliers for everyone, personal team connections, and Who has access

### What shipped

Package credential suppliers (`supplier: "executor"`) are now enabled for every
org with the rollout flag removed, so runners and app visitors bring their own
connection when a package requests it (`ownerCredentialForVisitors: true` still
works on publish with a deprecation warning). Team org members can now publish
an app backed by their own personal connection as its publisher-supplied
credential while other members' personal credentials stay off-limits. Publishing
now stamps declared `kody.credentials` needs directly (enforced at runtime)
instead of running a deep source scan across every module, and composition
profiles accept a `path` site (`:credential` as one whole path segment)
alongside headers. On the dashboard, opening a credential gives it a dedicated
page with a new **Who has access** section grouping active direct grants by
individual, team, agent profile, and org-wide access for credential managers and
org Owners and Admins.

### Why it matters

Teams can see every active direct grant on a credential in one place, publish
apps backed by a member's own connection, and finish large publishes faster
without waiting on a source-wide AST credential scan.

### Example

```json
{
	"kind": "composition",
	"packageId": "my-package-id",
	"entryCredentialId": "hookToken",
	"method": "POST",
	"endpoint": "https://api.example.com/hooks/:credential",
	"sites": [
		{ "kind": "path", "credentialId": "hookSegment" },
		{
			"kind": "header",
			"name": "Authorization",
			"parts": ["Bearer ", { "credentialId": "hookToken" }]
		}
	]
}
```

![Who has access section on a credential details page grouping active direct grants by individual, team, agent profile, and organization-wide access](/images/blog/kody-weekly-2026-12-18/pr-6376-34fff051b9b2.png)

Docs: [Credentials](https://kody.codes/docs/credentials) · PRs:
[#6318](https://github.com/kody-hq/kody/pull/6318),
[#6351](https://github.com/kody-hq/kody/pull/6351),
[#6376](https://github.com/kody-hq/kody/pull/6376),
[#6392](https://github.com/kody-hq/kody/pull/6392),
[#6428](https://github.com/kody-hq/kody/pull/6428),
[#6343](https://github.com/kody-hq/kody/pull/6343)

## More updates

- **Dashboard:** Adds compact Find and keyboard-driven Replace (`Cmd/Ctrl+H`) to
  the Files editor (for workspaces with Files enabled) with match counts, case
  and whole-word toggles, narrow-screen support, and Find-only mode on read-only
  pages, while speeding up Files folder loads by deferring workbook and chart
  bundles. ([#6450](https://github.com/kody-hq/kody/pull/6450),
  [#6302](https://github.com/kody-hq/kody/pull/6302),
  [#6297](https://github.com/kody-hq/kody/pull/6297))
- **Community:** Includes public community packages in global workspace search
  under a **Community** group after your own results, with a per-user
  **Community packages** toggle that defaults to on.
  ([#6380](https://github.com/kody-hq/kody/pull/6380))
- **Packages:** Renders allowlisted GitHub-style HTML (`details`/`summary`,
  tables, `sub`/`sup`, images, and aligned blocks) across package READMEs, docs,
  blog posts, and markdown file previews while stripping scripts and unsafe
  URLs. ([#6395](https://github.com/kody-hq/kody/pull/6395))
- **Platform:** Cuts CPU and memory overhead across agent fetches and platform
  requests by removing per-call capability-catalog rebuilds, isolating large
  buffered fetch responses per org, loading the 3.4 MB capability manifest in
  on-demand slices, and moving spreadsheet and presentation engines out of the
  main server. ([#6461](https://github.com/kody-hq/kody/pull/6461),
  [#6462](https://github.com/kody-hq/kody/pull/6462),
  [#6459](https://github.com/kody-hq/kody/pull/6459),
  [#6456](https://github.com/kody-hq/kody/pull/6456))
- **Packages:** Improves merge request reviews with live merging progress,
  clearer diff layouts, and a confirmation popover for rejections, and updates
  the capabilities page to show **Already approved** with a **Copy prompt for
  your agent** button when nothing is pending.
  ([#6463](https://github.com/kody-hq/kody/pull/6463),
  [#6467](https://github.com/kody-hq/kody/pull/6467),
  [#6377](https://github.com/kody-hq/kody/pull/6377))

![Package capabilities page showing an Already approved status card with Copy prompt for your agent and Back to settings buttons](/images/blog/kody-weekly-2026-12-18/pr-6377-37d30dc9cc95.png)

- **Apps:** Makes live cursor and presence updates more responsive by coalescing
  bursts and closing stalled receivers, and updates the shortcut recorder and
  command menu to validate bindings and show custom shortcuts.
  ([#6425](https://github.com/kody-hq/kody/pull/6425),
  [#6419](https://github.com/kody-hq/kody/pull/6419))
- **Docs:** Adds a copy-paste app credential recipe table to the credentials
  guide, documents realtime hooks and topics in the package apps guide, and adds
  a `/for/internal-tools` landing page.
  ([credentials](https://kody.codes/docs/credentials),
  [realtime hooks](https://kody.codes/docs/package-apps#realtime-hooks-and-topics),
  [#6340](https://github.com/kody-hq/kody/pull/6340),
  [#6232](https://github.com/kody-hq/kody/pull/6232),
  [#6382](https://github.com/kody-hq/kody/pull/6382))
- Plus smaller changes, including CLI and axe/Lighthouse versions in
  `kody app check` reports ([#6406](https://github.com/kody-hq/kody/pull/6406)),
  a superscript experimental badge in the workspace rail
  ([#6389](https://github.com/kody-hq/kody/pull/6389)), and removing the
  redundant Workspace link from the signed-in header
  ([#6384](https://github.com/kody-hq/kody/pull/6384)). See the
  [full release list](https://github.com/kody-hq/kody/releases).

## Fixes

- **Orgs:** Fixes team-org publishing, webhooks, and scheduled jobs failing
  after identity tightening by binding background contexts to the team org, and
  places member-created OAuth connections in the app's org with manage rights
  for their creator. ([#6347](https://github.com/kody-hq/kody/pull/6347),
  [#6352](https://github.com/kody-hq/kody/pull/6352),
  [#6355](https://github.com/kody-hq/kody/pull/6355),
  [#6391](https://github.com/kody-hq/kody/pull/6391))
- **Packages:** Fixes large publishes running out of compute by skipping
  redundant credential rescans and unchanged grant rewrites, fixes shallow-clone
  and `.kodyignore` publish fetches, updates `origin_commit` when merging a
  locked community fork, and lets teammates approve a published app without
  holding Use on the publisher's personal credential.
  ([#6383](https://github.com/kody-hq/kody/pull/6383),
  [#6381](https://github.com/kody-hq/kody/pull/6381),
  [#6460](https://github.com/kody-hq/kody/pull/6460),
  [#6455](https://github.com/kody-hq/kody/pull/6455),
  [#6374](https://github.com/kody-hq/kody/pull/6374),
  [#6372](https://github.com/kody-hq/kody/pull/6372))
- **Credentials:** Fixes editing a credential's package access demanding its
  secret value again, makes multi-candidate credential mappings selectable
  inline, and stops authorization denials and community badges from naming
  resources you cannot access.
  ([#6275](https://github.com/kody-hq/kody/pull/6275),
  [#6396](https://github.com/kody-hq/kody/pull/6396),
  [#6134](https://github.com/kody-hq/kody/pull/6134),
  [#6109](https://github.com/kody-hq/kody/pull/6109))
- **Execute:** Fixes caller error `name` and `code` (such as `rate_limited`)
  being lost across `kody.*` runtimes, restores realtime broadcasts and accurate
  run counts for automations routed to an execution context, and retries
  capability calls delayed past their 60-second signature window once.
  ([#6431](https://github.com/kody-hq/kody/pull/6431),
  [#6233](https://github.com/kody-hq/kody/pull/6233),
  [#6236](https://github.com/kody-hq/kody/pull/6236),
  [#6262](https://github.com/kody-hq/kody/pull/6262),
  [#6375](https://github.com/kody-hq/kody/pull/6375))
- **CLI:** Fixes `kody search` sending traffic to production when given a custom
  API destination, stops concurrent `kody` processes from clobbering saved
  accounts, preserves custom `--mcp-url` and `--api-url` values in the git
  credential helper, and stops streamed output from mangling multibyte
  characters. ([#6301](https://github.com/kody-hq/kody/pull/6301),
  [#6289](https://github.com/kody-hq/kody/pull/6289),
  [#6415](https://github.com/kody-hq/kody/pull/6415))
- **Apps:** Fixes removed org members continuing to receive or send realtime
  frames by closing revoked sockets, fixes deferred fetches and visit cleanup in
  previews, and fixes a crash under sustained app traffic.
  ([#6273](https://github.com/kody-hq/kody/pull/6273),
  [#6417](https://github.com/kody-hq/kody/pull/6417),
  [#6436](https://github.com/kody-hq/kody/pull/6436),
  [#6339](https://github.com/kody-hq/kody/pull/6339),
  [#6430](https://github.com/kody-hq/kody/pull/6430))
- **Dashboard:** Fixes social sign-in waiting on the human check, adds recovery
  states when the sign-in challenge fails to render, locks
  `kody.codes/mcp?org=<org>` consent to the requested org, and fixes outdated
  desktop apps failing sign-in without guidance plus manual Check for Updates
  dialogs. ([#6277](https://github.com/kody-hq/kody/pull/6277),
  [#6353](https://github.com/kody-hq/kody/pull/6353),
  [#6349](https://github.com/kody-hq/kody/pull/6349),
  [#6245](https://github.com/kody-hq/kody/pull/6245),
  [#6290](https://github.com/kody-hq/kody/pull/6290))
- **MCP:** Fixes tool results near the response size limit getting clipped by
  falling back to compact JSON, and fixes status page probe false alarms and
  overlapping-incident downtime counts.
  ([#6293](https://github.com/kody-hq/kody/pull/6293),
  [#6225](https://github.com/kody-hq/kody/pull/6225),
  [#6292](https://github.com/kody-hq/kody/pull/6292),
  [#6424](https://github.com/kody-hq/kody/pull/6424))

## Breaking changes

- **Credentials:** Package credential suppliers (`supplier: "executor"`) are now
  enabled for every org with the rollout flag removed, so a required executor
  need can block a run, trigger, or app visit when the runner or visitor has no
  eligible connection or grant. `ownerCredentialForVisitors: true` is deprecated
  and logs a warning on publish. **Action:** connect or grant access when an
  executor-supplied credential is required, and replace
  `ownerCredentialForVisitors: true` with `supplier: "publisher"` in
  `package.json`. ([docs](https://kody.codes/docs/credentials),
  [#6318](https://github.com/kody-hq/kody/pull/6318))
- **Credentials:** Every publish now stamps the credential needs declared in
  `kody.credentials` (including an empty stamp when none are declared) instead
  of scanning source code, so a package that uses an undeclared credential fails
  at runtime with `credential_need_undeclared` after its next publish.
  **Action:** list every credential your package uses in `kody.credentials` with
  a description and publish again, or set
  `x-kody-secret-resolution: headers-only` on fetches forwarding literal
  placeholder text.
  ([docs](https://kody.codes/docs/credentials#declare-needs-in-kody.credentials),
  [#6392](https://github.com/kody-hq/kody/pull/6392))

## Try it

- Seal an unpublished app into a hosted preview with
  `kody preview create <package-id>` and share it using
  [Hosted previews and share links](https://kody.codes/docs/package-apps#hosted-previews-and-share-links).
- Install one of your package apps from its package page on macOS to run it as
  its own standalone app, or customize its window and menu in
  [Install as a desktop app](https://kody.codes/docs/package-apps#install-as-a-desktop-app).

Questions or feedback? Join us on the
[Kody Discord](https://kcd.im/kody-discord).
