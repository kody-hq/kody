# Execute and workflows

Execute runs one ephemeral ESM module, passing the JSON `params` object to its
default function. Use the [discovery loop](../guides/search-and-execute.md) to
find a call shape. Use [local CLI execute](../guides/local-execute.md) for
one-off code or [Open API](../guides/open-api.md) for direct operations.

## Shape of the code

```ts
import { kody } from 'kody:runtime'

export default async function main(params) {
	return await kody.emailSend(params)
}
```

Put varying arguments in `params`; the same user and module graph can reuse one
hosted worker per UTC day. Top-level await is allowed. For a known saved export,
import its exact `kody:@scope/package/export` specifier. Ad hoc execute gets the
current published export; a package's static imports keep their published
snapshot until it republishes. Use `import(specifier)` for a caller-owned or
forked module when the name is data, not in saved package server code. See
[Saved package composition](../guides/package-lifecycle.md#saved-package-composition).

The
[code-only execute contract](../contributing/decisions/0085-execute-takes-code-only.md)
explains why there is no `invoke` field. The CLI's `--invoke` writes a thin
default-export wrapper for you. The host supplies `kody:runtime` at run time.

### Server-Timing phases

Execute responses include Server-Timing-style phase entries under
**`timing.serverTiming`** (public tool) or top-level **`serverTiming`**
(`meta.execute`): each entry is `{ name, durationMs }`.

- `bundle`; module-graph preparation and bundling. Ad-hoc execute begins the run
  record before this phase and caps it at ~90s so a hung dual heavy-export graph
  finishes as a recorded error instead of a silent MCP client abort.
- `hydrate`; refreshing nested runtime modules, including compatibility
  placeholders retained in already-published bundle snapshots.
- `provider-assembly`; capability registry, runtime helper, and provider wiring
  ahead of sandbox startup.
- `sandbox`; the dynamic worker evaluation of the module itself.
- `run`; the enclosing span for the three phases above (plus run-record and
  usage bookkeeping). Phase durations are measured with `Date.now()`, which the
  Workers runtime only advances across I/O boundaries; synchronous CPU inside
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

## CLI execution

`kody execute` runs on your machine by default. Pass `--remote` or an
execution-context routing flag to send the module to Kody. See
[Local CLI execute](../guides/local-execute.md) for setup and
[Execution contexts](./execution-contexts.md#routing-cli-execute) for routing.

## Chaining

Group calls that can run without new user input in one module. Split at
confirmation or new decisions. For durable steps, sweeps, and migrations, submit
a [workflow](./workflows.md).

### Time limits

Sandbox budgets are the same on every plan:

| Run                                                                     | Budget                                                                                  |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| MCP / ad-hoc execute, package export HTTP invokes, `sync` webhooks      | ~90s                                                                                    |
| Jobs (scheduled and `jobRunNow`, including package exports they import) | 5 minutes                                                                               |
| Ack (queued) webhook deliveries                                         | 5 minutes                                                                               |
| Package subscription deliveries                                         | 5 minutes                                                                               |
| Each workflow step                                                      | 5 minutes                                                                               |
| Local `kody execute`                                                    | none (fetch deadlines apply)                                                            |
| Any of the hosted runs above on an execution context                    | the same surface's budget above, or the grant's `timeoutMs` when set (up to 15 minutes) |

Publish builds on an execution context have a separate 10-minute limit. The
grant's `timeoutMs` does not change it.

A `sync` webhook's HTTP response stops waiting after 30s. Work that does not fit
the interactive budget goes in a workflow or a job.

Outbound sandbox fetches have a 5-minute overall deadline and a 60-second idle
timeout between bytes unless you pass a tighter `AbortSignal`. A shorter run
budget still ends the fetch.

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
(`npx -y @kodycodes/cli@latest execute --file <file>`), which bundles on its own
machine and calls the same Kody capabilities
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

Hosted MCP and Open API execute return `inProgress: true`, `runId`, and
`idempotencyKey` before the transport times out, normally after about 45 s.
Progress notifications do not extend the client timeout (`-32001`). Follow
`runGet({ run_id: runId })` for the retained result (4 KiB), or retry the same
key. After the follow response, Kody can keep cloud work alive about 20 s
longer. CLI cloud execute waits for the sandbox budget instead.

Check `executionFailure` on a failed hosted call or `execution_failure` in
`runGet` or `runList`. Retry a transient platform failure only if
[`safe_to_retry` is true](../../packages/worker/src/mcp/execute-failure.ts#L54-L90).
Keep the original key to recover a run if retry safety is unknown or unreported.
If a retained failure is safe to retry, use a fresh key to rerun; the original
key replays the retained failure. See
[run records](../contributing/architecture/run-records.md#persistence-policy)
for timeout and replay behavior.

If an API error after startup contains `error.details.run_id` (CLI JSON:
`runId`), follow that run. Do not start a second mutation.

Omit the key to let Kody assign one, or set `idempotencyKey` (up to 256
characters) before the first call. The same key returns the same run:
`inProgress` while running, `replayed: true` with the retained outcome after
completion. A disconnect before the follow response can end the sandbox with
`client_disconnected`; the same key replays that error. Use a new key only when
you intend to run the work again.

A stranded run is reconciled to `platform_interrupted` after a few minutes
(outcome unknown). A context run is not stranded before its deadline. Keyed
package invokes record a start line before sandbox work. Use `runGet` to inspect
the run or Activity to view completed short calls.

## Execution contexts

See
[routing and cloud fallback](../guides/execution-contexts.md#the-chain-and-cloud-fallback)
for `context`, `chain`, `fallback`, and `requires`. The
[field reference](./execution-contexts.md) covers `ranOn` fields and charges.

## Saved packages

[Package authoring](../guides/package-authoring.md) covers source, identity,
exports, and apps. Use [package-owned jobs](./packages.md#package-owned-jobs)
for recurring work and `workflows.create({ runAt, ... })` for
[deferred one-shot work](./workflows.md).

Static saved-package imports from ad hoc **execute** run under the ad hoc
execute runtime. That means imported package modules can share exported helpers.
The imported package's own modules read `packageContext` as
`{ packageId, hostedUrl, appBasePath }`: their package's id plus the URL its app
is served at (the same canonical URL a browser opens, including a verified
custom hostname). Both app fields are `null` when the package has no app.
`kody execute` reads the same values. `kodyId` and other run fields are absent
because the module has not been entered as its own package runtime. Imported
modules keep stamped `packageStorage()` and stamp-aligned secret authority: A's
export may use secrets locked to A (or A's `kody.secretMounts`) without granting
those secrets to the execute entry. The execute entry cannot select A's id on
`kody.packageSecretGet` / `Has`; only A's stamped `packageSecrets` binding
carries that authority. Unstamped execute entry code can still use **your**
credentials through `credential(key)`; it cannot use A's mounts. In the execute
entry itself, `packageContext` stays `null`.

To edit, use [repo sessions](./repo-sessions.md) or a Git remote from
`packageGetGitRemote`.

## Agent turns

Generic tool-using agent turns are package-owned behavior rather than a built-in
runtime primitive. Search for an agent-turn package, then import that package
from execute or another saved package.

## Storage

Ad hoc execute has no scratch SQLite helper. Use a saved package's static export
to read or write its stamped [package storage](./packages.md#package-storage).
Read query rows from `result.rows`. Use
[atomic batches](./packages.md#atomic-sql-batches) for related statements and
[storage limits](./packages.md#storage-size-limits) to interpret errors.

For inspection, use `storageExport` (JSON, `page_size` up to 1,000) or
`storageQuery` (read-only by default; a package bucket still needs
`package:write`). `sql` binds a single array, not variadic arguments. The
[package reference](./packages.md#package-storage) covers the result cap,
metered row reads and local SQLite counter estimates.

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
only for rare always-on session policy; not for maintaining a package inventory.
Discover packages and other capabilities with **`search`**. Pass an empty string
to clear the overlay. Changes apply to new MCP sessions, so reconnect the MCP
client if the host caches server instructions.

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
outbound request. The token request runs on Kody, for both hosted and local
runs. By default the helper returns sealed placeholder strings: pass an access
token as `Authorization: Bearer ${token.access_token}`. With
`tokenFormat: 'structured'`, use the
[explicit sealed-handle fetch](../guides/credentials.md#signing). The
[gateway tests](../../packages/worker/src/mcp/fetch-gateway-sealed-token.node.test.ts)
show the gateway opening a token at its issuer domain, on a client credential's
approved host, or on an approved exact HTTPS audience host (for example,
`management.azure.com` for an Azure token). Token response sealing recognizes
nonempty top-level `access_token`, `refresh_token`, and `id_token` strings; it
does not identify tokens in arbitrary fields. To keep a handle, pass it to
`secretSet({ name, scope: 'user', sealed_token })` in the same run. That works
from ad hoc execute (hosted, local CLI, or Open API with a run), not from
[package code](../../packages/worker/src/mcp/capabilities/secrets/secret-set.ts);
a package that holds a refresh token uses a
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
