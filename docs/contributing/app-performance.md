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

## Route audit coverage

The local coverage check matched the generated route tree to the pages the
browser and the signed-in trace actually reached. With JavaScript disabled, 219
distinct public destinations rendered a heading and readable main content across
47 route patterns, including 24 agent walkthroughs. Two historical feature links
also reached the Credentials page.

The signed-in check requested 81 account and workspace URLs. Fifty returned a
page across 47 route patterns. Twenty-nine redirected and two returned 404 for
the test account. A separate seeded admin check confirmed that 18 admin routes
render their first heading in the initial response. Admin Insights went from 70
to 61 D1 calls and from 12 to 11 sequential D1 steps on a local cache miss.
Links that need an existing record or approval and production click timings need
more evidence.

## Workspace data loads

The local before and after run requested the same 33 URLs. Of the 31 requests
that returned a page in both runs, D1 calls dropped from 419 to 234. Adding up
the longest chain of binding calls on each page gives 225 steps before and 169
after. Secrets and MCP Servers redirected in both runs with the test account, so
those numbers do not cover their destination pages. The public workspace profile
still uses eight steps when signed in and went from four to three when signed
out. Its signed-in D1 calls fell from 19 to 15.

The old Secrets and MCP Servers index URLs each make two D1 calls before
redirecting. The filtered Credentials views they open each make 10 calls across
six sequential steps in the signed-in local trace. They share one list query, so
switching the filter can reuse the loaded list. The older package-scoped Secrets
view and MCP OAuth result page still serve directly. They took nine and eight D1
calls, respectively. The route budget exercises the redirects, the filtered
Credentials views, and both of those legacy pages. On the large account,
batching the package Secrets reads cut its longest chain from nine steps to
seven. The other three destination views each took six steps.

Overview loads its execution totals and charts first. As the lower cards come
into view, the
[Overview data helpers](../../packages/worker/src/app/workspace-overview-data.ts)
read up to five repositories, six recent runs, and four upcoming jobs. Total and
Running match the seven-day charts. Open errors uses Activity's untriaged count.
The [billing summary](../../packages/worker/src/app/account-usage-data.ts) reads
credit attribution, included compute, and the credits alarm.

The [Jobs page loader](../../packages/worker/src/app/account-jobs-data.ts) shows
up to 100 jobs per page, enabled first and then by next run time within each
group. It reads one extra row to detect a next page, looks up jobs linked from
outside that batch by ID, and shares package labels between the list and the
selected job. Recent runs and highlighted parameters are separate reads.

The [Files loader](../../packages/worker/start/server/files.ts) resolves the
signed-in workspace and checks whether Files is enabled. It starts the file list
and selected-file preview together. The list reads the file catalog for
permissions and reuses it for the visible list, then reads storage usage for the
upload controls. Deleted file entries are returned only for Trash. Opening Apps
& Packages requests the repository list. Opening a repository requests its tree,
and selecting a file in it requests the preview.

