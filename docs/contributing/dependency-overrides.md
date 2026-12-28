# Dependency overrides

Every `overrides` entry in the root `pnpm-workspace.yaml`, with why it exists.
The overrides member of `pnpm run deps:check` (in `pnpm run validate` and CI
static) fails when an override lacks a `###` heading here whose first code span
is the package (nested `parent>child` overrides name each parent in backticks
before the `→`), when a heading has no matching override, or when
`pnpm-workspace.yaml` repeats a key. A nested pnpm override applies to the
parent's direct dependency only, not its whole subtree.

**Audit gate:** after changing overrides run `pnpm run audit:prod`
(`tools/ci/audit-gate.ts`, `pnpm audit --prod`; also in `validate` and CI, see
[checks](./setup/checks.md)). Moderate, high and critical findings fail only
when the change touches a `package.json`, `pnpm-workspace.yaml` or
`pnpm-lock.yaml` (vs the merge base of `AUDIT_BASE`, the PR base in CI, or
`origin/main`, plus uncommitted edits); otherwise, and on every `main` push,
they are `::warning`s. Low never fails. `AUDIT_MODE=enforce` or
`AUDIT_MODE=report` forces a mode. Clearing these targets does not clear every
advisory.

**`🔐 Audit bump`** (`.github/workflows/audit-bump.yml`) audits `main` daily; on
findings it runs `pnpm audit --fix=update`, opens or updates one PR from
`ci/audit-bump`, and dispatches ✅ Validate there (enforcing, since the lockfile
changed). Unfixable findings are listed in the PR body and summary and need an
override below. If that PR has a commit from anyone but `github-actions[bot]`,
the workflow keeps the branch and only refreshes the body.

## Dependency bump PRs

Before opening a PR that bumps, floors or overrides a dependency (including an
audit fix):

1. Search: `gh pr list --state open --search "<package> in:title,body"` and
   `gh pr list --state open --head ci/audit-bump`.
2. If one exists, push to that branch or leave it; never open a second PR for
   the same package.
3. Otherwise open one PR naming the package and advisory in its title.

## Production overrides

### `image-size` via `pptxgenjs`

PowerPoint export uses PptxGenJS to write editable text boxes. Its locked
release requests an older image parser with known infinite loops. Pin the
patched parser for this dependency. PptxGenJS maps the parser out of its browser
build.

