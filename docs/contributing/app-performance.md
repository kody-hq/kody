# Web app performance

Measure before and after a web app change and put the comparison in the PR. For
server work, count sequential binding round trips rather than timing a local
page load.

- [Server](#server-round-trips-per-page): lower sequential depth first, then
  repeated reads, then total reads.
- [Navigation](#client-what-a-click-waits-for): compare requests on hover and
  click when changing page data.
- [Bundles](#bundles-what-every-page-downloads): check the shared download when
  changing client imports.
- [Production timing and replica reads](./performance/d1-timing-and-replica-reads.md):
  interpret `Server-Timing` and keep writes off replica-backed GETs.

## What costs time

In production a page costs roughly **sequential depth × one binding round
trip**. A D1 read from a Worker placed away from the database takes tens of
milliseconds; locally it takes one or two. A page that reads 12 rows one after
another is fast on your machine and slow in production. So local wall-clock time
tells you little. Count round trips and how many of them wait on each other.

Fix in this order:

1. **Depth.** Start independent reads together (`Promise.all`), or send them as
   one `db.batch`. A read that needs an earlier result is the only kind that has
   to wait.
2. **Repeats.** A lookup that several layers need (user, org, membership, flag,
   entity source) goes through `memoizeReadPerRequest` in
   [`request-context.ts`](../../packages/worker/src/request-context.ts), so the
   shell, the session check, and the page share one read per GET.
3. **Count.** Drop reads the page does not render.

Page data on the client goes through `createPageQuery`
([TanStack Start](./tanstack-start.md)). A loader that calls a server function
directly is read on hover and again on click; a page query is read once.

## Workspace data loads

Overview reads bounded lists for its cards. The
[Overview data helpers](../../packages/worker/src/app/workspace-overview-data.ts)
read the next four runnable jobs and six recent runs. The execution card's Total
and Running counts match the seven-day charts; Open errors uses the Activity
page's untriaged count. The
[billing summary](../../packages/worker/src/app/account-usage-data.ts) reads
credit attribution, included compute, and the credits alarm.

The [Jobs loader](../../packages/worker/src/app/account-jobs-data.ts) reads 100
jobs per page, enabled first and then by next run time within each group. It
looks up package labels for the page and the selected job.
[Job inspection](../../packages/worker/src/jobs/inspect.ts) looks up the
selected job independently so its detail is available off-page.

## Server-render-first sections

Start every first-paint read in the route loader. Await it by default; list only
slow reads in `loadPageQuery`'s `sections` option so they can finish during the
render budget and stream through TanStack Query when they miss it. Render each
section with `PageSection` and a placeholder that matches the loaded panel's
shell and minimum size. This keeps the first response useful without shifting
the rest of the page when a slower read completes.

The app render budget is **1 second** and the marketing budget is **300 ms**,
both measured from request receipt. A section that misses the deadline remains
pending in the Query cache and is dehydrated for streaming.

```bash
npm run app-perf -- cls --org <slug> --package <org>/<name> --max 0.01
npm run app-perf -- cls --org <slug> --package <org>/<name> --max 0.01 --stream
```

`cls` uses a fresh browser context for each route at desktop and mobile tall
viewports, reports session-window maximum CLS, the elements that moved, and
post-load `_serverFn` reads. `--stream` sends the perf-probe header on document
requests so slow sections are forced to remain pending.

## Measure

Start the dev server with the binding probe and sign in:

```bash
VITE_KODY_PERF_PROBE=1 npm run control-kody -- dev
npm run control-kody -- login --email <you>
```

The [binding probe](../../packages/worker/start/perf-probe.ts) associates D1,
Durable Object, R2, KV, and queue calls with the request that made them. The
[HTTP entry point](../../packages/worker/start/http-entry.ts) loads it only in
dev with this flag; the [build verifier](../../tools/ci/verify-redact-build.mjs)
rejects it in production source maps.

### Server: round trips per page

```bash
npm run app-perf -- ssr --org <slug> --package <org>/<name> --out before.json
# make the change
npm run app-perf -- ssr --org <slug> --package <org>/<name> --out after.json
npm run app-perf -- compare before.json after.json
```

Each line is one document request:

| Column    | Meaning                                                       |
| --------- | ------------------------------------------------------------- |
| `d1`      | D1 round trips. A batch is one.                               |
| `depth`   | Round trips that waited for an earlier one. Lower this first. |
| `repeats` | Same SQL text sent again. Parameters are not compared.        |
| `other`   | Calls to other bindings, by name.                             |
| `ttfb`    | Local time to first byte. Only compare it against itself.     |

`--trace <route>` prints every round trip of one route with the function that
issued it, which is how you find the caller of a repeat or a serial chain.
`compare` prints the Markdown table for the PR. The route list is
[`tools/app-perf/routes.txt`](../../tools/app-perf/routes.txt); add a line when
you add a surface. Counts depend on the data in the account, so compare runs
against the same local data.

### Round-trip budgets

Every route in `routes.txt` has a budget for its sequential depth in
[`tools/app-perf/round-trip-budget.ts`](../../tools/app-perf/round-trip-budget.ts),
the one place budgets live. Depth is counted per request in
`packages/worker/src/binding-round-trip-timing.ts` from the same D1 and binding
wrappers that feed `Server-Timing`. Dev, preview, and test workers also send
`x-kody-round-trips: depth=<n>; ms=<n>; chain="<calls>"`, where `chain` lists
the calls on the deepest chain (`D1 <table>` or `<BINDING>.<method>`).
Production sends only the counts in `Server-Timing`.

```bash
npm run app-perf -- budget --org <slug> --package <org>/<name>
```

CI runs the same check in `e2e/round-trip-budget.spec.ts` against an account
seeded with `tools/app-perf/seed-large-account.ts` (about 200 packages and 70
jobs; the RunLog seed is skipped because the web server holds it). A failure
names the route, its depth, its budget, and the chain. Budgets are the measured
depth plus 1: lower a budget when you lower a route, and give a reason in the PR
when you raise one.

### Client: what a click waits for

```bash
npm run app-perf -- nav /@<slug>/-/overview /@<slug>/-/repositories /@<slug>/-/credentials
```

Opens the first path in Chromium, then hovers and clicks the link to each next
path. For each it lists the requests sent on hover, the requests sent on click,
and the time from click to the new URL. A page read that appears under both
hover and click means the preload was thrown away.

### Bundles: what every page downloads

```bash
npm run build
npm run app-perf -- bundle execution-contexts credentials
```

Prints the gzip size of the chunks every page loads before it can run, largest
first, and what each named route chunk adds on top. A library that only one
route needs belongs behind that route, not in the first list.
`--max-entry-kb <n>` exits non-zero when the every-page download is larger.
