# Storage services

[Data storage overview](./index.md)

## D1 (`APP_DB`)

Relational app data. Schema: `packages/worker/migrations/`. Owner-scoped reads
of the hottest aggregates go through typed repositories in `src/repos/`
(`users`, `orgs` + `org_memberships`, `saved_packages` + `entity_sources`,
`grants`, and `secret_entries` metadata). Each function takes an `OwnerId` (or a
`PersonId` for people) and applies the soft-delete filter, so a cross-owner id
resolves to null. Account and password flows keep their `remix/data-table`
metadata in `src/db.ts` (D1 adapter `src/d1-data-table-adapter.ts`), and
`remix/data-schema` validates rows and payloads.

**Ids:** Legacy D1 tables use `user_id` / `owner_user_id` for three different
concepts depending on the table: org-owned `OwnerId`, person-keyed `PersonId`,
or an INTEGER foreign key to `users.id`
(`@kody-internal/shared/owner-person-ids.ts`,
[decision 0060](../../decisions/0060-owner-and-person-ids.md)). Legacy personal
orgs reuse `stable_user_id` as `orgs.id` indefinitely; newer ones mint a
distinct `orgs.id` recorded on `users.personal_org_id`
([decision 0063](../../decisions/0063-teams-expand-orgs.md)). New migrations
must not add `user_id`, `owner_user_id`, or `owner_id` columns — use `org_id`
for org ownership, `person_id` for an acting person's `PersonId`, and
`users_rowid` for an INTEGER reference to `users.id` (enforced by
`tools/check-migrations.ts`). Storage key formats stay stable, while existing D1
columns may be renamed in place with `ALTER TABLE ... RENAME COLUMN`.

### People and orgs

