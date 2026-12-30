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
  queues a saved-package export; see
  [the package ID defaults](../../use/workflows.md#workflowscreate-fields). The
  workflow name defaults to the export path.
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

Eligible anonymous pages such as `/`, `/pricing`, `/blog`, `/community`,
`/login`, `/signup`, `/onboarding`, `/docs` and `/docs/:slug` get
`Cache-Control: public, max-age=60, stale-while-revalidate=300` and
`Vary: Cookie`.

- Eligible `GET` and `HEAD` requests look up `caches.default`; hits return
  `X-Kody-Cache: HIT` without running the handler. The
  [cache key](../../../packages/worker/src/app/anonymous-html-edge-cache.ts)
  uses the canonical origin, an internal path prefix with the Worker version and
  HTML representation, then the request path and unmodified URL search string.
  The lookup skips requests with an Authorization header, requests that prefer
  Markdown and requests that need private HTML.
- On a `GET` miss, the
  [store](../../../packages/worker/src/app/anonymous-html-edge-cache.ts) uses
  `ctx.waitUntil` for `200` responses with a supported shared Cache-Control and
  no `Set-Cookie`. HTML bodies need a closing `</html>`; plain-text indexes
  (`/llms.txt`, `/docs/llms.txt`) need a nonempty body.
- Stored copies drop `Vary: Cookie`; hits restore browser `Vary` (`Cookie`, plus
  `Accept` on negotiated routes).
- The Workers Cache API does not support `stale-while-revalidate`: `cache.match`
  returns nothing once `max-age` has passed, so a copy older than 60 seconds
  would be a miss and the visitor would wait for the render. The Worker serves a
  shorter window itself, for marketing pages whose content ships with the deploy
  or is written by the Kody team (home, pricing, solutions, use cases,
  comparisons, `/for/*`, `/with/*`, integrations, FAQ, about, contact, brand
  guide, case studies, docs, blog, onboarding, login, signup, `/llms.txt`,
  `/docs/llms.txt`). Marketing routes whose content follows a moderation or
  visibility decision opt out with
  `staticData.anonymousDocumentStaleWindow: false`: the
  [Community index](../../../packages/worker/start/server/document-cache.node.test.ts)
  (`/community`), including searches and filters, because its member listings
  can be delisted or unpublished. It still sends
  `public, max-age=60, stale-while-revalidate=300`, which downstream caches can
  honor. Profile, package and listing pages use
  `anonymousDocumentCache: 'visibility'`, with `public, max-age=60` and no stale
  window. For a page outside the window the store and the lookup are the plain
  ones: no render time is stored and a copy older than 60 seconds is a miss.
  Inside it a copy is stored for 120 seconds with its render time, and its age
  counts from that render whatever is read in between. Younger than 60 seconds
  it is a `HIT`. From 60 to 120 seconds it is served at once as
  `X-Kody-Cache: STALE` with `Cache-Control: private, no-store`, and one
  background render per isolate replaces it. Later it is a miss. `Age` reports
  the copy's age on both. The background render is a new `GET` for the same URL
  with none of the visitor's headers, run through `handleRequest`, and it stores
  under the same rules as a miss, and only over the copy it set out to replace:
  it reads the entry again and stores when that entry has the stale copy's
  render time or is gone. An entry with another render time (a visitor's miss or
  another isolate's refresh stored it meanwhile) stays, with its own render
  time. The Cache API has no conditional write, so a copy stored between that
  read and the write is still replaced. A render that finishes with nothing
  storeable (an error page, a redirect, a cookie, a truncated body) deletes the
  stale copy, so the next visitor gets a render of their own. The
  [delete checks the stored render time](../../../packages/worker/src/app/anonymous-html-edge-cache.ts)
  first and skips an entry with another render time. The Cache API has no
  conditional delete, so a newer copy stored between the lookup and deletion can
  still be removed. A render that throws or hangs leaves the copy to run out its
  120 seconds. The Worker version in the key keeps a stale copy from crossing a
  deploy. A hit does not restart the window: after a render at 0 seconds and a
  hit at 59, a visit at 125 is a `MISS`. A failed background render reports a
  `serve-anonymous-html-from-cache-refresh` error.
- Request `Cache-Control: no-cache` skips lookup (e2e). `WRANGLER_IS_LOCAL_DEV`
  bypasses the store, because workerd honors SWR and persists `caches.default`
  under `.wrangler/state`, replaying stale pages for minutes; `workers-unit`
  still tests it.

Public profile and package surfaces (`/@:username`, `/@:username/:kodyId`,
`/@:username/:kodyId/tree/:ref/*`, `/@:username/:kodyId/raw/:ref/*`,
`/community/:id`, `/community/:id/files/*`, `/community/:id/raw/*`) use
`public, max-age=60` without SWR (`anonymousDocumentCache: 'visibility'`):
unpublish or private has no purge, so staleness is bounded to one minute and
these pages are never served stale. Only `200`s are shared (`401` / `404` stay
`no-store`), as enforced by the
[response policy](../../../packages/worker/src/app/anonymous-html-cache.ts). The
edge lookup and response policy share the
[private HTML check](../../../packages/worker/src/app/anonymous-html-cache.ts).
Session, saved-account and add-account cookies bypass the cache, including retry
and renewal variants. On `/login` and `/signup`, the check also covers
[device sign-in cookies](../../../packages/worker/universal/oauth-paths.ts).
Private HTML gets `no-store`, as do responses with a resolved session, a
response cookie or no cache policy. Landing-hero video metadata is KV-cached
with SWR.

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

Platform failures reach Sentry; caller-fixable failures stay in logs. Tracing,
browser errors, and source maps have their own sections below.

- **Sentry wrapping:** the Worker export uses `Sentry.withSentry`
  (`@sentry/cloudflare`, `index.ts`) when `SENTRY_DSN` is set; the `MCP` /
  `MCP_OBJECT` DO uses `Sentry.instrumentDurableObjectWithSentry`
  (`mcp/index.ts`) because it is a separate isolate. The MCP client hub DO
  terminates outbound sockets to user MCP servers, whose synthesized domains
  merge into the capability registry
  ([MCP client servers](./mcp-client-servers.md)).
- **Options** (`sentry-options.ts`): release from `APP_COMMIT_SHA`, environment
  from `SENTRY_ENVIRONMENT` per target; `beforeSend`, `beforeSendTransaction`
  and `beforeBreadcrumb` deep-redact credentials, auth schemes, sensitive fields
  and secret query params.
- **Scope patch:** `patches/@sentry+cloudflare+10.76.0.patch` forks the current
  scope per invocation. Without it clients land on the isolate default scope,
  other code records spans on it, and the flush `waitUntil` fails with "Cannot
  perform I/O on behalf of a different Durable Object". Drop it when upstream
  forks the current scope; `sentry-durable-object-scope.workers.test.ts` fails
  if a bump regresses.
- **MCP events** (`mcp/observability.ts`): structured `mcp-event` logs; real
  platform failures also go to Sentry at **error** with MCP tags. Caller-fixable
  failures (`McpCallerError`, `failurePhase: 'parse_input'`, a `callerError`
  flag, sandbox user-code failures) stay log-only
  ([caller errors](#caller-errors)).
- **Search timing:** exclusive tiles (`rateLimitMs`, `usernameLookupMs`,
  `identityResolutionMs`, `loadAndRankMs`, `formattingMs`) plus `exclusiveMs` /
  `unaccountedMs` reconcile with `timing.durationMs`; overlapping detail (memory
  enrichment, candidate plugins, first-search stamp, onboarding notice, Waiting
  nudges) is not summed. Each call writes one point to `MCP_SEARCH_EVENTS`
  ([MCP search duration](./usage-metering.md#mcp-search-duration)); query it for
  latency (no insights chart). Insights does show the
  [onboarding funnel](./usage-metering.md#onboarding-funnel).

### Caller errors

New "not found / bad argument" throws use `McpCallerError`:

- The Open API maps it to 404 or 400, or to 409 `conflict` with `Retry-After`
  when it carries `retryAfterSeconds` (for example a fork already in progress).
- `kody-custom/no-bare-not-found-error` rejects a plain `Error` that says
  something was not found in deployed server code.
- Every Worker keeps `enhanced_error_serialization` on so the error name
  survives RPC.

For example,
[RepoSession restore](../../../packages/worker/src/repo/repo-session-do.ts)
throws `McpCallerError` for a path missing at the restore commit;
[MCP observability](../../../packages/worker/src/mcp/observability.ts)
classifies it by error name rather than matching the restore message.

The
[`/mcp` admission check](../../../packages/worker/src/mcp-auth.workers.test.ts)
rejects anonymous protocol requests before dispatch. A permission refusal during
dispatch can be an
[`AuthorizationError`](../../../packages/worker/src/authorization/authorize.ts),
a `McpCallerError` subclass with its own
[Open API mapping](../../../packages/worker/src/open-api/errors.ts).

### Workers native tracing (OpenTelemetry)

`observability.traces.enabled` (beta,
[docs](https://developers.cloudflare.com/workers/observability/traces/)) emits
OTel spans for handlers, fetches and bindings (D1, KV, R2, DOs, queues) with no
SDK; `console.*` attaches to the active span; custom spans via
`tracing.enterSpan()` from `cloudflare:workers`. App context: each usage event
adds a `kody.usage.{eventType}` span ([usage metering](./usage-metering.md)),
and Sentry events carry the user id only (`Sentry.setUser` in the auth resolver
and MCP failure reporter).

Production exports to Sentry via account destination `sentry-otlp-traces`
([setup manifest](../setup-manifest.md)); preview and test spans stay in
Cloudflare. Production pins `SENTRY_TRACES_SAMPLE_RATE` to `0` to avoid
duplicate SDK traces ([environment variables](../environment-variables.md)).

**Cost:** logs and spans bill by ingested GB (Workers Paid includes 50 GB
ingested, 10 GB-month stored). A span is ~1.7 KB and a `kody-production` request
emits ~18, so production head-samples traces at 2%
(`observability.traces.head_sampling_rate`;
`tools/ci/worker-observability.node.test.ts` pins every Worker). `kody-platform`
and `kody-runtime` turn `invocation_logs` off in production, because they would
store one record per Durable Object call. To see CPU, wall time or
`exceededMemory` for single calls, use sampled traces or turn it on for a while.
Use `console.info` only for rare events; log per-request calls (such as
Cloudflare REST) on failure with `console.warn`.

### Browser errors and session replay

`start/routes/__root.tsx` publishes the `kody:sentry` meta tag (publishable DSN)
except under `WRANGLER_IS_LOCAL_DEV`. The
[client entry](../../../packages/worker/start/client.tsx) passes the dynamic SDK
import to
[`initSentryClient`](../../../packages/worker/client/sentry-client.ts). It loads
on idle or on the first buffered error, and skips loading without configuration.
[`initBrowserSentry`](../../../packages/worker/client/sentry-init.ts) reports
errors and configures **error-only Session Replay** outside `/claim/`
(`replaysSessionSampleRate` `0`, `replaysOnErrorSampleRate` `1`). Replay masks
text and blocks media, iframes, and guest claim link elements. Envelopes go
through same-origin `POST /sentry-tunnel` (`app/handlers/sentry-tunnel.ts`),
which forwards only DSNs matching the Worker's own, keeping
`connect-src 'self'`, and is per-IP rate limited ([security](../security.md)).
`worker-src blob:` allows the replay compression worker.

### Source maps

[`upload_source_maps`](https://developers.cloudflare.com/workers/wrangler/configuration/#source-maps)
is set and production deploys pass
`--outdir .wrangler/sentry-bundle --upload-source-maps`. Wrangler resolves
`--outdir` against the config directory, so sibling maps land in
`packages/platform-worker/.wrangler/sentry-bundle` and
`packages/runtime-worker/.wrangler/sentry-bundle`; origin maps come from
`vite build` (`dist/ssr`, `dist/client`). Laptop `pnpm run deploy` is
origin-only.

For Sentry symbolication
([guide](https://docs.sentry.io/platforms/javascript/guides/cloudflare/sourcemaps/)):
GitHub repo variables `SENTRY_ORG`, `SENTRY_PROJECT` and secret
`SENTRY_AUTH_TOKEN` (release upload scopes); CI then runs
`pnpm run sentry:upload-sourcemaps` after deploy with release `APP_COMMIT_SHA`.
Sibling-only deploys upload existing worker bundles and skip client maps.
