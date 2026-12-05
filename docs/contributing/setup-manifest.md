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
  of `wrangler.jsonc` because `npm run dev` would resolve every local request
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
  `d1-paced/` when `DR_D1_PACED_BACKUP_ENABLED=true`. `REPO_SESSION_BLOBS` is
  scratch and not exported. The seal cron runs only when
  `ENABLE_PRODUCTION_D1_BACKUPS` and `BACKUP_BENCHMARK_APPROVED` are exactly
  `"true"`.
- **Tokens stay separate:** provisioner token (never a Worker secret),
  control-plane `CLOUDFLARE_API_TOKEN` (source-account D1 Edit; account-wide and
  unscoped by
  [`backup-policy.ts`](../../packages/backup-control-plane/backup-policy.ts)),
  `DRILL_API_TOKEN`, and the app Worker's production-to-DR S3 credentials.
- **Config:** vars for manifest key id and public key, `ACCESS_TEAM_DOMAIN`,
  `ACCESS_APP_AUD`, `ACCESS_ALLOWED_EMAIL`, `DRILL_ACCOUNT_ID`,
  `PRIMARY_WORKER_ORIGIN`; secrets
  `BACKUP_MANIFEST_SIGNING_PRIVATE_KEY_PKCS8_BASE64`, `DRILL_API_TOKEN`,
  `RESTORE_CONFIRM_SECRET`, `DR_RESTORE_SECRET`. Offline CLI restore trusts only
  the checked-in key, identity and baseline registries.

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

Configure these GitHub Actions secrets and variables for workflows:

- `CLOUDFLARE_API_TOKEN` (deploy token: Workers deploy + D1 edit access on the
  correct account for wrangler and `tools/ci` resource ensure; also reused for
  remote AI and Cloudflare API workflows that run with account secrets + package
  workflows. The production deploy never uploads it to a Worker.)
- `CLOUDFLARE_APP_API_TOKEN` (required for production deploys; uploaded to
  `kody-production` and `kody-platform` as their `CLOUDFLARE_API_TOKEN` Worker
  secret. Needs `Account · Email Sending · Edit`, `Account · Artifacts · Edit`,
  `Account · Account Analytics · Read` (Analytics Engine SQL for admin insights
  and usage rollups), and `Account · Queues · Edit` (Artifacts push
  event-subscription lookup and cleanup).)
- `CLOUDFLARE_RUNTIME_API_TOKEN` (required for production deploys; uploaded to
  `kody-runtime` as its `CLOUDFLARE_API_TOKEN` Worker secret. The runtime lane
  executes package capabilities in-process, and the only Cloudflare REST APIs
  those reach are Email Sending (`/email/sending/send`) and Artifacts
  (`/artifacts/namespaces/...`, including repo token minting, which has no
  binding equivalent), so this token needs exactly
  `Account · Email Sending · Edit` and `Account · Artifacts · Edit`. Workers AI,
  Images, Vectorize, D1, and Queues are reached through bindings or are not used
  by the runtime lane.)
- `CLOUDFLARE_STATUS_API_TOKEN` (required for production deploys; uploaded to
  `kody-status` as its `CLOUDFLARE_API_TOKEN` Worker secret for operator alert
  email. Needs only `Account · Email Sending · Edit`.)
- Production deploys fail in a shared `require-worker-tokens` job (before
  jobs/highlight/origin/status mutations) when `CLOUDFLARE_APP_API_TOKEN`,
  `CLOUDFLARE_RUNTIME_API_TOKEN`, or `CLOUDFLARE_STATUS_API_TOKEN` is unset or
  equals `CLOUDFLARE_API_TOKEN`, or when `CLOUDFLARE_API_TOKEN` itself is unset
  (`tools/ci/check-worker-cloudflare-tokens.ts`). There is no fallback to the
  deploy token.
- `CLOUDFLARE_ACCOUNT_ID` (required GitHub Actions **variable** for Cloudflare
  resource provisioning and Email Service)
- `CLOUDFLARE_ZONE_ID` (required GitHub Actions **variable** for the zone that
  owns the user email sending domain; Email Sending event subscriptions require
  both this zone id and the domain)
- `PACKAGE_APP_ZONE_ID` (GitHub Actions production environment **secret** or
  **variable**; Cloudflare zone id for the package-app SaaS zone — production
  `kody.run`. Deploy prefers `secrets.PACKAGE_APP_ZONE_ID`, then
  `vars.PACKAGE_APP_ZONE_ID`. Written into origin and platform Worker vars so
  custom-hostname add/sync/reconcile can call the Custom Hostnames API. Required
  for package-app custom domains.)
