# Environment variables

How to add a Worker env var, then what each existing var does. Where each value
is provisioned: [setup manifest](./setup-manifest.md).

## Steps

1. Add it to `packages/worker/src/env-schema.ts`, the single source for `AppEnv`
   types (`env.d.ts` extends it) and runtime validation (`app/env.ts` fails
   fast). The schema uses `remix/data-schema`, not Zod:

   ```ts
   export const EnvSchema = object({
   	COOKIE_SECRET: string().refine(
   		(value) => value.length >= 32,
   		'COOKIE_SECRET must be at least 32 characters for session signing.',
   	),
   	THIRD_PARTY_API_KEY: string().refine(
   		(value) => value.length > 0,
   		'Missing THIRD_PARTY_API_KEY. Go to https://example.com/ to get one.',
   	),
   })
   ```

2. Add a local default to `packages/worker/.env.example`.
3. List it in [setup manifest](./setup-manifest.md).
4. Pass it in `.github/workflows/deploy.yml` and `preview.yml` as a var or
   secret. Sync secrets onto every Worker that reads them: a secret only on
   `kody-production` is invisible to `kody-platform`, `kody-runtime` and
   `kody-jobs` ([fleet](architecture/index.md#production-worker-fleet)).

## Sentry

`packages/worker/src/sentry-options.ts`.

- `SENTRY_DSN`: unset skips `Sentry.withSentry` (Workers and DOs). Also sent to
  the browser via the `kody:sentry` meta tag for error capture and error-only
  replay through `/sentry-tunnel`. `env=test` loads `.dev.vars.test` with an
  empty DSN, and options drop any DSN when `SENTRY_ENVIRONMENT=test`, so tests
  never ingest.
- `SENTRY_ENVIRONMENT`: Wrangler var per environment.
- `SENTRY_TRACES_SAMPLE_RATE`: `0` to `1`, default `1.0`. Production pins `0`
  because native tracing already exports OTLP to Sentry. Must be a JSON-number
  var; strings are ignored.

## Fathom Analytics

`FATHOM_SITE_ID` (public var, production only) embeds
`https://cdn.usefathom.com/script.js` with `data-spa="auto"`. The CSP
(`app/security-headers.ts`) allows that host in `script-src`, `img-src` and
`connect-src` (needed for `sendBeacon`). After a domain change, add the host to
the site's Firewall → Domains **Allow** list by hand: a stale list discards
pageviews while the collect GIF still returns 200.

## Scarf

No var. The pixel id is in `packages/worker/client/scarf-analytics.ts`. It fires
only on `https://kody.codes` marketing and docs paths, sends the path without
query, fragment, referrer or account id, and honors GPC and DNT. CSP allows
`https://static.scarf.sh` in `img-src` only.

## YouTube watch overlay

The overlay is `/?youtubeId=<id>`; thumbnails proxy through
`/youtube-thumb/<id>` so `img-src` stays first-party.

- `YOUTUBE_ALLOWED_PLAYLIST_IDS`: comma-separated; Atom feed (about 15 videos)
  cached about an hour. `none` disables; unset skips the fetch (offline tests).
- `YOUTUBE_ALLOWED_VIDEO_IDS`: extra ids merged with playlist, sample, hero and
  banner ids.
- `YOUTUBE_DATA_API_KEY`: origin-only secret for hero playlist order; unset uses
  YouTube's public browse endpoint.

## Build metadata

Set by deploy workflows (`src/deploy-info.ts`, `tools/ci/build-deploy-info.ts`):
`APP_COMMIT_SHA` (`/health` `commitSha` and Sentry release) and
`APP_DEPLOY_INFO` (base64url or raw JSON with commit, PR and run links; invalid
values are ignored).

## App origin and domain migration

`src/app-base-url.ts`, `src/app-legacy-redirect.ts`,
`tools/ci/resource-utils.ts`.

- `APP_BASE_URL`: canonical origin (`https://kody.codes`, Actions variable).
  Fallback origin for workflows and email; deploy derives the `custom_domain`
  route from it; used for canonical and OG URLs. Request-scoped MCP and OAuth
  URLs use the inbound origin.
- `APP_LEGACY_HOSTS`: extra dual-served hosts. Generated `routes` replace the
  whole custom-domain set, so an omitted host is detached and its DNS deleted.
- `APP_LEGACY_REDIRECT`: exact `true` enables `308` for browser GET/HEAD only.
  Never redirected: `/mcp`, `/oauth/*`, `/.well-known/*`, `/auth/*`,
  `/webauthn/*` (per-origin callbacks and passkey `rpID`), `/connect/oauth`,
  `/health*`, `/__maintenance/*`, webhooks, package invocation APIs.

## Hosted package app origin

- `PACKAGE_APP_BASE_URL`: package-app apex (`https://kody.run`). Must be a
  separate registrable domain from `APP_BASE_URL` so the `SameSite=Lax`
  `kody_session` cookie never reaches author code
  ([isolation](./security.md#hosted-package-app-origin-isolation)). Apps live at
  `https://{username}.<apex>/{leaf}/...`; the apex only redirects. Production
  returns `500` when it is missing, invalid, equal to or same-site with
  `APP_BASE_URL`; never falls back inline. Preview and tests leave it unset and
  serve inline at `/@{username}/packages/*`. Local `pnpm run dev` ignores
  origins it cannot serve; set `http://packages.localhost:<port>` in `.env` to
  test two origins. Routes and DNS:
  [setup manifest](./setup-manifest.md#package-app-domain).
- `PACKAGE_APP_PATH_MOUNT_CUTOVER_AT`: ISO time after which the path address
  `308`s every method to `https://{leaf}--{username}.<apex>/...`. Profile-owned
  hosts, `/-/` paths and pairs without a valid host label are unaffected.
  Production sets `2026-12-17T20:45:00Z` in both `packages/worker` and
  `packages/runtime-worker` `wrangler.jsonc`.
- `PACKAGE_APP_LEGACY_HOSTS`: extra dual-served apexes; same replace-all route
  rule as `APP_LEGACY_HOSTS`.
- `PACKAGE_APP_LEGACY_REDIRECT`: exact `true` `308`s legacy user subdomains for
  GET/HEAD. Default is dual-serve because `__Host-` session cookies cannot
  follow a redirect. Apex `/` always goes to the app origin.
- `PACKAGE_APP_TICKET_KEYS`: comma-separated HMAC keys (32+ chars) for the 90 s
  host-only access ticket; first signs, all verify. Unset derives from
  `COOKIE_SECRET`.
  [Rotation](./secret-rotation.md#rotating-package_app_ticket_keys).
- `PACKAGE_APP_USAGE_BREAKER_LIMIT_PERCENT`: percent of the usage limit where
  the breaker opens (default `100`; lower behaves like `100`, higher adds
  grace). JSON number in both Workers' production vars.

`ECP_FRAME_SIGNING_KEYS` (platform only): JSON
`[{ kid, privateKeyJwk, notAfter }]` Ed25519 keys (`notAfter` epoch ms; JWK has
only `kty`, `crv`, `x`, `d`, never `alg`). First signs, unexpired keys publish.
Without it execution-context sessions refuse to connect. Set it through Deploy,
never by hand, before enabling `execution-contexts`.

## MCP `execute` and outbound HTTP

There are no GitHub-specific vars. Sandboxed `fetch` uses stored credentials via
`credential(key).fetch` with per-secret host allowlists.

## Social login (GitHub / Google / X / Discord)

`{GITHUB,GOOGLE,X,DISCORD}_CLIENT_{ID,SECRET}`: a button renders only when both
values are set. A `MOCK_` client id enables the in-worker mock on
non-production. Actions stores them as `OAUTH_*`. Discord extras
(`DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID`,
`DISCORD_{MEMBER,STANDARD,PRO}_ROLE_ID`) enable guild join and plan role sync.
[Social login](./social-login.md).

## Kit subscriber tags

`KIT_API_KEY` (omitted on previews) and optional `KIT_SIGNED_UP_TAG_ID` (default
`signed_up::kody`). Exist-only: Kody never creates Kit subscribers and never
fails when Kit is unset. Tags `signed_up`, `verified`, `agent_connected`,
`activated`, `standard`, `pro` (`::kody`); paid tags drop on cancel; the hourly
`kit_subscriber_sync` lane reconciles.

## Stripe billing

Unset `STRIPE_SECRET_KEY` disables billing safely (page shows "not configured");
manual `orgs.plan` grants still apply. Details:
[entitlements billing](./architecture/entitlements.md#billing).

- `STRIPE_WEBHOOK_SECRET`: `whsec_...` for `POST /webhooks/stripe`; unset
  returns 503. `STRIPE_API_BASE_URL` overrides `https://api.stripe.com`.
- `STRIPE_PRO_PRICE_ID`
  ($12/month, `price_1UKHxZLAQpAnsYszwwqZTCCT`) and
  `STRIPE_PRO_YEARLY_PRICE_ID` ($120/year,
  `price_1UKHxaLAQpAnsYszlsVHHXjK`): public committed vars. Only Pro grants the
  credit wallet; never reuse a retired id. Each unset id disables only that
  interval.
- `FILE_STORAGE_PURCHASES_ENABLED` defaults to off. Only the isolated test
  environment sets it to `true`. This switch controls new Files checkouts,
  increases and resuming renewal. It cannot reopen plan or credit purchases.
  Turning it off keeps existing space, webhook updates, card updates, no-charge
  reductions and cancellation available. Checkout links already issued can be
  completed until they expire within an hour. Expire open sessions in Stripe for
  an immediate stop.
- `STRIPE_FILE_STORAGE_PRICE_ID`
  ($10/month) and
  `STRIPE_FILE_STORAGE_YEARLY_PRICE_ID` ($120/year) are
  optional prices for 100 GB of extra Files storage. Apply
  `0574-standalone-file-storage.sql` before deploying workers. Use unique
  recurring USD prices, each with a fixed per-unit amount, licensed usage, an
  interval count of one and no quantity transformation. Leave an interval unset
  to disable new purchases on it. Keep storage out of the portal's plan picker
  and out of any seat subscription migration. The simulator uses test IDs only.
  Set the Stripe secret and webhook signing secret. Subscribe to completed and
  expired Checkout sessions, subscription changes and deletions, paid invoices
  and payment failures. In Stripe test mode, verify a first purchase from a free
  workspace, renewals, declined increases, a reduction and cancellation at
  period end. Check both intervals. Confirm the separate customer has no seat
  plan and that the workspace's other limits haven't changed. Verify that a
  storage purchase leaves the prepaid balance and auto-refill settings alone,
  and that switching plans excludes the dedicated storage customer. Keep sales
  off until the [usage pricing](./architecture/entitlements.md#file-storage)
  decision covers Files and the production release is approved. Set the switch
  and the approved price IDs together.
- `STRIPE_BILLING_PORTAL_CONFIGURATION_ID`: production `bpc_...` with
  `subscription_update` (`proration_behavior=always_invoice`), cancel at period
  end, and only Pro offered. Unset uses the account default.
- Retired ids stay in `retiredStandardPriceIds` / `retiredProPriceIds`
  (`billing/billing-config.ts`) until no subscriber remains; never
  wallet-eligible.
- Dashboard dunning (survives re-provisioning only here): every customer email
  under Settings → Billing → Subscriptions and emails is on, and "Manage failed
  payments" cancels after the last retry. Kody's own past-due emails are
  deduplicated per failed charge.

## MCP OIDC ID token signing

`OIDC_SIGNING_KEY_ID` (non-empty `kid`, for example `kody-oidc-2026-09`) and
`OIDC_SIGNING_PRIVATE_KEY_PEM` (PKCS#8 RSA,
`openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out oidc.pem`).
Local uses the example key; production needs its own secret. JWKS is served at
`/.well-known/jwks.json`.

## Browser web push (VAPID)

`VAPID_PRIVATE_KEY`: base64url P-256 scalar
(`openssl rand 32 | basenc --base64url | tr -d '='`). Previews generate and keep
one; unset disables push. Optional `VAPID_SUBJECT` (`mailto:` or `https:`).

## Phone push (Apple and Google)

All optional; each platform is off until its keys are set.

- `APNS_PRIVATE_KEY` (contents of the `.p8` key), `APNS_KEY_ID`, `APNS_TEAM_ID`:
  from the Apple Developer account that signs the iOS app. One server serves one
  Apple team, so Kody and Kody Beta get alerts together only under the same
  team.
- `FCM_SERVICE_ACCOUNT`: JSON of a Google service account that may send Firebase
  Cloud Messaging for the Android app's Firebase project.

## Saved-secret encryption (`SECRET_STORE_KEY`)

Required in every environment, including local and CI; derives the AES-GCM key
for saved secrets in D1. [Rotation](./secret-rotation.md).

## MCP capability search (Vectorize + Workers AI)

- `CAPABILITY_VECTOR_INDEX`: 384-dim cosine index (`@cf/baai/bge-small-en-v1.5`,
  `cls` pooling). The `test` environment omits it, so tests use the offline
  fusion path (`offline: true`). So does local dev (`WRANGLER_IS_LOCAL_DEV`).
- `CAPABILITY_VECTOR_INDEX_LAYOUT` (`single`, `backfill`, `split`) and
  `CAPABILITY_VECTOR_INDEX_0` to `15`: resolved only through
  `vectorize/vector-index-resolver.ts`; split bindings are omitted while
  `single`. Runbook:
  [ADR 0047](./decisions/0047-vectorize-per-user-namespaces-until-5k-users.md#addendum-2026-11-30-split-built-off-by-default).
- Embeddings can use the `AI` binding directly. Jev Score requires
  `AI_GATEWAY_ID`, gateway authentication and credits or BYOK. A disabled
  authentication setting returns 403. Missing credits return 402. Search
  queries, indexed text and result summaries can include private content. Both
  gateway paths request `collectLog: false` and `skipCache: true`.
  [Gateway billing metadata](https://developers.cloudflare.com/ai-gateway/observability/logging/)
  can remain. These options leave Logpush exports, earlier logs, saved search
  indexes and direct Workers AI calls unchanged. Search diagnostics use fixed
  failure categories and recognized response fields because provider error
  messages can include search text.
- `CAPABILITY_REINDEX_SECRET`: bearer for
  `POST /__maintenance/reindex-capabilities` and other gated maintenance routes.
  Calls are time-budgeted and return `cursor` until `complete`. Phases and
  `force` rules: [capability reindex](./setup-manifest.md#capability-reindex).
- `JOB_REINDEX_SECRET`: jobs-only rebuild; unset returns not-configured. After
  data loss use the capability endpoint with `force` instead.
- `STATUS_INCIDENT_EVENT_SECRET`, `STATUS_GROK_BOT_WAKE_URL` /
  `STATUS_GROK_BOT_WAKE_TOKEN`:
  [status worker](./setup-manifest.md#status-page-worker). The Grok wake POSTs
  `{ id, name, prompt }` with a bearer, skipped when unset.

## Cloudflare API (Worker + Email)

`mcp/cloudflare/cloudflare-rest-client.ts`.

- `CLOUDFLARE_API_TOKEN`: Worker-side REST (email). Each production Worker gets
  its own token via `--set-from-env CLOUDFLARE_API_TOKEN=<secret>`
  ([tokens](./setup-manifest.md#cloudflare-tokens)); none gets the deploy token.
  Package code uses saved secrets instead.
- `CLOUDFLARE_ACCOUNT_ID`: var matching the token's account; the mock uses it to
  partition state.
- `CLOUDFLARE_API_BASE_URL`: default `https://api.cloudflare.com`.
  `pnpm run dev` points it at the mock (which also serves Artifacts `repos`,
  `tokens`, `fork`) unless `SKIP_CLOUDFLARE_MOCK=1`.
- `CLOUDFLARE_API_SOURCE_SNAPSHOTS`: `true` only against a local stand-in that
  returns whole trees; production and previews read `BUNDLE_ARTIFACTS_KV`.
- `CLOUDFLARE_ARTIFACTS_API_TOKEN`: previews with real `ARTIFACTS` but a mocked
  base URL use it for token and fork REST.
- `USER_EMAIL_DOMAIN`: default `inbox.<APP_BASE_URL host>`; every inbox and user
  sender is `{username}@` this domain, kept off the apex for sender reputation.
  Needs Email Routing for the subdomain with catch-all to the Worker.
- `SYSTEM_EMAIL_DOMAIN`: default the `APP_BASE_URL` host; `kody@` sender and
  system inboxes; signup, email-change and reset links use it (local keeps the
  request origin). Production pins both domains in `wrangler.jsonc`.
- `LEGACY_USER_EMAIL_DOMAINS` / `LEGACY_SYSTEM_EMAIL_DOMAINS`: extra inbound
  domains to the same inboxes; outbound stays canonical.
- `ARTIFACTS_NAMESPACE`: default `default`; `production`, or the per-PR worker
  name on previews. Repo sessions persist it as `session_repo_namespace`.

## Disaster recovery (production Worker)

`packages/worker/src/dr/`. Inert until enabled.
[Disaster recovery](./disaster-recovery.md).

- `DR_EXPORT_ENABLED` (`"true"` to stage non-D1 stores) and
  `DR_D1_PACED_SOURCES` (`[{ binding, name, id }]`: APP_DB, AUDIT_DB, JOBS_DB)
  for the paced D1 walk, which runs whenever those sources and the DR S3
  credentials below are set.
- `DR_BACKUP_ACCOUNT_ID`, `DR_BACKUP_BUCKET_NAME`, and secrets
  `DR_BACKUP_ACCESS_KEY_ID` / `DR_BACKUP_SECRET_ACCESS_KEY` (write `staging/`
  and `blobs/`).
- `BACKUP_MANIFEST_SIGNING_KEY_ID`,
  `BACKUP_MANIFEST_VERIFYING_PUBLIC_KEY_SPKI_BASE64`: the Mailbox importer fails
  closed on mismatch.
- `DR_RESTORE_SECRET`: bearer for `/__maintenance/dr-restore`,
  `dr-mailbox-import`, `dr-export`, `dr-paced-force-full-base`,
  `dr-paced-status` and `do-pitr`; must match the control plane; fail closed.

## Backup control plane (DR account Worker)

Deploys with `DR_DEPLOY_TOKEN`
([credentials](./disaster-recovery/access-and-escrow.md)). Workflows:
`RESTORE_WORKFLOW`, `SEAL_WORKFLOW`, `PACED_DRILL_WORKFLOW`.

Vars:

- `ENABLE_PRODUCTION_D1_BACKUPS`, `BACKUP_BENCHMARK_APPROVED`: both exactly
  `"true"` for the seal cron.
- `SOURCE_ACCOUNT_ID`, `SOURCE_DATABASE_ID`, `SOURCE_DATABASE_NAME` (primary
  APP_DB `kody`, and the fallback), `SOURCE_DATABASES` (`[{ id, name }]`, used
  for size lookups, not restore targets), `ALLOWED_SOURCE_ACCOUNT_IDS`,
  `ALLOWED_SOURCE_DATABASE_IDS`.
  [Validation](../../packages/backup-control-plane/backup-policy.ts) requires
  the primary pair in `SOURCE_DATABASES` and every id and account in the
  allowlists. Deploy resolves the `kody-jobs` UUID in
  `tools/ci/jobs-worker-resources.ts`.
- `D1_PACED_SOURCES`: same ids as `DR_D1_PACED_SOURCES`, including
  `SOURCE_DATABASE_ID`; the seal requires each sealed paced night (`d1Paced`).
- Manifest key id and public key; `ACCESS_TEAM_DOMAIN`, `ACCESS_APP_AUD`,
  `ACCESS_ALLOWED_EMAIL`; `DRILL_ACCOUNT_ID` (must differ from source);
  `PRIMARY_WORKER_ORIGIN`.

Secrets (Wrangler only, never `.env`, config, logs or evidence):
`CLOUDFLARE_API_TOKEN` (production D1 Edit),
`BACKUP_MANIFEST_SIGNING_PRIVATE_KEY_PKCS8_BASE64`, `DRILL_API_TOKEN`,
`RESTORE_CONFIRM_SECRET` (10-minute prepare to execute token),
`DR_RESTORE_SECRET`, optional `DR_OPS_SECRET` for
[agent routes](../../packages/backup-control-plane/dr-ops-maintenance.ts)
(`dr-seal`, `seal-status`, `paced-drill-status`; unset returns `503`;
[agent seal API](./disaster-recovery/restore.md#agent-seal-api-dr_ops_secret)).
`.github/workflows/dr-escrow.yml` also needs `SECRET_STORE_KEY`,
`SECRET_ESCROW_PASSPHRASE` and `DR_BACKUP_*`.
