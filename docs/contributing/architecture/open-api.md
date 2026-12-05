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
  outlive itself. Max 500 active per account; a full pool revokes the tokens
  with least remaining life (never the caller).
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

## CapabilityProxy

The cloud half of local execute. The CLI runs modules in a local workerd and
forwards each `kody:runtime` call here. Static `kody:@…` imports are resolved by
`POST /v1/local-execute/package-graph` (`org:execute` on the route;
`package:execute` per imported package): origin returns published, stamped
importable-module artifacts for embedding — it does **not** execute the user
module and does not silently hop to `kody.execute`. See
[Local CLI execute](../../guides/local-execute.md) and
[Open API](../../guides/open-api.md).

| Route                                     | Body                                                                                                             | 200 response                                                                              |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `GET /v1/capability-proxy/session`        | none                                                                                                             | `{ scopes, expiresAt, maxExpiresAt, idleTtlSeconds, user, features, limits }` (camelCase) |
| `POST /v1/capability-proxy/call`          | `{ path, args, conversationId?, credentials? }`                                                                  | `{ result }`                                                                              |
| `POST /v1/capability-proxy/gateway-fetch` | raw outbound fetch body (streamed)                                                                               | upstream HTTP response (status, headers, body), streamed                                  |
| `POST /v1/local-execute/package-graph`    | `{ code?, imports?, conversationId? }` (need `code` and/or `imports`; inline `code` ≤ ~5 MiB minus JSON wrapper) | `{ modules: [{ name, esModule }], imports, warnings }`                                    |

- `path` is the `kody:runtime` property path: `['kody', name]`,
  `['kody', 'mcp', server, tool]`, or `['workflows', 'create']`. `args` are
  positional (at most 8; paths at most 8 segments). Unknown keys answer 400.
  `['packages', 'invoke']` answers the same unknown-path 404 as any other
  unbound runtime path. Token-auth / `--local` package composition uses
  package-graph download + local workerd embedding — not whole-module
  `kody.execute`.
- On the JSON hop, local runs supply credential picks in top-level
  `credentials`, including for `kody.gatewayFetch`.
  [Context runs use lease picks](../../../packages/worker/src/open-api/native-operation-helpers.ts)
  instead; the proxy rejects a non-null `credentials` field on those runs. See
  the [streaming fetch contract](../contracts/cli-streaming-gateway-fetch.md)
  for the equivalent header.
