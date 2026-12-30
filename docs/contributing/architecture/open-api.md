# Open API

Public HTTP surface at `https://api.kody.codes`: `GET /openapi.json` (OpenAPI
3.1) plus versioned `/v1` JSON operations, which also back the MCP `api` tool.
`POST /v1/capability-proxy/gateway-fetch` is a native streaming hop (body is the
outbound fetch body; success is the upstream response, not a JSON envelope).
CapabilityProxy, gateway-fetch and package-graph are the local-execute surfaces
for `@kodycodes/cli`. Scalar docs live on a separate Worker at
`https://api-docs.kody.codes`. There is no account UI for API tokens: mint, list
and revoke via the CLI or MCP `api` tool.

## Workers

```mermaid
sequenceDiagram
  participant B as Browser
  participant D as kody-api-docs
  participant C as Client (CLI, script)
  participant E as kody-api (edge)
  participant O as kody-production KodyApi
  participant DB as D1 / capabilities
  B->>D: HTTPS api-docs.kody.codes
  D->>E: GET /openapi.json (proxy)
  E->>O: service binding KODY_API
  O-->>E: OpenAPI JSON
  E-->>D: OpenAPI JSON
  D-->>B: Scalar HTML + proxied spec
  C->>E: HTTPS api.kody.codes
  E->>E: CORS, path + method allowlist, rate limits, body caps
  E->>O: service binding KODY_API (allowlisted headers only)
  O->>DB: authenticate token, permission check, operation
  O-->>E: operation result
  E-->>C: response (no Set-Cookie)
```

**`kody-api`** (`packages/api-worker/`, thin edge on `api.kody.codes`):

- Answers `/health`; allows only `/`, `/openapi.json`, `/v1/*`; never serves
  HTML. CORS allows any origin (bearer-only auth).
- Limits: per-IP `API_IP_RATE_LIMITER` 600/min; per-token
  `API_TOKEN_RATE_LIMITER` 300/min keyed by token id or SHA-256 of an opaque
  Bearer (never plaintext).
- JSON routes: buffered bodies capped at 5 MiB (413); forwards only
  `Authorization`, `Content-Type`, `Accept`, `User-Agent`, `CF-Connecting-IP`.
  `Cookie` and other `X-Kody-*` never reach origin; origin `Set-Cookie` never
  reaches the client.
- Gateway-fetch also forwards `X-Kody-Gateway-Url`, `X-Kody-Gateway-Method`,
  `X-Kody-Gateway-Package-Id`, `X-Kody-Gateway-Headers`,
  `X-Kody-Gateway-Credentials`, `x-kody-secret-resolution`; no 5 MiB cap, but
  over the Worker upload limit (~100 MiB Free/Pro) `Content-Length` gets JSON
  `413 payload_too_large`
  ([contract](../contracts/cli-streaming-gateway-fetch.md)).
- `POST /v1/packages/check-uploads` (up to 24 MiB, `Content-Length` required)
  never reaches origin with its body: the edge gets an upload id from origin
  with an empty body (auth, limits, owner-scoped key), streams the body unparsed
  to `REPO_SESSION_BLOBS` `package-runs/uploads/`, and answers
  `201 { upload_id }`. The durable check parses it in a throwaway isolate and
  the
  [check workflow](../../../packages/worker/src/package-runtime/package-check-run.ts)
  deletes it; a one-day lifecycle rule expires leftovers and stored results. A
  `POST /v1/packages/check` body larger than `{ upload_id }` is the old
  synchronous shape: `426 upgrade_required` with `details.minimum_cli_version`,
  not forwarded.

**`kody-api-docs`** (`packages/api-docs-worker/`): Scalar shell at `/`, proxied
`/openapi.json`, `/health`; production-only.

**Origin `KodyApi`** (`packages/worker/src/open-api/kody-api.ts`): a
`WorkerEntrypoint` that lazy-loads its handler (startup budget) and shares the
capability registry, D1 and account gates with MCP. The Start website does not
call it; both use the same domain modules. `externalDocs` points at the docs
host.

