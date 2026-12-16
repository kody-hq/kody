# Credential scan size benchmark (2026-11-30)

Historical results. The benchmark and publish-time credential scan described
below have been removed. Publish now stamps the manifest's declared needs.

Issue #5374 asked for three things after step 1 shipped in #5510: a size
benchmark of the publish credential scan, a check of what a stamped package does
with credential use inside a module the stamp scan skipped, and a per-module
hash cache. This page records all three.

## Size benchmark

`node tools/credential-scan-bench.ts` generates one server module
(`src/index.ts`, the package's only export) of each size, made of handlers that
call `fetch` with a `{{secret:...}}` placeholder. Each phase runs in its own
Node process, so one size's heap and parse work do not carry into the next.

- **Parse CPU:** `parseModule` on the module.
- **Node count walk CPU:** one `walkAst` pass that only counts nodes.
- **Credential scan CPU:** `planCredentialTreeScan` with the production node
  cap, then `scanCredentialTreeChunk` for every chunk, the same work a publish
  does without the cache.
- **Scan walk CPU:** an estimate, credential scan CPU minus four parses. A
  one-module tree is parsed four times per scan: module discovery, server
  reachability, the module index with its node count, and the shared walk. Each
  phase loads the parser before its timer starts, so every number is a warm
  parse.
- **Peak RSS:** the whole process, so it includes Node and the parser baseline.
  Use it to compare sizes, not as an isolate heap figure.

Local run on the Cloud Agent VM (Node 26):

| Module   | AST nodes | Parse CPU ms | Node count walk CPU ms | Credential scan CPU ms | Scan walk CPU ms (estimate: scan minus four parses) | Scan wall ms | Scan peak RSS MiB |
| -------- | --------: | -----------: | ---------------------: | ---------------------: | --------------------------------------------------: | -----------: | ----------------: |
| 250 KiB  |     49012 |          232 |                     53 |                   1503 |                                                 575 |          761 |             229.5 |
| 1024 KiB |    199357 |          597 |                    109 |                   4040 |                                                1652 |         2429 |             463.7 |
| 2048 KiB |    398062 |          932 |                    170 |                   6927 |                                                3199 |         4481 |               533 |
| 4096 KiB |    794237 |         2105 |                    307 |         3020 (refused) |                                                none |         1608 |             439.3 |

What the numbers say:

- Cost is linear in syntax nodes. The scan spends about 31 to 17 ms of CPU per
  thousand nodes from 250 KiB to 2 MiB. The walk takes about 40 percent of it
  and parsing the rest.
- The 4 MiB module is refused by the 450,000 node cap
  (`credentialScanMaxAstNodes`) before any credential walk runs. The refusal
  still parses the tree to count nodes, so it costs a few seconds of CPU, but it
  ends with a clear message and never runs out of CPU.
- 2 MiB of dense server code (398,062 nodes) fits under the cap and costs about
  6.9 seconds of CPU here. Large trees run in throwaway isolates, which split
  the scan into chunks of about 60,000 nodes
  (`isolatedCredentialScanChunkAstNodes`) but never split one module, so this
  module is one isolate walk.
- These are local Node timings. The isolated scanner in `repo/checks.ts` budgets
  planning and walking separately, so the totals here do not measure production
  isolate CPU headroom. They show how cost grows with size. The cap stays where
  it is: cost grows linearly up to it with no cliff.

## Skipped modules at run time

The stamp scan skips a module over 256 KiB only when no server entry can import
it (`omitOversizedClientCredentialStampModules`). Server modules are scanned at
any size, and the full findings walk still reads every module.

A stamped package fills only the keys its `kody.credentials` closure declares
(`credential-need-enforcement.ts`, enforced whenever a stamp is stored,
independent of the `credential-need-enforcement` flag). So a credential use in a
skipped module cannot widen access:

- A skipped module is client code no server entry imports, so it never runs
  where a credential fills.
- If one did run on the server, its key was never stamped or auto-declared, so
  the fill is refused with `credential_need_undeclared` instead of succeeding.

`credential-stamp.node.test.ts` covers the first half: a credential call in an
oversized client module stays out of the stamp, and the same module imported
from the server entry is scanned and stamped. The existing stamped package tests
in `credential-need-enforcement.node.test.ts` cover the refusal.

## Per-module hash cache

Already done by #5657. `credential-scan-cache.ts` keys each module's scan result
by the module's content hash, its path and syntax node count, the manifest hash,
the tree's module list, and the scan view. Every key also carries
`credentialScanCacheVersion`, and `credential-scan-cache.node.test.ts` fails
when the scanner sources change without a version bump. No further work was
needed for this step.