- Package-graph uses the same static-import scanner and resolution policy as
  cloud ad hoc execute (imports resolve only in the caller's org). Prefer
  published `importable-module` artifacts; unpublished or missing artifacts
  answer `400 package_import_unpublished`. A published bundle that imports a
  relative file it does not contain answers `400 package_import_unresolved`
  naming the import (publish now refuses such bundles). Literal dynamic
  `import("kody:@…")` answers `400 unsupported_dynamic_package_import`. Inline
  `code` is capped just under the Open API JSON body limit (5 MiB) so the JSON
  wrapper still fits — the same body ceiling as every other JSON Open API op
  (publish's 10 MiB per-file limit is Artifacts git, not this route). Callers
  with larger modules (or `kody dev` worker bundles that only need stamped deps)
  pass `imports` alone; origin synthesizes a tiny entry from that list so the
  multi-megabyte bundle never crosses the wire.
- Package-graph builds never run in the API isolate. Origin caches unsigned
  graphs by import identity and builds misses in a throwaway `RepoSession`
  isolate
  (`packages/worker/src/package-runtime/isolated-local-execute-package-graph.ts`).
  Isolate memory or CPU limits fail only that request with
  `400 package_graph_resource_limit`. The isolate answers with the graph gzipped
  (the bytes the cache stores), so no graph crosses Durable Object RPC as one
  large value. A graph over 32 MiB of module text, or 30 MiB gzipped, fails with
  `400 package_graph_too_large` (size, limit, largest modules in `details`),
  because the API isolate decodes, signs, and re-serializes the whole graph. A
  graph is served only when every reachable static relative import names a
  module in the response; otherwise `500 internal_error`.
- Calls dispatch through the same `kody.*` tool map as ad hoc cloud execute, so
  capability behavior, `kody.mcp`, and workflows match the cloud. Caller errors
  from a capability keep their status and message. Unexpected capability
  failures return 500 `capability_error`, and their message hides `kody_at_`
  tokens and any secret values the call wrote. Platform failures outside the
  capability return the generic `internal_error`, and the details are logged
  server-side.
- Package-local `kody.mcp.<server>.<tool>(args)` calls
  (`createPackageLocalRuntimeModuleSource` in
  `packages/cli/src/package-local-runtime-source.ts`) send the signed package
  binding as a second argument, `{ packageBinding }`. Origin verifies it with
  `authorizeLocalExecutePackageBinding` and the MCP capability acts as that
  package, claimed (package locks and declared needs apply; the actor still
  needs Use). No binding means no package. Older origins ignore the argument.
- Confused-deputy limits: `POST /v1/capability-proxy/call` is JSON arguments
  only. No caller header or cookie is forwarded into a capability, and the edge
  strips `Cookie` and non-allowlisted `X-Kody-*` before origin sees the request.
  The streaming hop is the exception: allowlisted `X-Kody-Gateway-*` /
  `x-kody-secret-resolution` headers carry outbound URL, method, package stamp,
  credential picks, and headers; the body is the outbound fetch body. The
  [edge allowlist](../../../packages/api-worker/src/edge.ts) strips other
  `X-Kody-*` headers.
- Order of checks: bearer credential (401), then — for `kody_at_` tokens only —
  `org:execute` via `authorize` (403 `insufficient_scope`). CLI MCP OAuth skips
  the token-scope check (full MCP grant on these routes).
- Auth: `kody_at_…` with `org:execute`, a valid `kody login` MCP OAuth access
  token for this origin
  ([ADR 0055](../decisions/0055-cli-mcp-oauth-local-execute-http.md)), or an
  [execution-context run lease token](../../../packages/worker/src/open-api/native-operation-helpers.ts).
- Authenticated outbound fetch: `path: ['kody','authenticatedFetch']` with
  `{ providerName, request: { url, method?, headers?, body? } }`. Origin runs
  the same placeholder + fetch-gateway model as cloud execute (and host-side
  `integrationTokenRefresh` on auth failure), then returns
  `{ status, statusText, headers, bodyBase64 }`. Bodies over 4 MiB are rejected.
  The package-graph runtime shim implements local `createAuthenticatedFetch` by
  hopping here so OAuth access tokens never enter workerd. Nested
  `…/.__published_bundle__/…/.__kody_virtual__/runtime.js` modules re-export the
  primary shim; the primary imports host `kody:runtime` with a relative
  specifier (`../kody:runtime`) because workerd path-joins bare `kody:runtime`
  under path-like module names. Published bundles that **inline** the virtual
  runtime (Dropbox-style esbuild) are rewritten onto that same shim during
  package-graph prep so `--local` does not depend on cloud's ALS preload.
- Secret-bearing ambient fetch: `path: ['kody','gatewayFetch']` with
  `{ request: { url, method?, headers?, body? }, packageId? }`. Origin runs
  `executeGatewayFetch` / `expandSecretPlaceholders` (same as cloud sandbox
  `fetch`). Package-graph always returns the `.__kody_virtual__/runtime.js`
  gateway-fetch shim (even when the entry has no `kody:@` imports) so ad-hoc
  scripts that call ambient `fetch` with legacy secret placeholders still hop
  here. It also rewrites published modules so ambient `fetch` hops here and
  quoted legacy placeholder literals become `__kodySecretRef(...)` — secret
  plaintext never enters local workerd, and a missing secret fails closed before
  any third-party request. Small buffered placeholder-bearing bodies use this
  JSON hop (4 MiB). Streamed bodies, `multipart/*` bodies, and bodies that would
  exceed 4 MiB use native `POST /v1/capability-proxy/gateway-fetch` via host
  `kody.gatewayFetchStream`
  ([contract](../contracts/cli-streaming-gateway-fetch.md)): raw body, no JSON
  wrapper, upstream response streamed back. Literal `{{…}}` placeholders in
  multipart parts are filled, matching hosted.
- OAuth client-credentials: `path: ['kody','oauthClientCredentials']` with the
  same argument shape as cloud `oauthClientCredentials(...)`. Origin expands
  secret placeholders through the fetch gateway, which seals the response's
  token fields bound to the CapabilityProxy credential (ADR 0068).
- Credential clients (`credential()` / `credentials()`, ADR 0068): both the CLI
  host `kody:runtime` (ad hoc / unpublished `--code` / `--file`) and the
  package-graph shim open, sign, call MCP tools, and refresh OAuth through
  `kody.credentialClientOpen` / `credentialClientOpenAll` /
  `credentialClientSign` / `credentialClientCallTool` /
  `credentialClientRefresh`, which return `{ ok: true, value }` or
  `{ ok: false, error: { code, message, retryWith } }`. The CLI sends its
  `--credential` picks as the call's top-level `credentials` map. Prefer
  `{ id }` picks from `credentialList`; the
  [call map schema](../../../packages/worker/src/credentials/credential-call-map.ts)
  also accepts legacy name picks with optional scope. Use the top-level map, not
  the package's `args`, to select credentials.
  `kody.credentialClientCheck({ packageId?, strict? })` checks the map before
  code runs. The session's `features` lists `credential-call-map` when origin
  serves both. Handles bind to the CapabilityProxy token, not a run, and a
  claimed `packageId` must pass `package:execute`; when it is a package-graph
  binding, the check counts the needs of every entry package signed into it (the
  CLI sends one, so an imported package's need is not "unknown"). A client
  `fetch` carries only the handle in `x-kody-credential-client`, so it always
  takes the gateway-fetch hop, where origin places the credential. See
  [CLI local credential runtime](../contracts/cli-local-credential-runtime.md).
- Stamped `packageStorage` / `packageSecrets`: local shim factories hop as
  `kody.packageStorage*` / `kody.packageSecret*` (secret authority via
  `__kodySecretAuthorityPackageId`). Each local hop accepts only package ids
  owned by the caller's org. Ad hoc (unstamped) `packageStorage()` /
  `packageSecrets` on the host `kody:runtime` remain unbound, matching cloud ad
  hoc execute.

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
([usage metering](./usage-metering.md)); CapabilityProxy hops use
`capability-proxy:<path>` as the entity id, and package-graph prep uses
`localExecutePackageGraph`. On local-execute native failures the entity id
appends the ApiError code (for example
`localExecutePackageGraph:package_import_unresolved`, or
`capabilityProxySession:unauthorized`) so session start, package-graph prep, and
auth failures are distinguishable in Analytics Engine without a new event type
or fake `execute` / `dynamic_worker_day` charges. The capability behind a call
meters itself as usual (email sends, outbound fetches, package runs). Local
execute CPU runs on the user's machine and is never recorded as `execute` or
`dynamic_worker_day`.

## MCP `api` tool

The third MCP tool beside `search` and `execute`
(`packages/worker/src/mcp/tools/api.ts`). Input is `{ operationId, params }`
with `params` as one flat object (path, query, and body fields together). It
runs with the session's MCP grant, so token scopes do not apply on mint paths.
Capability-level feature flags still gate individual operations when registered.
