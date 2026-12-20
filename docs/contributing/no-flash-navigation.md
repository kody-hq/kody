# No-flash navigation

Router retains the committed page while the destination's required loaders run.
Query provides either cached data or the read that those loaders await. The
page, its document metadata, and its styles must remain consistent during that
transition.

## Data readiness

[`getRouter`](../../packages/worker/start/router.tsx) enables intent preloading
and blocking stale reloads. Router's preload stale time is zero because Query
owns payload freshness.

A route shares its query options between its loader and component. The loader
uses `loadPageQuery`; the component reads the same entry with `usePageQuery`. A
normal stale cache hit can render immediately and refresh in the background. A
cache miss or required authorization check keeps the committed page visible
until the destination is ready. A not-found result (including when a read uses
it to deny access) goes to the route's not-found UI even if the cache still
holds data; [`usePageQuery`](../../packages/worker/start/page-query.ts) throws
that result on background reads too.

[`page-query.ts`](../../packages/worker/start/page-query.ts) contains those
policies. [Web app rendering and server state](./tanstack-start.md) explains
identity checks, organization scoping, and mutation reconciliation.

## Document and styles

The root route's `shellComponent` owns the HTML document independently of loader
success. The loaded app layout owns the header, rail, footer, and page outlet.
Error and not-found components render inside that document.

[`PageHead`](../../packages/worker/start/components/page-head.tsx) subscribes to
the committed match's Query cache key, taking it from route context when present
and otherwise from loader data. Router still supplies document assets. A
background payload update can update metadata without another request or another
copy of page data. For a query-backed match, a missing cache entry or a
not-found read uses the unavailable title instead of the old loader metadata.
Routes can provide a `pageHeadSelection` component to derive the head from
presentation state; Files uses it to reflect the active selection in the
document title without reloading the route.

The root route imports the global stylesheet and the generated Tokenami sheet.
Both travel with the app shell. A route can use its component classes before
hydration, with no style insertion during rendering. The lazy `FeaturePage`
imports its shared stylesheet through Vite so CSS loads with the route chunk.
The document head also links the shared stylesheet and page-specific scene
styles for standalone page loads.

## Motion and verification

[`navigation-motion.ts`](../../packages/worker/start/navigation-motion.ts) uses
Router events for view transitions. Persistent shells and reduced-motion
preferences constrain transitions. Link matching uses Router; the app does not
maintain a second click interceptor or navigation-data slot.

The browser suites cover account/admin navigation, query caching, document
metadata, and history. Their assertions check rendered content and data
freshness as well as the URL. Run them through `npm run test:e2e:run`; the full
local gate is `npm run validate`.
