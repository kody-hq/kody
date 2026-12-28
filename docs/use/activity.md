# Activity

When a job fails, a package app crashes, or a webhook delivery rejects, Kody
keeps a short execution history so you (and your agent) can see what happened.

[Waiting](./waiting.md) is the current-state queue of gates only you can clear.
Activity is history; it does not replace Waiting.

## Where to look

Open `/@<slug>/-/activity`. **Open errors** hides resolved and ignored runs;
**Recent runs** shows the last seven days. Filter by status, triage, surface, or
`ranOn=cloud|local|<context id>`. Context fallback appears under cloud. Open a
run for logs, starter, and triage note; older rows may have no starter. Job
history links to the same detail.

## Ask your agent

`/@<slug>/-/activity` includes a short copyable prompt that tells your agent to
review open errors and recommend whether to ignore, resolve, or fix them.

The MCP **`runs`** domain reads and triages the same data:

- **`runSummary`** - “is anything broken?” open-error totals (plus ignored /
  resolved counts) and per-surface breakdown. Optional `since` accepts an ISO
  8601 timestamp with timezone (for example `2026-07-01T00:00:00.000Z`).
- **`runList`** - filtered history (by surface, status, job, package, `since`
  ISO 8601 timestamp with timezone such as `2026-07-01T00:00:00.000Z`,
  `error_triage`, and optional `started_by` person id; defaults to **open**,
  hiding ignored/resolved). Pass `status` `success` (or omit `status` with
  `error_triage` `all`) to inspect what ran. Each run includes `started_by`
  (person + client such as MCP, CLI, API token, schedule, or webhook) when
  recorded; older rows omit it.
- **`runGet`** - one run plus its log lines, triage fields, and `started_by`
- **`runUpdate`** - mark a retained **error** run as `ignored` or `resolved` (or
  `open` to clear triage), with an optional note - non-destructive soft triage;
  error details stay intact
- **`runUpdateBulk`** - preview (`dry_run`) and soft-triage up to 100 errors at
  a time by explicit run ids or exact job/package/surface/name/error filters;
  repeat while `has_more` is true

When a scheduled job later succeeds, Kody automatically marks earlier **open**
errors for that same `job_id` resolved. Their execution status remains `error`,
their error details and logs remain inspectable, and errors you explicitly
ignored are not overwritten.

A run that uses an execution context also keeps a child record. Lists and error
counts in Activity, Overview, Waiting, `runList`, and `runSummary` count that
fire once, and the automatic resolve covers the child record too. Open the child
with `runGet` if you have its id.

Search for “runs”, “failures”, “ignore this error”, or “why did my job stop
working” if your host does not surface those names yet.

## What is retained

Records are kept about **30 days** and capped per account. At the count cap,
handled errors are pruned first, then successes, while open errors are retained
last. Soft triage never deletes immediately: every row remains inspectable until
normal retention prunes it. Payload bodies for inbound webhooks are never stored

- only delivery metadata, a bounded handler-result snapshot when available, and
  logs. Stored execute runs, package exports, and webhook deliveries keep a
  small `metadata.result` snapshot (truncated when large).

## App performance (sampled)

Shows p50/p95 CPU and wall time, every cold request, and about 5% of warm
requests. Match `x-kody-request-id` to samples; CPU is measured after the
response and is not in `Server-Timing`. The separate
[CPU meter](../guides/credits-and-usage.md) counts hosted customer code whether
or not Activity shows a sample. Kody keeps the newest 5,000 samples per account
for up to seven days. Activity readers see path, status, timings, and ID, not
bodies, queries, or headers.

## Ad-hoc `execute` runs are listed

Successes and failures are listed with or without an `idempotencyKey`. Use
**Recent runs** for successes. If a call is still running at the transport
budget, hosted execute returns a run ID and replay key; see
[Execute](./execute.md).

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
