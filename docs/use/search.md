# Search

Use `search({ query })` to find a capability, guide, saved package, integration,
remote MCP server, or user secret reference. Copy the returned `entity`
reference to inspect it. Follow the
[discovery loop](../guides/search-and-execute.md) to run it.

- For public listings, use `communitySearch` or
  [Community](./community-packages.md).
- For package-scoped secret metadata, use `secretList` with `package_id` or
  `packageGet`. Search never returns secret values.
- Hidden packages need `includeHiddenPackages: true` in query mode. Known
  entities, `packageGet`, and `packageList` still work. See
  [Hidden packages](./packages.md#hidden-packages).

## Queries and ranking

Search for a short task phrase. A ranked hit includes a type, title, purpose,
and entity ref when applicable. Capability hits show the domain; top hits can
include a compact call shape. If an **Exact match** block includes full detail,
use it instead of requesting the entity again. Markdown and structured content
carry the same actionable information.

### Broad queries return domain overviews

An empty or broad query, or a bare built-in domain name such as `jobs`, lists
domains and sample capabilities. Use `search({ domain })` to list one domain, or
`search({ query, domain })` to rank within it.
`metaListCapabilities({ domain })` is the capability-only equivalent.

### MCP servers, not every remote tool

Unscoped search returns remote server hits, not all their tools. Open
`mcp-server:home` for tools, prompts, resources and resource templates. Servers
that offer prompts or resources but no tools can also appear.
`resourcesTruncated` tells you when the resource sample is incomplete. List
`domain: "mcp:home"` for tool capabilities. Exact tool refs such as
`capability:mcp:home:set_pin` resolve. Call them as
`kody.mcp["home"].$tools.set_pin(params)`. Related saved wrapper packages can
rank alongside a server.

### Package exports in ranked results

A strong match to a package export can return `package:<id>#<subpath>` as its
own hit. Medium matches can appear as best-action hints on the parent package.
Open the exact export for its import and callable contract.

### Domain scoping

A domain restricts queries to its capabilities and excludes user-owned entities;
omit the domain to find packages or integrations. Without a query, the domain
lists capabilities in registry order. Unknown ids return available domains. The
runtime search capability also accepts `domain`.

An exact known package UUID, name leaf, or same-deployment package or app URL
can shortcut ranked query results. A name shared by a connected MCP server does
not shortcut ranking. The hidden-package filter still applies to queries.

### Ranked search scoring

Hybrid ranking can use Jev Score on ambiguous paid-plan queries. Free and
anonymous searches skip it. See the
[Jev ranking implementation](../../packages/worker/src/mcp/tools/search-jev-rerank.ts)
for thresholds and fallback decisions. Read `telemetry.jevRerank`,
`phaseTimings`, and `timing.serverTiming` to diagnose a query; entity detail and
domain listings do not run this stage. Repeated ranked results can hit a
60-second cache (`phaseTimings.rankedResultCacheHit`); a changed visible catalog
invalidates it. Entity detail is not cached there.

When the `search-confident-match-detail` flag is on, exact-match detail does not
change ranking. The default budgets are 4,000 characters for the list and 8,000
for detail. An explicit `maxResponseSize` puts detail inside the cap and can
trim lower hits. Use `limit` to cap hit count.

Ranked search can include [relevant memory](./memory.md) or a **Waiting** block
for reconnectable or degraded resources. Use `waitingSummary` for the full list
even if the search check times out. Exact entities and domain lists do not
attach these blocks.

## Entity indexes and detail

Use `entity` for known references, not a `detail` flag. A type without an id
opens its index. An id can contain colons. Detail shows the exact call contract;
use its emitted schema rather than guessing fields.

| Entity                          | Use it for                                                           |
| ------------------------------- | -------------------------------------------------------------------- |
| `capability:metaGetCurrentUser` | Runtime accessor, input and output types, and example                |
| `guide:package_authoring`       | Official Markdown; large guides return a contents list               |
| `integration:github`            | Connection metadata, required hosts, and related package suggestions |
| `mcp-server:home`               | Remote server catalog; `mcp-server:mcp:home` also works              |
| `package:<id>`                  | Package Intent, exports, jobs, and any fork update notice            |
| `secret:<name>`                 | User secret reference metadata                                       |

- Guide heading: `guide:package_subscriptions#repo.pushed`. Use uppercase
  `#L165` or `#L165-L180` for lines. `codingGuideGet` accepts the same guide id,
  slug, and section for programmatic reads.
- Package export: `package:<id>#<subpath>`, with or without `./`. Export detail
  includes the import, type definitions, callable functions, and JSDoc examples
  when present.
- Package file: `package:<id>#README.md#export-jsdoc` or
  `package:<id>#src/index.ts#L165-L180`. An export match takes priority over a
  file match. A missing file, heading, or line errors rather than returning the
  whole document. Use [repo sessions](./repo-sessions.md) or Git for the tree
  and edits, and `packageGet` for bulk export metadata and provenance.
- Batch 1 to 10 refs with an array. Individual failures do not abort successful
  lookups. Repeated sections of the same guide share metadata under
  `guides["guide:<id>"]` via `guideMetadataRef`; a tight budget can omit the
  section list (`sectionsOmitted`) before omitting requested bodies.

## When results look thin

Rephrase, scope to a known domain, or list domains with
`metaListCapabilities()`. If you get `Search did not finish within 20s`, retry
once; shorten or scope the query if it recurs. Read `timing` for latency. For
`rateLimit.code: "rate_limited"`, back off; it is not a plan entitlement denial.

## Authentication

Signed-in search adds account-scoped data and memories. Exact integration
details expose operational metadata, not tokens. Use
`createAuthenticatedFetch(name)` for a saved OAuth connection.