Both hostnames use `custom_domain: true`, so deploy creates DNS and certs unless
a conflicting `kody.codes` record exists. Previews deploy `kody-pr-<n>-api` on
`workers.dev`, bound to the preview origin.

## Operations

`packages/worker/src/open-api/operations.ts` is the route table and source of
`/openapi.json`. Most operations are registry capabilities (`operationId` =
capability name, inputs = its schema; path params map to same-named inputs;
`GET`/`DELETE` read the query, others a JSON body). Token and CapabilityProxy
operations are native.

- **`/v1` is additive:** never rename an `operationId`, change method or path,
  or remove an operation without a new version.
- **`aliasPaths`** add HTTP paths for one capability, listed as `${id}ByPath`.
  Put the preferred path on `path` (for example `repoGetGitRemote` at
  `/v1/repos/git-remote` with alias `/v1/repos/{repo_id}/git-remote`;
  `packageGetGitRemote` at `/v1/packages/git-remote` so callers can pass `name`
  / `package_id` / `create: true`).
- **`deprecatedForward`** keeps a time-bounded legacy route dispatching to a
  replacement with fixed hidden inputs and deprecation headers. Mark the sunset
  in OpenAPI and track it in the deprecation list with a cleanup issue.
- `POST /v1/execute` runs a module in the cloud sandbox and returns the MCP
  execute envelope (`content`, `structuredContent`, `isError`) with HTTP 200
  even when the module fails; `kody_at_…` with `org:execute` only.
  `POST /v1/search/tool` is the MCP `search` tool (`search:read`, including
  `entity` detail); `GET /v1/search` stays the search capability.
- **Never exposed:** secret plaintext, inbound webhook receive, package-app
  HTTP/WebSocket/realtime, admin capabilities, runtime-only capabilities
  (values, package-app fetch, synthetic dispatch). The `execute` capability is
  off the MCP `api` tool; hosted execute is the native operation.
- Reads and token mints need no execute entitlement and never start a Dynamic
  Worker. Writes hold the account write lease like MCP tool calls.

## Tokens

Scoped API tokens `kody_at_<id>_<secret>` are the primary credential, separate
from MCP OAuth
([ADR 0053](../decisions/0053-scoped-api-tokens-are-not-mcp-oauth-scopes.md)).
Only a SHA-256 hash is stored; the value is returned once on mint or rotate.

- **CLI OAuth bearer:** local-execute HTTP (CapabilityProxy, gateway-fetch,
  `POST /v1/local-execute/package-graph`) and `POST /v1/tokens/device` accept a
  `kody login` MCP OAuth access token (official CLI CIMD client)
  ([ADR 0055](../decisions/0055-cli-mcp-oauth-local-execute-http.md),
  [ADR 0076](../decisions/0076-cli-login-device-token.md)). The device route
  exchanges it for a user-owned `kody_at_…`. Every other `/v1` operation,
  including execute, rejects non-`kody_at_` bearers with
  `401 Invalid API token`.
- **`POST /v1/secrets/local-read`** backs `kody secret get` and `kody run`
  ([ADR 0097](../decisions/0097-local-secret-reads.md),
  [operation](../../../packages/worker/src/open-api/secret-local-read-operation.ts)):
  `kody_at_` principal only; each secret needs Use and local reads on;
  agent-minted tokens also need `secret:read_local` and Read locally for every
  profile in the chain. The
  [reader](../../../packages/worker/src/credentials/local-read.ts) returns all
  or none: 403 on refusal, 429 with `Retry-After` when limited, with a reason
  per secret.
- **Scopes** are org permissions `resource-type:action`
  ([`org-permissions.ts`](../../../packages/shared/src/org-permissions.ts)), no
  hierarchy (`package:write` does not grant `package:read`). Each operation
  publishes `x-kody-permission` (from `orgPermission` or `nativeRoute`);
  `authorize` step 4 narrows the role by `credential.scopes`; there is no
  `x-kody-scope` check. `org:execute` grants CapabilityProxy, package-graph and
  execute; each resolved `kody:@…` import also needs `package:execute`. `none`
  means no org data (own tokens, who-am-I, discovery, site-admin tools).