| Page                                                | What the first panel waits for                                                                                                                                                                                                                                                                                                   | What loads separately                                                                                                                                                                                                                               |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public profile                                      | The profile and viewer session start together. After the visibility check, the profile counts, activity, and repository branch start together. That branch waits for the owner and membership, then reads repositories and access rules together. The visible job and webhook badges wait for the repository rows they describe. |                                                                                                                                                                                                                                                     |
| Apps                                                | Workspace access and saved app packages. Apps skips the organization profile and plain repository reads. It resolves launch links after filtering the rows to what the viewer can see.                                                                                                                                           | Sorting and filters use the list already on the page.                                                                                                                                                                                               |
| Profiles                                            | Workspace access, the profile tree, and token counts. The last two start together.                                                                                                                                                                                                                                               | Grant options load when you create a root profile or open Give access. An existing grant can also need a name for its visible row.                                                                                                                  |
| Billing                                             | Billing access, the active plan, and any current Stripe subscription status.                                                                                                                                                                                                                                                     | Referral history, counts, and eligibility load when the referral section comes into view.                                                                                                                                                           |
| Activity                                            | Workspace access and the current page of recent runs. A machine-specific Ran on filter also loads its name.                                                                                                                                                                                                                      | The summary and selected run use separate queries. The Ran on picker fetches choices when opened, and supplemental reports load when visible.                                                                                                       |
| Follows                                             | Workspace access and the [followed packages and repositories](../../packages/worker/src/app/follows-web.ts).                                                                                                                                                                                                                     | Delivery warnings load after the list appears when there is something to check. Recent updates load when their panel comes into view. In the local trace the first response skipped four artifact-cache reads and one D1 call.                      |
| Waiting                                             | Workspace access, outstanding reminders, and invitations.                                                                                                                                                                                                                                                                        | Setup reminders, usage, recent errors, and the first-job hint load after the initial list. This took three OAuth storage calls off the first response in the local trace.                                                                           |
| Email                                               | Workspace inbox access, the message list, and the selected message if the link opens one.                                                                                                                                                                                                                                        | Text loads on tab open. HTML Source reuses the preview. Usage, destination settings, and delivery history load when visible. Sender options load when **Package rules for this sender** opens.                                                      |
| Connect an agent                                    | Workspace access and the MCP URL for a verified account. The choices are built into the page.                                                                                                                                                                                                                                    | Connected badges reuse the Agents list query, which refreshes in the background. The instruction page needs only its selected agent and the MCP URL.                                                                                                |
| Agent usage                                         | Workspace access and the usage counts.                                                                                                                                                                                                                                                                                           | Connection names reuse the Agents list cache and refresh after the counts appear when a visible row needs a name. The Agents list loads its usage summary when that panel comes into view.                                                          |
| New repository                                      | Workspace access and whether the personal account is available as the default owner.                                                                                                                                                                                                                                             | The list of eligible owners loads when the Owner picker opens. Creating the repository checks access in the selected account.                                                                                                                       |
| Overview                                            | Workspace access, recent run totals, the activity chart, and whether billing can be shown.                                                                                                                                                                                                                                       | Repositories, skills, recent runs, upcoming jobs, run locations, and the billing summary load as their sections come into view.                                                                                                                     |
| Usage                                               | Workspace access and the usage summary, including the plan, compute usage, and Credits balance.                                                                                                                                                                                                                                  | [Plan limits and package attribution](./architecture/entitlements.md#usermeter) load separately when visible. A link straight to attribution starts that read as soon as the section mounts.                                                        |
| Integrations                                        | Workspace access and connected integrations.                                                                                                                                                                                                                                                                                     | The platform catalog loads when it comes into view. Package options come from a separate query.                                                                                                                                                     |
| Execution contexts                                  | Workspace access, the feature flag, and, when enabled, the machine list and execution chain. A direct machine link includes its summary. The route reuses the workspace it already resolved.                                                                                                                                     | The page skips unused team and workspace lists. Machine access and Run history load when their panels come into view. Audit log loads when opened. The machine access read only looks up profiles when there is a shareable command or destination. |
| Workflows                                           | Workspace access and recent saved runs. A direct link reuses the selected run from the list or reads its saved projection by ID.                                                                                                                                                                                                 | When saved statuses need a live refresh, the list refreshes in the background. Selecting an older run outside the cached list reads that run's saved projection.                                                                                    |
| Jobs                                                | Workspace access, the current list of jobs, and package labels. A direct link to a specific job reads it in the same request and reuses the list entry and package label when available.                                                                                                                                         | The job's recent runs and parameters load when those sections come into view.                                                                                                                                                                       |
| MCP servers                                         | Workspace access and saved server settings.                                                                                                                                                                                                                                                                                      | The new and detail screens share a cached list. Live status and provider marks load together after saved rows are usable. The package picker loads when opened.                                                                                     |
| Package Credentials, Default mappings, and Triggers | Package access, declared credential needs, usable credentials, and saved mappings. Webhook eligibility and saved mappings can read in parallel.                                                                                                                                                                                  | The full credential list is used only by Credentials. Only Triggers checks approval for disabled webhook instances. Mapping choices load when Change opens.                                                                                         |
| Admin system email                                  | Admin access, the inbox list, and the selected message with its default HTML preview and attachment count.                                                                                                                                                                                                                       | Text loads when its tab opens and the request is recorded in the admin audit log. The MCP message tool reads the full message, including raw MIME.                                                                                                  |
| Admin Insights                                      | Admin access and an aggregate snapshot. The dashboard totals and activation funnel share the same user counts. Fleet usage and package errors start alongside the other dashboard reads on a cache miss.                                                                                                                         | Session Insights has its own page and query.                                                                                                                                                                                                        |
| Connected apps                                      | Personal account access and approvals for apps to run as you.                                                                                                                                                                                                                                                                    | Sign in with Kody grants and connected agents get separate requests as their panels come into view. The app sign-in revoke dialog loads credential choices when opened.                                                                             |
| Workspace Settings                                  | Workspace access and settings for the editor.                                                                                                                                                                                                                                                                                    | Custom domains load when the section comes into view for a viewer who can manage domains.                                                                                                                                                           |
| Secret Providers                                    | Workspace access, current bindings and grants, and the approval card for an approval link. The approval check starts alongside the lists.                                                                                                                                                                                        | The Package and Door-key secret pickers each fetch options when opened.                                                                                                                                                                             |
| Teams                                               | Workspace access, team cards, and current team members.                                                                                                                                                                                                                                                                          | Eligible workspace members load when an Add member picker opens. Team invite links load when an invite section comes into view. The team cards share each list.                                                                                     |
| Members                                             | Workspace access and the member list.                                                                                                                                                                                                                                                                                            | Active links and pending invites load when their sections come into view. Sending an addressed invite also refreshes the pending list. Full team choices load when the advanced invite options open.                                                |
| Grants                                              | Workspace access, direct grants and their subjects. The member list supplies the member count. Team lookup and revoke permissions overlap the other reads where possible.                                                                                                                                                        | The organization-wide forms request their choices when scrolled into view. A person’s or team’s access page loads its own details when opened.                                                                                                      |
| Access for a person, team, or everyone              | Workspace access, the subject’s identity and current grants, and which direct grants the viewer can revoke.                                                                                                                                                                                                                      | The Give access form loads shareable packages and credentials when it comes into view. That request checks the subject and the viewer’s permissions again.                                                                                          |

## What belongs in a loader

Package Details and Settings use the session the site shell already loaded.
Their server request still checks package access. Package Details loads the
README, checks for agent docs, and reads the public security summary. Settings
skips those three reads. Opening **Package usage** on Settings starts a
[separate credit-attribution read](../../packages/worker/start/server/package-credit-attribution.ts).
In the signed-in local trace for `/@jane/loader-audit`, Settings went from 31 D1
calls to 30. Sharing the published manifest within each read request cut
bundle-cache calls from three to two on both pages. URL resolution checks the
public listing slug and the saved package slug in parallel. Those can point to
different packages after a rename, so the page keeps both checks. When the URL
resolver has already looked up a listing by package ID, Settings reuses that
result. For public apps, the owner’s approval notice starts alongside the other
owner settings reads.

Public pages serve their readable text and primary data in the initial HTML so
people and agents can read them with JavaScript off. Signed-in pages wait for
the data needed to use the visible part of the main panel. Fetch options,
pickers, and other hidden content when the user opens them. Load secondary
panels when they come into view.

For signed-in page reads, use `ensureQueryData` with a key scoped to the current
account and workspace. The server filters lists to what the viewer can see, and
links come from those lists. Following a package link can render cached data
immediately while a stale query refreshes in the background, including the
Connected People page for a package app. A newly granted package shows up when
the list refreshes. A revoked package may still be visible in the current
session's cache until that cache is cleared or the session ends.

Fresh document requests, server reads, and writes still check access. Use the
request for the data itself to make that decision and handle a sign-in or access
denial from its response. Avoid a separate permission request just to follow a
link. Sensitive pages such as admin and credentials use their page-data request
to recheck access before showing cached content on a revisit.

Approval links wait for the permissions and the request they are about to show.
On Integration Approval, the server loads connected integrations, OAuth apps,
and provider marks in parallel. A link with an integration name and package ID
also reads that package from the current workspace to identify the request. The
platform catalog is a separate read. The billing success page completes checkout
under a write lease, so it runs on navigation and skips hover preloading.

Key Approval builds the approval card while the Key list loads. A selected Key’s
detail depends on that list. The
[legacy Secrets and approval loader](../../packages/worker/src/app/account-secrets-data.ts)
shares the saved-package read between the list's package labels and the approval
lookup. The Secret Providers entry request took eight D1 calls across six steps
in the local trace, with no picker reads. The route is included in the
large-account performance check.

If a first-paint section can show a placeholder, use `loadPageQuery`'s
`sections` option and a `PageSection` placeholder that matches the panel's
minimum size. The section can stream when it misses the render budget.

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

Add `--click-immediately` to skip the hover wait and measure what happens when
someone clicks right away. Include the same destination twice in the route
sequence to compare the first click with a revisit in the same browser tab.

Pass `--ready='[data-testid="page-content"]'` with a selector for usable content
on the last destination. The trace reports time to that content each time it
visits the same path. Pick a marker that appears with the data, such as the
results table or the empty state. A timed-out check reports `null`.

The `serverRequests` list reports first-party server function responses. The
wait time runs from the browser sending the request to receiving the first byte.
The download time runs from the first byte to the last. Use the `Server-Timing`
fields to see which parts of that wait the Worker measured. Request start, first
byte, and response end are also measured from the click so they can be compared
with when the destination becomes usable. Negative times mean the request was
already underway before the click.

Use `--viewport=desktop --height=900` to measure a normal desktop fold. The
taller default viewport is useful when checking layout shifts farther down the
page, and it can bring optional sections into view earlier.

For a hard reload, use the same page marker on both builds:

```bash
npm run app-perf -- reload /@<slug>/-/overview --ready='[data-testid="workspace-dashboard"]' --samples=5
```

This turns off Chromium's HTTP cache, keeps the signed-in session, and reports
time to first byte and time to the visible marker for each reload. The server
can already be warm. Run both builds with matching fixtures and viewport sizes.

The trace uses Chromium’s click event when the document stays mounted and
reports how long the automation took to dispatch the event separately. When a
full document navigation replaces the event record, it uses the automation clock
and labels that fallback in the output.

`clientWork` shows script requests and browser tasks of 50 ms or longer that
overlap the measured navigation. This can show when a route chunk arrives or
whether a long task blocks the browser. It leaves short tasks uncounted.

On a local Overview to Apps click, a Chromium CPU profile showed Redact’s
`rememberSubtree` as the largest named JavaScript function in both samples,
about 26 ms on the first click and 24 ms on the revisit. It walks the existing
render tree while saving a checkpoint for a render that may need to be undone.
The profile brackets the click with automation and uses development bundles.
These samples identify renderer work to investigate in the production build.

The optimized build served locally showed the same checkpoint function in its
source maps. It accounted for about 23 ms on the first click and 22 ms on the
revisit in the CPU profile. Apps was usable at 149 ms and 75 ms respectively in
that run. Both the browser and the Worker ran locally.

### Bundles: what every page downloads

```bash
npm run build
npm run app-perf -- bundle execution-contexts credentials
```

Prints the gzip size of the chunks every page loads before it can run, largest
first, and what each named route chunk adds on top. A library that only one
route needs belongs behind that route, not in the first list.
`--max-entry-kb <n>` exits non-zero when the every-page download is larger.
