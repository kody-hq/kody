# Storage services

[Data storage overview](./index.md)

## D1 (`APP_DB`)

Relational app data lives in D1.

TEXT `user_id` (and `owner_user_id`) columns hold an `OwnerId`: the org that
owns the row, either a team org or a personal org. Legacy personal orgs reuse
the person's `stable_user_id` as their id; newer personal orgs get a distinct id
recorded on `users.personal_org_id`. The column names stay as they are. Columns
that record who acted hold a `PersonId`. Both types come from
`@kody-internal/shared/owner-person-ids.ts`; see
[decision 0060](../../decisions/0060-owner-and-person-ids.md).

The schema is defined by migrations in `packages/worker/migrations/`:

- `users`: login identity and password hash, plus the persisted stable MCP
  `userId` (`stable_user_id`, with a NOT NULL unique index in
  `0001-squashed-init.sql`). Signup mints it as 32 random bytes in hex
  (`mintPersonId`); it is opaque, never derived from the email, and never
  reminted. Accounts created before random minting carry SHA-256 of their signup
  email, so a stored id can reveal or confirm an email address: never expose
  stable ids publicly, and never recompute one from an email. Emails are claims
  on that identity (`user_email_claims`): changing email keeps the previous
  verified address claimed so it cannot open a second account until the owner
  re-verifies and releases it. A released address can sign up as a new account
  with its own new random id. Email change requires a verified current address
  (`users.email_verified_at` is non-null). A former-email claim collision at
  signup is a controlled 409 (`former_email_claimed`) that does not leak the
  account's current email. Only `users.email` and active `user_email_claims`
  rows reserve an address; a legacy email-hash id reserves nothing. Optional
  community profile fields are `display_name`, `bio`, and `profile_visibility`
  (default `public`). `experiments_opt_in` is the account preference for the
  feature-flag `experiments_opt_in` audience, edited at `/account/experiments`.
  Every `users` row is a person account. First-touch marketing columns (`utm_*`,
  `first_touch_landing_path`, `first_touch_referrer`) store signup attribution
  when present. Activation and return columns (`first_mcp_connected_at`,
  `first_execute_at`, `first_search_at`, `first_saved_package_at`,
  `first_secret_at`, `first_integration_at`, `first_job_at`, `mcp_client_name`,
  `last_active_at`) support product metrics; email verification delivery columns
  track the latest transactional verify-mail outcome. `notification_preferences`
  holds each person's per-kind, per-channel notification choices, and
  `browser_push_subscriptions` their web push browsers. Billing, Stripe, gift,
  and referral-overlay columns live on the person's personal `orgs` row (see
  `orgs` below and [Entitlements](../entitlements.md)). Pre-signup attribution
  lives in two one-week first-party cookies: the first-touch-wins
  `kody_first_touch` (UTMs, landing path, referrer; the browser writes it,
  signup reads it server-side and clears it) and the last-wins `kody_ref`
  referral cookie. `referrals` stores the attribution row from signup or early
  personal billing (`referrer_org_id`: the personal or team org the link
  credits; `referee_stable_user_id`) and the invoice-gated reward ledger
  (`status`, `reward_invoice_id`, held invoice fields while email is
  unverified). See [Entitlements](../entitlements.md#referral-pro-credit). The
  `d1_storage_reconciliation` lane sweeps live owners (personal orgs by
  `users.stable_user_id` and team orgs by `orgs.id`) in one keyset from the
  platform-owned `d1_storage_reconcile_cursor` singleton. UserMeter
  `storage_bytes_state` (schema v4) drives storage-byte enforcement; see
  [Entitlements](../entitlements.md#usermeter). Inbound email routing does not
  reverse-resolve stable ids — it uses the indexed username lookup
  (`findPublicUserIdentityByUsername`) on the RFC 5233 base local
  (`resolveInboundMailboxRoute`). Plus-tags on user inbox hosts are aliases for
  that username, including tags that spell a reserved system local. Contextless
  paths resolve stable ids with one indexed point read on `users.stable_user_id`
  (for example `findUserAccountByStableUserId`). Person accounts that stay
  unverified for seven days (`email_verified_at` is null, no `oauth_connections`
  row) are deleted by the hourly `unverified_account_purge` lane through the
  inventory-driven account-deletion path, which releases the username,
  `{username}.kody.run` subdomain, `{username}@` mail local, and
  `stable_user_id`. Each candidate is claimed with an atomic `UPDATE` that
  restamps `deleting_at` only while that eligibility still holds. Once claimed,
  email verification and social-login reclaim refuse the fenced row, so the
  account cannot become eligible again. A claim-created fence is released only
  on pre-cleanup failures (active writers or inventory); a partial-cleanup
  failure leaves the fence for retry. Never-attempted rows are processed before
  retries, and in-backoff fences are skipped.
- `orgs` (`0086-teams-orgs-tables.sql`, `0087-teams-soft-delete-columns.sql`,
  `0088-teams-actor-columns.sql`, `0089-teams-orgs-backfill.sql`): one row per
  org. Personal orgs reuse `users.stable_user_id` as `orgs.id`. Billing,
  profile, gift, and budget columns live on the org row. Soft-delete and actor
  columns exist on the row. See
  [decision 0063](../../decisions/0063-teams-expand-orgs.md).
  `profile_visibility` (`public` default | `private`) decides whether a team
  org's `/@slug` page and avatar are visible outside the org (set at create and
  in org Settings / `orgUpdate`); personal orgs follow
  `users.profile_visibility` instead
  ([decision 0088](../../decisions/0088-public-team-org-pages.md)).
  `usage_warnings_enabled` (0234, default 1) gates the 80% / 100% usage emails
  and the execute usage heads-up for personal and team orgs (`orgUpdate`
  `usage_warnings`).
- `handles` (0086): the username namespace. Handles are permanent (no username
  or org slug renames); rows left by pre-rule renames stay reserved.
- `org_memberships` (0086): `(org_id, user_id)` with role `owner`, `admin`,
  `member`, or `billing` (`admin` since 0261). Signup writes the person as Owner
  of their personal org.
- `platform_feedback`: attributed, user-approved Kody feedback and admin triage
  state. Submitter identity remains on the row; optional reviewer attribution is
  cleared if that admin account is deleted. Open and triaged rows remain until
  they are resolved, dismissed, or the submitting account is deleted. Resolved
  and dismissed rows are pruned 365 days after `updated_at`; submitter deletion
  removes any remaining rows.
- Package access uses org grants and Owner memberships. There is no
  `package_scope_grants`, `package_share_grants`, or `username_redirects` table.
  Reserved old handles live in `handles`.
- `password_resets`: hashed reset tokens with expiry and foreign key to users
- `guest_accounts`: Try it out person plus personal org. `claim_code` is a
  SHA-256 lookup hash; `claim_code_encrypted` is the sealed plaintext (purpose
  `guest-claim-code`). Lookup hashes the presented code; display opens the seal.
  A successful claim clears the ciphertext.
- Workflow, activation, and package-success state lives in dedicated RunLog
  tables; D1 has no corresponding projection tables (see
  [Run records](../run-records.md)).
- There is no `jobs` table in `APP_DB` — it lives in the jobs worker's `JOBS_DB`
  (see [D1 (`JOBS_DB`)](#d1-jobs_db)). `JOBS_DB` has no `archived_job_artifacts`
  table.
- There is no `repo_sessions` table in `APP_DB`. The catalog lives in the
  per-user `RepoSessionIndex` Durable Object. D1 keeps only the thin
  `repo_session_due_owners` hint and the platform-owned
  `repo_session_storage_bucket_cursor`.
- `entity_sources`: durable mapping from user-facing entities (`package` or
  `repo`) to Artifacts repos and their latest published commit (packages only;
  plain repos are live-at-HEAD without a publish pointer)
- `user_repos`: plain-repo discovery metadata (`name`, optional `description`);
  one row per user-owned plain repo, keyed by `entity_sources.entity_id` when
  `entity_kind = 'repo'`
- `saved_packages`: package metadata/search projection derived from published
  `package.json` source, plus a user-scoped `hidden` flag (0/1) that excludes
  the package from default ranked search while leaving list/get/execute paths
  intact, `is_private` (0/1) for repo visibility (default private; not
  `package.json#private`) used by public-profile catalog filters, `locked_at`
  (nullable ISO timestamp) that blocks agent and reconcile promotion of
  `published_commit` until the owner approves a specific commit in the account
  UI, and `has_skills` (0/1) set at publish when the package ships one or more
  `skills/<name>/SKILL.md` trees (Skills-over-MCP index lookup)
- `mcp_event_subscriptions` (`0083-mcp-event-subscriptions.sql`): user-owned MCP
  Events webhook subscriptions (event name, callback URL, encrypted `whsec_`
  secrets). Deleted and exported with the account; secret columns are redacted
  from export. See [MCP Events](../../../guides/mcp-events.md),
  [0059](../../decisions/0059-mcp-events-extension-behind-flag.md), and
  [0087](../../decisions/0087-mcp-events-no-client-declaration.md).
- `community_listings`, `community_forks`, `community_ratings`,
  `community_reports`, `community_bans`: public package listings and moderation
  (see [Public packages](../../community-packages.md)). `community_forks` rows
  for a saved package are removed on package delete (`packageDelete` / account
  package delete) and by D1 `AFTER DELETE` triggers on `saved_packages` and
  `entity_sources` (`0061-community-forks-package-delete-cascade.sql`). Inert
  forks keep an `entity_sources` row and no `saved_packages` row, so a foreign
  key from `forked_package_id` cannot be declared.
- Package-keyed rows that mean nothing once the package is gone (`enablements`,
  `webhook_endpoints`, `webhook_apply_destination_grants`,
  `webhook_apply_destination_pending`, `package_git_write_minters`,
  `credential_mapping_proposals`, `package_app_capability_allowances`,
  `saved_package_search_index_debt`) are deleted by the
  `package_dependents_delete_on_saved_package_delete` `AFTER DELETE` trigger on
  `saved_packages` (`0356-package-delete-dependent-rows.sql`), so every hard
  delete (`packageDelete`, account delete, soft-delete purge) removes them in
  the same statement. Soft-deleted packages keep them until the purge.
- `community_activity_events`: stored `listing_published` / `listing_updated`
  profile activity events (`actor_user_id` + `listing_id`); public forks are
  derived at read time from `community_forks`
- `secret_buckets`: encrypted-secret ownership buckets scoped to `user`,
  `package`, or `session`. Package buckets bind directly to `saved_packages.id`;
  package runtimes may use their own package secrets. `secretList` can list
  caller-owned package-bucket metadata (with `package_id`) from execute without
  a package runtime binding; resolve, fetch placeholders, and mounts still
  require package context. Search ranks user-scoped secret references only. User
  secrets are auto-granted for read/use to self-authored packages (no
  `community_forks` row for that `saved_packages.id` + `userId`) and adopted
  forks (`community_forks.adopted_at`, set only by the signed-in owner on the
  package settings page). Packages from another org (including `@kody`) run only
  after `communityFork` copies them into the caller's org. Unadopted community
  forks (`community_forks.forked_package_id`, indexed in the squashed baseline)
  still require an explicit `allowed_packages` grant on every package read path.
  Updating or deleting a user secret from package code (`secretSet` /
  `secretDelete`) always requires that grant, regardless of fork or adoption
  state. Official OAuth token rotation persists host-side and does not use that
  write grant. Host allowlists (`secret_entries.allowed_hosts`) stay a separate
  gate and are never implied by authorship or adoption.
- `user_oauth_apps` (`0001-squashed-init.sql`): per-user OAuth app rows keyed by
  `(user_id, slug)`. Holds shared client id, client-secret ciphertext, provider
  endpoints, and flow options. See [OAuth integrations](../integrations.md).
- `platform_oauth_apps` (`0004-platform-oauth-apps.sql`): operator-provisioned
  built-in OAuth apps. Global operator config with **no `user_id`** (like
  feature flags, not user data). Keyed by `slug`; holds the inline non-secret
  `client_id`, provider endpoints, flow options, the allowed/default scope menu,
  `required_hosts_json`, `enabled` (hard kill), and `visibility`
  (`0075-platform-oauth-app-visibility.sql`; `draft` | `published`, default
  `draft`). Only enabled + published apps are discoverable and accept new
  connects; draft apps keep serving existing connections.
  `client_secret_encrypted` is the one credential ciphertext stored outside
  `secret_entries` (AES-GCM with a dedicated purpose, so no credential reference
  can name it); `getPlatformOauthAppClientSecret` in
  `packages/worker/src/integrations/platform-apps.ts` is its only decrypt
  accessor. `logo_key` / `logo_content_type`
  (`0005-platform-oauth-app-logos.sql`) point at an operator-owned provider logo
  asset in the `COMMUNITY_ASSETS` R2 bucket (content-hashed
  `platform-oauth-app-logos/{slug}/` keys; uploads are fitted to 256px WebP
  before storage). See
  [OAuth integrations](../integrations.md#platform-built-in-oauth-apps).
- `platform_provider_marks` (`0035-platform-provider-marks.sql`): operator-owned
  brand marks for saved integrations, keyed by `slug`, with no `user_id`.
  `aliases_json` holds extra provider keys and authorize hosts. `logo_key` /
  `logo_content_type` point at a fitted WebP in `COMMUNITY_ASSETS` under
  `platform-provider-marks/{slug}/`. Display uses these after an explicit upload
  and before auto-favicon. See
  [OAuth integrations](../integrations.md#provider-logos).
- `user_integrations` (squashed baseline, rebuilt by
  `0004-platform-oauth-apps.sql`): per-user OAuth connections keyed by
  `(user_id, name)`. Exactly one of nullable `app_slug` (composite FK
  `(user_id, app_slug) → user_oauth_apps(user_id, slug)`) or nullable
  `platform_app_slug` (FK to `platform_oauth_apps(slug)`) is set, enforced by a
  `CHECK` constraint; both FKs use `ON DELETE RESTRICT`. Holds `scopes_json`,
  `required_hosts_json`, `usage_mode` / `allowed_packages_json`, and access /
  refresh token ciphertext. The non-secret `client_id` is stored inline on the
  owning app row. `0202-integration-app-owner.sql` rebuilds the table to add
  nullable `app_owner_id`, the org whose app the connection uses. The app FK is
  `(app_owner_id, app_slug) → user_oauth_apps(user_id, slug)`. User-lane rows
  set `app_owner_id = user_id`. A row whose `app_owner_id` differs from
  `user_id` is a member's personal connection pinned to that org (ADR 0068
  amendment 2026-10-29): tokens live with the member's personal org, the client
  secret with the org's app. Deleting the org's app or the member leaving wipes
  those rows; org transfer rewrites `app_owner_id` with the apps. Team-org soft
  delete wipes and revokes them (`wipePinnedConnectionsForOrg`, reason
  `org_deleted`) before tombstoning the apps; restore does not bring them back.
  Hard purge runs the same wipe, then the `user_integrations_pinned_to_org_apps`
  target in `account/data-targets.ts` (inside `appliesToOrgHardPurge`) deletes
  any row the wipe cannot see, before `user_oauth_apps`, so the
  `ON DELETE RESTRICT` app FK never blocks the purge.

App access pattern:

- `packages/worker/src/db.ts` defines shared `remix/data-table` table metadata
  and creates a D1-backed database runtime via
  `packages/worker/src/d1-data-table-adapter.ts`
- Database row validation and API payload parsing use `remix/data-schema`
- app handlers and the mock Resend worker perform CRUD/query operations through
  `remix/data-table` (including `findOne`, `create`, `update`, `deleteMany`, and
  `count`)

## D1 (`JOBS_DB`)

Job schedule metadata lives in the dedicated `kody-jobs` D1 database bound as
`JOBS_DB` on the jobs worker (`packages/jobs-worker/`), not in `APP_DB`. Schema:
`packages/jobs-worker/migrations/`. The main worker reaches it only through the
`JOBS` service binding (`JobsService`). See
[ADR 0016](../../decisions/0016-mono-worker-extraction.md) and the
[jobs worker migration runbook](../jobs-worker-migration-runbook.md).

- `jobs`: persisted package job metadata, caller context, schedule state,
  package source pointers, and optional `expires_at` (UTC ISO; when reached the
  scheduler skips the job and auto-disables it with `enabled = 0`). After a
  recurring run, the scheduler also turns the job off and emails the org owners
  when it cannot compute the next run. Every row id is a `package-job:` id
  (asserted by migration `0004`, ADR 0032). Rows are created, updated, and
  removed by package publish sync, package deletion, and account deletion;
  `expires_at` stops scheduling only — it does not delete rows. This database
  keeps schedule fields (`next_run_at`, `schedule_json`, …) and `last_run_at` /
  `last_run_status`; terminal run error, duration, and counters for
  observability live in the per-user `RunLog` `job_run_observability` table (see
  [Run records](../run-records.md)).

## Analytics Engine reporting

The role-gated admin insights page reads its 28-day email volume and outbound
delivery-outcome charts from the `EMAIL_EVENTS` Analytics Engine dataset.
Workflow status totals and activation funnel/latency on the same page come from
**bounded, content-free per-user RunLog point reads** (see
[Run records — Admin insights RunLog reads](../run-records.md#admin-insights-runlog-reads)),
not from D1 projection tables. The loader exposes `runLogCompleteness` when that
fanout is partial. Charged sends and receives write one event after entitlement
consumption; persisted `cloudflare-email` provider outcomes write one delivery
event. The layout is `index1 = userId`, `blob1 = event type`,
`blob2 = delivery outcome`, `blob3 = source timestamp`, and `double1 = 1`. Admin
queries return only platform-wide day/outcome counts and weight sampled rows by
`_sample_interval`. When Analytics Engine SQL is unreachable, these two charts
zero-fill while the rest of the page renders. Local development cannot query
Wrangler's emulated Analytics Engine SQL API: both email quota and
delivery-outcome aggregates degrade to empty (with an explicit warning) rather
than falling back to a shared USER email graph.

Mailbox has no mirror/parity telemetry, emitters, or operation registry.

Two D1 reporting projections deliberately remain:

- `usage_rollups` keeps 24 months of per-user monthly aggregates. Analytics
  Engine's account retention is approximately 90 days, so it cannot safely serve
  the 12-month admin trend or preserve the 24-month read model. The hourly
  Analytics Engine recompute and D1 table remain unchanged.
- `user_usage_campaigns` and `user_usage_campaign_sends` store one usage-state
  campaign row per user plus an idempotent send ledger
  (`UNIQUE(user_id, state, send_index)`), plus `first_activated_at` /
  `advocate_sent_at` and a partial unique index that caps
  `advocate_referral_testimonial` at one send forever. The hourly
  `usage_entitlement_alert` lane evaluates verified person accounts and mails
  from `kody@` with the standard transactional template. Seed observations
  persist state without mailing (backfill is out of scope). Activated and Paid
  stay drip-silent except that one-shot advocate mail. LimitAware shares the
  existing entitlement-warning mail. Kit stays exist-only tags. See
  [Usage metering](../usage-metering.md#usage-campaign).
- `agent_package_conversation_uses` records per-user package conversation
  cardinality from MCP `execute` package paths. That path stays on D1 because it
  is latency-sensitive relative to Analytics Engine SQL. A per-user meter
  Durable Object is a possible future home if D1 write contention requires
  another move. MCP server instructions do not read this table.

## KV (`OAUTH_KV`, `BUNDLE_ARTIFACTS_KV`)

- `OAUTH_KV`: `@cloudflare/workers-oauth-provider` state; account deletion
  revokes the user's grants. Outside the provider's `fetch` wrapper (scheduled
  lanes, RPC entrypoints, the platform `MCP` DO, and always on the token
  endpoint) `env.OAUTH_PROVIDER` is undefined, so `oauth-helpers.ts` builds the
  same helpers with `getOAuthApi` and the shared `oauth-provider-options.ts`.
  `oauth-purge.ts` models the provider key layout for the orphan and expiry
  sweep.
- `BUNDLE_ARTIFACTS_KV`: published source snapshots, bundle artifacts, legacy
  listing snapshots, the `platform-settings:v1:reserved-usernames` override, and
  short-lived encrypted refresh-family snapshots
  (`derived-cache:v1:mcp-oauth-refresh-family:` / `-replay:`). Account deletion
  deletes keys derived from D1 source, commit, artifact, listing and package
  ids.

## R2 (`COMMUNITY_ASSETS`, `EMAIL_BLOBS`, `FILE_BLOBS`, `REPO_SESSION_BLOBS`)

Bucket names are `kody-<name>` in production and `{worker}-<name>` per preview
(`tools/ci/preview-resources.ts`); tests simulate the preview name.

**`COMMUNITY_ASSETS`** stores derived 256px WebP icons only (source stays in the
pinned Artifacts commit). The public route reads the active listing, then a
cachified KV descriptor, then streams R2.

- Listing icons: `community-icon:v3/{listingId}/{commit}/asset`. Descriptor keys
  carry the same listing id and commit, so a republish never serves an old icon.
  Unpublish, hard delete and republish prune the listing prefix; package publish
  prunes superseded commits; account deletion also removes `v1/` and `v2/`.
- Repo and package marks: `identity-icon:v1/{repoId}/{commit}/asset` from
  `.kody/icon.png` (then `.kody/icon.{svg,webp,jpg,jpeg}`, root `icon.*`,
  `community-icon.*`, `icons/icon-192.png`).

**`EMAIL_BLOBS`** holds raw MIME (`email-raw:v1:{userId}/{messageId}`) and
outbound attachment bytes; Mailbox stores only keys (`blob-keys.ts`). Inbound:

- Accept up to 25 MiB (`maxSurvivableInboundRawBytes`); only larger mail is a
  permanent SMTP reject. R2 or Mailbox failures stay retryable.
- Mail at or under the plan's `email_message_bytes` cap (256 KiB free, 768 KiB
  paid) is stored as is. Larger mail keeps text and HTML and marks oversized
  parts `unavailable`, so stored MIME stays under the cap.
- UserMeter delivery-id idempotency prevents double charges; the Mailbox ledger
  stabilizes retries. Outbound passes `rawMime: null`. Sender identities accept
  only `verified` rows.

**`FILE_BLOBS`** holds immutable org-file revisions
(`files:v1/{ownerId}/{fileId}/{revisionId}`, checkpoint `{key}/yjs`) unless a
provider stores them in external R2 or S3 (`providerObjectStore`). `FileStore`
owns catalog, manifests, upload intents and quota. Export pages keys through
`section: "r2_object"`; deletion runs `FileStore.purge` (external objects, then
the `FILE_BLOBS` prefix, then catalog).

**`REPO_SESSION_BLOBS`** is RepoSession Workspace scratch above about 1.5 MiB
(`repo-session:{durableObjectId}/`). Artifacts stays the durable source and the
10 MiB per-file limit still applies. `purgeSession` prefix-purges after
`deleteAll`; discard and expiry purge before dropping the catalog row so a
failed delete retries. A missing catalog row is not ownership proof, so cleanup
never wipes on it. Excluded from DR exports and account export.

## Durable Objects (`MCP_OBJECT`)

`MCP` (`packages/worker/src/mcp/index.ts`) serves `/mcp`. It is keyed by MCP
session id; identity arrives on every request in token `props`
(`McpCallerContext.user`), never in the DO id.

## Durable Objects (`JobManager` and `StorageRunner`)

- `JobManager` (jobs worker, one per user): alarm bookkeeping only. Each alarm
  runs at most `maxDueJobsPerAlarm` jobs (oldest `next_run_at` first) and arms a
  near-immediate follow-up while a backlog remains.
- `StorageRunner` (runtime worker, one per storage id): isolated SQLite bound to
  execute, jobs and storage capabilities.
- Job metadata lives in [`JOBS_DB`](#d1-jobs_db); run results live in RunLog.

`user_storage_buckets` inventories StorageRunner buckets and RepoSession
workspaces for the check-only `storage_bytes` estimate (`kind` picks the DO for
`getEstimatedBytes`; `estimated_bytes` caches it; lane
`storage_bucket_estimate_backfill`). Repo-session reconciliation pages
`repo_session_due_owners` with a per-tick budget and
`repo_session_storage_bucket_cursor`. The estimate adds to UserMeter D1 bytes
but is never reserved there.

Package delete clears package buckets first. `adminOrphanPackageStorageCleanup`
(admin, audited) previews leftover `package:<uuid>` buckets and clears them with
`apply: true`; soft-deleted and fork-reserved ids count as present.

## Durable Objects (`UserMeter`)

`USER_METER` (`entitlements/user-meter-do.ts`, migration tag `v21`), one object
per untrimmed stable `userId` (`userMeterDurableObjectName`), schema version
**14** in `user_meter_meta`. Semantics and enforcement:
[entitlements UserMeter](../entitlements.md#usermeter).

| Table                                       | Holds                                                                                                                                                                                                |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `daily_counters`                            | authoritative UTC-day counts for `email_sends_per_day`, `email_receives_per_day`, `execute_unique_workers_per_day`, `outbound_fetches_per_day`, `job_runs_per_day`, `automation_invocations_per_day` |
| `inbound_delivery_claims`                   | delivery-id ledger so Email Routing retries in the 48-hour window cannot double-charge                                                                                                               |
| `storage_bytes_state`                       | authoritative D1 payload bytes (`reserveStorageBytes`, `initializeStorageBytes`, `setStorageBytes` / `reconcileStorageBytes`); never time-pruned                                                     |
| `deletion_state` / `account_write_leases`   | deletion tombstone and all write leases (v8); D1 `account_write_lease_repairs` is the audit log, `users.deleting_at` the permanent gate                                                              |
| `dynamic_worker_days`                       | first-seen Dynamic Worker ids per day for `dynamic_worker_day` events and invoke hit or miss; not exported                                                                                           |
| `execute_call_days`                         | admitted execute calls per day for the usage trend                                                                                                                                                   |
| `budget_spend_state` / `budget_spend_users` | this month's org budget spend in micro-USD                                                                                                                                                           |
| `inbound_mcp_connection_last_used`          | last bearer validation per inbound `clientId`, advanced only when more than five minutes newer; removed on revoke and purge                                                                          |

- Rows older than 14 UTC days (`userMeterDailyCounterRetentionDays`) are pruned
  on every read and write.
- D1 has no daily counter table. A missing `(resource, day)` returns
  `needs_bootstrap`, then `initialize({ count: 0 })` (`INSERT OR IGNORE`). Warm
  paths never read D1. `readDailyTrend` returns one compact RPC; trend tools
  zero-fill and add `usage_rollups` months.
- Deletion: `purge()` (one RPC) keeps an existing tombstone until the D1 user
  row is gone, then origin clears it. Export pages `exportCounters`
  (`user_meter` section) with sanitized `deletionState` and last-used rows on
  page one only.

## Durable Objects (`Mailbox`)

`MAILBOX` (`email/mailbox-do.ts`, `mailbox-*.ts`, client `mailbox-client.ts`,
migration tag `v22`), one object per untrimmed stable `userId`, schema
`mailboxSchemaVersion = 5`. It holds USER email **metadata**; bytes stay in
`EMAIL_BLOBS`.

**Rule: Mailbox plus R2 is the only USER email graph.** Live, scheduled, admin,
export and deletion paths never read or fall back to shared D1 graph tables;
static checks reject production D1 references to USER graph table names. Write
entry points fail closed without the permanent `email_user_graph_authority`
marker (`owner_count`, `frozen_at`, `dropped_at`). Recovery restores Mailbox and
`EMAIL_BLOBS` backups; the historical D1 bookmark is evidence, not a serving
source.

- **Owner binding:** a DO cannot read its own name, so singleton
  `mailbox_owner_identity` persists `ownerId` on first write, rejects
  cross-owner RPCs and validates owner-scoped R2 keys.
- **Tables:** `email_threads`, `email_messages` (`delivery_status` separate from
  `processing_status`), `email_attachments`, `email_delivery_events`,
  `email_outbound_provider_index_repairs`, plus inbound-ledger indexes, effect
  leases, retention state and deletion tombstones (cold objects get full DDL,
  warm ones guarded additive updates).
- **`getMessage`** returns both bodies; `includeTextBody: false` returns
  `textBody: null`.
- **Delete:** `emailMessageDelete` or the `/@<slug>/-/email` action call
  `deleteMessageWithBlobs`, then drop the provider-index row.

### Inbound durability boundary (USER Mailbox authority)

1. Mailbox CAS picks the dedupe winner; UserMeter charges it; Mailbox inserts
   the charged pending snapshot.
2. R2 stores raw MIME.
3. `commitInboundMessageGraph` validates the active storage lease, delivery,
   message and inbox identity and attachment count, and writes thread, message
   and attachments in one SQLite transaction.
4. Mailbox CAS finalizes `received` or `rejected`; effects run under Mailbox
   leases.

Retries and stale reconciliation read Mailbox only. If R2 succeeds but step 3 or
4 fails, Email Routing retries the same delivery id; the commit is idempotent
and the lease stops a stale worker. D1 `email_inbound_due_owners` feeds
scheduled reconciliation (25 owners per tick). `email_delivery_alert_events`
keeps short-lived bounce and complaint signals for burst alerts.

### Outbound and provider index

Outbound writes the graph to Mailbox before submission, then retries terminal
message and event persistence (one transaction) after acceptance. D1
`email_outbound_provider_index` (`(provider, provider_message_id)` to `user_id`,
`message_id`, `inbox_id`) is the only USER graph-adjacent D1 table, with no
graph foreign key. Mailbox `provider_message_id` is authoritative.

- An index failure never requests a resend: the terminal transaction records a
  pending repair, immediate sync clears it, and the Mailbox alarm retries with
  backoff and publishes aggregate health.
- Webhooks (`recordProviderEmailDeliveryEvent`) resolve the index, then load the
  owner Mailbox. Contextless lookups must never enumerate Mailbox objects.
- Export omits the index (`includeInExport: false`); no fleet rebuild exists.
- `system:email` never enters the index (`no-system-provider-links`); runtime
  marker checks stop dedicated work on any provider-linked system row.

### Retention and maintenance

- Alarms enforce `mailboxMessageRetentionDays = 365` and
  `mailboxDeliveryEventRetentionDays = 90`. Blob keys are derived from `ownerId`
  and row ids, and blobs are deleted before rows; a failed blob delete keeps the
  row.
- Each alarm or `runRetentionNow({ ownerId })` handles at most one R2-backed
  message per concurrency gate; SQLite-only cleanup batches 100 rows. Remaining
  work schedules a near-immediate continuation
  (`mailboxRetentionContinuationDelayMs`); an R2 failure sets an hourly
  per-message `retry_at` so it cannot block newer candidates. Write paths never
  postpone an earlier alarm. Results are content-free counts plus
  `blobDeleteFailures` / `expiredRemaining`.
- Admin maintenance is audited and content-free except owner-scoped delete.
  Fleet status covers the authority marker, provider-index structure, pending
  repairs, due owners, alert health and system-email counts.
- Account deletion pages `listBlobReferences`, deletes those keys and the
  defensive owner prefixes, aborts on any warning, then calls `Mailbox.purge()`
  (SQLite and alarm only, never R2). Export uses the `mailbox` section
  (`exportMailbox` / `countMailbox`).

### What stays in D1

- **Operator system inbox:** `system_email_threads`, `_messages`,
  `_attachments`, `_delivery_events` are the only authority for `system:email`.
  It never gets a Mailbox, never falls back to `email_*`, has its own bounded
  caps and blob-first retention, and is excluded from account export and
  deletion (`accountOperatorOwnedD1Surfaces`). System outbound sends are
  unsupported. Admin `status` reports content-free counts and has no parity or
  reconcile action.
- **Low-write email config:** sender identities, inboxes, addresses and sender
  rules.
- **Provider reverse lookup:** `email_outbound_provider_index` (above).

### Package and repo state model

Repos are the durable home for versioned Artifacts source; saved packages are an
explicit extension that adds publish semantics and runtime surfaces. Plain repos
live in `user_repos` with `entity_sources.entity_kind = 'repo'`. Packages add
`saved_packages` plus `entity_sources.entity_kind = 'package'`.

Package and plain-repo state maps onto storage homes as follows:

- **Package source** — Cloudflare Artifacts repos + D1 `entity_sources`
  projections; `package.json` is authoritative.
- **Package config** — D1 and secret rows keyed by the saved package id
  (manifest metadata and package-scoped secrets).
- **Package storage** — StorageRunner bucket
  `package:{encodeURIComponent(packageId)}` via `buildPackageStorageId` /
  `packageStorage()`. Shared durable data and non-secret knobs for every package
  surface.
- **Package jobs** — schedule metadata in `JOBS_DB` `jobs`; run-local scratch in
  `job:package-job:{packageId}:{encodeURIComponent(jobName)}`; shared durable
  data in package storage.