- `CLOUDFLARE_CUSTOM_HOSTNAMES_API_TOKEN` (optional GitHub Actions **secret**;
  zone-limited **SSL and Certificates Edit** on the package-app SaaS zone.
  Synced to `kody-production` and `kody-platform` when present. Do not reuse
  `CLOUDFLARE_API_TOKEN`. Required for package-app custom domains.)
- `COOKIE_SECRET` (same format as local)
- `SECRET_STORE_KEY` (same format as local; required for deploys; also sealed
  into the DR bucket via `.github/workflows/dr-escrow.yml` using
  `SECRET_ESCROW_PASSPHRASE` plus `DR_BACKUP_*` S3 credentials — see
  [Disaster recovery](./disaster-recovery.md))
- `APP_BASE_URL` (required GitHub Actions **variable** used by the deployed
  Worker as the fallback public app origin when no request URL is available —
  workflows, password-reset email sender hostname — and written into the
  generated Worker `vars` config before deploy. Request-scoped MCP/app URLs use
  the inbound request origin.)
- `AI_GATEWAY_ID` (optional for production deploys; enables AI Gateway routing
  for Workers AI embeddings and Jev Score. `typesafe/jev` requires this gateway
  to have authentication enabled and Unified Billing credits or BYOK)
- `AI_GATEWAY_ID_PREVIEW` (optional for preview deploys; enables AI Gateway
  routing for Workers AI embeddings and Jev Score; same auth/credits requirement
  for `typesafe/jev`)
- `SENTRY_DSN` (optional; create a JavaScript/Cloudflare project in Sentry and
  paste the DSN; syncs to the Worker as a secret when set in GitHub Actions)
- `YOUTUBE_DATA_API_KEY` (optional origin-only; YouTube Data API key for the
  homepage hero chooser. Unset is fine: origin falls back to public Innertube
  browse. Store as a GitHub Actions secret so production deploy can sync it.)
- `CAPABILITY_REINDEX_SECRET` (strongly recommended for production; optional
  locally and for previews; authenticates post-deploy maintenance calls such as
  capability reindex — CI skips those calls when it is unset)
- `JOB_REINDEX_SECRET` (optional; authenticates
  `POST /__maintenance/reindex-jobs` for a jobs-only Vectorize rebuild.
  Production deploys do not require it — job vectors upsert on write.)
- `DR_BACKUP_ACCOUNT_ID` / `DR_BACKUP_BUCKET_NAME` / `DR_BACKUP_ACCESS_KEY_ID` /
  `DR_BACKUP_SECRET_ACCESS_KEY` (production DR staging into the DR bucket; also
  used by `.github/workflows/dr-escrow.yml`. `DR_BACKUP_ACCOUNT_ID` is also the
  Cloudflare account id for control-plane deploys. Pair with Worker var
  `DR_EXPORT_ENABLED=true` only after enablement — see
  [Disaster recovery](./disaster-recovery.md))
- `DR_DEPLOY_TOKEN` (DR-account API token for `deploy-backup-control-plane` in
  `.github/workflows/deploy.yml`. Needs Workers Scripts Edit/Read, Account
  Workers Scripts Edit, and Workflows Edit on the DR account only — keep
  separate from production `CLOUDFLARE_API_TOKEN`)
- `DR_RESTORE_SECRET` (shared bearer for control-plane →
  `POST /__maintenance/dr-restore`)
- `SECRET_ESCROW_PASSPHRASE` (operator passphrase for sealing `SECRET_STORE_KEY`
  into `escrow/secret-store-key.v1.json`; keep the same value in the personal
  password manager)
- `OAUTH_GITHUB_CLIENT_ID` / `OAUTH_GITHUB_CLIENT_SECRET`,
  `OAUTH_GOOGLE_CLIENT_ID` / `OAUTH_GOOGLE_CLIENT_SECRET`, `OAUTH_X_CLIENT_ID` /
  `OAUTH_X_CLIENT_SECRET`, `OAUTH_DISCORD_CLIENT_ID` /
  `OAUTH_DISCORD_CLIENT_SECRET` (optional; social login provider app
  credentials. The production deploy workflow syncs them to the Worker as the
  unprefixed `GITHUB_CLIENT_ID`-style secrets — the `OAUTH_` prefix exists
  because GitHub Actions reserves the `GITHUB_*` secret namespace. See
  `docs/contributing/social-login.md` for provider app setup.)
