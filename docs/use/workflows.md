# Workflows

Kody exposes Cloudflare Workflows through `kody:runtime` in every server-side
runtime context: `execute`, package jobs, package subscriptions, package
exports, and package apps.

Use workflows instead of plain `execute` for durable batch sweeps, migrations,
polling loops, retryable steps, or work that may run longer than execute's
timeout (~90s). Workflow-invoked package exports and inline workflow code get a
longer sandbox budget (5 minutes, the same background budget jobs get, under the
6-minute Cloudflare Workflow step timeout; on an execution context, an explicit
`grant.limits.timeoutMs` override replaces that budget until cleared with
`timeoutMs: null`) and run without the package-invocation idempotency ledger, so
a step retry re-executes instead of replaying a cached timeout. Each outbound
`fetch` has a 5-minute total deadline (the same on every surface), from request
start to the end of the response body, so a single slow upstream, such as a
streamed AI-provider response that runs past a minute, can finish inside a
workflow. A response body that sends no bytes for 60s is aborted; one that keeps
streaming runs until the deadline or the sandbox budget, whichever comes first.
The initial `execute` call should submit one `workflows.create`; inspect that
workflow later with `workflowRunList({ workflow_id })`, or cancel it with
`workflowRunCancel`. Check-heavy admin steps such as fleet apply, dry-run, and
revert take one page per workflow sandbox; when `nextCursor` is set, create
another workflow with that `runId` and cursor instead of looping in the same
run.

```ts
import { workflows } from 'kody:runtime'

export default async function main(params) {
	return await workflows.create({
		code: 'export default async function main(p) { return { ok: true, p } }',
		params: { greeting: params.greeting ?? 'hello' },
	})
}
```

### Start a workflow and check back

This is the pattern for any call too long for one MCP `execute`. Start the
workflow, keep the returned `id`, and end the call. In a later `execute`, read
the run by that id:

```ts
import { kody } from 'kody:runtime'

export default async function main(params) {
	const { runs } = await kody.runList({
		workflow_id: params.id,
		error_triage: 'all',
	})
	const run = runs[0]
	if (!run) return { status: 'not started' }
	return {
		status: run.status,
		result: run.metadata.result,
		error: run.error_message,
	}
}
```

The run appears once the workflow step starts (an empty list means it is still
queued or waiting for `runAt`). Each step attempt is its own run, newest first,
so a failed attempt that is being retried shows up as an older `error` row. The
newest run's `status` is `running`, `success`, or `error`. A successful run
keeps the workflow's return value in `metadata.result`, capped at 4 KiB (larger
values are stored as a truncated `{ __truncated__: true, preview }`). Console
output lands in the run's logs; use `runGet({ run_id })` with the run's `id` to
read them. Return a small summary from the workflow and write bulky output to
storage. `workflowRunList` shows the workflow-level status (`queued`, `running`,
`complete`, …) without the result.

`workflows.create` accepts one durable workflow request with two source shapes:

- `code`: a complete ESM module string with a default export. Kody runs it later
  through the same module loader used by `execute`, including static `kody:@`
  imports and `import(specifier)` when the package name is data.
- `exportName`: a saved-package export to invoke later. In package runtime code,
  Kody resolves `packageId` from `packageContext`. Outside a package runtime,
  pass `packageId` explicitly.

Both shapes accept:

- `workflowName`: optional display name. When omitted, inline workflows fall
  back to `inline-code` and package workflows fall back to the export path. On
  `/@<slug>/-/workflows` and Activity, a displayed `inline-code` name shows the
  idempotency key as a subtitle so those runs stay distinguishable.
- `runAt`: optional ISO date-time string or `Date`; defaults to now
- `idempotencyKey`: optional caller-chosen dedupe key; omitted keys create a
  fresh run
- `params`: optional JSON object passed to the workflow body

