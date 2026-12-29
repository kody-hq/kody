# Web app rendering and server state

See [process flow diagrams](./tanstack-start-flows.md) for ownership,
navigation, reads, writes, state, authorization, protocols, and deployment.

The web app uses TanStack Start, Router, Query, and Redact. The existing worker
services remain shared business logic. Website reads and mutations use native
Start server functions.

[`getRouter`](../../packages/worker/start/router.tsx) creates a QueryClient for
each server request and each browser router, then installs Router's SSR Query
integration. Router owns matching, navigation, preloading, scroll restoration,
and document assets. Query owns reusable resources and remaining page payloads.
Route loaders retain a head fallback and the exact Query key, rather than a
second copy of the payload. One-time authorization, verification, and approval
pages use foreground Router loaders so their token results do not become
reusable server-state caches.

## Reads and navigation

Use `createPageQuery` for shared query options and `loadPageQuery` in route
loaders. See [navigation freshness](#navigation-freshness) for cache policy and
[page sections](#page-sections) for rendering slow reads.

### Navigation freshness

[`createPageQuery`](../../packages/worker/start/page-query.ts) builds shared
query options for loaders and mounted components. Keys contain the actor,
resource, and normalized resource inputs, including organization and filters
where applicable. The organizations routes share
[`organizationsQuery`](../../packages/worker/start/organizations-query.ts).

A fresh cache hit needs no payload request. An ordinary stale cache hit renders
the retained data and revalidates in the background. A cache miss waits for the
payload. Explicit invalidation waits for authoritative data, even during an
optimistic write. Query receives its own cancellation signal, so canceling one
navigation does not abort a read needed by another observer.

Private navigation also verifies identity in a blocking root loader,
concurrently with the destination loaders. Router waits for that gate before
committing. Every data RPC independently authorizes its own read. The root check
protects cached data without forcing cold reads to wait for a separate round
trip. That same verification request checks access to the destination
organization, so an authorized warm navigation can reuse its cached payload
without a second permission request unless the query has its own authorization
policy. On navigation, a query with `freshAuthorization` can reuse a read for
the exact key sent less than five seconds ago (`freshAuthorizationWindowMs`). It
awaits a qualifying in-flight read (including a hover preload) or uses its
cached result. Without a qualifying read, or after explicit invalidation,
navigation waits for a server read. The
[page-query tests](../../packages/worker/start/page-query.node.test.ts) cover
reuse, invalidation, and cancellation of older in-flight reads. A permission
revoked after a successful read can leave that result eligible for reuse within
the window. The [root loader](../../packages/worker/start/routes/__root.tsx)
still runs its separate access check on private navigations that require session
verification. Server functions independently enforce access. Presentation-only
Credentials, Jobs, and Values filters reuse the committed page authorization.
Known static public pages skip that verification request.

Chat uses TanStack DB collections for the room transcript, participant roster
and inbox. Room sockets deliver events and presence. ChatSession fills gaps
before the collection publishes a new message window. The inbox and badge share
one collection per account. The person's notification Durable Object sends a
short-lived opaque change ID over a separate WebSocket. The browser batches IDs
and reads only the changed rooms. The server verifies the account and current
room access for each read. TanStack DB applies the resulting rows without
resetting the freshness of other rooms. Room revisions order updates even when
read receipts leave the message cursor unchanged. Preview reads renew a
90-second watch. Query reconciles the directory on reconnect, expired IDs,
access changes and periodic refresh.

In the phone app, the Chats tab keeps the signed-in person's inbox query active
for unread badges. Returning to Chats can reuse that successful result for one
badge polling interval (30 seconds). After five seconds, mounting the page
refreshes it in the background. This can show recently revoked room previews
until the refresh completes. An invalidated, failed or inactive private inbox
still waits for a new read. The public opt-in screen has no private rows and can
resume without a badge subscription.

The app disables Query's default focus and reconnect refetches. Its
[`activation handler`](../../packages/worker/start/refresh-on-activation.ts)
checks identity before refreshing private data. Query options declare
`meta.actorKey`, so refresh and permission invalidation cover resource queries
without a registry of page or domain names. This avoids returning a new
account's data into a previous account's mounted document.

### Page sections

[`loadPageQuery`](../../packages/worker/start/page-query.ts) waits for the main
page read. It starts optional section reads alongside it and waits up to the
render budget for them (1 second for app pages, 300 ms for marketing pages).
Pending section reads can finish during Query hydration. The loader returns
document-head metadata and its Query key when the payload supplies a head, not
the page payload itself.

#### Workspace Home

The
[Home route](../../packages/worker/start/routes/_app.@{$orgSlug}_.-.home.tsx)
starts the workspace library and `loadOrgOverview` reads in parallel. The
library is the main read.
[Home sections](../../packages/worker/start/pages/workspace-home-sections.tsx)
share the overview query between Apps and the run summary. Repositories load
when selected. Recent runs and upcoming jobs load as they come into view. Expand
run locations, skills or billing to load their details.

The
[Overview server functions](../../packages/worker/start/server/org-management.ts)
return not-found when the viewer has no workspace role. The main read
[checks org-wide `job:read`](../../packages/worker/src/app/run-history-access.ts)
before loading run history. When that check denies access, the page shows an
access notice instead of the run history. The
[billing summary loader](../../packages/worker/src/app/handlers/org-usage.ts)
checks `billing:read` after the workspace role check. The overview query
supplies the permission flag. Home hides billing when access is denied and shows
an empty state when no billing summary is available.

The main read also returns up to twelve apps through
[`loadOrgOpenableAppsData`](../../packages/worker/src/app/org-apps-data.ts),
which shares the Apps page loader. Apps the viewer opened in this workspace come
first, most recently opened first, then the rest by newest `updatedAt`.
`servePackageAppRequest` records browser page visits by signed-in people after
the run-consent check, excluding profile visits and dispatch requests. It writes
to `package_app_last_opened` with
[`recordPackageAppLastOpened`](../../packages/worker/src/app/package-app-last-opened.ts),
a deferred write that never fails the page. The shared Apps loader applies
package visibility or the viewer's `app:execute` grant and returns launchable
apps; a tile's cog links to the package page when the loader supplies that URL.

Workers suites that set up a partial schema for package app visits use
[`ensurePackageAppVisitTestSchema`](../../packages/worker/src/test-support/package-app-visit-test-schema.ts),
which applies the last-opened, visit nonce, and pending-work migrations.

### Files feature page

The
[Files marketing route](../../packages/worker/start/routes/features_.files.tsx)
uses a page query to select and retain the demo's agent identities for the
visit. [`FilesFeature`](../../packages/worker/start/pages/features/files.tsx)
passes them to a scripted collaboration demo, not a live Files workspace.

### Solutions and audience pages

The [solutions directory](../../packages/worker/universal/solutions.ts) groups
landing pages by audience. The
[`/for/$audience` route](../../packages/worker/start/routes/for.$audience.tsx)
looks up the slug in the
[audience registry](../../packages/worker/universal/for-audiences.ts) and
preloads the named `Page` export through the
[page registry](../../packages/worker/start/pages/for/registry.ts). The
[`/for/business` page](../../packages/worker/start/pages/for/business.tsx) uses
this same route. Each `Page` owns its illustrations and layout, and uses the
[shared page components](../../packages/worker/start/pages/for/kit.tsx) for
sections like the software comparison and closing call to action.

Each matching `start/pages/for/content/<slug>.ts` module exports a `solution`
that satisfies [`Solution`](../../packages/worker/start/pages/for/content.ts):
the lead, software comparison, and closing prompt with its requirements and test
case. The illustrated page and the
[Markdown handler](../../packages/worker/start/server/solutions.ts) both use
that content. The handler serves `/for/<slug>.md` and requests for `/for/<slug>`
with `Accept: text/markdown`. Both formats append `promptInstructions(close)` to
the short prompt in the copyable starter text.

## Writes

Mutation lifecycle callbacks own cache updates and reconciliation, including
after the submitting component unmounts. Submitted variables retain their actor,
organization, location, and exact query key. UI callbacks such as navigation
remain tied to the mounted submitter.

Operation-specific Query mutations return operation results rather than rebuilt
page payloads. Their lifecycle callbacks capture the submitted resource scope
and reconcile related queries, including when a response is lost because the
server may have committed the write. Entity patches target the matching cache
shape. Mutation identity does not come from document-head metadata. Pending
controls follow Query mutation state; submitter guards apply to notices, draft
resets, and navigation rather than preventing pending state from settling.
App-owned UI machines (`packages/worker/client/routes/*-state.ts`) own their
submission fences through `#client/ui-actor.ts` instead of Query pending state.

Page-shaped optimistic resources use scoped Query mutation overlays while writes
are pending, then reconcile the captured resource scope when writes settle.
Reads remain independent, including first navigation to a resource. Forms retain
local drafts; saved server data comes from Query. Secrets and one-time revealed
credentials stay outside reusable page caches.

## HTTP boundary

Website forms call `createServerFn` functions, not JSON companion URLs. Function
middleware applies CSRF and document identity checks. Domain boundaries enforce
session status, organization and resource authorization, rate limits, write
leases, and audit events. Organization selection is explicit input, never a
Referer hint. Deletion acquires its own exclusive lifecycle lock. Callback and
protocol requests keep their existing security checks.

Start file routes own the remaining HTTP protocols. Unsupported methods are
rejected using the matched route's own metadata before any document loader runs.
HEAD cannot consume signed verification links. A failed request is never
redispatched to render its error, because a write may already have committed.

The [HTTP inventory](./tanstack-start-http-contracts.md) records the retained
endpoints. The official API worker, MCP, OIDC, OAuth, and package-app protocols
keep their existing external contracts.

## Remaining custom code and checks

Actor verification, organization scoping, mutation dependencies, and
cache-driven head updates express Kody behavior. These are application code, not
features that adopting Start removes. Start owns HTTP and browser routing.
Shared URL builders only construct paths and do not dispatch requests. Retained
Remix imports provide cookie, schema, data-table, and HTML utilities; they do
not match website routes or dispatch website actions. User-authored package apps
may also use Remix independently of Kody's web UI.

The local [Redact patch](../../patches/@tanstack+redact+0.1.4.patch) covers
hydration scroll restoration and Suspense updates; see the
[upstream fixes](https://github.com/TanStack/redact/pull/43) for details. For
navigation motion, see
[Kody's Router adapter](../../packages/worker/start/navigation-motion.ts) and
the [upstream transition fix](https://github.com/TanStack/router/pull/8703).

`pnpm run build` verifies Redact in both bundles and rejects Kody's retired
renderer and client router. `pnpm run validate` runs the complete local gate.
SSR Query dehydration includes successful and pending queries, preserving
streaming, and excludes settled errors such as authorization redirects. A
protected read that depends on a parent resource's authorization waits for that
check. Independently authorized reads, such as the three Overview reads, can
start together.

Passing that gate does not replace authenticated preview testing or matched
production performance measurements.

Production origin deployments retain hashed public client assets for seven days,
so an open tab can still import a lazy chunk after the next deploy. The deploy
workflow restores the latest production asset archive, merges it after Vite
builds, then saves the archive after the origin deploy succeeds. Only assets
present in the new build refresh their retention timestamp. HTML, unversioned
public files, source maps, and server bundles are excluded. Archive errors fail
the deploy instead of silently discarding assets. The first deploy starts the
archive; it cannot recover files removed before retention began.

## Matched page identity

The root `beforeLoad` returns `pageLocation` on every navigation. A rendered
route reads that value from its own matched context, including while it is
retained during pending navigation. Shared page components use
[`useMatchedPageScope`](../../packages/worker/start/use-matched-page-scope.ts).
The full displayed URL is separate from normalized Query inputs. Jobs filters
and Credentials filters therefore retain their URL state without changing their
server data identity. Search controls keep an immediate React draft until their
navigation completes; functional search updates compose rapid filter changes.
Typed whitespace stays in presentation state while resource inputs normalize it.
The shell uses its committed loader location; only navigation-close effects and
requested-destination error displays use the global location.

## Resource queries

Credentials filters are typed presentation search parameters. They share the
same actor/org/selection cache entry and do not remount the page. Confirmed
presentation-only changes skip both the access check and payload loader; actual
page entries retain fresh authorization. Credentials detail visibility depends
on the authorized list, so that aggregate stays in one RPC rather than splitting
it into two calls that repeat the same permission work.

Email has separate actor/org/filter list queries, actor/org/message detail
queries, and actor notification-destination queries. The loader starts
independent reads together. Selecting another message reuses the list and
destinations; returning to a fresh detail reuses that detail too. Cold detail
navigation uses three parallel RPCs rather than one aggregate RPC, a transport
tradeoff that must be measured rather than called a universal speedup.

Email optimistic classification is derived from Query mutation state. It does
not overwrite the shared server cache or block reads behind pending writes.
Accepted responses patch only the affected entity, and settlement reconciles
both successful and lost responses, including after unmount. Other messages can
be updated concurrently. Email reads run independently of pending writes.

The collection server boundary authenticates the original HTTP request, sharing
its request-scoped authentication lookup with middleware. A separate resource
request binds the destination organization and is checked for denial before data
access. Resource headers never establish the caller's identity.

See
[`email-resource-queries.node.test.ts`](../../packages/worker/start/pages/email-resource-queries.node.test.ts)
for resource reuse and independent request startup.