- **TTL:** `tokenCreate` requires `lifetime` `short` (1h idle / 24h max) or
  `long` (14d / 3mo), or both `idle_ttl_seconds` (60–1209600) and
  `max_lifetime_seconds` (≤ 7776000); only the resulting values are stored. CLI
  bootstrap omits lifetime for the login `long` default. Requests slide
  `expires_at` (debounced), never past `max_expires_at`.
- **Minting:** the first token comes from the MCP `api` tool (`tokenCreate`,
  `x-kody-permission: none`). A token can mint only scopes it holds and never
  outlive itself. Max 500 active per account in each pool (personal and
  profile). A mint at the cap reclaims the least recently active tokens idle for
  more than 24 hours (never the caller), audited as `token.api_token.reclaimed`;
  if too few qualify, the mint is refused.
- **CLI bootstrap (ADR 0056):** `cliCredentialBootstrap` (capability and
  `POST /v1/tokens/bootstrap`) returns one-shot `kody_bc_…` plus a `cli_command`
  with lifetime flags for older CLIs. `POST /v1/tokens/bootstrap/redeem` is
  code-authenticated only (no Bearer, rejected on MCP `api`) and mints the
  `kody login` token: `cliTokenScopes` capped by role and parent token, 14d /
  3mo when lifetime is omitted, `created_via: cli-bootstrap`, same CLI slot.
  Redeem without lifetime keeps the code's lifetime; pass `scopes` / `lifetime`
  only to narrow.
- Mint and rotate return `token`, `token_type: "Bearer"`, `id`, `name`,
  `scopes`, `status`, `idle_ttl_seconds`, `expires_at`, `max_expires_at` and
  timestamps; list and get never return the value. `GET /v1/tokens/current`,
  `POST /v1/tokens/current/rotate`, `DELETE /v1/tokens/current` need no scope;
  `whoami` shows sliding `expires_at`.
- **Account gates** match `/mcp`: verified email, not suspended, not deleting,
  token newer than the last password change.
- **Redaction:** `redactApiTokens` (`shared/src/api-token-format.ts`) masks
  `kody_at_…` in API error envelopes, MCP `api` failure logs, and execute
  results, logs and errors, secrets or not. The MCP `api` tool writes no run
  records and logs no results.

### Sign-in batch

A request with an API or CLI token would run its sign-in, authorization and
account checks one database wait after another.
[`open-api/api-token-preflight.ts`](../../../packages/worker/src/open-api/api-token-preflight.ts)
sends the read statements those checks sent on the last request with the same
bearer and `?org=` that reached its operation, in one batch as the request
starts, and the unchanged checks take their rows from that batch. Every row is
read on the request it decides, so a revoked token, a removed member, a changed
role or a suspended account is refused on the next request.

What the batch changes is when a row is read. The sign-in and authorization
checks of every request, and the account check (account or personal workspace
being deleted) of a read that has no body, decide on rows the batch read as the
request started: up to 250 ms earlier, and 40 to 43 ms earlier when a database
wait takes 40 ms. A change committed inside that time, such as a deletion
marker, is not seen by a request already under way, which gets the answer a
request arriving just before the change gets. A request whose batch is sent
after the change sees it. A write, a read with a body and a streamed gateway
call read the account rows again after the batch, the write and the gateway call
on the env's own database.

Between requests the isolate keeps, per bearer and `?org=`, those statements and
nothing else: SQL text and bound values (token, person and org ids, the `?org=`
value, the time of the check) and when they were saved. It keeps no row, no
bearer and no token secret: an entry is filed under the token's id and a SHA-256
digest of the bearer and `?org=`. An entry is dropped:

- 10 minutes after the last request that saved it. Older statements are never
  sent, and the isolate's next request sweeps them out (at most once a minute).
