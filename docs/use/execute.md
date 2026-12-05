# Execute and workflows

**execute** runs one ephemeral **ES module** inside Kody's runtime. That module
uses normal **imports** and **exports** and must **default export** the entry
function Kody should invoke.

## Shape of the code

Author code as one module string. Export a default function. On **execute**,
name that argument **`params`** so it mirrors `execute({ code, params })`:

```ts
export default async function main(params) {
	// Use params directly, or pass them to shared helpers.
}
```

Import runtime APIs from **`kody:runtime`** when you need Kody helpers. These
helpers are runtime exports:

- use **`import { kody } from 'kody:runtime'`** to call builtin capabilities
  discovered by **search** as **`await kody.capabilityId(params)`**
- use
  **`import { createAuthenticatedFetch, oauthClientCredentials } from 'kody:runtime'`**
  for OAuth helpers
- use **`import { credential } from 'kody:runtime'`** for a client that sends
  one credential to its own hosts without exposing the value; see
  [Credential clients](./packages.md#opt-in-credential-clients)
- use **`import { secretHeaders } from 'kody:runtime'`** when an approved
  `fetch` request needs host-derived auth headers from saved secrets, such as
  Basic Auth from a saved client id and client secret
- use **`import { packageStorage } from 'kody:runtime'`** inside saved-package
  code for the package's own bucket — always, in every package surface; see
  [Package storage](./packages.md#package-storage)
- use **`import { workflows } from 'kody:runtime'`** to queue Cloudflare
  Workflows from execute calls, package jobs, package subscriptions, package
  apps, and package exports. Prefer workflows for durable batch sweeps,
  migrations, polling loops, retryable steps, deferred one-shot work, or work
  that may run longer than execute's timeout. See [Workflows](./workflows.md)
- use **`import { packageContext } from 'kody:runtime'`** inside saved package
  code when you need package metadata; it is **`null`** for ad hoc execute calls
- when a package name is data, use `import(specifier)` for a caller-owned or
  forked module. Saved package server code cannot (see
  [Saved package composition](../guides/package-lifecycle.md#saved-package-composition)).
  Exactly-once work uses [workflows](./workflows.md). When the target package's
  name is known when the code is written, use a static `kody:@...` import (see
  below)
- use **`import thing from 'kody:@scope/my-package/export-name'`** or
  **`import { helper } from 'kody:@scope/my-package/export-name'`** to reuse a
  saved package export by npm-scoped package name. This is **the default for
  package reuse** whenever the target package's name is known when the code is
  written: static imports are publish-verified (repo checks prove the export
  exists), dependency-graph-visible (`kody.dependencies`, dependents tracking),
  and have zero per-call platform cost. Ad hoc execute bundles per call, so
  static imports from execute always see the current published version; snapshot
  staleness only affects package-to-package static dependencies, which keep the
  bundled snapshot until the dependent republishes.

`kody:runtime` is always supplied by the Kody host at execution time. Published
package artifacts do not bundle the host runtime; execution always hydrates the
deployed `kody:runtime` module.

Prefer a static `kody:@...` import when the target package's name is known when
the code is written. Use `import(specifier)` when the name is data (in
`execute`, not in saved package server code).

**execute** also accepts optional **`params`**. Kody passes that JSON object to
the module's **default export** as the first function argument. Shared helpers
should receive that object through normal function arguments.

To call one package export, send a thin passthrough as **`code`** and vary args
via **`params`**:

```ts
import action from 'kody:@scope/package/export'
export default (params) => action(params)
```

**execute** has no `invoke` field
([ADR 0085](../contributing/decisions/0085-execute-takes-code-only.md)). The CLI
`kody execute --invoke kody:@scope/package/export` flag is client-side sugar:
the CLI writes this module and sends it as `code`.

Ad hoc worker identity follows the acting user plus that **`code`** module
graph. Put varying capability args in **`params`**, not string literals inside
`code`, so the same graph is reused for the UTC day.

Bad (new isolate per distinct literal):

```ts
import { kody } from 'kody:runtime'
export default async function main() {
	return await kody.emailSend({
		subject: 'Hello from Kody',
		text: 'Notify-self mail from an execute module.',
	})
}
```

Good (same graph reused; vary via params):

```ts
import { kody } from 'kody:runtime'
export default async function main(params) {
	return await kody.emailSend(params)
}
// execute({ code, params: { subject: 'Hello from Kody', text: 'Notify-self mail from an execute module.' } })
```

Top-level `await` is acceptable when needed.

### Server-Timing phases

Execute responses include Server-Timing-style phase entries under
**`timing.serverTiming`** (public tool) or top-level **`serverTiming`**
(`meta.execute`): each entry is `{ name, durationMs }`.

- `bundle` — module-graph preparation and bundling. Ad-hoc execute begins the
  run record before this phase and caps it at ~90s so a hung dual heavy-export
  graph finishes as a recorded error instead of a silent MCP client abort.
- `hydrate` — refreshing nested runtime modules, including compatibility
  placeholders retained in already-published bundle snapshots.
- `provider-assembly` — capability registry, runtime helper, and provider wiring
  ahead of sandbox startup.
- `sandbox` — the dynamic worker evaluation of the module itself.
- `run` — the enclosing span for the three phases above (plus run-record and
  usage bookkeeping). Phase durations are measured with `Date.now()`, which the
  Workers runtime only advances across I/O boundaries — synchronous CPU inside
  one phase can be attributed to the next timer read. Treat phases as
  attribution for slow spans, not precise CPU accounting.

## npm packages on Workers

**execute** and saved packages may import npm packages directly when they are
compatible with the Cloudflare Workers runtime. Prefer existing packages over
rewriting helpers; useful starting points include `p-retry`, `mailparser`,
`remark` / `mdast-util-to-markdown`, and `googleapis`.

For ad hoc execute, Kody scans literal bare import specifiers, synthesizes an
ephemeral dependency manifest, and resolves each package at its current registry
version during bundling. Relative and absolute imports and `kody:`,
`cloudflare:`, and `node:` specifiers are not npm dependencies. Registry
resolution failures and packages that cannot bundle for the Workers runtime are
reported as bundle errors. Saved packages continue to declare dependency
versions in their checked-in `package.json`. Ad hoc execute skips publish
checks, so a large import can succeed here and still fail package bundle
validation; see
[Offload work that does not fit a Worker isolate](../guides/heavy-work-offload.md).

For runtime details, see Cloudflare's
[Node.js compatibility](https://developers.cloudflare.com/workers/runtime-apis/nodejs/).

## Chaining

Prefer **one execute** when the plan is clear: import what you need, call
several capabilities or package exports, branch on results, and return the final
structured result. Split into multiple **execute** calls only when you need new
user input, confirmation, or a result that changes the plan.

Plain **execute** has a hard timeout (~90s by default). Each sandbox outbound
`fetch` has a 5-minute overall deadline on every surface, counted from the
request until the response body ends, unless the caller passes a tighter
`AbortSignal`. A response that stops sending bytes for 60s is also aborted, so a
streamed response keeps going while bytes arrive, up to the overall deadline.
The run budget still applies on top, so inside a 90s execute a fetch stops at
90s. Long calls, such as streamed AI-provider completions that can run past a
minute, belong in a workflow, or in `execute --local`
([local execute](../guides/local-execute.md)). For multi-step or long-running
work (>~60s, batch sweeps, migrations, polling loops, long streamed responses),
use one **execute** call to submit `workflows.create({ code, params })`, then
inspect progress with `workflowRunList` instead of chaining many MCP tool calls.
Sandbox timeout errors state the enforced budget (for example
`Execution timed out after 90s: …`) and carry a structured next step pointing at
workflows.

### Time limits

Sandbox budgets are the same on every plan:

| Run                                                                       | Budget                                                                                  |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| MCP / ad-hoc execute, package export HTTP invokes, `sync` webhooks        | ~90s                                                                                    |
| Jobs (scheduled and `jobRunNow`, including package exports they import)   | 5 minutes                                                                               |
| Ack (queued) webhook deliveries                                           | 5 minutes                                                                               |
| Each workflow step                                                        | 5 minutes                                                                               |
| `execute --local`                                                         | none (fetch deadlines apply)                                                            |
| Any run on an execution context (execute, jobs, webhooks, workflow steps) | the same surface's budget above, or the grant's `timeoutMs` when set (up to 15 minutes) |

A `sync` webhook's HTTP response stops waiting after 30s. Work that does not fit
the interactive budget goes in a workflow or a job.

### Modules too large to bundle on Kody cloud

Hosted execute bundles a module that imports saved packages (`kody:@…`) or npm
packages in its own short-lived isolate. Only your module's own code goes
through the bundler there. Each imported export's published build is loaded as
is, and npm packages or a saved package with no usable published build are
bundled from source. If that build exceeds the isolate's memory or CPU limit, or
takes longer than 90s, only that call fails and nothing runs. The error says so,
and its structured `errorDetails` has `kind: "execute_bundle_too_large"` and a
`suggestedAction: { type: "run_locally", command, requires }`. An agent with a
shell can save the module to a file and run that command
(`npx -y @kodycodes/cli@latest execute --local --file <file>`), which bundles on
its own machine and calls the same Kody capabilities
([local execute](../guides/local-execute.md)). To stay on Kody cloud, import
fewer or smaller packages in one module.

Two more failures add a local rerun command in `errorDetails` (`suggestedAction`
/ `alternativeAction`):

- `kind: "execution_timed_out"` from an ad hoc execute adds
  `alternativeAction: { type: "run_locally", command, requires }` beside its
  `suggestedAction`. Local runs have no execution time budget, so the same
  module runs as written. Durable workflows remain the hosted path for long
  work.
- `kind: "package_build_limit"` means a package build or check ran out of memory
  or CPU on Kody cloud. Its
  `suggestedAction: { type: "publish_local_build", command, requires }` carries
  `npx -y @kodycodes/cli@latest package publish <package> --build local`, which
  needs the Execution contexts experiment
  ([Publish packages too big for Kody cloud](../guides/publish-large-packages.md)).

### Long calls: start a workflow and check back

For work that may outlast one MCP call, return the `id` from `workflows.create`
and end the call. In a later call, read the result with
`kody.runList({ workflow_id: id, error_triage: 'all' })`: the newest run's
`status` says whether it finished, and a successful run's `metadata.result`
holds the workflow's return value (capped at 4 KiB). See
[Start a workflow and check back](./workflows.md#start-a-workflow-and-check-back).

### Recovering from MCP client timeouts

Hosted MCP clients stop waiting after about 60 seconds and surface JSON-RPC
`-32001` ("Request timed out") even when the sandbox is still running. Progress
notifications do not reset that clock. Before that client deadline, hosted
**execute** returns `inProgress: true` with **`runId`** and **`idempotencyKey`**
instead of letting the timeout look like a failed mutation with nothing to
follow. The sandbox keeps running. Poll **`runGet({ run_id: runId })`** with
that `runId`; once the run finishes, its **`result`** field holds the return
value (capped at 4 KiB). Retry **execute** with the same `idempotencyKey` to
read the in-progress or retained result. Do not start a second mutation.

After that follow response, the run has about **20s** more to finish (about 65s
in total) on hosted MCP and Open API execute, because the Worker only keeps work
alive briefly once the response is sent. A run still going then stops with
`Execution timed out after …s` on its run record, so `runGet` and keyed retries
report that outcome right away. The CLI's cloud execute (`POST /v1/execute`)
waits out the whole sandbox budget instead of returning a follow handle. Work
that needs longer belongs in a workflow, a job, or `execute --local`.

If the API stops before it answers (a 503 `internal_error`, for example when it
runs out of server memory) after execute already started the run, the error
names that run in `error.details.run_id` (and `idempotency_key` when you passed
one), and the CLI's `--json` error carries them as `runId` and `idempotencyKey`.
The run may still be going or may have finished, so read it with `runGet`
instead of starting the work again.

You can omit **`idempotencyKey`**. When Kody can record the run, it assigns one
(`execute:…`) and returns it on that follow response. Pass your own key (string,
max 256 characters) when you want to choose the retry token on the first call.

- Kody persists that execute run **eagerly** (a `running` row at start, terminal
  row at finish) and stores a **bounded result snapshot** on the run record.
- The tool response includes **`runId`** whenever a record exists.
- Retrying with the **same** `idempotencyKey` after completion returns the
  retained result with **`replayed: true`** and the same **`runId`** (no second
  sandbox).
- Retrying while the first attempt is still running returns
  **`inProgress: true`** with the **`runId`** (no duplicate start).
- A caller that aborts the HTTP request before the follow response stops the
  sandbox. The run finishes as **`errorName=client_disconnected`**. Retrying
  that same key replays the disconnect error. Use a new idempotency key to run
  the work again.
- If a keyed run is stranded as `running` (for example the Worker isolate reset
  before the terminal write), Kody reconciles it to an error with
  **`errorName=platform_interrupted`** after a few minutes (platform weather;
  outcome unknown — not a user-authored package failure). A run on an execution
  context is not stranded while it is inside its time budget: it stays `running`
  until it ends, and is reconciled only a few minutes after its deadline. Keyed
  package invocations write `package invocation started: …` onto the running row
  before sandbox work, so that reconciled row is not an empty log. Polling
  **`runGet`** or retrying the same key then returns that terminal outcome
  instead of `inProgress` forever.

Ordinary short calls can omit the key. Those runs are still listed in Activity
when they finish. A call that is still running at the transport budget returns
the server-assigned key so you can poll or retry without having passed one.

To read field shapes while coding, use **search** with
**`entity: "capability:{name}"`** for builtin capability type definitions, or
inspect the relevant saved package with **`entity: "package:{package-name}"`**.
Capability detail includes a complete **execute** module snippet; the runtime
call itself is always through the imported `kody` object.

## Execution contexts

With the execution contexts experiment on, `execute`, nested `execute`, and
automations follow your execution chain by default (contexts in order, then Kody
cloud unless your chain is strict; unset automations always fall back to Kody
cloud immediately if every context is offline or busy). Omit `context` to use
your chain, or pass `context` (with optional `fallback: "chain"`), a per-run
`chain`, or `requires: ["fs" | "lan"]` to override it. Every routed result
carries `ranOn`. `workerUnits` is 0 on a context and, on Kody cloud, 1 only the
first time that worker runs that UTC day. An in-progress cloud response omits
`workerUnits`. `runGet` `metadata.ranOn` does not include it. Credentials stay
in Kody cloud. See the
[Execution contexts guide](../guides/execution-contexts.md) and the
[field reference](./execution-contexts.md); turn the experiment on at
[`/account/experiments`](https://kody.codes/account/experiments) or with
`experimentSet`.

## Saved packages

Saved packages, package jobs, and one-off **execute** code share the same
module-oriented runtime model:

- saved packages persist repo-backed source rooted at `package.json`
- package identity is the scoped `package.json.name` (`@scope/leaf`) or the UUID
  `package_id` when the name is not known; the leaf is the URL slug
- package exports are defined by standard `package.json.exports`
- package-specific metadata lives under `package.json#kody`
- package jobs are schedules declared under `package.json#kody.jobs`
- package apps are optional UI surfaces declared under `package.json#kody.app`
- deferred one-shot work uses **`workflows.create({ runAt, ... })`** from
  `execute` or package runtime — see [Workflows](./workflows.md)
- **`kody.jobUpdate(...)`** updates metadata on an existing job (schedule,
  timezone, enabled, kill switch, `expires_at`). Job name and source stay in the
  package repo.
- Optional **`expires_at`** on `jobUpdate` stops the platform from scheduling
  the job after that UTC time. When expiry is reached, Kody auto-disables the
  job (`enabled=false`) so it shows as disabled in `jobList` / `jobGet` (with
  `expired: true`). The scheduler also turns a recurring job off, and emails the
  org owners, when it cannot compute the next run from the schedule.
- **`kody.jobGet({ id, includeCode: true })`** returns the scheduled job
  inspection details plus the stored entrypoint path and source code
- Remove a job by deleting it from `package.json#kody.jobs` and publishing the
  package.
- **`kody.jobRunNow(...)`** runs an existing scheduled job immediately and
  returns both the updated job state and the execution result for debugging.
  Expired jobs are rejected.

Static saved-package imports from ad hoc **execute** run under the ad hoc
execute runtime. That means imported package modules can share exported helpers.
The imported package's own modules read `packageContext` as
`{ packageId, hostedUrl, appBasePath }`: their package's id plus the URL its app
is served at (the same canonical URL a browser opens, including a verified
custom hostname). Both app fields are `null` when the package has no app.
`kody execute --local` reads the same values. `kodyId` and other run fields are
absent because the module has not been entered as its own package runtime.
Imported modules keep stamped `packageStorage()` and stamp-aligned secret
authority: A's export may use secrets locked to A (or A's `kody.secretMounts`)
without granting those secrets to the execute entry. The execute entry cannot
select A's id on `kody.packageSecretGet` / `Has`; only A's stamped
`packageSecrets` binding carries that authority. Unstamped execute entry code
can still use **your** credentials through `credential(key)`; it cannot use A's
mounts. In the execute entry itself, `packageContext` stays `null`.

When you need to edit saved source, prefer the repo-backed workflow in
[Repo-backed editing sessions](./repo-sessions.md). Open by package identity
instead of internal source ids whenever possible.

For common edit-and-check workflows, use the file-level repo session API
documented in [Repo-backed editing sessions](./repo-sessions.md): open a session
with `repoOpenSession`, edit with `repoEditFiles` or `repoApplyPatch`, inspect
with `repoDiff`, commit with `repoCommit`, validate with `repoRunChecks`, and
publish with `repoPublishSession`. There is no git-command channel inside
sessions; use `packageGetGitRemote` for full git.

## Agent turns

Generic tool-using agent turns are package-owned behavior rather than a built-in
runtime primitive. Search for an agent-turn package, then import that package
from execute or another saved package.

## Storage

Ad hoc execute has no scratch SQLite helper. Persist durable state from a saved
package with **`packageStorage()`**. Another package's data goes through a
static import of that package's export so its stamp does the reading and
writing. See [Package storage](./packages.md#package-storage).

`packageStorage()` exposes `get` / `set` / `list` / `sql` / `sqlBatch` /
`delete` / `clear` / `id`. `readOnlyPackageStorage()` reaches the same bucket
with only `get` / `list` / `sql` (one read statement) / `id`, and rejects
writes; see
[Read-only package storage](./packages.md#read-only-package-storage). `sql(...)`
returns a result object, not the row array directly:

```ts
import { packageStorage } from 'kody:runtime'

const result = await packageStorage().sql('select value from counters')

return {
	columns: result.columns,
	rows: result.rows,
	rowCount: result.rowCount,
	rowsRead: result.rowsRead,
	rowsWritten: result.rowsWritten,
	truncated: result.truncated,
	warning: result.warning,
}
```

Use [`sqlBatch`](./packages.md#atomic-sql-batches) on a writable handle to run
1–50 single-statement entries (`{ query, params? }`) in one call and one
transaction. Each entry accepts up to 100 bound parameters. Results use the
`sql()` shape and come back in statement order. A statement failure or a storage
or result limit failure rolls back the whole batch. Read-only handles and grants
cannot run batches.

Writable `sql()` accepts semicolon-separated statements, but only the last
statement can take bindings and return rows. Interactive read-then-write
transactions across separate calls are not supported.

Read query rows from **`result.rows`**. The other fields are useful for
inspection and debugging, especially when validating whether a query read or
wrote storage. `sql(...)` returns at most 1000 rows and sets `truncated: true`
when more matched — page with `LIMIT`/`OFFSET` (or a keyset) for larger results.
Mutating statements that yield rows (`INSERT`/`UPDATE`/`DELETE … RETURNING`)
still finish the write when truncated; only the returned row list is capped.

Each `get` / `set` / `delete` / `sql` call is an independent request, with no
multi-key transaction or compare-and-swap. For indexes that concurrent writers
share, see
[Concurrency and multi-key updates](../guides/kody-factory.md#concurrency-and-multi-key-updates).

A read that examines a lot of rows is allowed and metered on the monthly Rows
read include. `warning` is a string once the statement examines at least
1,000,000 rows (usage past the include is billed from credits). One read stops
after 1,000,000,000 rows examined, with `storage.sql read stopped…`. Narrow with
`LIMIT` or `WHERE`. The 1,000-row cap limits the response, not the scan.

Hosted storage is SQLite in a Durable Object. One string, BLOB, row, or key and
value can be at most 8 MiB, one SQL statement at most 100,000 bytes, and one
statement can bind at most 100 parameters. A write past a limit stores nothing
and throws an error that starts with `Storage limit exceeded:` and names the
limit. See [Storage size limits](./packages.md#storage-size-limits) for every
limit and the exact errors.

Pass bindings as one array: `sql(query, [a, b])` binds `a` to the first slot and
`b` to the second, and `sql(query, [])` binds nothing. A non-array second
argument binds nothing, so `sql(query, a, b)` does not bind `a` or `b`.

Several `;`-separated statements run in order in one call. Only the last one may
take bindings, and the result describes the last statement. Bindings are
positional (named `:name` slots bind in order) and accept strings, numbers,
booleans (stored as `1` / `0`), and `null`. An array or object element throws;
`JSON.stringify` it first to store it as text.

Under `kody execute --target mock` and `kody dev`, `sql(...)` runs on a local
SQLite file and returns the same fields, row cap, `truncated`, warning, and
statement rules. Only `rowsRead` and `rowsWritten` are estimates there, because
Node's SQLite does not expose the counters hosted storage reports: `rowsWritten`
counts rows inserted, updated, or deleted (no index or schema writes, so DDL
reports `0`), and `rowsRead` is the larger of rows returned and rows visited by
full-table scans (no index probes or schema reads). Check usage against hosted
storage before relying on those two numbers.

For dedicated inspection, use:

- **`storageExport`** — export one storage bucket as JSON (`page_size` max 1000)
- **`storageQuery`** — run SQL against one storage bucket (read-only by default,
  opt into writes explicitly). Package-bucket ids still require `package:write`,
  including for SELECT inspection. Returns at most 1000 rows and sets
  `truncated: true` when more matched — same cap as `sql(...)`. `warning` is set
  when the scan examines at least 1,000,000 rows. The read is allowed and
  metered until 1,000,000,000 rows, then it stops.

Both are scoped to the caller. Code running as a saved package (invocations,
jobs, and package apps) may name only buckets that package owns — its own
bucket, its app facet buckets, and its package job buckets. Another package's
bucket is reachable only through `packageStorage()`, which is gated by
bundler-recorded provenance grants.

## Long-term memory

Kody can surface a small number of relevant long-term memories when you pass a
short **`memoryContext`** on normal MCP tool calls. `search` also retrieves from
the query string. Surfaced memories appear in the tool text as subject and
summary only (id in structured content). Later retrievals can repeat that
compact block. Full contract (including `dedupe_key` collapse and the verify
workflow): [Memory and conversation context](./memory.md).

Handled **execute** responses also include top-level **`timing`** metadata with
`startedAt`, `endedAt`, and `durationMs` alongside `conversationId`. Use it for
basic latency instrumentation around tool runs.

When a call is denied by a plan limit or a daily quota, the tool returns
`isError: true` with the denial message. Structured content also includes a
focused **`entitlement`** object with known fields only (resource, current plan,
limit, current usage, upgrade hint). Daily quota denials add compact `used` and
`remaining`. Ordinary successful execute results omit `entitlement`.

Dynamic Worker identity for an execute run follows the acting user and that
module graph. The same user and graph reuse one isolate for the UTC day when
only `params` or `packageContext` change. Billing counts your code and modules
only, so a Kody deploy never bills unchanged code a second time the same day.
The cost model is documented once in
[Platform efficiency](../guides/platform-efficiency.md).

For memory mutations, the workflow is explicit and strict:

- **Always run `metaMemoryVerify` before writing or deleting memory**
- then decide whether to call **`metaMemoryUpsert`**, **`metaMemoryDelete`**,
  both, or neither
- **`metaMemoryUpsert`** creates a new memory when **`memory_id`** is omitted
  and updates an existing memory when **`memory_id`** is provided

Kody retrieves related memories, but the **consuming agent** is responsible for
deciding what action to take.

## MCP server instructions

Users can read or replace their own MCP server instruction overlay with
**`metaGetMcpServerInstructions`** and **`metaSetMcpServerInstructions`**.

This overlay is appended after Kody's built-in server instructions for that
user. Prefer **memories** for durable facts and preferences; use the overlay
only for rare always-on session policy — not for maintaining a package
inventory. Discover packages and other capabilities with **`search`**. Pass an
empty string to clear the overlay. Changes apply to new MCP sessions, so
reconnect the MCP client if the host caches server instructions.

Some MCP clients keep only the first 2048 characters of server instructions.
**`metaGetMcpServerInstructions`** and **`metaSetMcpServerInstructions`** report
`assembled_chars` and a `warning` when the assembled text meets that cut, so the
overlay may never reach the model.

## Network and OAuth helpers

The sandbox exposes global **`fetch`** plus secret placeholders in approved
contexts. OAuth and secret-header helpers are imported from **`kody:runtime`**:

**`import { createAuthenticatedFetch, oauthClientCredentials, secretHeaders } from 'kody:runtime'`**

`createAuthenticatedFetch(providerName)` is async. Await it before calling the
returned fetch wrapper:

```ts
const googleFetch = await createAuthenticatedFetch('google-business')
const response = await googleFetch('/calendar/v3/users/me/calendarList')
```

Integration names should usually follow `<provider>-<purpose>` when multiple
accounts may exist, such as `google`, `google-business`, or
`google-youtube-brand`. Call **`integrationList`** up front when a provider may
have multiple accounts connected.

OAuth integrations may include `authorization` metadata with the saved
`authorizeUrl`, requested `scopes`, any non-default `scopeSeparator`, and
provider-specific `extraAuthorizeParams`. Use that metadata when a refresh token
is stale and the user needs to reconnect; open
`/connect/oauth?provider=<integration-name>` instead of guessing the scope set.

For OAuth 2 `client_credentials` token exchanges that require
`Authorization: Basic base64(client_id:client_secret)`, save the client id and
client secret separately. Do **not** ask the user to precompute or save the
derived Basic header. Use `secretHeaders.basic(...)` directly in a fetch header,
or use `oauthClientCredentials(...)` for the token request. These examples use a
placeholder API host and generic client credential secret names:

```ts
import { oauthClientCredentials } from 'kody:runtime'

export default async function main() {
	const token = await oauthClientCredentials({
		tokenUrl: 'https://api.example.com/oauth/token',
		clientIdSecret: 'exampleClientId',
		clientSecretSecret: 'exampleClientSecret',
		scope: 'user',
	})

	return { tokenType: token.token_type, hasAccessToken: !!token.access_token }
}
```

For the lower-level token request built directly with `secretHeaders.basic`, see
the worked example in [Secrets and host approval](./secrets-and-values.md).

Kody resolves both saved secrets server-side, requires the token endpoint host
to be approved for both secrets, and only sends the derived Basic header in the
outbound request. The token request runs on Kody, hosted and `--local`, and its
`access_token` and `refresh_token` come back as sealed handles: use
`Authorization: Bearer ${token.access_token}` in a fetch to the token host's
registrable domain, to any host approved for the client secrets, or to the exact
host of the access token's https `aud` claim (an Azure token for
`https://management.azure.com/.default` fills on `management.azure.com`), and
Kody fills the token on egress. Code never sees the token. Any JSON response to
a request Kody filled a credential into has its nonempty `access_token`,
`refresh_token`, and `id_token` string fields sealed the same way; other fields
stay readable. To keep one, pass it to
`secretSet({ name, scope: 'user', sealed_token })` in the same run. That works
from ad hoc execute (hosted, `--local`, or Open API with a run), not from
package code; a package that holds a refresh token uses a
[login credential](../guides/credentials.md#login).

For new calls, open a scoped client with `credential(key)`. Use a declared need
from an imported package, or declare a
[run-scoped need and pick its credential by ID](../guides/credentials.md). The
credential controls where its value is sent, independently of any user-supplied
text in the request.

```ts
const github = await credential('github')
await github.fetch('https://api.github.com/repos/acme/widgets/issues', {
	method: 'POST',
	headers: { 'content-type': 'application/json' },
	body: JSON.stringify({ title: 'Widget broke', body: userReport }),
})
```

For existing placeholder calls, see
[legacy fetch compatibility](./secrets-and-values.md#legacy-placeholders).

## Named state

Durable facts and preferences belong in memories. Package runtime state and
knobs belong in **`packageStorage()`**. Versioned config belongs in a repo. API
keys, PATs, and HMAC secrets belong in the secret store. OAuth access and
refresh tokens, and a user-registered app's client secret, live on the
integration.

## Returning content blocks

By default, **`execute`** returns text output. To return non-text MCP content
blocks such as images, return an object with a **`__mcpContent`** array instead;
see [Raw MCP content blocks](./raw-content-blocks.md).

The same passthrough applies when execute returns a result from a user-added MCP
server that already includes protocol image (or other non-text) content blocks.

**`responseLimit`** caps ordinary JSON/text output (~100 KB by default).
Protocol `__mcpContent` blocks use a separate ~512 KB content cap so valid
images larger than 100 KB are not collapsed into truncated JSON. Oversized
text-only protocol content is truncated with a note; oversized media fails
explicitly.
