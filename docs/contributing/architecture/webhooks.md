# Inbound webhooks

Package-centered HTTP ingress that dispatches third-party POSTs to a bound
saved-package export. Many providers cannot set Authorization headers, so the
credential is a secret in the URL (sibling of per-user
[email](../../use/email-primitives.md) inboxes; first-party trusted clients use
the same path without a Bearer;
[0048](../decisions/0048-webhooks-replace-invocation-tokens.md)). End-user
setup: [`docs/use/webhooks.md`](../../use/webhooks.md). **Declaring a webhook
does not open ingress; a minted URL secret in D1 does.**

## Manifest contract

`package.json#kody.webhooks` entries (parsed by `parseAuthoredPackageJson` /
`listPackageWebhooks`, `packages/worker/src/package-registry/`):

| Field                | Rule                                                                                                                                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`, `export`     | Slug name; export must exist in `package.json#exports` (one to one, no `*`).                                                                                                                                                                |
| `responseMode`       | `ack` (default) or `sync`.                                                                                                                                                                                                                  |
| `inputMode`          | `request` (default) or `params`.                                                                                                                                                                                                            |
| `rateLimitPerMinute` | Default 60, max 600 (gateway fan-in); still bounds a leaked URL.                                                                                                                                                                            |
| `verification`       | HMAC (algorithm, header, encoding, `secretName` only for provider-issued secrets; omit it for package-owned HMAC minted onto the URL record), `oidc-jwt` (issuer, JWKS URL, audience, sender pin by subject and/or email), or `url-secret`. |
| `challenge`          | Platform-answered ownership quiz on the same URL.                                                                                                                                                                                           |
| `replay`             | Timestamp window and delivery-id dedupe (opt-in).                                                                                                                                                                                           |

**Challenge** (`webhooks/challenge.ts`): the only type is
`subscription-challenge`, with knobs for method, token location, proof and echo.
No vendor-named types
([0054](../decisions/0054-no-vendor-specific-platform-logic.md)); use presets.
Challenges never invoke the export, write history, fetch outbound or call MCP;
they may resolve a named secret for HMAC or token compare. Later POSTs use the
normal path.

**HMAC payloads:** raw body by default (`signedPayload` omitted or `'body'`);
`'timestamp.body'` covers `` `${timestamp}.${rawBody}` `` (Stripe).
`url.form-sorted` signs the Worker's `request.url` as is (no forwarded headers;
default ports dropped; URL-rewriting proxies unsupported), then appends each
decoded form name and value with no separators after a stable
`URLSearchParams.sort()` (UTF-16 order), from raw
`application/x-www-form-urlencoded` bytes only (other types 401,
`unsupported_content_type`). Equal names keep received order;
`formFields: "dedupe"` appends distinct values sorted. JSON/`bodySHA256` is
deferred. **No separators means field boundaries are unauthenticated:** a
captured delivery can shift characters between a name and value, so handlers
must validate names and values (a new signature still needs the key).

