# control-kody

Cloud Agents verify Kody with one CLI and a Feature Map instead of throwaway
scripts. The CLI wraps `dev:ensure`, seed login, authenticated HTTP, PR preview
smoke, `/health` SHA checks, and the Feature Map.

**Local verification is the default** for UI and API changes: `doctor`, `dev`,
`login`, then `request` / `browse` / `execute` on localhost. Use a PR `preview`
only when local cannot exercise the change — Workers / service bindings, Durable
Objects, real OAuth or inbound third-party webhooks, deploy / wrangler / config,
the real remote Artifacts namespace, or other production-like surfaces. Local
`packageSave` / publish use the mock Artifacts API. See
[Local limitations](./cloud-agents.md#local-limitations).

```bash
pnpm run control-kody -- doctor
pnpm run control-kody -- dev
pnpm run control-kody -- login
pnpm run control-kody -- request GET /session
pnpm run control-kody -- request GET /account/packages.json
pnpm run control-kody -- request GET /@jane/-/waiting --dump --contains 'Waiting'
pnpm run control-kody -- request GET /account/waiting 302 --contains /@jane/-/waiting
pnpm run control-kody -- request GET /account/organizations/new --contains 'Create organization'
pnpm run control-kody -- browse --path /account/organizations/new
pnpm run control-kody -- map waiting
pnpm run control-kody -- map --check
pnpm run control-kody -- health --sha <commit>
pnpm run control-kody -- health --origin https://kody.codes --sha <merge-sha> --wait
pnpm run control-kody -- preview --pr 42 --check /@user-me/-/waiting
pnpm run control-kody -- browse --origin <preview> --path /@user-me/pkg [--record] [--screenshot .tmp/page.png] [--color-scheme light|dark|both]
pnpm run control-kody -- package-create --origin <preview> --package-name <leaf-or-@scope/leaf> [--head-ahead] [--org <slug>]
pnpm run control-kody -- execute --origin <preview> --code-file fixture.ts [--params-file params.json] [--org <slug>]
pnpm run control-kody -- search --origin <preview> --query "packageSave" [--domain packages] [--org <slug>]
```

Same entry: `node tools/control-kody.ts`.

`doctor` checks Node 26,
[Playwright browsers](./cloud-agents.md#playwright-browsers), git hooks,
installed dependencies, and origin `/health`. For local D1, it probes seed login
when a local origin is running; otherwise it looks for a readable `users` table
in the configured Wrangler persist directory. A non-local origin skips the local
D1 check. Use the remediation printed for a failing check.

`health --sha` succeeds when `/health` `commitSha` equals the argument, uniquely
starts with it (git short SHA, 7+ characters), or is a descendant that contains
it (`git merge-base --is-ancestor`). A later main HEAD deploy still counts as
the merge being live. `--wait` polls every 20 seconds until that is true
(default 30 minutes, `--wait-minutes <n>`), so do not write sleep loops.

## Feature Map

[`.agents/skills/control-kody/references/features/`](../../.agents/skills/control-kody/references/features/README.md)
holds verification notes (how to seed, reach, and assert). The route inventory
is generated from
[`packages/worker/start/routeTree.gen.ts`](../../packages/worker/start/routeTree.gen.ts)
(`FileRoutesByFullPath`). After adding a route file under
`packages/worker/start/routes`, run `pnpm run routes:generate` so that file
includes the TanStack Start `Register` block (the same output as the Vite
plugin). `pnpm run routes:generate:check` (in `validate` and CI) fails when the
committed tree drifts. Feature prefixes in
[`tools/control-kody/feature-catalog.ts`](../../tools/control-kody/feature-catalog.ts)
only group that inventory — do not hand-maintain path lists.

`map` prints the generated inventory (optionally filtered by feature id).
`verify <id>` runs every `pnpm run control-kody -- request GET|HEAD ...` line in
that feature's notes against the resolved origin (add `--origin <preview>` for a
PR preview) and prints one ok/FAIL line per check. Keep those lines runnable: a
test parses every one. `map --check` (and `pnpm run feature-map:check` in CI)
fails when notes cite unknown routes, a required user-facing prefix has no notes
(and no exemption), or a notes file is missing / orphaned. When you add a new
user-facing area, add a short notes file and a prefix in the catalog; leaf
routes under an existing prefix need no catalog edit.

After `login`, keep using `request` for HTML and JSON assertions. Do not `cat`
the session cookie into `curl` or Python. `request --dump` writes the raw body
to `.tmp/control-kody-body`. `request --contains <text>` fails unless that
substring is in the body (Location is included for redirects). `request` uses
`redirect: 'manual'` (same as `preview --request`), so form POSTs that 302 stay
as status + Location instead of dumping the followed HTML. Without `--dump` or
`--json`, HTML responses print a short outcome (status, Location, title,
alerts). `request` fetches GET/HEAD first and only POSTs `/auth` when the
response is HTTP 401 or login HTML, so public pages such as `/pricing` do not
need a session. Mutating methods log in first when no cookie exists.
`--skip-login` sends the request with no session cookie (anonymous) and skips
login/refresh, even when a cookie file exists for the origin.

`preview` forwards its flags to `preview:manual-test`. `--pr`, `--request`, and
`--check` work without a `--` separator. `--check` reuses the seed user's
session, so signed-in redirects such as `/login` and `/signup` answer 302; check
public pages with `--public-check <path>`, an anonymous GET that expects 200. A
`--request` spec accepts the same trailing `--dump` / `--contains <text>` flags
as `request`, for example
`preview --pr 42 --request 'GET /pricing --dump --contains Unique worker-days'`.

Repeat `--form name=value` to send `application/x-www-form-urlencoded`. Add
`--multipart` for `multipart/form-data`; a `@` value is a file path
(`--form avatar=@./avatar.png`). Most website mutations (org create, profile
upload, secrets) use Start server functions — assert the page with `request` /
`browse`, or mutate via `execute` / MCP, not retired `/account/*.json` action
POSTs. Remaining protocol JSON GETs include `/session`,
`/account/packages.json`, and `/account/export.json`.

`preview --request` leaves redirects manual, and `--contains` also sees
`Location`:

```bash
pnpm run control-kody -- preview --pr 42 --request 'GET /account/waiting 302 --contains /@user-me/-/waiting'
```

`--header` (repeatable, `Name: value`) sets request headers when a protocol
needs them (`Cookie` and `Content-Type` are rejected because the session and
body own them). The same `--header` works inside a `preview --request` spec.

`browse` reuses the seed cookie stored in `.tmp/control-kody-cookie` (from
`login` or `preview`) and injects it into headed Playwright Chromium via
`addCookies` (same pattern as `e2e/playwright-utils.ts`). It opens `--path`
already signed in. Before launch it runs the same Playwright revision doctor as
`doctor` and fails with the `pnpm run test:e2e:ensure` / unzip remediation when
Chromium is missing — do not run `playwright install chromium` on Cloud Agents.
Pass `--record` to write video under `.tmp/control-kody-browse` (needs
Playwright ffmpeg: `pnpm exec playwright install ffmpeg` — small download),
`--screenshot <path>` to write a PNG of the loaded page (PR walkthrough
evidence), `--color-scheme light|dark|both` to set `prefers-color-scheme`
(`both` writes `<shot>-light.png` and `<shot>-dark.png`), `--headless` for
environments without a display, and `--close-after <ms>` for scripted smoke.
`--screenshot` (headed or headless) closes after the capture when
`--close-after` is omitted. Prefer MCP/API/`execute` for proof; use `browse`
only when UI is under test. Walkthrough screenshots of account, approval, and
other focused pages must come from this live origin (local `dev` or the PR
preview), not a `file://` dump of `renderToString` HTML — those shots lack
SiteHeader, tokens, and real layout. Cursor `computerUse` drives its own browser
and cannot attach to the CLI-opened Chromium — for computerUse, open
`/login?redirectTo=<path>` with the public seed credentials instead of retyping
a long package URL after landing on `/account`.

`doctor` checks local APP_DB readiness. A failed local `login` (unmigrated or
unseeded D1) prints:

```bash
pnpm run migrate:local
node tools/seed-test-data.ts --local
```

## Seed login

`login` and `request` pick credentials from the origin host:

- `localhost` / `127.0.0.1` → `jane@example.com` / `ilikecode`
- anything else (PR preview, production) → `me@kentcdodds.com` / `ilikecode`

Override with `--email` / `--password`. Site-admin capabilities (for example
`adminPackageCredentialSupplierReport`) are hidden from non-admin sessions, so
`execute` as `jane@example.com` reports `Tool "…" not found`. Locally, run them
as the admin seed (`node tools/seed-test-data.ts --local` makes
`kody@example.com` an admin by default):
`pnpm run control-kody -- execute --email kody@example.com --code-file f.ts`.
Capabilities behind a feature flag the seed user lacks report the same error,
for example `fileCreate` and the other Files capabilities behind
`files-workspace`. `FILES_COLLABORATION_ENABLED` overrides that flag, so unset
it first: `false` keeps Files off even after a reseed. Reseed with the flag on:
`node tools/seed-test-data.ts --local --enable-flag files-workspace`.
`--cookie-file` defaults to `.tmp/control-kody-cookie` and stores the origin and
email that created the session, so a leftover local cookie is not sent to a
preview and `--email` does not reuse another user's cookie for the same origin.
MCP commands also store the `--org` slug beside the OAuth token; a different org
remints the token and keeps the login cookie. `preview` uses
[`preview-manual-test`](./preview-manual-testing.md) and its own seed.

`package-create` registers a stub saved package through MCP
`packageGetGitRemote({ create: true, name })` on local `pnpm run dev` or a PR
preview. Pass the package name leaf or `@owner/leaf` with `--package-name`. It
reuses `--origin`, `--email`, `--password`, `--cookie-file`, `--json`, and
`--org <slug>`. Pass `--package-name <leaf-or-@scope/leaf>` (required;
`--kody-id` is an alias), `--description` (optional), and `--head-ahead` to push
one unpublished commit so the package page can show **HEAD ahead of published**.
Do not POST a create action to `/account/packages.json` — that endpoint has no
package-create action. Logged-in testing does not require agents to hand-roll an
MCP OAuth dance — the CLI does it for them. The command refuses
`https://kody.codes`. Package source persistence (`packageGetGitRemote`,
`packageSave`, publish) works on local `pnpm run dev`: the generated origin
config drops the always-remote `ARTIFACTS` binding so the mock Artifacts API is
used. Prefer `package-create` / `execute` against localhost; use a PR preview
when you need the real remote Artifacts namespace. See
[Local limitations](./cloud-agents.md#local-limitations).

`execute`, `search`, and `api` use the same OAuth client against a preview or
local origin. `api` calls one MCP `api` operation: `--operation <operationId>`
plus an optional JSON `--params-file`. Use it for api-only operations that
refuse `execute`, such as `cliCredentialBootstrap`. `execute` reads an ESM
module from `--code-file` (default export) and optional JSON `--params-file`.
`--execute-args-file` merges a JSON object into the execute call, such as a
`credentials` call map. When execute returns `inProgress` with an
`idempotencyKey` (the run outlived the transport budget), the CLI re-reads that
key every 5 seconds for up to 15 minutes and prints the finished result. Change
the window with `--follow-minutes <n>` (`0` prints the in-progress handle), and
resume a run later with `--idempotency-key <key>`. `search` takes `--query`, and
optionally `--domain`, `--entity`, and `--limit`. Both refuse
`https://kody.codes`. Do not hand-write a throwaway MCP client script for
preview fixtures. Modules that call `packageSave`, publish, or
`packageGetGitRemote` can run against the local origin (mock Artifacts) or a PR
preview (real Artifacts namespace).

After the seed user belongs to more than one organization, OAuth authorize
refuses to approve until an org is chosen. Pass `--org <slug>` on `execute`,
`search`, and `package-create` (the slug from `POST /account/organizations/new`,
with or without a leading `@`). The CLI sends that slug as `?org=` on authorize.
The session file records the org next to the bearer token. A later call with a
different `--org`, or with `--org` omitted, remints that token and keeps the
login cookie.

## Package credential supplier inventory

Call `adminPackageCredentialSupplierInventory({})` as a signed-in site admin.
Add the counts from each page and pass its `nextCursor` as `cursor` until
`complete` is true. The default page size is 5 packages and the maximum is 10.
The cursor is an offset, not an identifier. This is a live scan rather than a
point-in-time snapshot; repeat if packages are added or removed during the scan.

`serving` and `latest` are separate breakdowns and can count the same version.
`uniqueVersions` counts that version once. Latest is the latest published
pointer, even if it is not serving yet. Mapping counts count each personal or
trigger row once if either version's manifest or stored closure marks its need
as publisher-supplied. They include explicit empty selections.

The inventory reads D1 and existing published KV artifacts. It does not recover
artifacts, write snapshots, store progress, or add an inventory audit record. An
unavailable manifest or invalid closure is not evidence of zero usage.
`supplierVersionsWithIncompleteClosure` counts readable closures whose explicit
supplier or executor required status disagrees with the manifest; missing
closures are counted separately. The static scan counts direct
`kody.visitorNeed()` calls only for versions declaring a capability visitor
need. It does not resolve aliases or dynamic calls, and reports when source is
unavailable or exceeds its read budget.

Use `adminPackageCredentialSupplierClosureBackfill` to fill missing supplier
fields in existing serving and latest closures from stored manifests. Page the
default dry run to completion and check the aggregate against the inventory. Sum
`supplierVersionsWithIncompleteClosure` across pages to compare distinct serving
and latest versions against the inventory's per-side counts. The backfill counts
each version once per package even when it appears on both sides. This count
includes readable closures that disagree with the stored manifest even when they
cannot be safely repaired. `supplierMismatchUnchecked` counts readable closures
without a readable manifest for comparison. `errorReasons` breaks down all
errors; `supplierMismatchErrorReasons` counts just the errors on versions that
also had a supplier mismatch. Both maps contain only reason codes and version
counts.

Start apply with `dryRun: false` and no cursor, then page to completion and
verify that a fresh dry run reports zero updates. Apply logs counts only and
does not recover snapshots or modify credential mapping rows. The backfill only
repairs own needs when stored source proves there are no static package
dependencies. It counts unverified inherited needs and ambiguous repairs as
errors without writing those closures. Republish affected versions to rebuild
their closures rather than applying an ambiguous repair.

## Daily garden

`@kentcdodds/verification-skill-maintain` runs every day at 06:00
America/Denver. It scans the Feature Map on `kody-hq/kody` `main` and spawns one
Cursor Cloud Agent when the catalog is stale or a required route is unmapped.
The agent updates the map, follows
[`ship-pr`](../../.agents/skills/ship-pr/SKILL.md) for low or medium risk, and
records an outcome. Pause with
`kody:@kentcdodds/verification-skill-maintain/pause`.

This is the same shape as the [friction log](./friction-log.md) and e2e flake
hunter packages: a Kody job, not a GitHub cron.

## Related

- [control-kody skill](../../.agents/skills/control-kody/SKILL.md)
- [Manual preview testing](./preview-manual-testing.md)
- [Cursor Cloud Agent notes](./cloud-agents.md)
