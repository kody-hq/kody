# Effect migration

This guide defines the conventions for converting server code to Effect. The
migration checker is `npm run effect:check`; its source scope and exclusions are
listed in `tools/effect-scope.json`.

## Server functions

- Every server function that is async today returns an Effect. Prefer
  `Effect.fn('<module>.<name>')(function* (...) { ... })` for Effectful
  functions. Sync pure functions stay sync.
- Promise APIs (D1, KV, R2, Durable Object stubs, `fetch`, Queues, and SDKs) are
  called only through the named helpers in
  `packages/shared/src/effect/outbound.ts`. Each operation has a named deadline;
  `outbound()` itself has no default timeout.
- Expected failures belong in the Effect error channel. Define new errors with
  `Data.TaggedError`; preserve existing error classes that HTTP, MCP, and queue
  boundaries map by failing with their values, for example
  `Effect.fail(new CallerError(...))`. Do not throw inside Effect code.
- Do not use `try`/`catch` around Effect code. Use `Effect.catchTag`,
  `Effect.catch`, or `Effect.match` to handle failures.
- Express concurrency with `Effect.forEach` or `Effect.all` and an explicit
  `concurrency` option. Do not use `Promise.all` or related Promise combinators.
- Read time through `Clock` or `DateTime`. Wait with `Effect.sleep` and express
  retries with `Schedule`; do not use wall-clock reads or timers.
- Keep `env`, `db`, and `ctx` as explicit parameters. Do not introduce an
  environment service for values already passed to the function; signatures
  change from Promise to Effect without hiding those dependencies.

## Promise boundaries

Worker fetch, queue, scheduled, and email handlers; public Durable Object and
`WorkerEntrypoint` methods; and framework callbacks that must return Promises
must use `runEdge`. This includes route handlers, MCP SDK tool callbacks, and
OAuth provider callbacks. Such files begin with a first-line
`// effect-edge: <reason>` marker. `runEdge` is the only sanctioned
Effect-to-Promise boundary; do not call Effect runners elsewhere.

When a called function in another slice still returns a Promise, bridge it
temporarily with:

```ts
yield * legacy('<label>', () => otherSliceFunction(args))
```

Do not edit another slice to remove the bridge. Once the callee returns an
Effect, the thunk no longer type-checks and the call site must be converted.
`legacy` is temporary and must not remain in the final migration PR.

## Runtime and module boundaries

- Keep tests and their assertions. Run Effects in tests with `Effect.runPromise`
  or `runEdge`; do not weaken assertions.
- Do not construct a `Layer` or `Runtime` at module scope. Load capability
  domains lazily so unrelated Worker cold starts do not pay their import or
  initialization cost.
- Keep Zod at input/output boundaries; use Effect `Schema` for internal
  Effect-native decoding and validation.
- Import Effect through subpaths only, for example
  `import * as Effect from 'effect/Effect'`. Do not import the `effect` barrel.