**Replay is opt-in.** Neither mode signs timestamp or delivery-id headers; for
`url.form-sorted`, delivery-id dedupe stops retries and unchanged replays, not
an attacker who knows the URL. Verify event state with the provider when it
matters
([key selection](../../../packages/worker/src/webhooks/http.ts#L924-L958),
[`buildWebhookDeliveryIdempotencyKey`](../../../packages/worker/src/webhooks/crypto.ts#L238-L247),
[delivery-id-only test](../../../packages/worker/src/webhooks/http.workers.test.ts#L1476-L1521)).

- `timestampHeader` (required with `timestampFormat`); `timestampFormat`
  `unix-seconds` | `unix-millis` | `iso-8601` | `stripe-signature` (reads
  `t=<unix>`; unknown formats fail publish); `toleranceSeconds` default 300.
- `deliveryIdHeader`: key
  `sha256(userId + packageId + webhookName + deliveryId)` with
  `idempotencyParamsHash: 'ignore'` (retries change `receivedAt` and headers; a
  different id never reuses another event's ack).

**`inputMode: "params"`** (first-party trusted clients): the export's first
argument is the parsed JSON. An invoke envelope (`params` plus optional
`idempotencyKey` as non-empty string, `source` / `topic` as string or null) is
unwrapped; payloads with nested `params` beside other keys (`route`, `dryRun`,
or a reserved key with a non-metadata value) stay intact. `Idempotency-Key` (or
`idempotencyKey`) uses the ledger with payload hashing (`include`): same key +
same argument replays; on `sync` mismatch and in-progress are **409**; `ack`
returns **202** and the consumer applies the ledger. Request-mode caller keys
hash the JSON body so `receivedAt` does not break retries. HMAC is optional for
trusted clients.

## Ingress path

Route: `GET|POST /@:username/webhooks/:packageKodyId/:webhookName/:urlSecret`

1. Matched early in `packages/worker/src/index.ts` (also a native Start POST
   route,
   `start/routes/@{$username}_.webhooks_.$packageKodyId_.$webhookName_.$urlSecret.ts`
   → `webhookIngressHttp`); `/@*/webhooks/*` is `run_worker_first` in every
   environment. GET challenges use only the early path.
2. Resolve username, then the user's saved package, then the minted row
   `(user_id, package_id, webhook_name)`.
3. Unminted, disabled, missing declaration, or URL-secret mismatch → **404**,
   indistinguishable. Mismatches record **no** history (log-flush DoS and
   rate-limit side channels).
4. Constant-time compare against `url_secret_hash` (SHA-256) and, during rotate
   overlap, the previous hash. The previous URL lives 24h or until the first
   new-URL POST accepted for dispatch; HMAC, rate-limit, payload, declaration
   rejects and challenges do not retire it. Expired previous hashes are unknown.
   Signing-secret rotation (mapped credential or value change) keeps previous
   material (`previous_hmac_secret_*`) for up to 24h. It retires early only
   after a delivery verified with the current key is successfully enqueued in
   ack mode or returns 2xx from sync dispatch. See the
   [retirement check](../../../packages/worker/src/webhooks/http.ts#L196-L226)
   and
   [`sync rejected dispatch does not retire previous HMAC grace`](../../../packages/worker/src/webhooks/http.workers.test.ts#L1340).
5. Per-webhook rate limit (declared value if the name is live, else 60; max 600)
   → **429**, no history. A missing declaration then **404**s and records a
   rejected delivery.
6. A declared `challenge` matching the request (GET for CRC / hub; Slack
   `url_verification` POST) is answered by `handleWebhookSubscriptionChallenge`
   with no invoke or row; other POSTs continue; GET without one → **405**.
7. Payload over 1 MB → **413**. Verification:
   - `url-secret` or omitted (permanently the same): the URL is the credential;
     signature headers are ignored. Declared HMAC or `oidc-jwt` never falls
     back.
   - `oidc-jwt`:
     [the webhook verifier](../../../packages/worker/src/webhooks/oidc-jwt.ts)
     reads `Authorization: Bearer` and delegates signature, JWKS caching and
     time checks to the
     [shared external OIDC verifier](../../../packages/worker/src/oidc-external/jwt.ts).
     It matches the declared issuer and audience, plus any declared `sub`
     (exact) and `email` (case-insensitive, with `email_verified` required to be
     true if present). A validation failure returns **401** with an `oidc_*` log
     error. The
     [delivery test](../../../packages/worker/src/webhooks/http.workers.test.ts)
     checks rejection and that `Authorization` is not forwarded in the export
     headers.
   - HMAC: resolve `verification.secretName` by credential ID from the endpoint
     [mapping or org default](../../../packages/worker/src/webhooks/secret-needs.ts).
     An endpoint mapping takes precedence, including explicit None. An absent or
     unusable mapping returns **401** and records
     `verification_secret_unmapped:<key>`; there is no lookup by credential
     name. With a usable mapping, verification tries the mapped Key, the
     previous signing value in grace, then any stored HMAC copy on the endpoint.
     Without `secretName`, verification uses the package-owned HMAC.
   - Declared `replay.timestampHeader`: missing, unparseable or stale → same
     generic **401** before dispatch or any accepting run record. Declared
     `deliveryIdHeader`: missing → same; present → idempotency key.
8. `invokePackageExport` with a synthetic internal token scoped to the owner,
   package and export, `source: 'webhook'`.
9. `ack`: await enqueue to `kody-webhook-dispatch` → **202** (failed enqueue
   **503** so the provider retries); the consumer owns the invocation and
   terminal writes. Messages omit `params.request.json` and spill `body` to
   `BUNDLE_ARTIFACTS_KV` `webhook-dispatch-payload:v1:{userId}:{deliveryId}`
   above 120 KB (Queues limit 128 KB). `sync`: await 30s, return export JSON,
   **502** on failure.
10. Authenticated deliveries and post-auth rejects (HMAC, size, declaration)
    record a `webhook` run record without the body
    ([run records](./run-records.md)); URL mismatches, pre-auth limits and
    challenges record nothing. Ack `startedAt` is consumer dispatch start, with
    ingress time in metadata `receivedAt`. Failed acks attach logs and
    `metadata.invocationErrorCode`; pre-execution claim releases finish the
    companion `export` run as an error instead of deleting it (never a silent
    `log_count: 0`).

### Ack queue and retries

- Messages carry delivery id, idempotency key, scoped endpoint identity, export
  name and the authenticated payload (inline `body` or user-scoped KV key).
  Retries reuse the key with the delivery id as `claimOwner`.
- Same-owner retries may reclaim an `in_progress` row 60s after its last
  `updated_at` (inside the ~5-minute budget, not the immediate 30s retry). A
  failed terminal persist after success stages `response_json` on the row: an
  execution fence that blocks reclaim even past the 15-minute stale window, and
  the next delivery promotes it to `completed` without rerunning. A different
  delivery with the same caller `Idempotency-Key` waits for terminal or the
  15-minute window. Caller-key messages set `callerIdempotency` (hash JSON
  body); unique-key claims hash `{ webhook, request }`.
- **Retried:** transient ledger lookup or persist failures, in-progress replays,
  pre-execution infrastructure codes (`idempotency_conflict_unresolved`,
  `artifact_preparation_failed`, ...; see
  `readPreExecutionPackageInvocationInfrastructureCode`) and
  `authorization_unavailable`, up to `max_retries` (10, 30s apart). The last
  attempt records `invocation_retry_exhausted` with logs and parks in
  `kody-webhook-dispatch-dlq`. Terminal platform faults
  (`readRetryablePackageInvocationInfrastructureCode`, for example
  `durable_object_reset`) park after their Activity row; parked spills live 14
  days. **Nothing parked reruns on its own:** `adminDeadLetterQueueReplay` (same
  delivery id) or provider redelivery.
- **Dispatch deadline:** the export has 5 minutes; if the invoke still runs at 6
  minutes, the consumer records `invocation_deadline_exceeded` and reports to
  Sentry. It aborts and waits for cancellation (dropping a context run), frees
  the ledger key, then parks without retrying or starting a second run.
- Platform faults free the ledger key instead of saving a failure (no run
  starts; it lets replay execute). Older saved failures:
  `adminWebhookDeliveryLedgerReset` (dry run by default, deletes only `failed`).
  Package errors and real denials are logged, acked, and their body deleted.
  Missing spill → terminal `ack_queue_payload_missing`.
- Budgets: consumer `backgroundExecutorTimeoutMs` 5 minutes (explicit timeout);
  sync 90s interactive behind the 30s `webhookSyncInvocationTimeoutMs` race;
  `webhook` run records use a 10-minute stale-`running` TTL. Batch size is one,
  since one export can use the whole sandbox budget against the consumer's
  15-minute wall limit.

## Isolation

- Every D1 row carries `user_id`; capabilities bind
  `requireMcpUser(...).userId`. Ingress looks up by username + package leaf +
  webhook name, then re-scopes by owner.
- Account deletion and export include `webhook_endpoints`; history follows
  `RunLog`. Export redacts `url_secret_hash`, `url_secret_encrypted`,
  `hmac_secret_encrypted`, `hmac_verification_secret_encrypted`,
  `previous_url_secret_hash`, `previous_hmac_secret_encrypted`.
- Plaintext URL and verification secrets are never logged. URL secrets are
  hashed for ingress and encrypted for `webhookUrlApply` and owner reveal. MCP
  mint, rotate, list, apply and synthetic dispatch never return the URL.
  Verification secrets stay in the secrets primitive; previous signing snapshots
  are platform ciphertext only.

`webhookSyntheticDispatch` is the interactive-MCP smoke test: skips URL and
HMAC, invokes the export with a fixture, marks the run `synthetic: true`, counts
as automation usage, real side effects. Owner-only; unavailable to package
runtimes ([call shape](../../use/webhooks.md#synthetic-smoke-test)).

## Owner UI

- **Package settings Webhooks section** (`/@:username/:kodyId/settings`,
  `start/pages/package-webhook-settings.tsx`, one `package-webhook-card.tsx` per
  webhook). Server functions in `start/server/package-webhooks.ts`
  (`loadPackageWebhooks`, `mintPackageWebhook`, `rotatePackageWebhook`,
  `revealPackageWebhook`) call `src/app/handlers/package-webhooks.ts`, which is
  owner-only (else 404 naming nothing).
- Load returns `listWebhooksForUser` for the package with `urlRecoverable` and
  `previousUrlActiveUntil`, never the URL. Mint, rotate and reveal return the
  list plus `revealed` from `revealWebhookUrlForWebsite` (decrypt
  `url_secret_encrypted`, rebuild from the request origin), audited as
  `webhook_url_mint` / `webhook_url_rotate` / `webhook_url_reveal`. Mint refuses
  already-minted webhooks (no accidental rotation); reveal refuses mints without
  `url_secret_encrypted` and points at Rotate. Revealed URLs stay in client
  memory until Hide or package change.
- `/@<slug>/-/webhooks` (`account-webhooks.tsx`, `account-collections.ts`) is a
  read-only cross-package index (no URLs) deep-linking to
  `/@:username/:kodyId/settings#webhook-<name>`.
- `revealWebhookUrlForWebsite` is website-only: no capability, execute binding
  or apply result returns the URL.

## Storage

- D1 `webhook_endpoints` (`0001-squashed-init.sql`; `url_secret_encrypted` in
  `0057`, rotate overlap in `0062`, package-owned `hmac_secret_encrypted` in
  `0072`). Rotate copies the old hash to `previous_url_secret_hash` with
  `previous_url_secret_expires_at` +24h; no previous ciphertext, so reveal and
  apply always build the current URL. Package-owned HMAC survives URL rotation.
- `webhookUrlMint` / `webhookUrlRotate` return an opaque `handle` (`whh_<id>`)
  and `url_host`. `webhookUrlApply` resolves it inside Kody and registers via
  outbound `type: "http"` with server-side `{{webhookUrl}}` and optional
  `{{webhookSecret}}` (package-owned HMAC, copied from `secretName` at
  mint/rotate when present; not a user-secret host Allow). Apply is
  interactive-only via owner approval: deny with `approval_url` to
  `/connect/webhook-apply`, Allow writes a destination fingerprint grant, retry.
  Silent model-chosen apply is rejected. GitHub repo hooks use
  `https://api.github.com/repos/{owner}/{repo}/hooks` with `{{webhookSecret}}`
  in `config.secret` (prefer omitting `secretName`). Secrets are injected
  server-side and never returned.
- Delivery history is in per-user `RunLog` (`webhook` surface), not D1
  ([data storage](./data-storage.md), [run records](./run-records.md)).
- **Fleet scans** use
  [delivery outcomes](../../../packages/worker/src/webhooks/delivery-outcomes.ts):
  newest first, skipping running and synthetic, truncated after 20 pages. The
  rejection report surfaces truncation with `all` owner scope (includes off or
  soft-deleted endpoints); auth regression alerts ignore truncation with `live`
  scope (undeleted, not off); the verification scan surfaces truncation and
  groups selected endpoints by owner. All use the
  [concurrency helper](../../../packages/worker/src/concurrency.ts) with up to
  eight owners in flight.