- When a request with that bearer and `?org=` ends before its operation.
- When 500 newer entries exist, and with the isolate.

A check takes its rows from the batch only when its statement and bound values
are the batch's, and only while all of these hold. Otherwise it reads the
database itself:

- At most 250 ms have passed since the batch was sent, both when the check asks
  and when the batch's rows reach it. The batch has the same 250 ms to answer,
  so no check waits for it longer and no check decides on a row read more than
  250 ms earlier.
- Nothing has started to read the request body. How long a body takes is the
  client's choice, so the account check of a read that has a body always reads
  the database after the body arrives.
- The request has not written, and the batch did not fail.

After a batch that fails or does not answer within 250 ms, the requests of that
bearer and `?org=` send no batch for 60 seconds and their checks read the
database themselves. Then one batch is tried. Each failure in a row doubles the
wait, up to 15 minutes, and a batch that answers in time ends it. Where a
database wait takes longer than 250 ms the batch saves nothing, and costs one
unused batch per wait.

The batch reads the primary. Statements are saved as the operation starts, once
every check and gate has passed: sign-in, authorization, the CPU budget and
guest gates, reading the input, and the account check, including the one inside
a write lease and the streamed gateway call's own. A request that ends before
that forgets the statements of its bearer and `?org=`, and a request that
overlapped it does not save, so the same refused bearer sent again gets no
batch. A new isolate, or a bearer and `?org=` it holds no statements for, runs
the checks one by one.

