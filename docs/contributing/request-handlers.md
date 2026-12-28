# Request handlers

How to write a Worker request handler, such as the Open API routes in
`packages/worker/src/open-api/` and the publish build upload routes in
`packages/worker/src/publish-offload/`. Lint enforces these rules (see
[Oxlint JS plugins](./oxlint-js-plugins.md)).

## Decode untrusted input with zod at the edge

- Read a JSON body with `decodeJsonRequestBody(request, { schema, maxBytes })`
  from `#worker/decode-request-body.ts`. It reads at most `maxBytes`, parses the
  JSON, and decodes it with the zod schema.
- Decode stored or forwarded JSON (a sealed document, a header value) with
  `decodeUntrusted(schema, value)` from the same module.
- Map the typed result once: `body_too_large`, `invalid_json`, and
  `invalid_shape` become a 400. Past the edge, code works with the decoded type.
- Put every shape rule in the schema, including cross-field rules such as "the
  main module is one of the uploaded modules" (use `Object.hasOwn` for key
  membership).
- Read raw bodies (chunks, files) with `readRequestBodyUpTo` from
  `#worker/read-request-body-up-to.ts` so the size cap applies while streaming.
  The reader wraps the platform's client-disconnect read error in
  `RequestBodyClientDisconnectedError`; the Open API maps it to
  `499 client_disconnected`. Other read errors propagate unchanged.

## Give every outbound call a deadline

- Wrap calls that can hang in
  `withDeadline({ label, timeoutMs }, (signal) => call(signal))` from
  `@kody-internal/shared/with-deadline.ts`: `fetch`, R2, Durable Object stub
  methods, Artifacts repo calls, queue sends, and routed context runs.
  `kody-custom/require-outbound-deadline` enforces this for deployed server
  code; its top comment in `tools/oxlint/request-path-safety.js` lists the
  shapes it skips (D1, KV, Durable Object local storage, in-process forwarding).
- Pass `signal` into `fetch`: `fetch(url, { ...init, signal })`. When the caller
  already has a signal, combine them with
  `AbortSignal.any([callerSignal, signal])`.
- Choose `timeoutMs` at the call site from `outboundTimeoutMs` (`http`, `r2`,
  `durableObject`, `artifacts`, `queue`, `git`, `durableObjectLongWork`), and
  give long work (publish, isolated builds, git transfers) an explicit long
  ceiling with a one-line reason.
- Keep a deadline to the wait for the response: for a WebSocket upgrade, wrap
  the `fetch` without passing `signal` so the live socket never aborts, and read
  streaming bodies outside the deadline.
- Keep each write that could double-apply a single attempt under its deadline
  (or make it idempotent first): a timed out call can still land.
- Publish offload wraps build-state and build-provider flag reads with
  [`readPublishD1`](../../packages/worker/src/publish-offload/read-d1.ts). It
  retries transient D1 failures up to three attempts with an eight-second wait
  limit per attempt and a 30-second overall deadline. If the retries end in an
  attempt timeout, the helper returns a `DeadlineExceededError` rejection. Use
  this wrapper for reads, not writes.
- Map a `DeadlineExceededError` to a typed failure with `deadlineFailure` or
  `catchDeadline` from `#worker/outbound/typed-failure.ts`, and answer 503 with
  `Retry-After`.

## Return typed failures and map them at the edge

- Model each way a handler refuses a request as a `{ kind: ... }` union and map
  it to a response in one exhaustive `switch` ending in `assertNever`.
- Make a catch rethrow, return a typed failure, hand the error to an
  `...ErrorResponse` edge mapper, or report it with
  `reportHandledError('<function>-<operation>', error)` when the request goes
  ahead on purpose. Keep the fallback a page or tool already degrades to and add
  the report; rethrow when the fallback would give a wrong answer or hide a lost
  write. On a hot read that fails on every request, keep one report with enough
  context and say so in a short comment.
- Give a `.catch(() => {})` that only marks a derived promise handled a reason
  comment on its line or the line above.
- Await or return every promise, or hand it to `waitUntil` for work after the
  response.
- Enforce per-resource limits with one atomic statement (a conditional D1
  `UPDATE`) so concurrent requests count against the same total.

## Queue consumers, Durable Object alarms, and crons

The same rules apply off the request path, with three additions. The webhook
dispatch consumer and the jobs schedule watchdog follow them.
`kody-custom/no-floating-promise` and `kody-custom/no-swallowed-error` run on
all deployed server code (`packages/worker/src`, `packages/shared/src`,
`packages/*-worker/src`), and the request-path safety override in
`tools/oxlint/oxlint-rules.json` lists the files the deadline rule runs on.

- Settle queue messages with `settleQueueBatch` from
  `#worker/outbound/queue-settlement.ts`. Return a `QueueDisposition` (`ack` or
  `retry` with a delay) from `decide`; it settles each message exactly once,
  turns a thrown decision into `onDecideFailure`'s disposition, and keeps one
  bad message (or a throwing `ack()` or `retry()`) from failing the batch.
  `kody-custom/no-direct-queue-settlement` rejects direct `ack()` and `retry()`
  calls.
- Put cleanup that must only follow an ack (a spilled payload delete) in
  `afterAck`. Put backpressure in `concurrency` and in explicit caps (users per
  tick, rows per scan), and count what a cap skipped.
- When a loop keeps going after one item fails (fan-out to many Durable Objects,
  best-effort repair), give each call its own `withDeadline`, count the failure,
  and report it with `reportConsumerError` or `reportConsumerWarning` from
  `#worker/outbound/consumer-errors.ts`. `reportConsumerError` also sends the
  error to Sentry. A state read that only gates an alert fails open.
- When a lookup that decides between ack and a terminal record fails, retry.
  Never treat an unknown answer as "not found".
- On the last attempt, every retry path writes a terminal Activity row and acks,
  so nothing dead-letters without a visible failure.