- `DISCORD_BOT_TOKEN` / `DISCORD_GUILD_ID` / `DISCORD_MEMBER_ROLE_ID` /
  `DISCORD_STANDARD_ROLE_ID` / `DISCORD_PRO_ROLE_ID` (optional; official Kody
  Discord guild join and role sync. Synced to the Worker under the same names.
  The bot needs Create Instant Invite and Manage Roles.)
- `KIT_API_KEY` (optional GitHub / Worker secret; Kit / kit.com API key for
  exist-only lifecycle tagging when the email already exists in Kit. Production
  deploy syncs it when set; without it, account events skip Kit. Preview deploys
  intentionally omit the key so preview/E2E do not write to the production Kit
  audience. Create a Kit API key at
  https://app.kit.com/account_settings/developer_settings and use the same value
  as the Kody user secret `kitApiKey` when convenient.)
- `STRIPE_SECRET_KEY` (optional GitHub / Worker secret; Stripe secret API key
  for account billing. Production deploy syncs it when set. The Standard and Pro
  price ids are public Wrangler vars committed in
  `packages/worker/wrangler.jsonc`, not GitHub secrets.)
- `STRIPE_WEBHOOK_SECRET` (optional GitHub / Worker secret; Stripe endpoint
  signing secret (`whsec_...`) for platform billing webhooks at
  `POST /webhooks/stripe`. Production deploy syncs it when set.)