Only those checks read through the batch. Writes a request does not wait for
(client version telemetry, the token's last-used time) and the operation use the
env's own database.

With the batch, the `auth`, `authorize` and `accountState` entries of the
`Server-Timing` header take about one wait in total (`preflight_batch` is the
batch itself; a read with a body keeps one wait in `accountState`). A batch that
failed or answered after 250 ms logs an `api-token-preflight-batch-failed`
warning.

## CapabilityProxy

The cloud half of local execute: the CLI runs modules in local workerd and
forwards each `kody:runtime` call here. Static `kody:@…` imports come from
`POST /v1/local-execute/package-graph` (`org:execute` on the route,
`package:execute` per import), which returns published, stamped
importable-module artifacts; it never executes the module or hops to
`kody.execute`. See [local CLI execute](../../guides/local-execute.md) and the
[Open API guide](../../guides/open-api.md).

| Route                                     | Body                                                                                                             | 200 response                                                                              |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `GET /v1/capability-proxy/session`        | none                                                                                                             | `{ scopes, expiresAt, maxExpiresAt, idleTtlSeconds, user, features, limits }` (camelCase) |
| `POST /v1/capability-proxy/call`          | `{ path, args, conversationId?, credentials? }`                                                                  | `{ result }`                                                                              |
| `POST /v1/capability-proxy/gateway-fetch` | raw outbound fetch body (streamed)                                                                               | upstream HTTP response (status, headers, body), streamed                                  |
| `POST /v1/local-execute/package-graph`    | `{ code?, imports?, conversationId? }` (need `code` and/or `imports`; inline `code` ≤ ~5 MiB minus JSON wrapper) | `{ modules: [{ name, esModule }], imports, warnings }`                                    |

**Auth and checks:** `kody_at_…` with `org:execute`, a `kody login` MCP OAuth
token for this origin
([ADR 0055](../decisions/0055-cli-mcp-oauth-local-execute-http.md)), or an
[execution-context run lease token](../../../packages/worker/src/open-api/native-operation-helpers.ts).
Order: bearer (401), then for `kody_at_` only `org:execute` via `authorize` (403
`insufficient_scope`); CLI OAuth has the full MCP grant here.

**`call` rules:**

- `path` is the `kody:runtime` property path (`['kody', name]`,
  `['kody', 'mcp', server, tool]`, `['workflows', 'create']`); `args` are
  positional (≤ 8; paths ≤ 8 segments); unknown keys 400.
  `['packages', 'invoke']` gets the same unknown-path 404 as any unbound path.
- Dispatch uses the cloud ad hoc `kody.*` tool map, so capabilities, `kody.mcp`
  and workflows match cloud. Capability caller errors keep status and message;
  unexpected failures are 500 `capability_error` with `kody_at_` tokens and
  written secrets hidden; platform failures are `internal_error` (details
  logged).
- **Credential picks:** local runs send top-level `credentials` (also for
  `kody.gatewayFetch`); context runs use lease picks and a non-null
  `credentials` is rejected. Header equivalent:
  [streaming contract](../contracts/cli-streaming-gateway-fetch.md).
- **Package-local MCP:** `kody.mcp.<server>.$tools.<tool>(args)` from
  `createPackageLocalRuntimeModuleSource`
  (`packages/cli/src/package-local-runtime-source.ts`) sends
  `{ packageBinding }` as a second argument;
  `authorizeLocalExecutePackageBinding` verifies it and the call acts as that
  claimed package (locks and needs apply; actor still needs Use). No binding, no
  package; older origins ignore it.
- **Confused deputy:** `call` is JSON arguments only; no caller header or cookie
  reaches a capability. Only the streaming hop carries allowlisted
  `X-Kody-Gateway-*` / `x-kody-secret-resolution` headers
  ([edge allowlist](../../../packages/api-worker/src/edge.ts)).

**Package-graph:**

- Same static-import scanner and policy as cloud ad hoc execute (caller's org
  only). Errors: unpublished or missing artifact
  `400 package_import_unpublished`; bundle importing a relative file it lacks
  `400 package_import_unresolved`; literal dynamic `import("kody:@…")`
  `400 unsupported_dynamic_package_import`.
- Inline `code` sits just under the 5 MiB JSON limit (publish's 10 MiB per file
  is Artifacts git). Larger modules and `kody dev` bundles pass `imports` alone
  and origin synthesizes the entry.
- For package imports, the API computes the cache key from the direct imports'
  serving commits and artifact identities, plus a build-time
  [fingerprint](../../../tools/package-graph-fingerprint.ts) of the code that
  builds graphs. Deploys that leave that code alone keep cached graphs. To drop
  every graph at once, bump `cacheKeyVersion`. A throwaway
  [`RepoSession` isolate](../../../packages/worker/src/package-runtime/isolated-local-execute-package-graph.ts)
  reads the cached unsigned graph or builds it, signs it for the caller, and
  serializes the JSON response. The API forwards the response body as a stream.
  Gzip is used for the unsigned graph cache, not the RPC response. On a cache
  hit with a matching `knownRevision`, the response marks the graph unchanged
  and returns only the refreshed primary runtime module.
- Isolate limits give `400 package_graph_resource_limit`; over 32 MiB of module
  text or 30 MiB for the gzipped unsigned graph gives
  `400 package_graph_too_large` (size, limits, largest modules in `details`). A
  graph whose static relative imports are not all present is
  `500 internal_error`.

**Runtime hops** (secrets and OAuth tokens never enter local workerd):

- **`['kody','authenticatedFetch']`**
  `{ providerName, request: { url, method?, headers?, body? } }`: cloud
  placeholder + fetch-gateway model, host `integrationTokenRefresh` on auth
  failure, returns `{ status, statusText, headers, bodyBase64 }`; bodies over 4
  MiB rejected. Backs local `createAuthenticatedFetch`. Nested
  `…/.__published_bundle__/…/.__kody_virtual__/runtime.js` re-exports the
  primary shim, which imports `../kody:runtime` (workerd path-joins bare
  `kody:runtime` under path-like names). Bundles that inline the virtual runtime
  are rewritten onto the shim so `--local` does not need cloud's ALS preload.
- **`['kody','gatewayFetch']`**
  `{ request: { url, method?, headers?, body? }, packageId? }`:
  `executeGatewayFetch` / `expandSecretPlaceholders` like cloud `fetch`.
  Package-graph always returns the gateway-fetch shim and rewrites published
  modules so ambient `fetch` hops here and quoted legacy placeholders become
  `__kodySecretRef(...)`; missing secrets fail before any third-party request.
  Buffered bodies ≤ 4 MiB use this JSON hop; streamed, `multipart/*` or larger
  bodies use native gateway-fetch via `kody.gatewayFetchStream`
  ([contract](../contracts/cli-streaming-gateway-fetch.md)). Multipart `{{…}}`
  placeholders are filled as hosted.
- **`['kody','oauthClientCredentials']`**: cloud argument shape; the gateway
  seals token fields bound to the CapabilityProxy credential (ADR 0068).
- **Credential clients** (`credential()` / `credentials()`, ADR 0068): CLI host
  runtime and package-graph shim use `kody.credentialClientOpen` /
  `credentialClientOpenAll` / `credentialClientSign` /
  `credentialClientCallTool` / `credentialClientRefresh`, returning
  `{ ok: true, value }` or `{ ok: false, error: { code, message, retryWith } }`.
  `--credential` picks go in the top-level `credentials` map (prefer `{ id }`
  from `credentialList`; the
  [call map schema](../../../packages/worker/src/credentials/credential-call-map.ts)
  accepts legacy name picks), never in `args`.
  `kody.credentialClientCheck({ packageId?, strict? })` pre-checks; session
  `features` lists `credential-call-map`. Handles bind to the token, not a run;
  a claimed `packageId` needs `package:execute`, and a package-graph binding
  counts needs of every signed entry. Client `fetch` carries only
  `x-kody-credential-client` and always takes gateway-fetch, where origin places
  the credential
  ([CLI local credential runtime](../contracts/cli-local-credential-runtime.md)).
- **Stamped `packageStorage` / `packageSecrets`** hop as `kody.packageStorage*`
  / `kody.packageSecret*` (authority via `__kodySecretAuthorityPackageId`) for
  package ids in the caller's org only. Unstamped host versions stay unbound, as
  in cloud ad hoc.

## Errors

Every error is `{ error: { code, message, details? } }` with
`Cache-Control: no-store`.

| Status | `code`                                                                                                                                                                        |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `invalid_request`, `package_import_unresolved`, `package_import_unpublished`, `unsupported_dynamic_package_import`, `package_graph_resource_limit`, `package_graph_too_large` |
| 401    | `unauthorized` (missing, invalid, expired, or revoked token)                                                                                                                  |
| 403    | `insufficient_scope`, `profile_grant`, `profile_inactive`, `email_verification_required`, `account_suspended`, `guest_not_allowed`, `guest_claim_required`                    |
| 404    | `not_found`, `feature_unavailable` (capability or MCP gate)                                                                                                                   |
| 405    | `method_not_allowed` (with `Allow`)                                                                                                                                           |
| 409    | `account_deleting`                                                                                                                                                            |
| 413    | `payload_too_large`                                                                                                                                                           |
| 415    | `unsupported_media_type`                                                                                                                                                      |
| 429    | `rate_limited` (edge, `Retry-After`), `entitlement_limit`                                                                                                                     |
| 500    | `capability_error`, `internal_error`                                                                                                                                          |

## Metering

Each operation records one observe-only `api_call`
([usage metering](./usage-metering.md)). CapabilityProxy hops use entity id
`capability-proxy:<path>`, package-graph `localExecutePackageGraph`; native
local-execute failures append the ApiError code (for example
`localExecutePackageGraph:package_import_unresolved`,
`capabilityProxySession:unauthorized`). The capability behind a call meters
itself. Local CPU is never recorded as `execute` or `dynamic_worker_day`.

## MCP `api` tool

The third MCP tool beside `search` and `execute`
(`packages/worker/src/mcp/tools/api.ts`). Input `{ operationId, params }` with
one flat `params` object (path, query and body fields). It runs with the
session's MCP grant, so token scopes do not apply on mint paths; capability
feature flags still gate operations.
