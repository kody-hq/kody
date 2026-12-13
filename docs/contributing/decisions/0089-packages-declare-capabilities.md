# 0089: Every package declares its capabilities; publish checks the import closure

- **Status:** accepted
- **Date:** 2026-10-29

## Context

Since the
[0068 amendment of 2026-10-24](./0068-credentials-own-placement-scoped-clients.md#amendment-2026-10-24-package-apps-run-as-their-publisher),
app authors had to anticipate the capability needs of every package they
imported. Missing declarations surfaced as runtime failures rather than publish
feedback.

## Decision

Capability needs are checked at publish, from declarations. The runtime does not
discover them.

- **Every package declares.** Any package (app or not) lists the Kody
  capabilities its own modules call in `kody.capabilities`. An app's own list
  stays in `kody.app.capabilities`, which is read as that package's declaration.
  There is no second list for apps to keep in sync. MCP server tools are listed
  by exact name, `mcp:<server>:<tool>` (the name `kody.mcp[server][tool]` calls
  and `callCapabilityAs` checks); there is no per-server wildcard, so a tool a
  server adds later needs its own declaration.
- **Effective requirement.** At publish, an app's effective capabilities are its
  own declaration plus the declarations of every package in its static import
  closure (`kody:@scope/name` imports, followed through each export the app
  reaches). The runtime caps the app's calls as the publisher to that set, so
  importing a package brings that package's declared needs with it.
- **Publish check.** Publish and `kody dev check` share a
  [declaration check](../../../packages/worker/src/repo/capability-declaration-check.node.test.ts).
  A complete scan fails on proven gaps for reachable app calls, including exact
  MCP tools. Computed names, incomplete scans, and standalone library findings
  warn.
- **Runtime backstop.** For calls under publisher authority, the runtime
  [checks declarations and applicable allowances](../../../packages/worker/src/package-runtime/package-app-fallback-retirement.node.test.ts).
  Authors still need to declare capabilities the static check cannot verify.
- **Rollout and cleanup.**
  [Codemod 0018](../package-codemod-catalog.md#0018-declare-package-app-capabilities)
  fills existing manifests. Retire the rejection telemetry and migration code
  after Phase 1 is applied and hard rejections stay at zero for about 14 days;
  keep the import-closure scanner for publish.

## Consequences

- Authors of library packages declare what their code calls. Apps that import
  them stop guessing their dependencies' needs.
- Revisit if warnings show a large class of legitimate dynamic calls that no
  declaration can cover, or if the closure walk makes publish measurably slower.

## Amendment 2026-10-31: per-version allowances

Retiring the package-app visitor retry would break a few published app versions
that call capabilities they never declared. Instead of loosening the cap,
`package_app_capability_allowances` records, per app and published commit, the
exact capability names the fallback telemetry saw that version call (seeded once
by migration 0226). The runtime treats those names as declared for that commit
only. A new publish gets no allowance; the package page, publish, and
`kody dev check` name what to add to `kody.app.capabilities` before that
publish. `__kodyIntegrationRuntimeConfig` (behind `createAuthenticatedFetch`) is
an internal host helper, not a capability, and never needs a declaration.
