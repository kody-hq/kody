# Request lifecycle

How an incoming request moves through the app-origin Worker.

## Entry points

- **App origin** (`kody.codes`, `packages/worker/src/index.ts`): Start, `/mcp`,
  OAuth, inbound email, queue consumers. Package-app hosts and inline
  `/@{username}/packages/…` forward over `RUNTIME_WORKER` to `kody-runtime`.
- **Package-app origin** (`kody.run`, `packages/worker/src/runtime-worker.ts`):
  zone routes on that script; origin never sees this host in production.

The default `fetch` delegates to `OAuthProvider`
(`@cloudflare/workers-oauth-provider`), so OAuth sits beside app routes.
`resourceMetadata.resource` is `<origin>/mcp`, pinning grant and token
audiences; RFC 9728 metadata is at `/.well-known/oauth-protected-resource/mcp`
(named by the `/mcp` challenge). Root `/.well-known/oauth-protected-resource` is
a separate origin document (`resource` `<origin>`, same server and scopes) for
scanners; tokens are still only for `<origin>/mcp`. Each origin builds its own
provider (`getAppBaseUrl`); `APP_BASE_URL` is only the fallback for background
work without a request URL. Production never serves MCP on `workers.dev`
([non-canonical hosts](../security.md#non-canonical-hosts)).

## Routing order

0. **Canonical host** (`app/canonical-host.ts`): production 404s unknown hosts
   ([rules](../security.md#non-canonical-hosts)); `GET /health` is exempt
   (platform and runtime exempt `/__platform/health`, `/__runtime/health`).
1. **Package-app host isolation**
   ([host routing](../security.md#package-app-host-routing)): apex and per-user
   subdomains serve only their allowed paths (plus handoff exchange); app-origin
   `/@{username}/packages/*` never runs package code and hands permitted people
   off. Production `500`s when `PACKAGE_APP_BASE_URL` is missing or same-site;
   confirmed local, preview and test runtimes with it unset serve apps inline at
   step 9.
2. **Public OAuth metadata** (before `OAuthProvider`, `GET` / `HEAD` /
   `OPTIONS`):
   - `/.well-known/openid-configuration`, with `revocation_endpoint` at
     `/oauth/token` (as RFC 8414 metadata advertises) and matching
     `revocation_endpoint_auth_methods_supported`.
   - `/.well-known/jwks.json`.
   - `/oauth/client-metadata.json`: Kody-as-client CIMD from the request origin
     so `client_id` matches the fetch URL.
   - `/oauth/cli-client-metadata.json`: `@kodycodes/cli` `client_id`; loopback
     redirect `http://127.0.0.1:43742/callback`.
3. **OAuth authorization:** `/oauth/authorize`, `/oauth/authorize-info`,
   `/oauth/callback`.
4. **Browser noise:** `/.well-known/appspecific/com.chrome.devtools.json` (204).
5. **Protected resource metadata:** `/.well-known/oauth-protected-resource/mcp`
   (in `OAuthProvider`), `/.well-known/oauth-protected-resource`
   (`origin-handler`).
6. **`/mcp`** (`OAuthProvider` `apiRoute`):
   - Missing Bearer gets a JSON `401` (Gemini-friendly) before the library's
     empty challenge; tokens lacking `requiredScopes` (OIDC baseline) get
     `insufficientScope()` `403`.
   - `mcp-auth.ts` routes by protocol era: 2025-era to the sessionful `MCP`
     Durable Object (`McpAgent`, SDK v1) on `kody-platform` via `MCP_OBJECT`;
     `2026-07-28` envelopes statelessly via `mcp/stateless-lane.ts` (SDK v2).
     One tool registration; every request records a lane point to
     `MCP_PROTOCOL_EVENTS`
     ([decision 0005](../decisions/0005-mcp-dual-lane-stateless-migration.md)).
   - Origin owns no DO classes
     ([ADR 0034](../decisions/0034-origin-owns-no-durable-objects.md)); MCP
     `execute` uses `KodyFetchGateway` from `ctx.exports` of `kody-platform`.
   - `POST /__maintenance/execute-smoke` is **origin-only**
     (`scope: "origin-only"`, `proves: "origin-kody-fetch-gateway"`,
     `notMcpExecute: true`) and does not prove MCP execute. Execute evidence is
     the traffic heartbeat plus hourly `POST /__maintenance/mcp-execute-health`
     (legacy `/mcp` execute, canary token); the public card stays recent one
     hour after organic or synthetic success. Public health and status GETs
     never probe; a status snapshot older than the one-minute skip window may
     re-read `GET /health/components` `executeEvidence`, merging any newer
     timestamp written meanwhile.
   - Catchable throws (including via `apiHandler`) become JSON-RPC `-32603` on
     the same connection, not OAuth `server_error` or Cloudflare 1101; real
     OAuth routes keep RFC 6749 errors. Isolate kills are outside the catch.
7. **Public `@username` ingress** (`index.ts`, before the provider, needs
   `ExecutionContext`): package-app paths forward to `kody-runtime`; webhook
   ingress stays on origin. An escaping D1 storage blip (overload, lock, export,
   network drop) from `kody-runtime` becomes `503` with `Retry-After: 5` and the
   shared "briefly unavailable" message, never 1101; other errors still throw.
   - `POST /@{username}/webhooks/:packageKodyId/:webhookName/:urlSecret`
     ([inbound webhooks](./webhooks.md)).
   - Retired `/@{username}/connectors/...` returns `404`; use `kody.mcp[...]`.
8. **Static assets** from `ASSETS` for `GET` / `HEAD` when the path can be a
   file under `packages/worker/public/` (`/favicon.ico`, `/images/…`,
   `/fonts/…`, `/styles.css`, `/assets/…`). Skipped for app route roots, `/@…`
   paths and pre-router mounts (`/mcp`, `/api`, `/oauth`, `/connectors`);
   `/og/…` still probes (`public/og/` beside `/og/:page.png`). Matches are
   asset-first at the edge unless in `assets.run_worker_first`.
9. **Inline package apps** at `/@{username}/packages/*`, only in confirmed
   non-production runtimes without `PACKAGE_APP_BASE_URL`.
10. **App server** (`packages/worker/start/http-entry.ts`) handles the rest,
    including Worker-first, origin-aware discovery documents: `/robots.txt`,
    `/sitemap.xml`, `/auth.md`, `/.well-known/mcp/server-card.json`,
    `/.well-known/api-catalog`, `/.well-known/agent-skills/index.json`,
    `/.well-known/agent-skills/:skillId/SKILL.md`, `/.well-known/security.txt`,
    `/.well-known/openai-apps-challenge` (unauthenticated `text/plain`), and
    `/.well-known/apple-app-site-association` (`desktop-app-links.ts`). The
    homepage adds RFC 8288 `Link` headers to them and serves markdown when
    `Accept` prefers `text/markdown`. DNS-AID (`_mcp._agents.<apex>` SVCB/HTTPS)
    is zone DNS, not a route.

## Package-app realtime (WebSocket)

`new WebSocket('wss://{username}.kody.run/{leaf}/ws[/facet]')` reaches
`kody-runtime` via `*.kody.run` zone routes (inline dev and preview via the
origin `RUNTIME_WORKER` forward). `servePackageAppRequest` detects the upgrade
(`Upgrade` case-insensitive) before any `app_fetch` and calls
`packageRealtimeSessionRpc(...).connect`; the `PackageRealtimeSession` DO runs
the connect hook (one `app_realtime` run) and returns `101`.

workerd treats any `fetch` with `Upgrade: websocket` as a handshake and **drops
the body**, so the connect payload (binding, facet, browser request) rides in
`X-Kody-Realtime-Connect`. Only a real cross-isolate stub proves this;
in-process DO `fetch` keeps the body and hides the bug
(`realtime-session.workers.test.ts` uses the real stub).

Post-deploy check for a realtime package (for example PR Desk):

1. `GET https://kody.run/__runtime/health` reports the merge `commitSha`.
2. Open `https://{username}.kody.run/{leaf}` signed in; DevTools → Network → WS
   shows `/ws` with `101 Switching Protocols`.
3. Via Kody MCP, `runList` with `surface: 'app_realtime'` shows a connect run
   and `sessionList({ package_id })` lists the session.

Non-101 `/ws` with no `app_realtime` row: host or DO failed before the hook
(Sentry `package_app.phase: realtime-connect`). An `app_fetch` `426` on `/ws`:
the upgrade fell through to package code.

## Workflow runtime

Every server-side runtime exposes `workflows` from `kody:runtime`, routed to the
shared `DynamicCallableWorkflow` binding (no per-context class).

- `workflows.create({ code, workflowName?, runAt, idempotencyKey, params })`
  queues an inline ESM module, run later by the `execute` module loader;
  `workflowName` defaults to `inline-code`.
- `workflows.create({ exportName, packageId?, workflowName?, runAt, idempotencyKey, params })`
  queues a saved-package export; package contexts take `packageId` from
  `packageContext`, ad hoc must pass it; name defaults to the export path.
- The hub verifies package ownership first and records rows for
  `workflowRunList`.

## App server flow

`start/http-entry.ts` validates env and configures cookie signing
(`COOKIE_SECRET`) before building the router. Identity resolution is
request-scoped; the Start root verifies identity and loads shell data through
Query; server functions enforce page and resource authorization; anonymous
callers get registry flag defaults without D1.
`start/server/protocol-handlers.ts` adapts retained HTTP protocol services;
website reads and writes are server functions (no parallel action table);
documents render via `start/server.ts`
([rendering and server state](../tanstack-start.md)).

## Anonymous marketing HTML cache

Anonymous `/`, `/pricing`, `/blog`, `/community`, `/onboarding`, `/docs` and
`/docs/:slug` get
`Cache-Control: public, max-age=60, stale-while-revalidate=300` and
`Vary: Cookie`.

- Origin stores cookie-less `GET`/`HEAD` responses in `caches.default`, keyed by
  canonical origin + pathname + search + `__accept=html`. `prefersMarkdown`
  requests skip it. Requests without `kody_session` and `Authorization` are
  served from it (`X-Kody-Cache: HIT`) without the handler.
- Misses store via `ctx.waitUntil` only for `200` `text/html`, no `Set-Cookie`,
  that Cache-Control, and a body that reached `</html>`
  (`isCompleteHtmlDocument`), so truncated streams are never shared.
- Stored copies drop `Vary: Cookie` (the Cache API ignores `Vary`; lookup
  already excludes cookies); hits restore browser `Vary` (`Cookie`, plus
  `Accept` on negotiated routes).
- Request `Cache-Control: no-cache` skips lookup (e2e). `WRANGLER_IS_LOCAL_DEV`
  bypasses the store, because workerd honors SWR and persists `caches.default`
  under `.wrangler/state`, replaying stale pages for minutes; `workers-unit`
  still tests it.

Public profile and package surfaces (`/@:username`, `/@:username/:kodyId`,
`/@:username/:kodyId/tree/:ref/*`, `/@:username/:kodyId/raw/:ref/*`,
`/community/:id`, `/community/:id/files/*`, `/community/:id/raw/*`) use
`public, max-age=60` without SWR (`anonymousDocumentCache: 'visibility'`):
unpublish or private has no purge, so staleness is bounded to one minute. Only
`200`s are shared (`401` / `404` stay `no-store`). The store is HTML-only;
landing-hero video metadata is KV-cached with SWR. Responses stay `no-store`
with a `kody_session` cookie, a resolved session or a response cookie; auth,
OAuth, account and other HTML is `no-store`.

## Request context

`handleRequest` wraps the router in `runWithRequestContext`
(`request-context.ts`): `AsyncLocalStorage`, also keyed by `Request`, holding a
per-request memo and Server-Timing entries.

- `memoizePerRequest` dedupes repeated loads (package handler,
  `community-detail` frame and files loader share `loadPackagePage`; tree page
  loaders share one Artifacts HEAD). Pass the `Request` when you have it (SSR
  frames render after the async scope exits). Without context helpers just load,
  so tests and jobs are unaffected.
- `memoizeReadPerRequest` shares identity reads (org by id or slug, org binding,
  personal-org check, one flag evaluation, org list, entity source by id,
  package-app slug lookup hit or miss) across shell, session check, page auth
  and handler, only within `GET` / `HEAD`; writers read live.

## Page Server-Timing

Loaders record `{ name, durationMs, desc? }` via `recordServerTiming`;
package-app serving emits them as `Server-Timing` (Cloudflare may add `cfEdge` /
`cfOrigin` / `cfWorker`). Durations use `Date.now()`, which only advances across
I/O. The weekly site-perf collector records (does not budget) them on marketing
HTML and a hello-world app. Package-app phases through `total`:
[package-app Server-Timing](./invocation-overhead-guardrails.md#package-app-server-timing).

- `session` (`loadSessionInfo`); `ssr` (preload, stylesheet, stream start);
  `highlight` (`desc` `hit`, `worker`, `miss`, `fallback`); `listings`
  (onboarding featured/chooser).
- `package-page` (`loadPackagePage`, once per request) with nested
  `resolve-url`, `auth`, `listing` (listing + source on data-cache miss),
  `artifacts-head`, `owner-package`.
- `owner-readme` (published snapshot README), `files-route` (`/tree/:ref`,
  `/files` canonicalization), `files` (KV, then listing pin snapshot).

Signed-in `/onboarding` derives its checklist from verification, inbound MCP
grants (first and second host), a Step 2 win (memory, execute or saved package)
and the saved-package meter, plus featured listings and a known memory subject
or package name for Step 3 copy. The first-win email loop is not a checklist
item and runs no Mailbox probes ([onboarding](./onboarding.md)).

## Syntax highlighting

Code on guides, blog, community READMEs, onboarding MCP snippets and account
JSON dumps uses [TanStack Highlight](https://tanstack.com/highlight) on
`kody-highlight`: loaders POST over `HIGHLIGHT` (`POST /highlight`) and attach
serializable token trees. The browser paints tokens as JSX text and inline
styles, never `innerHTML`, keeping README fences inside the markdown safety
model. Themes follow `prefers-color-scheme` via CSS variables
(`public/styles.css`). Grammars stay out of the bundle; missing tokens render as
escaped plaintext. Origin and worker cache batches by highlighter version.

## Client-side navigation flow

TanStack Router owns navigation, matching, preloading, history and scroll
restoration; links use `start/components/site-link.tsx`; loaders ensure Query
data before render. Query keys include actor and org scope; mutations update or
invalidate through their Query lifecycle even after unmount. Routes:
`start/routes/`. See [rendering and server state](../tanstack-start.md) and
[no-flash navigation](../no-flash-navigation.md).

## CORS behavior

`withCors` (`getCorsHeaders`, `index.ts`):

- `/mcp` reflects any `Origin` for browser MCP clients:
  `GET, HEAD, POST, DELETE, OPTIONS`, MCP protocol headers, exposing
  `WWW-Authenticate` and `Mcp-Session-Id`.
- Elsewhere CORS headers appear only for an exact same-origin `Origin`:
  `GET, POST, OPTIONS`, headers incl. `content-type` and `authorization`.

## Observability (Sentry and Workers tracing)

The Worker default export is wrapped with `Sentry.withSentry` from
`@sentry/cloudflare` (see `packages/worker/src/index.ts`) so incoming `fetch`
requests are traced and uncaught errors can be reported when `SENTRY_DSN` is
configured.

The **MCP** (`MCP` / `MCP_OBJECT`) Durable Object is wrapped with
`Sentry.instrumentDurableObjectWithSentry` (see
`packages/worker/src/mcp/index.ts`) because it runs in a separate isolate from
the top-level Worker.

The MCP server flow adds one more Durable Object:

- The MCP client hub Durable Object terminates outbound websocket connections to
  user-configured MCP servers and proxies JSON-RPC/MCP requests over those
  sockets.

The runtime capability registry **merges** synthesized domains from enabled
**MCP client servers**. See [MCP client servers](./mcp-client-servers.md).

Shared options are built in `packages/worker/src/sentry-options.ts`: **release**
comes from `APP_COMMIT_SHA` when set (deploy workflows pass it as a var), and
**environment** defaults from `SENTRY_ENVIRONMENT` in
`packages/worker/wrangler.jsonc` per deploy target. `beforeSend`,
`beforeSendTransaction`, and `beforeBreadcrumb` deep-redact credentials, auth
schemes, sensitive field names, and secret query params before ingest.

`patches/@sentry+cloudflare+10.76.0.patch` forks the current scope, not just the
isolation scope, when an instrumented handler starts an invocation. Without it
each invocation's client lands on the isolate-wide default scope, so code
outside that invocation (another Durable Object, or a Workers test) records
spans on it, and the owning invocation's flush `waitUntil` then fails with
"Cannot perform I/O on behalf of a different Durable Object". Drop the patch
once `@sentry/cloudflare` forks the current scope itself;
`packages/worker/src/sentry-durable-object-scope.workers.test.ts` fails if a
bump brings the leak back.

MCP tools emit structured `mcp-event` logs via
`packages/worker/src/mcp/observability.ts`. On failures, the same module sends
Sentry events at **error** severity (with MCP tags and context). Failures the
caller can clear from the message alone — `McpCallerError`,
`failurePhase: 'parse_input'`, or an explicit `callerError` payload flag,
including sandbox user-code failures — stay on the structured `mcp-event` log
line and never reach Sentry; genuine platform failures still do. New "not found
/ bad argument" throw sites in `packages/worker/src/mcp/**` should use
`McpCallerError`.

`search` also publishes exclusive wall-clock tiles (`rateLimitMs`,
`usernameLookupMs`, `identityResolutionMs`, `loadAndRankMs`, `formattingMs`)
plus `exclusiveMs` / `unaccountedMs` so named phases reconcile against
`timing.durationMs`. Overlapping detail (memory enrichment, candidate plugins,
and the first-search stamp, onboarding notice, and Waiting nudges that run
beside ranking) stays beside those tiles and is not summed. Each call writes one
privacy-safe point to `MCP_SEARCH_EVENTS` (see
[Usage metering — MCP search duration](./usage-metering.md#mcp-search-duration)).
Operators asking "is search slow this hour?" query that dataset; UWD surface
attribution does not measure search latency. `/admin/insights` has no
search-latency chart. The same page does show the onboarding funnel
(`ONBOARDING_FUNNEL_EVENTS`): unique users per stage for the last 7 and 28 days.
See [Usage metering — Onboarding funnel](./usage-metering.md#onboarding-funnel).

Authentication and authorization denials are deliberately **not**
`McpCallerError`. `/mcp` rejects anonymous callers at the transport before any
capability runs, so a denial reaching a handler means an internal caller built a
context without a user — a defect worth an issue. Attack visibility for these
lives in the audit log rather than the error stream; see
[Security](../security.md).

### Workers native tracing (OpenTelemetry)

`packages/worker/wrangler.jsonc` also enables
[Workers automatic tracing](https://developers.cloudflare.com/workers/observability/traces/)
(`observability.traces.enabled`, beta). The runtime emits OTel-standard spans
for handler invocations, outbound fetches, and binding calls (D1, KV, R2,
Durable Objects, queues) with no SDK in the bundle; traces appear in the Workers
Observability dashboard next to Workers Logs, and `console.*` output inside a
span is attributed to that span. Custom spans are available via
`tracing.enterSpan()` from `cloudflare:workers` when application-level spans are
worth adding. App-level context rides on two hooks: every metered usage event
emits a `kody.usage.{eventType}` child span with `kody.user_id` and entity
attributes (see [usage-metering.md](./usage-metering.md)), and Sentry error
events carry the signed-in user id (id only, no PII) via `Sentry.setUser` in the
app auth resolver and the MCP failure reporter.

Production deploys additionally export these traces to Sentry through the
account-level `sentry-otlp-traces` destination; preview and test deploys inherit
the top-level block without a destination, so their spans stay in the Cloudflare
dashboard. The destination itself (endpoint, auth header, fork provisioning) is
documented in [setup-manifest.md](../setup-manifest.md), and the
`SENTRY_TRACES_SAMPLE_RATE` handling (production pins it to `0` to avoid
duplicate SDK traces) in
[environment-variables.md](../environment-variables.md).

Billing note: logs and spans are billed together by ingested GB (Workers Paid
includes 50 GB ingested and 10 GB-month stored). Each span is one event of about
1.7 KB and a `kody-production` request emits about 18, so production traces are
head sampled at 2% via `observability.traces.head_sampling_rate`;
`tools/ci/worker-observability.node.test.ts` pins every Worker's rates. Log
`console.info` only for rare events: per-request success logs (for example one
line per Cloudflare REST call) cost more than they help, so log those calls on
failure with `console.warn`.

### Browser errors and session replay

The client bundle initializes `@sentry/browser` from a `kody:sentry` meta tag
that `packages/worker/start/routes/__root.tsx` renders when `SENTRY_DSN` is
configured (the DSN is a publishable client key), except under
`WRANGLER_IS_LOCAL_DEV` so Vite HMR noise does not report as production. Capture
is errors plus **error-only Session Replay**: `replaysSessionSampleRate` is `0`
and `replaysOnErrorSampleRate` is `1`, so nothing is recorded to Sentry unless
an error occurs, and replays mask all text and block all media
(`packages/worker/client/sentry-client.ts`) because Kody sessions contain
personal content. Envelopes are sent through the same-origin
`POST /sentry-tunnel` route
(`packages/worker/src/app/handlers/sentry-tunnel.ts`), which only forwards
envelopes whose DSN matches the Worker's own `SENTRY_DSN` — this keeps the
first-party CSP at `connect-src 'self'`. Because that DSN is public, the route
is also rate limited per IP before it buffers a body (see
[security.md](../security.md)). The CSP allows `worker-src blob:` for the replay
compression Web Worker.

### Source maps

`packages/worker/wrangler.jsonc` sets
[`upload_source_maps`](https://developers.cloudflare.com/workers/wrangler/configuration/#source-maps),
and production deploys pass
`--outdir .wrangler/sentry-bundle --upload-source-maps` so the bundle + maps are
generated consistently. Wrangler resolves that `--outdir` against the config
file's directory, so platform and runtime maps land under
`packages/platform-worker/.wrangler/sentry-bundle` and
`packages/runtime-worker/.wrangler/sentry-bundle`. Origin maps come from
`vite build` (`dist/ssr` plus `dist/client`). `npm run deploy` from a laptop is
origin-only.

To symbolicate stack traces in **Sentry** (not only in Cloudflare), configure
[Cloudflare source maps in Sentry](https://docs.sentry.io/platforms/javascript/guides/cloudflare/sourcemaps/):
add GitHub **repository variables** `SENTRY_ORG` and `SENTRY_PROJECT`, a
`SENTRY_AUTH_TOKEN` **secret** with release upload scopes, then CI runs
`npm run sentry:upload-sourcemaps` after deploy using the same **release** as
`APP_COMMIT_SHA`. Sibling-only deploys upload the worker bundles that exist and
skip client maps when origin Vite did not run.