[Image parser advisory](https://github.com/advisories/GHSA-5p2g-fcmc-qvqq) ·
[ICNS advisory](https://github.com/advisories/GHSA-w3rx-r6r6-pgpr)

### `cross-spawn` → `>=7.1.0 <8.0.0`

Both MCP client packages can resolve to 7.0.6. Require the patched 7.x release
for the two Windows argument-handling advisories.

- [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)
- [GHSA-m6qr-m48x-3xhh](https://github.com/advisories/GHSA-m6qr-m48x-3xhh)

### `ws` (under `miniflare`) → `>=8.23.0 <9.0.0`

Miniflare resolves to an affected 8.x release. Require the patched version for
the WebSocket memory exhaustion advisory.

- [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)

### `@modelcontextprotocol/sdk` → `1.32.1`

Pins a single MCP SDK copy across the workspace and floors it above the current
advisory range. Without this override, npm may hoist conflicting versions from
transitive consumers (`agents`, `@kody/worker`), and `agents@0.22.x` still peers
the vulnerable exact `1.30.0`.

- [GHSA-6qxp-vccf-f47h](https://github.com/advisories/GHSA-6qxp-vccf-f47h) —
  OAuth client could send credentials to an authorization server chosen by the
  MCP server (`>=1.12.0, <=1.30.1`)

### `@modelcontextprotocol/client` → `2.6.0`

Floors the MCP client above the same OAuth advisory. `agents@0.22.x` still peers
the vulnerable exact `2.0.0`, so this override cannot be removed yet. `2.6.0` is
the first version with the tasks and events client extensions the outbound hub
attaches ([MCP client servers](./architecture/mcp-client-servers.md)). Events
are marked experimental upstream, so this stays an exact pin.

- [GHSA-6qxp-vccf-f47h](https://github.com/advisories/GHSA-6qxp-vccf-f47h) —
  OAuth client could send credentials to an authorization server chosen by the
  MCP server (`>=2.0.0, <=2.1.0`)

### `@modelcontextprotocol/server` → `2.6.0`

Floors the MCP server SDK above the current advisory range. The worker direct
dependency and `agents@0.22.x` still peer vulnerable `2.0.0`, so this override
cannot be removed yet. It moves with the client so the workspace holds one
`@modelcontextprotocol/core`, and outbound tests use its tasks and events
extensions as the remote server. Related: #4122.

- [GHSA-jm63-cq47-j5jp](https://github.com/advisories/GHSA-jm63-cq47-j5jp):
  shared transport or server instances delivered one HTTP client's messages to
  another (`>=2.0.0, <=2.2.0`)
- [GHSA-46jr-4wx8-v453](https://github.com/advisories/GHSA-46jr-4wx8-v453): one
  HTTP request within the default size limit could exhaust server memory during
  validation (`>=2.0.0, <=2.2.0`)
- [GHSA-rvq5-wwqv-78pq](https://github.com/advisories/GHSA-rvq5-wwqv-78pq):
  server bearer authentication accepted tokens issued for another service
  (`>=2.0.0, <=2.2.0`)

### `semver` (under `electron-updater`) → `>=7.8.6 <8.0.0`

Electron Updater declares `semver@~7.7.3`, which excludes the patched 7.8.6
release for the range-parsing denial of service. Keep this override scoped to
Electron Updater and within semver 7.

- [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)

### `tar` (under `app-builder-lib`) → `catalog:`

Use the same archive reader as the release tools. The desktop builder uses
file-based create and extract operations. Remove this override when its declared
range accepts tar 8.

### `node-gyp` (under `@electron/rebuild`) → `^13.2.0`

Use the toolchain that accepts tar 8 and its streaming API. The rebuild worker
uses the programmatic runner. Remove this override when the desktop rebuild
dependency supports node-gyp 13 directly.

### `esbuild` → `catalog:`

Forces every transitive esbuild copy onto the `esbuild` catalog entry in
`pnpm-workspace.yaml` (`^0.28.2`), which the root devDependency also uses.
Without this, `@remix-run/test` nests `esbuild@^0.27.1` and lands inside the
current advisory range.

- [GHSA-g7r4-m6w7-qqqr](https://github.com/advisories/GHSA-g7r4-m6w7-qqqr) —
  arbitrary file read when the development server runs on Windows
  (`>=0.27.3, <=0.28.0`)

Keep the catalog `esbuild` range at or above `0.28.1` so the shared copy stays
outside that advisory.

### `hono` → `>=4.13.11 <5.0.0`

Keeps the transitive hono copy at or above the current advisory floor. Upstream
`@modelcontextprotocol/sdk@1.32.1` still declares `hono@^4.11.4`, which allows
vulnerable releases below `4.13.11`, so this override cannot be removed yet.

The floor is `4.13.11` for:

- [GHSA-5r4p-p66f-jhc7](https://github.com/advisories/GHSA-5r4p-p66f-jhc7) —
  `serveStatic` decodes the request path a second time, so crafted percent
  encoding can skip middleware mounted on a static prefix (`>=4.12.4, <4.13.11`)

That range also covers the `4.13.7` floor:

- [GHSA-hxh3-vqpv-xpqv](https://github.com/advisories/GHSA-hxh3-vqpv-xpqv) —
  `hono/jsx` renders plain strings unescaped in boundary components (`<4.13.7`)

And the `4.13.5` fixes:

- [GHSA-gqvv-2mrq-wpjv](https://github.com/advisories/GHSA-gqvv-2mrq-wpjv) —
  `toSSG()` can still write files outside the output directory (`<4.13.5`)
- [GHSA-g6gw-c38x-mqfc](https://github.com/advisories/GHSA-g6gw-c38x-mqfc) —
  unbounded dot-notation nesting in `parseBody()` (`<4.13.5`)
- [GHSA-crvj-82cr-hjcx](https://github.com/advisories/GHSA-crvj-82cr-hjcx) —
  query parser reads parameters after the URL fragment (`<4.13.5`)

Earlier floors through `4.12.27` stay covered, including:

- [GHSA-hvrm-45r6-mjfj](https://github.com/advisories/GHSA-hvrm-45r6-mjfj) —
  hono/jsx context not isolated per request (`>=4.11.8, <4.12.27`)
- [GHSA-w62v-xxxg-mg59](https://github.com/advisories/GHSA-w62v-xxxg-mg59) —
  server-side XSS via JSX escaping bypass in `cx()` (`>=4.0.0, <4.12.27`)
- [GHSA-xgm2-5f3f-mvvc](https://github.com/advisories/GHSA-xgm2-5f3f-mvvc) — API
  Gateway v1 adapter can drop a distinct repeated header value
  (`>=4.3.3, <4.12.27`)

The upper bound `<5.0.0` keeps the override within the same major version to
avoid breaking changes.

### `@hono/node-server` → `>=2.0.10 <3.0.0`

Keeps the transitive `@hono/node-server` copy at or above the current advisory
floor. Upstream `@modelcontextprotocol/sdk@1.32.1` declares
`@hono/node-server@^1.19.9 || ^2.0.5`, which can still resolve a vulnerable 1.x
or a 2.x below `2.0.10`, so this override forces the patched 2.x floor and
cannot be removed yet.

Advisories requiring the 2.x floor:

- [GHSA-frvp-7c67-39w9](https://github.com/advisories/GHSA-frvp-7c67-39w9) —
  path traversal in `serve-static` on Windows via encoded backslash (`%5C`)
  (vulnerable `<2.0.5`, including all remaining 1.x releases)
- [GHSA-9mqv-5hh9-4cgg](https://github.com/advisories/GHSA-9mqv-5hh9-4cgg) —
  follow-on 2.x issue (`>=2.0.0, <=2.0.9`, patched `2.0.10`)

The older 1.x floor (`>=1.19.13`) only addressed
[GHSA-92pp-h63x-v22m](https://github.com/advisories/GHSA-92pp-h63x-v22m) and is
stale relative to the advisories above. The upper bound `<3.0.0` keeps the
override within the forced 2.x major.

### `postcss` → `>=8.5.10 <9.0.0`

Resolves a moderate advisory in postcss <8.5.10:

- [GHSA-qx2v-qp2m-jg93](https://github.com/advisories/GHSA-qx2v-qp2m-jg93) — XSS
  via unescaped `</style>` in CSS stringify output

PostCSS is pulled transitively by Vite (via `agents` / `vitest`). Upstream Vite
still declares `postcss@^8.5.8`, which allows `8.5.8` / `8.5.9`, so this
override cannot be removed yet even though a fresh resolve often lands on a
newer 8.5.x. No newer PostCSS advisory has raised the patched floor beyond
`8.5.10`. The upper bound `<9.0.0` keeps the override within the same major
version to avoid breaking changes.

### `ip-address` → `>=10.5.1 <11.0.0`

Keeps the transitive `ip-address` copy (via `express-rate-limit`) at or above
the current advisory floor. Upstream still declares `ip-address@^10.2.0`, which
allows `10.5.0`, so this override cannot be removed yet.

- [GHSA-rpw4-54j3-4h4q](https://github.com/advisories/GHSA-rpw4-54j3-4h4q) —
  `Address6.isLinkLocal()` recognizes `fe80::/64` rather than `fe80::/10`
  (`<=10.5.0`)
- [GHSA-2vr4-cq9g-pvrc](https://github.com/advisories/GHSA-2vr4-cq9g-pvrc) —
  `isPrivate()` misses NAT64 local-use `64:ff9b:1::/48` (`>=10.2.1, <=10.5.0`)

The upper bound `<11.0.0` keeps the override within the same major version.

### `fast-uri` → `>=3.1.9 <4.0.0`

Keeps the transitive `fast-uri` copy (via `ajv` from
`@modelcontextprotocol/sdk`) at or above the current advisory floor. Upstream
still declares `fast-uri@^3.0.1`, which allows `3.1.8`, so this override cannot
be removed yet.

The floor is `3.1.9` for:

- [GHSA-w74x-v6f9-j3xg](https://github.com/advisories/GHSA-w74x-v6f9-j3xg) — URI
  scheme spoofing via percent-encoded scheme decoding (`>=3.0.0, <3.1.9`)
- [GHSA-xhq7-xmqj-769h](https://github.com/advisories/GHSA-xhq7-xmqj-769h) —
  improper path equivalence in relative reference normalization
  (`>=3.0.0, <3.1.9`)
- [GHSA-wjr9-j795-jxcr](https://github.com/advisories/GHSA-wjr9-j795-jxcr) —
  host confusion via unchecked WHATWG host canonicalization (`>=3.1.3, <3.1.9`)
- [GHSA-333x-w4r6-6crp](https://github.com/advisories/GHSA-333x-w4r6-6crp) —
  scheme injection via an unescaped first-segment colon in suffix references
  (`>=3.0.0, <3.1.9`)

That range also covers the earlier `3.1.8` floor:

- [GHSA-hrr3-gc8f-f4qj](https://github.com/advisories/GHSA-hrr3-gc8f-f4qj) —
  inconsistent host case normalization via percent-encoded octets
  (`>=3.0.0, <=3.1.7`)

The upper bound `<4.0.0` keeps the override within the same major version.

### `body-parser` → `>=2.4.0 <3.0.0`

Keeps the transitive `body-parser` copy (via `express` from
`@modelcontextprotocol/sdk`) at or above the current advisory floor. Upstream
`express@5.2.1` still declares `body-parser@^2.2.1`, which allows `2.3.0`, so
this override cannot be removed yet.

- [GHSA-27r3-jxmh-p828](https://github.com/advisories/GHSA-27r3-jxmh-p828) —
  denial of service via trailing bytes after a compressed request body
  (`>=2.0.0, <2.4.0`)

The upper bound `<3.0.0` keeps the override within the same major version.

### `proxy-addr` → `>=2.0.8 <3.0.0`

Keeps the transitive `proxy-addr` copy (via `express` from
`@modelcontextprotocol/sdk`) at or above the current advisory floor. Upstream
`express@5.2.1` still declares `proxy-addr@^2.0.7`, which allows `2.0.7`, so
this override cannot be removed yet.

- [GHSA-jqcg-44mw-7w3h](https://github.com/advisories/GHSA-jqcg-44mw-7w3h) — IP
  spoofing via IPv4-mapped IPv6 trust subnet (`>=1.1.0, <2.0.8`)

The upper bound `<3.0.0` keeps the override within the same major version.

### `source-map-js` → `>=1.2.2 <2.0.0`

Keeps the transitive `source-map-js` copy (via Remix packages and PostCSS /
Vite) at or above the current advisory floor. Upstream Remix packages still
declare `source-map-js@^1.2.1`, which allows `1.2.1`, so this override cannot be
removed yet.

- [GHSA-68fv-2mgg-jv7q](https://github.com/advisories/GHSA-68fv-2mgg-jv7q) —
  event-loop denial of service through indexed source-map section offsets
  (`>=1.0.0, <1.2.2`)

The upper bound `<2.0.0` keeps the override within the same major version.

### `smol-toml` → `>=1.9.0 <2.0.0`

Keeps the transitive `smol-toml` copy (via `@cloudflare/worker-bundler`) at or
above the current advisory floor. Upstream `@cloudflare/worker-bundler@0.2.5`
still declares `smol-toml@^1.7.2`, which allows `1.8.0`, so this override cannot
be removed yet.

- [GHSA-r4xh-jqrq-34v2](https://github.com/advisories/GHSA-r4xh-jqrq-34v2) —
  quadratic-time `parse()` from `parseKey` rescanning to end of document on each
  key line (`<=1.8.0`)

The upper bound `<2.0.0` keeps the override within the same major version.

### `undici` (under `wrangler` / `miniflare`) → `>=7.30.1 <8.0.0`

Floors only the Cloudflare 7.x undici copies. The root `undici@6.28.1` is a
dev-only transitive dependency and is below the 6.x fix for GHSA-4qv8-2p9j-2685
(`6.29.1`).

The floor is `7.30.1` for:

- [GHSA-4qv8-2p9j-2685](https://github.com/advisories/GHSA-4qv8-2p9j-2685) —
  denial of service via unbounded memory in the EventSource parser
  (`>=7.0.0, <7.30.1`)
- [GHSA-f72v-6w45-q472](https://github.com/advisories/GHSA-f72v-6w45-q472) —
  Subresource Integrity bypass via non-lowercase algorithm tokens
  (`>=7.15.0, <7.30.1`)
- [GHSA-xjj6-f33q-929c](https://github.com/advisories/GHSA-xjj6-f33q-929c) —
  denial of service via unhandled error on excessive content-encodings
  (`>=7.18.0, <7.30.1`)

That range also covers the earlier `7.29.1` floor:

- [GHSA-3wwx-pv8p-q78v](https://github.com/advisories/GHSA-3wwx-pv8p-q78v) —
  WebSocket permessage-deflate decompression can crash the process
  (`7.28.0`–`7.29.0`)

The upper bound `<8.0.0` keeps those tools on 7.x.

### `isomorphic-git` → `>=1.40.0 <1.40.8`

A compatibility cap, not an advisory floor. `isomorphic-git@1.40.8` and later
route `git.init` through a `mkdirp` that expects Node-style error codes, which
the `@cloudflare/shell` workspace filesystem does not set, so repo sessions fail
to initialize. Remove the cap once a newer release (or `@cloudflare/shell`)
handles those errors and repo-session tests pass against it.

### `zod` → `4.6.6`

Pins a single Zod copy across the workspace. `@cloudflare/vitest-plugin` pins an
exact `zod` version, so without this override it and `@kody/worker`
(`zod@^4.6.6`) can resolve two trees, and the Worker-local copy misses
`patches/zod+4.6.6.patch`, which trims `zod/v4/locales` to English-only and
strips unused `compile` / `fromJSONSchema` / `deepPartial` barrel exports for
the startup budget. Keep this pin aligned with the Worker Zod range and refresh
the patch when bumping.

- [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) —
  memory exhaustion while validating oversized constrained collections
  (`<4.6.6`)

### `sharp` → `>=0.35.5 <1.0.0`

Keeps the transitive `sharp` copies (via `wrangler` / `miniflare` /
`@cloudflare/vite-plugin`) at or above the current advisory floor. Upstream
still declares ranges that allow vulnerable releases below `0.35.5`, so this
override cannot be removed yet.

The floor is `0.35.5` for:

- [GHSA-wq5f-xc86-pv6w](https://github.com/advisories/GHSA-wq5f-xc86-pv6w) /
  CVE-2026-96889: librsvg dependency vulnerability (`<0.35.5`)

The upper bound `<1.0.0` keeps the override within the same major version.

### `fflate` (under `satori`) → `>=0.7.5 <0.8.0`

`satori` pins `fflate` to exactly `0.7.3` (in `satori@0.33.5` and still in the
latest `0.63.2`), so the Worker OG renderer cannot pick up the patch from its
own range. The floor is `0.7.5` for:

- [GHSA-px8p-9vwx-vf98](https://github.com/advisories/GHSA-px8p-9vwx-vf98):
  `unzipSync` infinite loop on malformed ZIP64 archives (`<0.7.5`)

The `<0.8.0` cap keeps the minor line satori was built against. Remove the
override once a `satori` release depends on a patched `fflate`.

### `cross-spawn` → `>=7.1.0 <8`

Keeps the MCP client and SDK's transitive `cross-spawn` copies on patched 7.x
releases. Their ranges still allow `7.0.6`.

- [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) —
  Windows batch-file command injection (`<7.1.0` on 7.x)
- [GHSA-m6qr-m48x-3xhh](https://github.com/advisories/GHSA-m6qr-m48x-3xhh) —
  Windows argument injection (`<7.1.0` on 7.x)
- [GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f) —
  Windows command injection with non-plain program names or paths (`<7.1.1` on
  7.x); the lockfile resolves `7.1.2`.

### `ws` → `>=8.23.0 <9`

Keeps Miniflare's WebSocket implementation within patched 8.x releases.
Miniflare pins `ws` exactly, and older releases pinned vulnerable versions
(`ws@8.21.0`), so a lockfile refresh alone cannot fix it.

- [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) —
  memory exhaustion through unbounded automatic pong responses
  (`>=8.0.0, <8.23.0`)

## Development overrides

These packages are only reached through dev tooling, so `audit:prod` does not
cover them. The overrides still keep the local and CI toolchain off known
vulnerable releases.

### `brace-expansion` → `>=5.0.12 <6.0.0`

Keeps the `brace-expansion` copy (via `nx` and its `minimatch`) at or above the
current advisory floor. Upstream `nx@23.2.1` pins `brace-expansion@5.0.9`
exactly and `minimatch@10.2.5` declares `^5.0.5`, both of which allow vulnerable
releases, so this override cannot be removed yet.

The floor is `5.0.12` for:

- [GHSA-q2hr-2g5m-vwhr](https://github.com/advisories/GHSA-q2hr-2g5m-vwhr) —
  quadratic-time expansion of the `{a},b}` rewrite (`<5.0.12`)
- [GHSA-qhr7-859c-m2p7](https://github.com/advisories/GHSA-qhr7-859c-m2p7) —
  uncontrolled recursion on nested brace groups (`<5.0.11`)
- [GHSA-6j4f-fj2g-mc7p](https://github.com/advisories/GHSA-6j4f-fj2g-mc7p) —
  uncontrolled recursion in `parseCommaParts` (`<5.0.10`)

The upper bound `<6.0.0` keeps the override within the same major version.

### `axios` → `>=1.21.0 <2.0.0`

Keeps the `axios` copy reached through `nx` at or above the current advisory
floor. Upstream `nx@23.2.1` pins `axios@1.18.1` exactly, so this override cannot
be removed until an `nx` release depends on `axios@>=1.20.0`.

The floor covers advisories fixed in `1.20.0`, including:

- [GHSA-vh66-26gq-q6x8](https://github.com/advisories/GHSA-vh66-26gq-q6x8) —
  prototype pollution gadget in the fetch adapter (`>=1.7.0 <1.20.0`)
- [GHSA-j8rh-479h-cp32](https://github.com/advisories/GHSA-j8rh-479h-cp32) —
  header injection via inherited headers (`>=1.0.0 <1.20.0`)

The upper bound `<2.0.0` keeps the override within the same major version.

### `follow-redirects` → `>=1.16.2 <2.0.0`

Keeps the `follow-redirects` copy (via `nx` and its `axios`) at or above the
current advisory floor. `nx@23.2.1` pins `follow-redirects@1.16.0` exactly, so
this override cannot be removed yet.

- [GHSA-q3jh-wrc6-jgq8](https://github.com/advisories/GHSA-q3jh-wrc6-jgq8) —
  array-form headers bypass cross-origin credential stripping
  (`>=1.16.0 <1.16.1`)
- [GHSA-mrwp-f3q8-3g9p](https://github.com/advisories/GHSA-mrwp-f3q8-3g9p) —
  cross-realm `sensitiveHeaders` arrays are discarded (`>=1.16.0 <=1.16.1`)

The upper bound `<2.0.0` keeps the override within the same major version.

### `tinypool` → `>=2.2.0 <3.0.0`

Keeps the `tinypool` copy reached through `oxfmt` at or above the current
advisory floor. `oxfmt@0.66.0` pins `tinypool@2.1.0` exactly; remove this
override when `oxfmt` is upgraded to a release that depends on a fixed
`tinypool`.

- [GHSA-5gmw-xhrv-c9v3](https://github.com/advisories/GHSA-5gmw-xhrv-c9v3) —
  prototype pollution gadget in worker options (`<=2.1.0`)
- [GHSA-85c8-ppgw-ccpr](https://github.com/advisories/GHSA-85c8-ppgw-ccpr) —
  prototype pollution gadget in `run()` options (`<2.1.2`)

The upper bound `<3.0.0` keeps the override within the same major version.
