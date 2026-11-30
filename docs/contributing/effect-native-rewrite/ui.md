# Effect UI model

**Status: target specification; not implemented.**

Effect UI is the browser architecture in the full rewrite, not a wrapper on the
current React/TanStack application. It provides `Html.component` programs,
Schema models/messages, commands, subscriptions, query services, routing, Layer
composition, browser/test/server hosts, and headless components. Consult the
pinned version's documentation; the project is currently experimental, so
verbatim API naming is not a compatibility promise.

The exact commit/build is pinned, reproducible, and reviewed. Use standard npm
distribution if available at implementation time; otherwise a reviewed immutable
artifact/source dependency is required. No autosync from upstream during Kody's
deployment.

## Application structure

| Current concern                             | Target                                                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| React component state/effects               | `Html.component` Schema `model`, tagged messages, `init`, `update`, `subscriptions` and `view`               |
| TanStack Query/cache / `AsyncResult` policy | `Query.Service` and `Query.StreamService` typed against shared schemas                                       |
| TanStack Router type parameters/loaders     | Schema-typed Effect UI `Route` with browser/server/test hosts                                                |
| XState UI event actors                      | Component update programs; shared long-lived domain machines remain Effects/contracts where host-independent |
| React/Base UI component props and `css`     | Headless Effect UI-kit primitives plus Kody markup/view helpers                                              |
| Browser Effect/no-effect boundary           | Message-driven components and explicitly scoped commands                                                     |

The final browser entry owns an Effect Layer graph and browser host. Components
receive their services through `Component.provide` and share queries through the
same server/client contracts. Props flow downward, messages upward; shared state
is explicitly exposed/read through providers. Business operations do not reach
private Cloudflare bindings directly from client code.

`@kody-internal/shared` exports browser-safe modules that never import Node,
Worker-only, secret, or cloud adapter code. Separate contract/application,
browser/front-end, and platform export subpaths. Build checks enforce the graph.

## State, messages, and asynchronous work

A feature component owns the explicit model of what it displays, the messages it
accepts, and its valid commands. Rather than passing asynchronous callbacks
through component props, messages describe user intent and query/command
completion. `update` maps each current model/message pairing to the next model
and sensible command set.

- Use ordinary concurrent commands for independent loads; `switch` for searches,
  filters, navigation, or submission where the newest request supersedes the
  older one; `queue` where ordered handling is part of product semantics.
- Explicit asynchronous result states drive pending, success, empty, failure,
  retry, stale and offline UI. Promise dancing in `update` is not permitted.
- Query arguments derive from the current model. Cancellation, response
  ordering, cache retention, stale times and optimistic reconciliation are query
  policy, not route-specific ad hoc booleans.
- Streams model activity/run progress, realtime collaboration, indexed searches,
  and other subscriptions. Their keys and cleanup are component-owned; UI cannot
  leak a stream or its request identity into another component or browser
  session.
- Declared errors render safe domain messages plus an actionable next step.
  Unexpected command failures contain the component fault as supported by the UI
  host and are reported through the browser telemetry adapter.

Components use the service Layer interfaces as testing boundaries and retain the
same safe identity/access rules as server capabilities. A UI may display a
permission-dependent action only from the typed access view; hiding a button is
not authorization.

## SSR and transport

The first representative routes are Jobs and Activity because they exercise more
than static HTML: org-bound loading, permission/entitlement-dependent actions,
mutations, queued/concurrent requests, typed failures, and streamed run updates.
The full PR subsequently replaces every route and feature; a couple of exemplary
components is not UI migration completion.

For each route the architecture requires:

- Server rendering on Kody's Worker host with a per-request Effect scope and
  identity. Shared query contracts support server prefetch/hydration as offered
  by the pinned UI runtime.
- Browser deep links, query parameters, redirect semantics, authenticated page
  guard, refresh, back/forward history, and 404/error handling.
- No secrets or server service keys serialized into HTML/hydration payloads.
  Reauthentication on the client is explicit, and mutations still authorize on
  the server independently of a previous page render.
- Static blog/marketing/docs pages retain current delivery/caching semantics.
  User-specific responses are not placed in shared anonymous caches.
- URL and form behavior remain anchored to the published web routes. Browser
  command work is not a substitute for public HTTP/API compatibility.

Effect UI is not used as an excuse to rewrite API semantics. Its queries call
shared typed endpoints/RPC adapters whose schemas map to the existing OpenAPI
and MCP domain surfaces where their major roles overlap.

## Components and visual system

The component APIs documented in [UI components](../ui-components.md) remain the
product visual contract, not their React implementation. Port each primitive to
Effect UI and the accessible UI-kit/headless component behavior where available:
native attributes, focus and keyboard interactions, accessible naming, dialogs,
menus, overlays, controls, tables, navigation and pending states. Extend the
shared component set rather than styling one-off feature markup.

Editor and third-party browser integrations (TipTap/ProseMirror/Yjs
collaboration, realtime canvas, terminal, viewer/highlight integrations) go
behind explicit browser capabilities. Their host resources are acquired/released
within a component command/subscription scope; they do not silently pull the
server application graph into the client. A replacement justified by its
integration contract is preferable to pretending an incompatible React adapter
is native Effect UI.

Client JavaScript, CSS, fonts, images, WASM and worker subprocess loading remain
late-loaded where they were previously measured to matter. Evaluate the full
production artifact with representative navigation, not only a component test
host. Browser features needing substantial native integration are explicitly
proven in the rewrite before they are called complete.

## UI verification

- Component **Play** tests exercise full user flows without real timers or
  browsers where the host permits; **Story**/**Scene** tests cover visual and
  message-sequence behavior and concurrent settlement orders.
- Use deterministic test Clock and Layers; test the actual update program, not
  just pure reducers disconnected from their commands.
- Existing Playwright E2E continues as external behavior verification after the
  UI test harness changes. Partial selectors/test IDs must not hide actual
  behavior changes.
- Run UI verification against the SSR app. Compare screenshots against approved
  reference views at phone/desktop widths, test keyboard flows and
  accessibility, and test network races/offline/errors/history as product
  behaviors.
- Validate one rapid same-user mutation race and one overlapping different-org
  request case through SSR/hydration. A request build must not reuse another
  request's service context, identity, query result, or stream.
- Measure the complete JS/CSS/network payload and cold startup for
  representative routes. Keep artifacts and notes with the rewrite PR; an
  experimental toolkit is not accepted on aesthetics alone.

## Final UI cutover

The final PR removes the old `react`/`react-dom` application runtime, TanStack
Start/Router/Query application shell, and UI XState machinery. Their types,
routes, loaders and React-specific component libraries do not remain as a second
public UI stack. Development-only/devtools/view assets may retain an integration
only if independently justified and outside the browser application dependency
graph.

The existing component catalog, route list and Playwright workflow collection
are the migration inventory; the rewrite enumerates every one, including OAuth,
onboarding, package/apps/repository/file/viewer/admin/settings, error pages,
docs/blog/marketing, MCP Apps/platform UI, and desktop web UI. No route is left
behind merely because it is not in the reference slice.