- `KODY_WEBHOOK_URL_RUN` (optional GitHub **secret**; weekly site-perf workflow
  only. When a `needs-fix` verdict is recorded,
  [`.github/workflows/weekly-site-perf.yml`](../../.github/workflows/weekly-site-perf.yml)
  `POST`s this minted inbound webhook URL for `@kentcdodds/weekly-site-perf`
  webhook `run` (`inputMode: "params"`, `responseMode: "sync"`). The value is
  the Kody user secret `weeklySitePerfWebhookRun`
  (https://kody.codes/@<slug>/-/secrets/user/weeklySitePerfWebhookRun); Kent
  copies it into GitHub. Agents never paste the URL. Not a Worker secret; the
  weekly job skips invoke when this is unset, blank, or not a valid `http(s)`
  URL.)
- `SENTRY_AUTH_TOKEN` (optional GitHub **secret**; Sentry auth token with
  `project:releases` / source map upload permissions — used only by CI to run
  `npm run sentry:upload-sourcemaps` after deploy)
- `NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN` (optional GitHub **secret**; write
  bearer for the Nx HTTP cache worker at `https://nx-cache.kody.codes`. Generate
  with `openssl rand -hex 32`. Production deploy and the dedicated
  `🧊 Nx cache worker` workflow sync it to the worker as `CACHE_ACCESS_TOKEN`.
  Use the same value in Cursor Cloud Agent environments so agent `validate` /
  `test:push` can populate the cache. Same-repo validate (`push`,
  `workflow_dispatch`, and non-fork `pull_request`) uses this write token too.
  Leave unset to run without remote writes.)
- `NX_SELF_HOSTED_REMOTE_CACHE_READ_TOKEN` (optional GitHub **secret**; read
  bearer for the same worker. Generate a second `openssl rand -hex 32` value,
  not the write token. Fork `pull_request` validate jobs set Nx's
  `NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN` from this secret so they can GET
  and cannot PUT. The worker syncs it as `CACHE_READ_TOKEN`. PUT with this token
  returns 403. Leave unset to run fork CI without any Nx cache.)
- **Repository variables** `SENTRY_ORG` and `SENTRY_PROJECT` (optional; Sentry
  organization and project **slugs** for source map upload — same values as in
  the Sentry wizard’s `--org` / `--project` flags)

How to get/set each value:

- `CLOUDFLARE_API_TOKEN`
  - In Cloudflare Dashboard, create an API Token with permissions to deploy
    Workers and edit D1 on the target account. This is the same token to reuse
    for remote AI and Cloudflare API workflows that run with account secrets and
    saved packages; when you do, also include the product permissions needed for
    those APIs.
  - In GitHub: `Settings` → `Secrets and variables` → `Actions` →
    `New repository secret`.
- `COOKIE_SECRET`
  - Generate locally: `openssl rand -hex 32`
  - Store the exact value as a repository secret in GitHub Actions.
- `APP_BASE_URL` (optional)
  - Use your production app URL (for example `https://kody.codes`) as the
    fallback public origin for workflows and password-reset email.
  - Add it when password reset email should send; the sender is
    `kody@<system email domain>` (the `SYSTEM_EMAIL_DOMAIN` override when set,
    otherwise the `APP_BASE_URL` hostname), so verify that sender/domain in
    Cloudflare Email Service.
  - It also lets deploy-time health/version checks use a fixed URL.
  - Production CI writes this into the generated Wrangler `vars` config before
    deploy, rather than syncing it as a Worker secret.
  - Request-scoped MCP/app URLs use the inbound request origin so OAuth resource
    metadata matches the host the client connected to.
  - Do not also upload `APP_BASE_URL` through `wrangler secret bulk` or pass it
    as a deploy-time `--var`, because Wrangler treats that as a conflicting
    binding name.
- `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_ZONE_ID`
  - Copy both identifiers from the Cloudflare dashboard overview for the
    production zone.
  - In GitHub: **Settings → Secrets and variables → Actions → Variables**, add
    each under its exact name.
- `USER_EMAIL_DOMAIN` (optional GitHub Actions **variable**; overrides
  `inbox.<APP_BASE_URL hostname>` for user inboxes, outbound senders, and the
  user-inbox Email Sending event subscription).
  - In GitHub: **Settings → Secrets and variables → Actions → Variables**, add
    it only when the production user email domain differs from the default.
  - Production also commits `USER_EMAIL_DOMAIN=inbox.kody.codes` (and
    `SYSTEM_EMAIL_DOMAIN=kody.codes`) in `packages/worker/wrangler.jsonc` so the
    email domains can never silently rederive from `APP_BASE_URL`; the deploy
    tooling reads the same committed pins and reconciles Email Sending event
    subscriptions for both domains when they differ. Optional
    `LEGACY_USER_EMAIL_DOMAINS` / `LEGACY_SYSTEM_EMAIL_DOMAINS` accept inbound
    mail to additional addresses on the same inboxes; production leaves those
    lists unset.
- `APP_LEGACY_HOSTS` / `APP_LEGACY_REDIRECT` (optional GitHub Actions
  **variables** for dual-served app hosts; see
  [environment-variables.md](./environment-variables.md#app-origin-and-domain-migration)).
  - `APP_LEGACY_HOSTS` lists additional app hostnames (comma-separated) that
    stay attached to the Worker as custom domains and are dual-served.
    Production leaves this unset.
  - `APP_LEGACY_REDIRECT=true` enables 308 redirects for browser GET/HEAD
    navigation from those hosts to the canonical origin; protocol surfaces
    (`/mcp`, OAuth, well-known, auth callbacks, webhooks, health) always keep
    serving directly.
- `PACKAGE_APP_LEGACY_HOSTS` / `PACKAGE_APP_LEGACY_REDIRECT` — package-app
  dual-serve; see
  [environment-variables.md](./environment-variables.md#hosted-package-app-origin).
  Production leaves both unset.
- `AI_GATEWAY_ID`
  - Create a Cloudflare AI Gateway in the dashboard and copy its production
    gateway ID. The Worker uses this for Workers AI embedding and Jev Score
    calls when set. Embeddings call Workers AI directly when unset;
    `typesafe/jev` cannot — ranked-search Jev Score requires this gateway.
    Enable authentication on the gateway and keep Unified Billing credits (or
    provide BYOK). Authentication off yields HTTP 403; zero credits yields
    HTTP 402.
  - Store that value as the production GitHub Actions secret.
- `AI_GATEWAY_ID_PREVIEW`
  - Create a separate Cloudflare AI Gateway for previews and copy its gateway
    ID.
  - Store that value as the preview GitHub Actions secret so preview deploys
    sync a different worker secret than production.
- `KODY_WEBHOOK_URL_RUN` (optional)
  - Minted inbound webhook URL for `@kentcdodds/weekly-site-perf` webhook `run`.
  - Kent copies the value from the Kody user secret `weeklySitePerfWebhookRun`
    at https://kody.codes/@<slug>/-/secrets/user/weeklySitePerfWebhookRun into
    the GitHub Actions repository secret `KODY_WEBHOOK_URL_RUN`. Agents never
    paste the URL.
  - The weekly workflow uses this secret only to invoke that package; it is not
    synced to the Worker. Rotate with `webhookUrlRotate`, then update both the
    Kody user secret and this GitHub secret.
- `SENTRY_DSN` (optional)
  - In Sentry: create a project, copy the DSN, and add it as the repository
    secret `SENTRY_DSN`. Production and preview deploy workflows sync it with
    `sync-worker-secrets.ts` when the secret is present.
- `SENTRY_AUTH_TOKEN` (optional)
  - In Sentry: **Settings → Auth Tokens** (or Organization settings), create a
    token that can upload releases/source maps, and store it as the
    `SENTRY_AUTH_TOKEN` repository secret.
- `NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN` (optional)
  - Generate locally: `openssl rand -hex 32`
  - Store the exact value as the repository secret
    `NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN`, and use the same value in Cursor
    Cloud Agent environments (write token). Production deploy and the dedicated
    `🧊 Nx cache worker` workflow sync it to the `kody-nx-cache` Worker as
    `CACHE_ACCESS_TOKEN`. After rotating the GitHub secret, run that workflow on
    `main` so the worker secret matches. Same-repo validate presents this write
    token to Nx.
- `NX_SELF_HOSTED_REMOTE_CACHE_READ_TOKEN` (optional)
  - Generate a second `openssl rand -hex 32` value. Store it as the repository
    secret `NX_SELF_HOSTED_REMOTE_CACHE_READ_TOKEN` only. Do not put this value
    on Cloud Agent environments. The same deploy workflow syncs it as
    `CACHE_READ_TOKEN`. After adding or rotating the GitHub secret, run that
    workflow on `main` so the worker secret matches. Fork `pull_request`
    validate uses this token so a fork cannot PUT.
- `SENTRY_ORG` / `SENTRY_PROJECT` (optional)
  - In GitHub: **Settings → Secrets and variables → Actions → Variables**, add
    `SENTRY_ORG` and `SENTRY_PROJECT` with your Sentry slugs (for example from
    `npx @sentry/wizard@latest -i sourcemaps`).
- `CAPABILITY_REINDEX_SECRET` (strongly recommended for production; optional
  locally and for previews)
  - Generate a long random secret (for example `openssl rand -hex 32`), store it
    as the repository secret `CAPABILITY_REINDEX_SECRET`, and let the deploy
    workflow sync it to the Worker. After each production deploy, CI POSTs
    `{ "phases": ["capabilities"] }` to `/__maintenance/reindex-capabilities`
    with `Authorization: Bearer …` and loops on the returned `cursor` until
    `complete` is true (each POST is bounded to about 70 seconds; CI follows the
    cursor for up to 8 sweeps), refreshing builtin capability embeddings.
    User-owned memory, job, and saved-package vectors upsert on write. Unchanged
    embed text and Vectorize metadata (same model, dimensions, and fingerprint
    version) skip embed and Vectorize upsert. For a full rebuild after changing
    the embedding model, pooling, or Vectorize index dimensions, POST
    `{ "force": true }` without `phases` and follow the same cursor loop so
    existing rows are rebuilt with compatible vectors. Pooling is not part of
    the fingerprint, so a pooling-only change also needs `force` (or a
    `vectorEmbedFingerprintVersion` bump). After Vectorize data loss, `force` is
    required so restored D1 fingerprints cannot skip an empty index. Local
    environments can omit it; production CI skips reindex and origin-only
    execute-smoke when the secret is unset. Preview deploys generate a random
    per-deploy value and run the builtin reindex against the per-preview index.
- `JOB_REINDEX_SECRET` (optional; jobs-only reindex)
  - Bearer token for `POST /__maintenance/reindex-jobs`. Generate and sync the
    same way as `CAPABILITY_REINDEX_SECRET` only if you want the jobs-only
    maintenance endpoint. Production deploys do not require it; job vectors
    upsert on write. Local and preview can omit it.

Preview deploys for pull requests create an app Worker per PR named
`<app-name>-pr-<number>` (for kody: `kody-pr-123`), sibling platform, runtime,
and jobs Workers (`…-platform`, `…-runtime`, `…-jobs`), plus one Worker per mock
service named `<app-name>-pr-<number>-mock-<service>`. The same
`CLOUDFLARE_API_TOKEN` must be able to create/update and delete those Workers.
