# Web app performance

Measure before and after a web app change and put the comparison in the PR. For
server work, count sequential binding round trips, not local wall-clock time.

- [Server](#server-round-trips-per-page): lower sequential depth first, then
  repeated reads, then total reads.
- [Navigation](#client-what-a-click-waits-for): compare hover and click requests
  when page data changes.
- [Bundles](#bundles-what-every-page-downloads): check the shared download when
  client imports change.
- [Production timing and replica reads](./performance/d1-timing-and-replica-reads.md):
  read `Server-Timing` and keep writes off replica-backed GETs.

## What costs time

A production page costs about **sequential depth × one binding round trip**: a
D1 read from a distant Worker takes tens of ms, locally one or two, so 12 serial
reads are fast locally and slow in production. Fix in order:

1. **Depth:** start independent reads together (`Promise.all`) or as one
   `db.batch`; only reads needing an earlier result may wait.
2. **Repeats:** lookups several layers need (user, org, membership, flag, entity
   source) go through `memoizeReadPerRequest`
   ([`request-context.ts`](../../packages/worker/src/request-context.ts)), one
   read per GET.
3. **Count:** drop reads the page does not render.

Client page data goes through `createPageQuery`
([TanStack Start](./tanstack-start.md)): a loader calling a server function
directly reads on hover and again on click; a page query reads once.

## Workspace data loads

Signed-in pages wait only for what the visible main panel needs: workspace
access plus its primary list or record. Pickers, options, invite links, badge
counts, recent runs and other hidden or below-the-fold content load when opened
or scrolled into view (see the loaders, for example
[Overview](../../packages/worker/src/app/workspace-overview-data.ts),
[Jobs](../../packages/worker/src/app/account-jobs-data.ts) (100 per page,
enabled first then next run, one extra row to detect paging),
[Files](../../packages/worker/start/server/files.ts),
[Repositories](../../packages/worker/src/app/org-repositories-data.ts) and
[org management](../../packages/worker/start/server/org-management.ts)). Views
sharing one list (filtered Credentials views) reuse the loaded query. Every
route in `routes.txt` is covered by the
[round-trip budget](#round-trip-budgets).

## What belongs in a loader

- Public pages put readable text and primary data in the initial HTML so people
  and agents can read them without JavaScript.
- Package Details and Settings reuse the shell session; the server still checks
  package access. Details reads README, agent docs and the security summary;
  Settings skips them and loads **Package usage**
  ([credit attribution](../../packages/worker/start/server/package-credit-attribution.ts))
  on open. URL resolution checks listing slug and saved-package slug in parallel
  and keeps both (they diverge after renames). Secondary tabs and
  [Files](../../packages/worker/src/app/package-files-data.ts) load a smaller
  package record through the same access check;
  [Collaborators](../../packages/worker/src/app/handlers/package-collaborators.ts)
  loads choices in view.
- Signed-in reads use `ensureQueryData` with keys scoped to account and
  workspace. Lists are filtered server-side and links come from them, so cached
  data may render instantly while a stale query refreshes; a revoked package can
  stay visible in the session cache until cleared.
- Fresh documents, server reads and writes always check access. Decide from the
  data request's own response (handle sign-in or denial there); never add a
  separate permission request just to follow a link. Sensitive pages (admin,
  credentials) recheck via their page-data request before showing cache on
  revisit.
- Approval links wait for the permissions and the request they show (Integration
  Approval reads integrations, OAuth apps and provider marks in parallel; Key
  Approval builds the card while Keys load;
  [legacy Secrets loader](../../packages/worker/src/app/account-secrets-data.ts)
  shares one saved-package read). Billing success completes checkout under a
  write lease, so it runs on navigation and skips hover preload.
- Placeholder-able first-paint sections use `loadPageQuery` `sections` with a
  `PageSection` sized to the panel minimum. Render budget: **1 second** app,
  **300 ms** marketing, from request receipt; a missed section stays pending in
  Query and streams.

```bash
npm run app-perf -- cls --org <slug> --package <org>/<name> --max 0.01
npm run app-perf -- cls --org <slug> --package <org>/<name> --max 0.01 --stream
```

`cls` uses a fresh context per route at desktop and mobile tall viewports and
reports max session-window CLS, moved elements and post-load `_serverFn` reads;
`--stream` sends the perf-probe header so slow sections stay pending.

CI and local `npm run validate` check the routes in
`tools/app-perf/cls-ci-routes.txt` with forced streaming first. If any response
reports a streamed section in `Server-Timing`, they also measure normal
rendering. Pages without optional sections render the same way in both modes.

## Measure

```bash
VITE_KODY_PERF_PROBE=1 npm run control-kody -- dev
npm run control-kody -- login --email <you>
```

The [binding probe](../../packages/worker/start/perf-probe.ts) attributes D1,
DO, R2, KV and queue calls to their request. The
[HTTP entry](../../packages/worker/start/http-entry.ts) loads it only in dev
with the flag; the [build verifier](../../tools/ci/verify-redact-build.mjs)
rejects it in production source maps.

### Server: round trips per page

```bash
npm run app-perf -- ssr --org <slug> --package <org>/<name> --out before.json
# make the change
npm run app-perf -- ssr --org <slug> --package <org>/<name> --out after.json
npm run app-perf -- compare before.json after.json
```

| Column    | Meaning                                                       |
| --------- | ------------------------------------------------------------- |
| `d1`      | D1 round trips. A batch is one.                               |
| `depth`   | Round trips that waited for an earlier one. Lower this first. |
| `repeats` | Same SQL text sent again. Parameters are not compared.        |
| `other`   | Calls to other bindings, by name.                             |
| `ttfb`    | Local time to first byte. Only compare it against itself.     |

`--trace <route>` prints every round trip of one route with its calling
function. `compare` prints the PR Markdown table. Routes:
[`tools/app-perf/routes.txt`](../../tools/app-perf/routes.txt) (add a line per
new surface). Compare against the same local data.

### Round-trip budgets

Per-route depth budgets live only in
[`tools/app-perf/round-trip-budget.ts`](../../tools/app-perf/round-trip-budget.ts).
Depth is counted in `packages/worker/src/binding-round-trip-timing.ts` from the
same wrappers as `Server-Timing`. Dev, preview and test send
`x-kody-round-trips: depth=<n>; ms=<n>; chain="<calls>"` (`D1 <table>` or
`<BINDING>.<method>`); production sends only `Server-Timing` counts.

```bash
npm run app-perf -- budget --org <slug> --package <org>/<name>
```

CI runs `e2e/round-trip-budget.spec.ts` on an account from
`tools/app-perf/seed-large-account.ts` (~200 packages, 70 jobs; RunLog seed
skipped because the web server holds it). Failures name route, depth, budget and
chain. Budget = measured depth + 1: lower it when you lower a route; justify
raises in the PR.

### Client: what a click waits for

```bash
npm run app-perf -- nav /@<slug>/-/overview /@<slug>/-/repositories /@<slug>/-/credentials
```

Hovers then clicks each next path in Chromium, listing hover requests, click
requests and click-to-URL time. A page read under both hover and click means the
preload was discarded.

- `--click-immediately` skips the hover wait; repeat a destination to compare
  first click and revisit.
- `--ready='[data-testid="page-content"]'` reports time to usable content (pick
  a marker that appears with the data, such as the results table or empty
  state); timeouts report `null`.
- `serverRequests`: per server-function wait (send to first byte) and download
  (first to last byte), plus `Server-Timing` and click-relative start, first
  byte and end (negative = started before the click).
- `--viewport=desktop --height=900` measures a normal fold; the taller default
  exposes lower layout shifts and loads optional sections sooner.
- The click time uses Chromium's event when the document stays mounted, else the
  automation clock (labeled).
- `clientWork` lists script requests and ≥50 ms tasks overlapping the
  navigation.

Hard reload with the same marker on both builds (HTTP cache off, session kept;
server may be warm, so match fixtures and viewport):

```bash
npm run app-perf -- reload /@<slug>/-/overview --ready='[data-testid="workspace-dashboard"]' --samples=5
```

### Bundles: what every page downloads

```bash
npm run build
npm run app-perf -- bundle execution-contexts credentials
```

Prints gzip sizes of chunks every page needs, largest first, and what each named
route adds. A library only one route needs belongs behind that route.
`--max-entry-kb <n>` exits non-zero when the every-page download is larger.

### Page payloads

Serve a production build locally and run the same route list against each build.

```bash
npm run app-perf -- payload --origin http://127.0.0.1:3857 --out /tmp/payload.json / /docs /login
```

For a signed-in comparison, seed identical local accounts in both builds. Use a
separate [control-kody](./control-kody.md) session for each origin.

```bash
npm run control-kody -- login --origin http://127.0.0.1:3857 --cookie-file .tmp/test-session
npm run app-perf -- payload --origin http://127.0.0.1:3857 --signed-in \
  --cookie-file .tmp/test-session --out /tmp/account.json /account /account/security
```

The command reads a session only with `--signed-in`. It rejects cross-origin
routes, document redirects and unexpected document errors. A 404 is valid so the
error page can be measured. Check the route status in each result.

Each route gets a fresh Chromium context at 1440 × 900, with reduced motion,
light mode, and third-party requests blocked. The total includes the median HTML
response by gzip size across five requests and each distinct same-origin JS or
CSS URL requested through hydration and network idle. The JSON records raw, gzip
level 6, and Brotli quality 6 bytes, with each response compressed separately.
Inspect the document status and errors before comparing runs. These are
estimates for an empty browser cache. They exclude images, fonts, data requests,
and transport overhead. Use the navigation and reload probes for timing.
