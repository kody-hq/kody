# 0105: Promise + required helpers + lint, not Effect

- **Status:** superseded by [0106](./0106-effect-native-rewrite.md)
- **Date:** 2026-11-30

## Context

Two blind trials on slices of the codebase favored Promise + helpers + lint over
Effect. Request handlers scored 7.32 vs 5.76, and Durable Objects plus queues
scored 72.4 vs 62.4. The open question was whether Effect pays off only once the
whole codebase uses it. To settle it, the whole server codebase was migrated to
Effect (`effect` 4.1.7) in one PR,
[#5702](https://github.com/kody-hq/kody/pull/5702), on branch
`devin/1795971536-effect-full-migration`. Out of scope were the client, CLI,
desktop and user Dynamic Worker code.

The migration was scored against main on a rubric frozen before any conversion.
The scoring used planted bugs with a private key, blind bug hunts on both trees
(the trees were labeled X and Y, so hunters didn't know which was Effect), three
hidden follow-up specs judged by an independent agent, and measured runtime and
CI cost. Readability was not scored.

| Section (weight)              | Promise + lint main |     Effect |
| ----------------------------- | ------------------: | ---------: |
| Bug prevention (35)           |                14.5 |       12.9 |
| Correctness under change (20) |                13.2 |       10.5 |
| Operational quality (15)      |             not run |    not run |
| User-facing runtime cost (15) |                  15 |          0 |
| Ongoing cost (15)             |                  15 |        ≤ 4 |
| **Total**                     |          **≥ 57.7** | **≤ 42.4** |

- **Planted bugs (14):** automated checks caught 6 in each tree. The Effect
  language service caught one bug, an unawaited KV delete, that nothing else
  caught. Plain `tsc` caught none in either tree. Blind hunters found 11 in main
  and 8 in Effect.
- **Startup CPU:** platform rose from 225 to 338 ms, runtime from 133 to 219 ms,
  and jobs from 16 to 32 ms. The repo's startup budget had to be raised.
- **Size:** compressed size rose about 1.1 MB across 11 Workers, with a floor of
  22–35 KiB gzip added to every small Worker.
- **Type checking:** Effect type checking needs the patched language service.
  `effect:check` took 176 s on 4 CPUs after it was parallelised, and 524–784 s
  before that.

## Decision

Keep async server code on Promises. Correctness comes from the required helpers
(`withDeadline`, `settleQueueBatch`, `deferWork`, the zod edge decoders in
[request handlers](../request-handlers.md)) and the request-path lint rules in
`tools/oxlint/request-path-safety.js`. Widen those rules where a bug class is
mechanically checkable. Do not add Effect to server code. The
`kody-custom/no-bare-effect` rule stays.

## Consequences

Conversion hazards seen in the migration. Any future attempt has to solve these
before it starts:

- **Silent no-ops:** an Effect that is awaited, or never run, type-checks and
  does nothing. The fold-in found about 4,400 of these, one of which skipped a
  credential grant check.
- **Effect used as a boolean:** an Effect value is always truthy. One skipped
  the 30-day account-restore window check.
- **`Effect<Effect<…>>`:** a token getter returned an unrun Effect instead of
  the token.
- **Durable Object stubs:** Effect's structural hashing crashes on Durable
  Object stubs and other Workers RPC handles.
- **Shared `Effect.cached` / `Deferred` across requests:** an isolate-scope
  cached Effect resumes its continuations in another request's AsyncLocalStorage
  context, which on Workers breaks request-scoped I/O.
- **Client bundle leaks:** converted server modules leaked into the client
  bundle (about 1,500 extra Worker modules) once the shared helper graph
  changed.

Revisit if Effect's per-Worker startup cost drops below 10% on platform and
runtime, or if a planted-bug round shows Effect's automated layers catching bug
classes that the Promise lint rules cannot express.