`exportName` workflows follow your [execution contexts](./execution-contexts.md)
chain by default when the execution contexts experiment is on (falling back to
Kody cloud immediately if every context is offline or busy). Pass `execution` to
override placement with the same `context`, `fallback`, `chain`, and `requires`
fields as an execute run (see [Execute](./execute.md#execution-contexts)):

```ts
import { workflows } from 'kody:runtime'

export default async function main() {
	return await workflows.create({
		exportName: './nightly-sync',
		packageId: 'pkg_123',
		execution: { context: 'my-laptop' },
	})
}
```

A step needs its result before the next step runs, so `execution` rejects
`whenOffline: "queue"`. An offline context fails the step (Workflow retries
apply), and a context run that outlives the step wait fails the step too. Inline
`code` workflows reject `execution`: a context runs a package export.

`exportName` workflows also accept `sourceRevision`: `'latest'` (the default) or
`'pinned'`. See
[Source revision across queue waits and retries](#source-revision-across-queue-waits-and-retries).

Calling `create` again with the same explicit `idempotencyKey` and matching
workflow identity for the same user returns the existing workflow instead of
starting a duplicate. Choose keys that include the logical job identity, for
example `storage-sweep:2026-05-08`. Kody enforces a finite per-user concurrent
workflow limit from the account plan (see
[Plans and pricing](https://kody.codes/pricing)); if the cap is reached,
`workflows.create` returns a clear quota error.

Use `workflowRunList` to inspect recent workflow runs and statuses. Pass
`workflow_id` for one run (for example after a durable `dispatched` handoff), or
combine `status`, `package_id`, and `since` like `runList`. Results are newest
first; pass `next_cursor` back as `cursor` (with the same filters) for older
pages. Unknown input fields are rejected. Use `workflowRunCancel` to stop a run
by id.

`package_id` matches package export runs and inline runs launched for a package.
A durable publish (`packagePublishExternalPush`) is an inline run with
`package_id`, `source_id`, and `enqueued_commit` (the commit being published)
set when it is queued, so you can find a package's publish runs, or the run for
one commit, without the dispatch response. Treat `idempotency_key` as opaque:
its format is internal and a failed run's key is replaced when it is released.

## Source revision across queue waits and retries

A package workflow (`exportName`) runs the package's published code, so the
question is which published commit each attempt runs. Kody records both ends:

- At enqueue, `workflows.create` resolves the package's current
  `published_commit` and stores it with the workflow. The create result and
  `workflowRunList` return it as `enqueued_commit`, plus `source_revision`
  (`latest` or `pinned`).
- At each attempt, the run record gets the exact immutable commit SHA that
  attempt loaded and ran, as `published_commit` on `runList` and `runGet` (and
  **Published commit** on the Activity run page). The run's
  `metadata.enqueued_commit` and `metadata.source_revision` repeat the enqueue
  side, so one run record answers "what was queued and what actually ran".

Each attempt resolves the published revision when it starts: after the `runAt`
wait, after any queue delay, and again on every step retry. What happens when
the package was republished in between depends on `sourceRevision`:

- `latest` (default): the attempt runs the commit that is published when it
  starts. If that differs from `enqueued_commit`, the run record says so with
  `metadata.source_revision_changed: true` and `metadata.resolved_commit`. A
  retry after a republish runs the new commit, and its own run record shows
  which one. This is the default so a queued or self-rescheduling workflow picks
  up a fix you publish while it waits.
- `pinned`: every attempt must run `enqueued_commit`. If the package was
  republished since enqueue, the attempt refuses before any package code runs,
  fails once with error code `source_revision_changed` (no retries, since a
  retry would find the same moved commit), and records `published_commit: null`
  with the commit it found in `metadata.resolved_commit`. Kody does not keep
  older published bundles around to run, so a pin guarantees the exact revision
  or nothing. To run the new revision, create a new workflow (a new
  `idempotencyKey`). Pinning needs a published commit at enqueue;
  `workflows.create` rejects `sourceRevision: 'pinned'` for a package that has
  never been published.

Workflow steps retry transient failures up to the engine limit. They do not
retry when the attempt hits `source_revision_changed` on a pinned workflow, when
the owner account is `account_suspended`, or when the step already made an
external write (`failed_after_side_effect`, see
[External writes and step retries](#external-writes-and-step-retries)). Those
runs fail once and show as errored in Activity.

```ts
import { workflows } from 'kody:runtime'

export default async function main() {
	return await workflows.create({
		exportName: './nightly-sync',
		sourceRevision: 'pinned',
		idempotencyKey: 'nightly-sync:2026-10-24',
	})
}
```

Inline `code` workflows store their module source in the workflow itself, so
every attempt runs that same code. Their run records leave `published_commit`
null, and `sourceRevision` is rejected for them. Static `kody:@` imports inside
inline code still load each imported package's current published revision at
attempt time.

Workflows queued before Kody recorded enqueue revisions have no
`enqueued_commit` and behave as `latest`.

## External writes and step retries

A workflow step that fails is normally retried from the start. If Kody has
recorded an external write for the step, it skips that retry unless the step
opts in with `safeToRepeat`. See the
[workflow retry tests](../../packages/worker/src/package-runtime/package-workflows.node.test.ts).
This is not an exactly-once guarantee: use an idempotency key when the external
service supports one.

**What is covered.** Every outbound request a workflow step sends through Kody:
`fetch` from cloud package code, credential clients, and legacy credentialed
fetch. On an execution context, the same credentialed fetch and credential
client calls are covered, because they go through Kody. A plain `fetch` that a
context runner sends straight from its own machine is not. Kody's own storage
and database calls are not counted: a retry runs them again, so keep them
idempotent (upsert by a stable key).

**What is an external write.** A request with any method other than `GET`,
`HEAD`, or `OPTIONS` that the service answered with a status other than 429 or
5xx. Token requests count too. A request that never got an answer, or got 429 or
5xx, is not counted. The service may still have committed that write, so a retry
can send it again. A failed
[run-log read](../../packages/worker/src/run-records/service.ts) also leaves the
normal retry policy in place.

**A step that fails after a write fails once.** The run record shows the error
prefixed `failed_after_side_effect:`, and its metadata has
`failed_after_side_effect: true`, `side_effect_count`, and `side_effect_writes`
(method, origin, status, and time of each write; no path or query, since those
can carry a token). The workflow shows as errored, the usual run error
notifications go out, and Kody attempts to file an ops alert. A step without
recorded writes keeps the normal retries.

**Opt in for steps that are safe to repeat.** Pass `safeToRepeat: true` when the
workflow's step can run again from the start, writes included (for example, it
only upserts by a stable id). The step keeps the normal retries and Kody does
not count its writes.

```ts
import { workflows } from 'kody:runtime'

export default async function main() {
	return await workflows.create({
		exportName: './sync-contacts',
		idempotencyKey: 'contact-sync:2026-12-02',
		// Every write upserts by id, so a rerun of the step is harmless.
		safeToRepeat: true,
	})
}
```

## Cancelling workflow runs

`workflowRunCancel({ id })` cancels one workflow run by id. Run ids look like
`dynwf-…` for inline runs and `pkgwf-…` for package runs; get them from
`workflows.create` output or `workflowRunList`. The call terminates the
underlying Cloudflare Workflow instance and marks the run `cancelled` in
`workflowRunList`. A step that was still running when you cancelled never
records its own result, so its `runList` record closes as an ignored
`workflow_attempt_stopped` error instead of staying `running`.

You can only cancel your own runs. Unknown ids or another user's id return a
"not found" error.

Cancelling an already-finished run (`complete`, `errored`, `terminated`, or
`cancelled`) is a safe no-op: the response has `cancelled: false` and
`already_terminal: true` with the run's terminal status. Cancelling is
idempotent. If the run finishes in the moment you cancel it, the cancel reports
the run's actual terminal status instead of pretending it was cancelled. In rare
races a cancelled run can instead surface as `terminated` (the engine's own
terminal status) — treat `cancelled` and `terminated` both as "the run was
stopped".

A cancelled run keeps single-flighting its idempotency key, exactly like a
`complete` or `errored` run — calling `workflows.create` again with the same key
returns the cancelled run instead of starting a new one. To genuinely re-run,
pick a new idempotency key. This prevents a cancelled self-rescheduling chain
from being accidentally revived by a retry that reuses old keys.

Cancelling one run does not un-schedule runs it already created. Each queued run
is an independent workflow instance — use `workflowRunList` to find every queued
run in the chain and cancel each one by id. A run that is mid-execution may
still create its successor before termination lands, so list again after
cancelling to catch stragglers.

```ts
import { kody } from 'kody:runtime'

export default async function main() {
	return await kody.workflowRunCancel({ id: 'dynwf-abc123' })
}
```

## Package export example

```ts
import { workflows } from 'kody:runtime'

export default async function main() {
	return await workflows.create({
		packageId: 'pkg_123',
		exportName: './workflow-run-event',
		runAt: new Date(Date.now() + 60_000).toISOString(),
		idempotencyKey: 'sync-account-123',
		params: { accountId: 'account-123' },
	})
}
```

Saved package jobs and subscriptions call the same `workflows.create` helper.
Workflow entrypoints are not declared under `kody.workflows`; the hub resolves
any package export by name at runtime, so calling
`workflows.create({ exportName: './workflow-run-event' })` from a package
runtime context is enough.
