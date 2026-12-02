# Activity

When a job fails, a package app crashes, or a webhook delivery rejects, Kody
keeps a short execution history so you (and your agent) can see what happened.

[Waiting](./waiting.md) is the current-state queue of gates only you can clear.
Activity is history; it does not replace Waiting.

## Where to look

Open **`/@<slug>/-/activity`** while signed in. The page defaults to **open
failures first**, and a **Recent runs** view lists the last 7 days of history
(successes, running work, and errors) from the same records:

- a short summary of recent totals, open errors, and ignored/resolved counts
- a view toggle between **Open errors** and **Recent runs**
- filters by status (including success), triage (open / ignored / resolved /
  all), and runtime surface (jobs, webhooks, package apps, workflows, and
  others)
- a **Ran on** column and location filter: Kody cloud, CLI --local
  (`kody execute --local`), or one execution context. The URL param is
  `ranOn=cloud`, `ranOn=local`, or `ranOn=<context id>`. On Overview, the
  **Where runs happened** Kody cloud and CLI --local rows link here with that
  filter; execution-context rows open the context's page. A run that fell back
  from a context finished on Kody cloud, so it shows under cloud.
- who started each run (handle + client such as MCP, CLI, API token, schedule,
  or webhook; older rows show as unknown)
- a detail view with captured log lines, started-by, and any triage note
- cursor pagination for older pages

Ignored and resolved error runs stay in history but are hidden from Open errors
so soft-failures and already-fixed noise do not clutter triage. Recent runs
shows them unless you change the triage filter.

From **`/@<slug>/-/jobs`**, each job’s recent runs link into the same Activity
detail view.

## Ask your agent

`/@<slug>/-/activity` includes a short copyable prompt that tells your agent to
review open errors and recommend whether to ignore, resolve, or fix them.

The MCP **`runs`** domain reads and triages the same data:

- **`runSummary`** — “is anything broken?” open-error totals (plus ignored /
  resolved counts) and per-surface breakdown
- **`runList`** — filtered history (by surface, status, job, package, time,
  `error_triage`, and optional `started_by` person id; defaults to **open**,
  hiding ignored/resolved). Pass `status` `success` (or omit `status` with
  `error_triage` `all`) to inspect what ran. Each run includes `started_by`
  (person + client such as MCP, CLI, API token, schedule, or webhook) when
  recorded; older rows omit it.
- **`runGet`** — one run plus its log lines, triage fields, and `started_by`
- **`runUpdate`** — mark a retained **error** run as `ignored` or `resolved` (or
  `open` to clear triage), with an optional note — non-destructive soft triage;
  error details stay intact
- **`runUpdateBulk`** — preview (`dry_run`) and soft-triage up to 100 errors at
  a time by explicit run ids or exact job/package/surface/name/error filters;
  repeat while `has_more` is true

When a scheduled job later succeeds, Kody automatically marks earlier **open**
errors for that same `job_id` resolved. Their execution status remains `error`,
their error details and logs remain inspectable, and errors you explicitly
ignored are not overwritten.

Search for “runs”, “failures”, “ignore this error”, or “why did my job stop
working” if your host does not surface those names yet.

## What is retained

Records are kept about **30 days** and capped per account. At the count cap,
handled errors are pruned first, then successes, while open errors are retained
last. Soft triage never deletes immediately: every row remains inspectable until
normal retention prunes it. Payload bodies for inbound webhooks are never stored
— only delivery metadata, a bounded handler-result snapshot when available, and
logs. Stored execute runs, package exports, and webhook deliveries keep a small
`metadata.result` snapshot (truncated when large).

## App performance (sampled)

Activity also shows **App performance (sampled)** for package apps: p50 and p95
CPU time and wall time per app, plus the slowest cold requests. Every cold
request (the first request on a new isolate) and about 5% of warm requests are
sampled. Each sample keeps the request id from the app response's
`x-kody-request-id` header (sent next to `Server-Timing`), so you can match a
slow response to its CPU time. CPU is measured after the response finishes, so
it never appears in that response's `Server-Timing`.

Samples are observability only: they are not billed and do not count toward plan
limits or entitlements. They are kept **7 days**, capped at the newest 5,000 per
account, and contain no request bodies, query strings, or headers (only the
path, status, timings, and request id). Anyone who can see Activity for the
account sees them.

## Ad-hoc `execute` runs are listed

Ad-hoc MCP **`execute`** calls are written to Activity on success and on
failure, with or without an `idempotencyKey`. Open errors hides successes;
switch to **Recent runs** or filter status to success to see them. Jobs,
webhooks, package apps, and workflows are recorded the same way.

An **`idempotencyKey`** replays one call after a client timeout. Hosted execute
assigns one when a call is still running at the transport budget and returns it
with the run id. It does not decide whether the run is listed. See
[Execute and workflows](./execute.md).

## React to failures from a package

Packages can subscribe to the `run.error.recorded` topic in
`package.json#kody.subscriptions`. When one of your runs finishes with an error,
Kody dispatches a metadata-first event (run identifiers, truncated error fields,
and an `activity_url` link to this page) to matching handlers in your account.
Use that to email yourself, write to a sheet, spawn an agent, or otherwise
follow up. See [Packages](./packages.md) and the
[package subscriptions guide](../guides/package-subscriptions.md).

## Related

- [Execute and workflows](./execute.md)
- [Workflows](./workflows.md)
- [Inbound webhooks](./webhooks.md)
- [Packages](./packages.md)
- [Troubleshooting](./troubleshooting.md)
