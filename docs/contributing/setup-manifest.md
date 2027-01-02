# Setup manifest

Infrastructure, secrets and variables kody expects. Env var semantics:
[environment variables](./environment-variables.md).

## Cloudflare resources

`packages/worker/wrangler.jsonc` declares bindings and names but never commits
remote D1 `database_id` or KV ids, so forks cannot bind another project's
resources. `node tools/ci/production-resources.ts ensure` (Deploy) and
`tools/ci/preview-resources.ts` (previews) create missing resources and write
`wrangler-production.generated.json` / `wrangler-preview.generated.json` before
migrations and deploy. Committed `kody-preview-*` names are placeholders the
generated config replaces.

| Resource            | Name / binding                                                                                 | Notes                                                                                                                                                                                                                                                                          |
| ------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1                  | `database_name` `<app-name>`                                                                   | APP_DB, AUDIT_DB, JOBS_DB                                                                                                                                                                                                                                                      |
| KV                  | `OAUTH_KV` (`<app-name>-oauth`)                                                                | OAuth and session storage                                                                                                                                                                                                                                                      |
| R2 Nx cache         | `kody-nx-cache`, worker at `nx-cache.kody.codes` (`packages/nx-cache`)                         | 14-day `v1/` lifecycle, 1-day multipart abort; ensured by Deploy or `.github/workflows/nx-cache-deploy.yml`                                                                                                                                                                    |
| R2 operator backups | `OPERATOR_BACKUPS` (`kody-operator-backups`, previews `{worker}-operator-backups`)             | written only by admin ops such as [org resource transfer](./org-resource-transfer.md)                                                                                                                                                                                          |
| R2 recap archive    | `RECAP_ARCHIVE` (`kody-recap-archive`, previews `{worker}-recap-archive`)                      | written only by the `recap_rollups` lane ([recap rollups](./architecture/usage-metering.md#recap-rollups))                                                                                                                                                                     |
| Email Sending       | `EMAIL` (wrangler `send_email`)                                                                | sender domains need Cloudflare verification                                                                                                                                                                                                                                    |
| Images              | `IMAGES` (origin and platform)                                                                 | icons and logos fitted to 256px WebP; offline simulator locally                                                                                                                                                                                                                |
| Workers AI          | `AI`                                                                                           | embeddings and Jev Score; `typesafe/jev` needs `AI_GATEWAY_ID` (auth plus credits or BYOK)                                                                                                                                                                                     |
| Vectorize           | `CAPABILITY_VECTOR_INDEX` (`kody-capabilities-prod`; previews `<preview-worker-name>-vectors`) | 384 dims, cosine, must match `vectorize/embedding.ts` (`@cf/baai/bge-small-en-v1.5`). Deploy adds missing metadata indexes (`kind`, `userId`, `status`, `category`, `domain`) and then forces a reindex, because Vectorize only filters vectors upserted after an index exists |
| Artifacts           | `ARTIFACTS` (namespaces `production`, per-PR `kody-pr-<n>`)                                    | JSRPC binding, REST fallback locally                                                                                                                                                                                                                                           |

Create the production index once:
`wrangler vectorize create kody-capabilities-prod --dimensions=384 --metric=cosine`.

### Queues

All durable dispatch consumers batch 10 messages for 5 s, retry three times and
route exhausted messages to a dedicated `-dlq`. Production CI ensures each pair;
previews create per-PR copies (`tools/ci/preview-queue-plan.ts`) or run the
consumer inline when the binding is production-only.

| Queue                                       | Producer binding                             | Body                                          |
| ------------------------------------------- | -------------------------------------------- | --------------------------------------------- |
| `kody-email-delivery`                       | Email Sending `email.sending` subscriptions  | delivery lifecycle events                     |
| `kody-artifacts-repo-events`                | account-level `artifacts` subscription       | `repo.created`, `repo.deleted`, `repo.pushed` |
| `kody-platform-feedback-dispatch`           | `PLATFORM_FEEDBACK_DISPATCH_QUEUE`           | `{ feedbackId }`                              |
| `kody-community-activity-dispatch`          | `COMMUNITY_ACTIVITY_DISPATCH_QUEUE`          | `{ eventId, kind, activityId }`               |
| `kody-community-listing-published-dispatch` | `COMMUNITY_LISTING_PUBLISHED_DISPATCH_QUEUE` | `{ eventId, listingId }` (first publish only) |
| `kody-package-events-dispatch`              | `PACKAGE_EVENTS_DISPATCH_QUEUE`              | full emitted event                            |
| `kody-scheduled-dispatch`                   | `SCHEDULED_DISPATCH_QUEUE`                   | one maintenance lane per message              |

- Email Sending events are subscribed for both `USER_EMAIL_DOMAIN` and
  `SYSTEM_EMAIL_DOMAIN` when they differ; without the system domain, `kody@`
  mail never sees delivered or bounced events. Needs `Workers Queues:Edit`.
- Artifacts consumers filter by `ARTIFACTS_NAMESPACE` and ignore session fork
  repos, `sessions/<id>` pushes and `refs/notes/commits`. No per-repo push
  subscriptions are created.
- Subscription dispatch consumers reload metadata, acknowledge invalid or
  deleted ids, retry infrastructure failures, and replay stored failures under
  the same idempotency key. Legacy `kind: 'fork_upstream_updated'` messages are
  acknowledged without fan-out.
- Scheduled dispatch allows 16 concurrent lanes and retries only replay-safe
  `d1_lock_contention` (10 s, 30 s, 90 s). `dlq_depth_alert` runs directly from
  cron and opens a Sentry issue when any production DLQ holds messages older
  than 15 minutes.

### Email routing and DNS

- Email Routing MX and aliases are dashboard-configured; route only aliases that
  should persist mail. CI ensures `dmarc@<SYSTEM_EMAIL_DOMAIN>` forwards to
  `DMARC_REPORT_FORWARD_TO` (destination verification is dashboard-only).
  `kent@<SYSTEM_EMAIL_DOMAIN>` forwards directly and has no system inbox copy.
- CI upserts `_dmarc` TXT for both email domains
  (`v=DMARC1; p=reject; rua=mailto:dmarc@<SYSTEM_EMAIL_DOMAIN>`); needs DNS Edit
  on `CLOUDFLARE_ZONE_ID`.

### Package-app domain

Production serves package apps from `kody.run`, a separate registrable domain so
author code is cross-site
([origin isolation](./security.md#hosted-package-app-origin-isolation)). Never
point it at an app-origin subdomain or host first-party code there. Production
returns `500` when `PACKAGE_APP_BASE_URL` is missing or unsafe; local, preview
and test may serve inline.

- **Zone routes, never a custom domain.** Deploy publishes the zone's whole
  route table (`tools/ci/runtime-worker-config.ts`: `kody.run/*`,
  `*.kody.run/*`, and the SaaS catch-all `*/*` on the canonical zone only).
  Replacing routes detaches any custom domain in that zone and deletes its DNS.
  `www.kody.run/*` is the only redirect route; never attach `*kody.run/*` to
  `kody-domain-redirect`.
- **DNS:** `ensure` keeps proxied AAAA `100::` records for `kody.run`,
  `*.kody.run` and `domains.kody.run` (the Cloudflare for SaaS fallback origin,
  ADR 0071) in every package-app zone. Needs DNS:Edit. Forks add them before the
  first deploy.
- **Browser Integrity Check is off** on package-app zones (it answers library
  user agents with error 1010); abuse limits live in the Worker. The deploy does
  not manage it.
- **App-origin routes are generated, not committed.**
  `writeGeneratedWranglerConfig` derives one `custom_domain` per `APP_BASE_URL`
  and `APP_LEGACY_HOSTS` entry. `routes` replaces the whole set, so any domain
  attached out of band is removed on the next deploy unless listed. The
  generator fails when `PACKAGE_APP_BASE_URL` is set without `APP_BASE_URL`, and
  sets `workers_dev: true` so the workers.dev trigger survives. Routes stay out
  of `wrangler.jsonc` because `pnpm run dev` would resolve every local request
  against the first route.

### Workers Observability

`observability.traces` is on for every environment. Production also exports to
Sentry through the account-level Traces destination `sentry-otlp-traces`. Forks
create their own destination with that name or remove the `destinations` line
(unknown destinations fail deploys). Production pins
`SENTRY_TRACES_SAMPLE_RATE=0` to avoid duplicate traces.

```sh
curl -X POST \
  "https://api.cloudflare.com/client/v4/accounts/<ACCOUNT_ID>/workers/observability/destinations" \
  -H "Authorization: Bearer <API_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "sentry-otlp-traces",
    "enabled": true,
    "configuration": {
      "type": "logpush",
      "logpushDataset": "opentelemetry-traces",
      "url": "https://<HOST>/api/<PROJECT_ID>/integration/otlp/v1/traces",
      "headers": { "x-sentry-auth": "sentry sentry_key=<public key>" }
    }
  }'
```

### Disaster-recovery control plane

`packages/backup-control-plane/` runs in the separately administered DR account
with a private `BACKUP_BUCKET` (immutable `daily/`, `weekly/`, `daily/full/`,
`blobs/sha256/`). Overview: [disaster recovery](./disaster-recovery.md).

- **Deploy:** job `deploy-backup-control-plane` in
  `.github/workflows/deploy.yml` runs when `main` changes
  `packages/backup-control-plane/` or `packages/shared/src/backup-*` within the
  15-commit lookback, and on every manual dispatch (dispatch on `main` HEAD to
  force it). Uses `DR_DEPLOY_TOKEN` and `DR_BACKUP_ACCOUNT_ID`, never the
  production `CLOUDFLARE_API_TOKEN`.
- **Exports:** the production Worker stages non-D1 stores when
  `DR_EXPORT_ENABLED=true` and walks APP_DB, AUDIT_DB and JOBS_DB into
  `d1-paced/` whenever `DR_D1_PACED_SOURCES` and the DR S3 credentials are set.
  `REPO_SESSION_BLOBS` is scratch and not exported. The seal cron runs only when
  `ENABLE_PRODUCTION_D1_BACKUPS` and `BACKUP_BENCHMARK_APPROVED` are exactly
  `"true"`.
- **Tokens stay separate:** provisioner token (never a Worker secret),
  control-plane `CLOUDFLARE_API_TOKEN` (source-account D1 Edit; account-wide and
  unscoped by
  [`backup-policy.ts`](../../packages/backup-control-plane/backup-policy.ts)),
  `DRILL_API_TOKEN`, and the app Worker's production-to-DR S3 credentials.
- **Config:** vars for manifest key id and public key, `ACCESS_TEAM_DOMAIN`,
  `ACCESS_APP_AUD`, `ACCESS_ALLOWED_EMAIL`, `DRILL_ACCOUNT_ID`,
  `PRIMARY_WORKER_ORIGIN`, `RESTORE_WORKER_ORIGIN`; secrets
  `BACKUP_MANIFEST_SIGNING_PRIVATE_KEY_PKCS8_BASE64`, `DRILL_API_TOKEN`,
  `RESTORE_CONFIRM_SECRET`, `RESTORE_SIGNING_KEY` for the
  [restore-only Worker](./disaster-recovery/restore.md#restore-only-worker-setup).
  Offline CLI restore trusts only the checked-in key, identity and baseline
  registries.

Provision bucket locks (35-day daily, 400-day weekly) with a plan, then review
before `apply`:

```sh
node tools/ci/backup-resources-cli.ts plan \
  --source-account-id "<PRODUCTION_ACCOUNT_ID>" \
  --destination-account-id "<DR_ACCOUNT_ID>" \
  --source-d1 "<PRODUCTION_D1_UUID>:kody" \
  --deny-production-resource kody-email-blobs \
  --deny-production-resource kody-community-assets \
  --deny-production-resource kody-repo-session-blobs
```

### Status page worker

`packages/status/` serves `status.kody.build`: a separate Worker with a cron and
one `StatusStore` Durable Object. It probes origin `/health` and
`/health/components`, `kody.run/__runtime/health`, and jobs over a service
binding; never `kody-platform` HTTP or `APP_DB`
([ADR 0004](./decisions/0004-status-page-separate-worker.md)).
`status.kody.codes` stays attached for redirects.

- **Manual route:** `status.kody.build/*` to `kody-status` must exist or
  `*kody.build/*` (`kody-domain-redirect`) shadows it. CI cannot edit it.
  Recreate with `POST /zones/3558b8d70e6928cde6bc77d72a0a1990/workers/routes`
  and `{ "pattern": "status.kody.build/*", "script": "kody-status" }`.
- **Deploy:** job `deploy-status-worker`, same trigger rules as the control
  plane for `packages/status/`. Syncs `CLOUDFLARE_STATUS_API_TOKEN` as the
  Worker's `CLOUDFLARE_API_TOKEN` for alert mail (`ALERT_EMAIL_FROM` to
  `ALERT_EMAIL_TO`); unset skips alerts.
- **Execute evidence:** a timestamp-only heartbeat from real execute
  completions, plus at most one hourly synthetic using optional
  `MCP_EXECUTE_HEALTH_CANARY_ACCESS_TOKEN` (unset stays unknown, never
  impersonates). The card is green while the heartbeat is under an hour old.
  Public reads never trigger an execute.
- **Incidents:** optional `STATUS_INCIDENT_EVENT_SECRET` lets the status worker
  POST to `/__maintenance/status-incidents` (fire and forget) for
  `status.incident.opened` / `.resolved`, and authenticates
  `POST /__maintenance/incidents/:id/retrospective` and
  `DELETE /__maintenance/incidents/:id` on the status worker. Unset: no emit,
  both routes 503. `STATUS_GROK_BOT_WAKE_URL` / `_TOKEN` wake a Grok Bot
  directly (`packages/status/readme.md`).

## Optional Cloudflare offerings

See [Cloudflare offerings](./cloudflare-offerings.md).

## Rate limiting (Cloudflare dashboard)

Use a WAF rate limiting rule, not Worker logic: expression
`(http.request.method eq "POST" and http.request.uri.path in {"/auth" "/oauth/authorize" "/oauth/token" "/oauth/register"})`,
`10` requests per minute per IP, action `Block` or `Managed Challenge`.

## Environment variables

Local development reads `packages/worker/.env` (copy `.env.example`); tests run
with `CLOUDFLARE_ENV=test`. Required locally:

- `COOKIE_SECRET`: `openssl rand -hex 32`
- `SECRET_STORE_KEY`: `openssl rand -base64 48`
- `OIDC_SIGNING_KEY_ID` and `OIDC_SIGNING_PRIVATE_KEY_PEM` (PKCS#8 RSA, from
  `openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out oidc.pem`).
  Local uses the example key; production sets its own.

Everything else is optional or deploy-set: origin and domains (`APP_BASE_URL`,
`PACKAGE_APP_*`, email domains), Sentry, Fathom, YouTube, Cloudflare API,
`ARTIFACTS_NAMESPACE`, `AI_GATEWAY_ID`, reindex secrets, social login, Discord,
and Stripe. Defaults, effects when unset and production values:
[environment variables](./environment-variables.md).

## GitHub Actions configuration

Add secrets under **Settings → Secrets and variables → Actions**; values marked
_var_ are Actions variables. Generate random secrets with
`openssl rand -hex 32`. Deploy workflows sync Worker secrets with
`sync-worker-secrets.ts`.

### Cloudflare tokens

Each Worker gets its own least-privilege token. Production deploys fail in
`require-worker-tokens` (`tools/ci/check-worker-cloudflare-tokens.ts`) when any
of the three Worker tokens is unset or equals `CLOUDFLARE_API_TOKEN`; there is
no fallback.

| Secret                                  | Uploaded to                                   | Permissions                                                                                  |
| --------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`                  | never a Worker                                | Workers deploy and D1 edit; create and delete preview Workers; resource ensure               |
| `CLOUDFLARE_APP_API_TOKEN`              | `kody-production`, `kody-platform`            | Email Sending Edit, Artifacts Edit, Account Analytics Read, Queues Edit                      |
| `CLOUDFLARE_RUNTIME_API_TOKEN`          | `kody-runtime`                                | exactly Email Sending Edit and Artifacts Edit (everything else is a binding)                 |
| `CLOUDFLARE_STATUS_API_TOKEN`           | `kody-status`                                 | Email Sending Edit                                                                           |
| `CLOUDFLARE_CUSTOM_HOSTNAMES_API_TOKEN` | `kody-production`, `kody-platform` (when set) | zone-limited SSL and Certificates Edit on the package-app zone; never reuse the deploy token |
| `DR_DEPLOY_TOKEN`                       | DR account control-plane deploy               | Workers Scripts Edit/Read, Account Workers Scripts Edit, Workflows Edit (DR only)            |

Variables: `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_ZONE_ID` (_var_, from the
zone overview; the zone owns the user email domain), `PACKAGE_APP_ZONE_ID`
(secret or _var_, required for package-app custom domains).

### App secrets and variables

| Name                                                                           | Required    | Notes                                                                                                                                                          |
| ------------------------------------------------------------------------------ | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `COOKIE_SECRET`, `SECRET_STORE_KEY`                                            | yes         | same format as local; `SECRET_STORE_KEY` is also escrowed by `.github/workflows/dr-escrow.yml`                                                                 |
| `APP_BASE_URL` (_var_)                                                         | yes         | written into generated `vars`; never also upload it as a secret or `--var` (Wrangler binding conflict)                                                         |
| `USER_EMAIL_DOMAIN` (_var_)                                                    | no          | overrides `inbox.<host>`; production pins `USER_EMAIL_DOMAIN` and `SYSTEM_EMAIL_DOMAIN` in `wrangler.jsonc`                                                    |
| `APP_LEGACY_HOSTS`, `APP_LEGACY_REDIRECT` (_var_)                              | no          | [app origin migration](./environment-variables.md#app-origin-and-domain-migration)                                                                             |
| `PACKAGE_APP_LEGACY_HOSTS`, `PACKAGE_APP_LEGACY_REDIRECT`                      | no          | [package-app origin](./environment-variables.md#hosted-package-app-origin)                                                                                     |
| `AI_GATEWAY_ID`, `AI_GATEWAY_ID_PREVIEW`                                       | no          | separate gateways; Jev Score requires one with auth on and credits (403 auth off, 402 no credits)                                                              |
| `CAPABILITY_REINDEX_SECRET`                                                    | recommended | unset skips post-deploy reindex and execute smoke; previews generate one per deploy                                                                            |
| `JOB_REINDEX_SECRET`                                                           | no          | jobs-only `POST /__maintenance/reindex-jobs`                                                                                                                   |
| `DR_BACKUP_ACCOUNT_ID`, `_BUCKET_NAME`, `_ACCESS_KEY_ID`, `_SECRET_ACCESS_KEY` | no          | DR staging and escrow; pair with `DR_EXPORT_ENABLED=true` only after enablement                                                                                |
| `DR_RESTORE_SECRET`, `SECRET_ESCROW_PASSPHRASE`                                | DR          | production maintenance bearer; escrow passphrase (also kept in the password manager)                                                                           |
| `OAUTH_{GITHUB,GOOGLE,X,DISCORD}_CLIENT_{ID,SECRET}`                           | no          | synced without the `OAUTH_` prefix (Actions reserves `GITHUB_*`); [social login](./social-login.md)                                                            |
| `DISCORD_BOT_TOKEN`, `_GUILD_ID`, `_*_ROLE_ID`                                 | no          | guild join and role sync; bot needs Create Instant Invite and Manage Roles                                                                                     |
| `KIT_API_KEY`                                                                  | no          | production only; previews omit it so E2E never writes the Kit audience                                                                                         |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`                                   | no          | price ids are committed Wrangler vars                                                                                                                          |
| `SENTRY_DSN`                                                                   | no          | synced to production and preview                                                                                                                               |
| `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` (_var_)                    | no          | CI-only `pnpm run sentry:upload-sourcemaps`                                                                                                                    |
| `YOUTUBE_DATA_API_KEY`                                                         | no          | origin-only; falls back to public browse                                                                                                                       |
| `KODY_WEBHOOK_URL_RUN`                                                         | no          | weekly site-perf workflow only; Kent copies Kody user secret `weeklySitePerfWebhookRun`. Agents never paste it. Rotate with `webhookUrlRotate` and update both |

### Nx cache tokens

- Same-repo Validate uses `NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN`. CI syncs
  it to `kody-nx-cache` as `CACHE_ACCESS_TOKEN`. Keep the matching Key in the
  Kody org in sync on rotation. Approve only `nx-cache.kody.codes` and leave
  local reads off. [Agent preparation](./fast-deploys.md) uses short-lived
  grants. Rotating the writer
  [invalidates outstanding grants](../../packages/nx-cache/grants.node.test.ts).
- `NX_SELF_HOSTED_REMOTE_CACHE_READ_TOKEN`: a different value, synced as
  `CACHE_READ_TOKEN`. Fork PR validate presents it as the access token so forks
  can GET but PUT returns 403. Never put it on agent environments.
- After adding or rotating either, run the `🧊 Nx cache worker` workflow on
  `main`.

### Capability reindex

After each production deploy CI POSTs `{ "phases": ["capabilities"] }` to
`/__maintenance/reindex-capabilities` with `Authorization: Bearer …` and follows
the returned `cursor` until `complete` (about 70 s per POST, up to 8 sweeps).
Unchanged embed text and metadata skip the upsert; user vectors upsert on write.
POST `{ "force": true }` without `phases` (same cursor loop) after changing the
embedding model, pooling or index dimensions (pooling is not in the
fingerprint), or after Vectorize data loss so restored fingerprints cannot skip
an empty index.

### Preview Workers

Each PR deploys `<app-name>-pr-<number>` plus `-platform`, `-runtime`, `-jobs`
and `-mock-<service>` Workers; `CLOUDFLARE_API_TOKEN` must create and delete
them. See [preview deploys](./setup/preview-deploys.md).