- `users` (one row per person):
  - `stable_user_id` is 32 random hex bytes (`mintPersonId`), opaque and never
    reminted. Old accounts hold SHA-256 of their signup email, so never expose
    stable ids and never recompute one from an email. Contextless paths use one
    indexed point read (`findUserAccountByStableUserId`).
  - Emails are claims (`user_email_claims`): a changed-from verified address
    stays claimed until released; a collision at signup is a 409
    `former_email_claimed` that never leaks the current email. Email change
    requires `email_verified_at`. Only `users.email` and active claims reserve
    an address.
  - Profile (`display_name`, `bio`, `profile_visibility` default `public`),
    `experiments_opt_in`, first-touch attribution (`utm_*`,
    `first_touch_landing_path`, `first_touch_referrer`), activation timestamps
    (`first_mcp_connected_at` and siblings, `mcp_client_name`,
    `last_active_at`), verify-mail delivery columns, `notification_preferences`,
    `browser_push_subscriptions` and `app_push_devices`. Billing columns live on
    the personal `orgs` row.
  - Attribution cookies (one week): first-touch-wins `kody_first_touch` and
    last-wins `kody_ref`. `referrals` holds attribution and the invoice-gated
    reward ledger ([referral credit](../entitlements.md#referral-pro-credit)).
  - Inbound mail routes by username (`resolveInboundMailboxRoute` on the RFC
    5233 base local); plus-tags alias that username.
  - `unverified_account_purge` (hourly) deletes accounts unverified for seven
    days with no `oauth_connections` row, releasing username, subdomain, mail
    local and stable id. Each candidate is claimed by an atomic `UPDATE` of
    `deleting_at`; verification and social reclaim refuse the fenced row. Only
    pre-cleanup failures release the fence; never-attempted rows go first.
  - `d1_storage_reconciliation` sweeps personal and team owners by keyset from
    `d1_storage_reconcile_cursor`; UserMeter `storage_bytes_state` enforces.
- `orgs` (0086 to 0089): billing, profile, gift, budget, soft-delete and actor
  columns ([decision 0063](../../decisions/0063-teams-expand-orgs.md)). Team
  `profile_visibility` controls `/@slug` visibility; personal orgs follow
  `users` ([decision 0088](../../decisions/0088-public-team-org-pages.md)).
  `usage_warnings_enabled` (default 1) gates 80% and 100% usage mail.
- `handles`: the permanent username and slug namespace; old handles stay
  reserved (no `username_redirects`).
- `org_memberships`: role `owner`, `admin`, `member` or `billing`; signup makes
  the person Owner of their personal org. Package access uses org grants (no
  `package_scope_grants` or `package_share_grants`).
- `guest_accounts`: `claim_code` is a SHA-256 lookup hash;
  `claim_code_encrypted` (purpose `guest-claim-code`) is cleared on claim.
- `password_resets`: hashed tokens with expiry.
- `platform_feedback`: attributed feedback and triage; resolved and dismissed
  rows prune 365 days after `updated_at`; reviewer attribution clears if that
  admin is deleted.

### Packages and repos

- `entity_sources`: package or repo to Artifacts repo and latest published
  commit (packages only). `user_repos`: plain-repo metadata.
- `saved_packages`: projection of published `package.json`, plus `hidden`
  (excluded from ranked search only), `is_private` (default private; not
  `package.json#private`), `locked_at` (blocks promotion until the owner
  approves a commit) and `has_skills`.
- Community: `community_listings`, `_forks`, `_ratings`, `_reports`, `_bans`
  ([public packages](../../community-packages.md)). Fork rows are removed on
  package delete and by `AFTER DELETE` triggers (0061). Inert forks keep an
  `entity_sources` row without `saved_packages`, so no foreign key is possible.
  `community_activity_events` stores published and updated events; forks are
  derived at read time.
- Package-keyed dependents (`enablements`, `webhook_endpoints`,
  `webhook_apply_destination_grants`, `_pending`, `package_git_write_minters`,
  `credential_mapping_proposals`, `package_app_capability_allowances`,
  `saved_package_search_index_debt`) are deleted by the
  `package_dependents_delete_on_saved_package_delete` trigger (0356) in the same
  statement as any hard delete; soft-deleted packages keep them until purge. The
  [`package_grants_revoke_on_saved_package_delete` trigger](../../../../packages/worker/migrations/0430-grants-package-subject.sql)
  soft-deletes active grants on the deleted package and grants held by it,
  revokes pending `package` and `app` grant invites for it, and bumps the owning
  org's `access_epoch` if it revokes active grants on the package. Grant-only
  org binding
  [counts package or app grants only for live packages in the org](../../../../packages/worker/src/orgs/package-delete-grant-binding.node.test.ts).
- `mcp_event_subscriptions` (0083): MCP Events webhooks with encrypted `whsec_`
  secrets, redacted from export ([MCP Events](../../../guides/mcp-events.md),
  [0059](../../decisions/0059-mcp-events-extension-behind-flag.md),
  [0087](../../decisions/0087-mcp-events-no-client-declaration.md)).
- Not in `APP_DB`: run and activation state (RunLog,
  [run records](../run-records.md)), `jobs` ([`JOBS_DB`](#d1-jobs_db)), and
  `repo_sessions` (the per-user `RepoSessionIndex` DO; D1 keeps only
  `repo_session_due_owners` and `repo_session_storage_bucket_cursor`).

### Secrets and integrations

- `secret_buckets`: scoped to `user`, `package` or `session`; package buckets
  bind to `saved_packages.id`. `secretList` can list caller-owned package bucket
  metadata from execute; resolve, placeholders and mounts need package context.
  - User secrets are auto-granted for read and use to self-authored packages and
    owner-adopted forks (`community_forks.adopted_at`). Other orgs' packages run
    only after `communityFork`; unadopted forks need an explicit
    `allowed_packages` grant on every read path.
  - `secretSet` / `secretDelete` from package code always need that grant.
    Official OAuth rotation persists host-side without it.
  - `secret_entries.allowed_hosts` is a separate gate never implied by
    authorship or adoption.
- `user_oauth_apps`: per-org OAuth apps by `(user_id, slug)` with secret
  ciphertext ([integrations](../integrations.md)).
- `platform_oauth_apps`: operator apps with no `user_id`, keyed by `slug`;
  `enabled` is a hard kill and `visibility` (`draft` default, `published`) gates
  discovery and new connects (drafts keep serving existing ones).
  `client_secret_encrypted` is stored outside `secret_entries`.
  [Host-side token operations use `getPlatformOauthAppClientSecret`; app renames decrypt the secret to re-encrypt it under the new slug](../../../../packages/worker/src/integrations/platform-apps.ts).
  Logos live in `COMMUNITY_ASSETS` under `platform-oauth-app-logos/{slug}/`
  ([built-in apps](../integrations.md#platform-built-in-oauth-apps)).
- `platform_provider_marks`: operator brand marks by `slug` with `aliases_json`;
  shown after explicit upload and before favicon
  ([provider logos](../integrations.md#provider-logos)).
- `user_integrations`: connections by `(user_id, name)` with exactly one of
  `app_slug` or `platform_app_slug` (`CHECK`; both FKs `ON DELETE RESTRICT`),
  scopes, hosts, usage mode and token ciphertext. `app_owner_id` (0202) names
  the org whose app it uses; when it differs from `user_id`, it is a member's
  connection pinned to that org (ADR 0068 amendment): tokens stay personal, the
  client secret stays with the org. App delete or leaving wipes them; transfer
  rewrites `app_owner_id`; soft delete wipes and revokes
  (`wipePinnedConnectionsForOrg`, `org_deleted`) and restore does not return
  them; hard purge also runs target `user_integrations_pinned_to_org_apps`
  before `user_oauth_apps` so the RESTRICT FK never blocks.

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

The hosted admin insights dashboard passes the viewer's ID to
[`adminInsightsGet`](../../../../packages/worker/src/mcp/capabilities/admin/admin-insights-get.ts).
In addition to the caller's admin gate, the handler checks that the supplied ID
belongs to an active site admin before loading the dashboard snapshot. The
[loader](../../../../packages/worker/src/admin/admin-insights-data.ts) gets
28-day email volume and outbound delivery outcomes from the `EMAIL_EVENTS`
Analytics Engine dataset. It reads workflow and job outcomes from the hourly KV
snapshot of bounded, content-free per-user RunLog reads, not directly from
RunLog or D1 projection tables (see
[Admin insights RunLog reads](../run-records.md#admin-insights-runlog-reads)).
The loader exposes `runLogCompleteness`, including whether the snapshot is
partial. Charged sends and receives write one event after entitlement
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
  [Published JSON payloads](../../../../packages/worker/src/package-runtime/published-payload-kv.ts)
  may be stored inline or split across KV keys. The chunk writer writes a
  generation's parts before publishing its manifest at the logical key.
  `readPublishedPayloadStream` opens chunk parts as the stream is pulled. The
  stream reader's optional byte budget rejects an oversized chunk manifest
  before opening any parts; it does not cap inline streams. The JSON reader also
  checks inline payload sizes before parsing and can report byte charges with
  `onReadBytes` so callers can share a budget across reads. A payload that
  exceeds the limit raises `PublishedPayloadLimitError`. Scheduled retention
  uses `createPublishedPayloadOrphanChunkSweep` to reclaim unreferenced
  generations, with a default one-hour grace window measured from when retention
  first observes a generation as unreferenced. A run keeps its KV list cursor in
  memory and saves it once at the end, because KV takes about one write per
  second per key and caches reads. A run deletes at most 100 chunks and reports
  them as `publishedPayloadOrphanChunks` in its `retention-prune` log line.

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

Chat media also uses `FILE_BLOBS`. Each `ChatRoom` owns the chunk index and the
`chat:v1/{ownerId}/{roomId}/` prefix. The org's external file provider applies
only to file revisions. See the [account lifecycle](account-lifecycle.md) for
export visibility and cleanup order.

**`REPO_SESSION_BLOBS`** is RepoSession Workspace scratch above about 1.5 MiB
(`repo-session:{durableObjectId}/`). Artifacts stays the durable source and the
10 MiB per-file limit still applies. `purgeSession` prefix-purges after
`deleteAll`; discard and expiry purge before dropping the catalog row so a
failed delete retries. A missing catalog row is not ownership proof, so cleanup
never wipes on it. Excluded from DR exports and account export.

## Durable Object SQLite migrations

Durable Objects with SQLite storage declare their schema as an ordered list of
`{ id, up }` steps and call `applyDoMigrations(ctx.storage.sql, migrations)`
(`src/durable-object-migrations.ts`) inside `blockConcurrencyWhile`. Applied ids
are recorded in the object's `_migrations` table, so each step runs once.
Objects created before the ledger replay every step once, so steps use
`CREATE ... IF NOT EXISTS` and `addColumnIfMissing`. Append new steps; never
edit a shipped one. `ExecutionContextSessionV1`
(`src/execution-contexts/session-do-migrations.ts`) uses it.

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

[`resolveMailboxSubscriptionEffectFailure`](../../../../packages/worker/src/email/mailbox-inbound-ledger.ts)
gives a subscription's first pre-execution failure an uncounted retry due in 25
seconds, if the effect has not used its fast retry or recorded a counted
attempt. Other failures count toward the three-attempt dead-letter threshold
and, below that threshold, schedule a retry in 15 minutes.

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
