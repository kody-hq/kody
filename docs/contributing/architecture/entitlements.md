# Entitlements (plans and quotas)

Plans set finite resource limits per organization. Every enforcement point calls
one helper and throws one error shape.

- Limits live in [`plans.ts`](../../../packages/worker/universal/plans.ts)
  (`planLimits`, `proCreditsPlanLimits`, `legacyPlanLimits`,
  `maxPlanEmailLimits`). Read numbers there, not here.
- Enforce with `assertWithinEntitlement` or `consumeDailyEntitlement`
  ([how to add one](#how-to-add-an-enforcement-point)); never compose a denial
  message ([error shape](#the-error-shape)).
- Daily counters, storage bytes and deletion write leases are authoritative in
  the per-org [UserMeter](#usermeter) Durable Object.
- Credit-eligible Pro follows include, then [prepaid credits](#prepaid-credits),
  then stop.
- Per-org raises are data ([admin limit overrides](#admin-limit-overrides)),
  never plans. Stripe is in [billing](#billing).

Module: `packages/worker/src/entitlements/` (`service.ts` lookup, cache,
counters and storage reserve; `errors.ts` `EntitlementLimitError`,
`ComputeOverageLimitError` and the message builder;
`second-agent-standard-gift.ts`; `referral-program.ts`) plus
`packages/worker/universal/plans.ts`.

## Plan model

Plans: `free`, `standard`, `pro`, `max`. Every plan has a finite limit for every
resource; no uncapped tier and no env-var backstop.

Under
[the current purchase controls](../decisions/0112-free-plan-closes-purchases.md),
Free carries the limits Pro had, every other plan is floored at Free, and
[the purchase gate](../../../packages/worker/src/billing/paid-purchases.ts)
closes checkout, plan changes, transfers, top-ups and new auto-refill charges.
The billing portal, cancellation, refunds and webhooks serve existing
subscriptions.
[Tests](../../../packages/worker/src/billing/paid-purchases.node.test.ts) cover
the closed gate. Shared test setup opens it for the retained purchase flows.
[File storage](#file-storage) has a separate switch that defaults to off.

**Columns** (all on `orgs`; plan, ladder, Stripe, gift and credit-eligibility
state never live on `users`):

- `orgs.plan` NOT NULL, default `'free'`, CHECK on registered names. The manual
  admin grant. Writers use `resolvePlanWrite` (nullish maps to `free`).
- `orgs.stripe_plan` nullable, Stripe-derived. `parseStripePlanName` rejects
  `max`, retired and unknown names; `max` is manual-only.
- `orgs.entitlement_ladder` `'public' | 'legacy'`, default `'public'`.
- `orgs.stripe_price_id` the granting Stripe price.

A personal org's `orgs.id` is `users.personal_org_id` when set, else
`users.stable_user_id`. Admin tools such as `adminOrgPlanSet` take the resolved
org id; never assume it equals the person id.

**Parsing:** stored reads use strict `parseStoredPlanName` (a value violating
the CHECK throws without echoing it). Untrusted admin/API input uses
`parsePlanName` (typos, unknown and retired names are validation failures).

**Ladder:** `public` is the `/pricing` table. `legacy` keeps the older
Standard/Pro limits (`legacyPlanLimits`) only while the same Stripe subscription
renews unchanged. Cancel, unpaid, plan, price, product or interval change writes
`public`; resubscribing never restores `legacy`. A remaining manual Pro grant
without a paid Stripe tier keeps `legacy` until removed. Free and `max` ignore
the ladder. Unique-worker-day and rows-read numbers are not hard-cut or billed
on `legacy`.

**Effective plan:** `resolveEffectivePlan(manual, stripe)`: manual `max` always
wins; otherwise the higher rank. Unknown or null `stripe_plan` adds nothing.
`getUserEntitlement` returns `{ plan, ladder }` plus seats, credit wallet and
overrides; enforcement resolves limits from that.

**`max`** is the operator ceiling, never sold. Its email caps
(`maxPlanEmailLimits`) stay finite because inbound volume is
attacker-controlled, but dominate every plan, so granting `max` never lowers
email capacity. Its compute caps are runaway caps with at least 2x busy-day
headroom. `outbound_fetches_per_day` on `max` equals the per-seat credits
ceiling (50x the Pro include).

Schema history: `0002-restructure-plan-tiers.sql` (stored `pro` to `standard`,
`partner` to `pro`), `0043`, `0044`, then the orgs backfill.

### Second-agent Pro gift

One 14-day Pro overlay per account when known connected agent ecosystems first
reach two (two Cursor contexts are one ecosystem; unlabeled clients add none).
Names in code say Standard; the overlay uses the retired Pro table without a
credit wallet.

- `orgs.second_agent_standard_gift_granted_at` is write-once. `..._expires_at`
  is set only while the base plan is `free`. Expiry is read-time.
- A paid Kody subscriber gets 14 days as a Stripe customer balance credit
  instead (`second_agent_gift_invoice_credits` lane, idempotency key
  `kody-second-agent-gift-<orgId>`, id stored in
  `orgs.second_agent_gift_invoice_credit_id`). Chosen over moving `trial_end`
  because it changes no subscription dates. If the subscription ended first, the
  Free overlay applies. Manual grants without Stripe get nothing.
- Evaluated by `maybeEvaluateSecondAgentStandardGift` on authorize completion
  and grant-list pages. `describeSecondAgentStandardGift` is the state for email
  and onboarding (`none | active | expired | invoice_credit | already_paid`).

### Referral Pro credit

A qualifying paid invoice on the referee's personal org earns the referee and
the referrer org 30 days each of retired Pro limits. No wallet, no Stripe
change. Applied by `getUserEntitlement` only while the base plan is Free.

#### Referral attribution

`?ref=<handle>` resolves usernames first (personal org), then team org slugs.
Last link wins in the one-week `kody_ref` cookie. Signup writes a pending
`referrals` row. An existing account can claim a referrer within 72 hours of
signup, write-once, and not after a qualifying payment (Stripe `hasMore` counts
as paid). See the
[resolver](../../../packages/worker/src/entitlements/referral-program.ts) and
[tests](../../../packages/worker/src/entitlements/referral-program.node.test.ts).

#### Referral reward checks and stacking

On `invoice.paid` the
[webhook](../../../packages/worker/src/billing/stripe-webhooks.ts) stamps
`orgs.referral_first_paid_at`, then rewards a pending referee. Rejected:
zero-amount, overage, upcoming and subscription-less manual invoices; self or
member referrals; matching normalized emails (plus tags, Gmail dots); matching
Stripe customer ids. The reward waits until the referee and at least one
referrer owner have verified email, and retries on verification or a later
referrer `invoice.paid`. A failed referrer subscription lookup fails the webhook
so Stripe retries.

Credit stacks from the latest of now, existing referral expiry, and the org's
paid period end. No referrer cap. Stored in
`orgs.referral_standard_credit_expires_at`.

## File storage

[Files](../../../packages/worker/src/files/quota.ts) measures retained bytes.
The default is 10 GB per workspace regardless of member count. This allowance
doesn't reset each month. It is separate from the
[application data limit](#d1-payload-storage-bytes--usermeter-authority), which
is 100 GiB on the current Free plan. Buying file space changes neither that
limit nor any of the [monthly safety caps](#monthly-safety-caps). The default
plus active paid storage applies unless an admin sets a workspace limit. An
override replaces the whole allowance. An override or a zero default blocks new
purchases.

Only the [local simulator](../environment-variables.md) enables storage sales.
The planned monthly usage allowance is $10 for new organizations and $15 for
existing ones. Included credits renew each month without rolling over. Usage
draws on them before prepaid credits. Buying space leaves both balances and
auto-refill settings alone. Before opening sales, decide which Files costs count
toward tracked usage so customers never pay twice for the same stored bytes.

With sales enabled, a signed-in owner can add up to 100 units of 100 GB each, or
10 TB. Files uses decimal bytes.
[Checkout](../../../packages/worker/src/billing/file-storage.ts) creates a
dedicated Stripe customer and subscription for the workspace. Both the session
and the subscription use `kody.files.org_id`. Separate prices and metadata keep
storage out of plan cancellations, refunds and credit grants. The
`file_storage_billing` row holds the current checkout, customer, subscription,
price, quantity and paid period. Changing plans or adding members leaves it
alone.

[Reconciliation](../../../packages/worker/src/billing/file-storage-plan.ts)
checks the live Stripe session and subscription on return and on webhook
delivery. A redirect alone never grants space. New space requires a paid
invoice.
[Stripe can wait about an hour to finalize renewal invoices](https://docs.stripe.com/invoicing/integration/automatic-advancement-collection).
While a verified automatic renewal awaits its first payment attempt, the
existing quantity can continue for up to two hours after the previous paid
period. Replays can't extend that window. A failed charge ends it. A new
checkout invalidates the previous link. Concurrent changes use a version check.
For an existing subscription, a five-minute quote binds the workspace, owner,
quantity, subscription, amount and proration date. Kody checks the preview again
before changing the quantity. A decline keeps the previous allowance.

Removing the last unit stops renewal. Owners can resume before the paid period
ends while sales are enabled. When sales are off, owners can still update a
card, reduce a bill or stop renewal. Billing also supports reductions if Files
is off or a bucket is connected. After a reduction, files over the limit remain
available to read, download and delete. Workspace deletion closes open checkouts
and cancels storage. Hard account deletion applies the usual unused-time refund
checks to the separate customer. See
[Stripe setup](../environment-variables.md#stripe-billing).

For cost planning, use
[R2 Standard pricing](https://developers.cloudflare.com/r2/pricing/). At the
announced $0.0185 per GB-month rate, a full 100 GB add-on costs $1.85 per month
to store. The $10 monthly price leaves $8.15 before requests, compute, payment
fees and support. Filling it with twenty 5 GB uploads uses 11,940 part writes
plus 40 multipart starts and completions, about
$0.054 in Class A operations at
list price. A full 10 GB free workspace costs $0.185
per month for bytes at that rate. Count all workspaces, including those owned by
the same person, when estimating the cost of free storage. Many small files and
repeated edits cost more per GB. Check the actual account rate and operation
counts before changing prices.

Track storage after downgrades separately. Trash, retained versions and files
above the new allowance still incur costs. Cancellation doesn't delete files or
start automatic cleanup. An override changes the limit without changing Stripe
charges.

## Prepaid credits

Existing subscriptions on `STRIPE_PRO_PRICE_ID` or `STRIPE_PRO_YEARLY_PRICE_ID`
use `proCreditsPlanLimits`. Retired Standard and Pro prices retain their plan
with the Free floor.

**Eligibility.** `orgs.stripe_credits_eligible` (Stripe refresh writes it when
the price is a configured Pro price) OR `orgs.admin_credits_eligible` (set only
by `adminOrgCreditEligibilitySet`, never by Stripe). `resolveCreditWalletState`
returns `none` unless the effective plan is `pro` and eligible, then `funded`
(balance > 0) or `empty`. Free, retired Standard and `max` are always `none`;
gift, referral, retired and manual Pro are `none` unless admin-eligible.

**Include, credits, stop** ([0051](../decisions/0051-include-credits-stop.md),
org seats in [0065](../decisions/0065-org-seats-and-prepaid-credits.md)). The
subscription is the seat plus a monthly include. Past it, usage runs on credits
until they run out, then stops. Pro at $0 keeps the full include; it never drops
to Free.

- **Stock is not credit-extended.** Credit-eligible Pro always has Max stock and
  concurrency, empty or funded.
- **Rates pool per org.** Execute, outbound, job runs and automation invocations
  (daily and weekly) are counted once per org in UserMeter against the include
  times live paid seats (`countLiveSeats`, min 1).
  `resolveDailyEntitlementWindow` re-reads seats uncached on every counted
  check. Free, `max` and wallet-less Pro ignore seats.
- **Credits ceiling.** A funded wallet raises those fields to
  `creditsUnlockMultiplier` (50) x the pooled include, capped at the `max` daily
  ceilings x seats. `creditsCeilingScalesWithSeats` is the switch.
- **Monthly meters** (Unique worker-days, Durable Object rows read and hosted
  customer-code CPU) past the include debit a funded wallet. At $0,
  `consumeDailyEntitlement` throws `ComputeOverageLimitError` for
  `isPastIncludeStopResource` (execute, job runs, automation) once any meter is
  past this UTC month's include (`resolvePastIncludeStop`), before spending
  daily quota. Usage comes from hourly `usage_rollups`, so the stop can trail by
  about an hour. The stop rechecks the entitlement uncached before throwing.
  Outbound fetches are exempt (they run inside an admitted run). The org budget
  gate runs after the stop.
- **Package apps** have no daily counter. `buildPackageAppWorker` applies
  `assertWithinComputeInclude` through a circuit breaker
  (`package-app-usage-breaker.ts`): closed, it checks after the response (at
  most once per org and visitor per 5 s per isolate); a denial writes a KV deny
  entry for a 10 s cooldown; then one half-open probe per isolate re-checks
  uncached. Threshold `PACKAGE_APP_USAGE_BREAKER_LIMIT_PERCENT` (default 100).
  Refusals are HTTP `429` "Monthly include used up" or socket close
  `include-used-up`; a monthly safety cap stop is `429` or socket close
  `monthly-safety-cap`. An unreadable deny entry checks before serving.
- Email caps and the job interval floor stay on the Pro include and do not scale
  with seats (nor do the monthly includes yet).

Customer copy never says a balance unlocks or lifts limits and never names Max;
SSR and unit tests forbid it. The rate card is in Credits on `/@<slug>/-/usage`.

**Debits.** `runCreditDebits`
([credit-debits.ts](../../../packages/worker/src/billing/credit-debits.ts)) runs
in the `usage_aggregation` lane after rollups, for the prior and current UTC
month, over every wallet holder plus active gift or referral overlays (a missing
wallet is backfilled with `INSERT OR IGNORE`, #2642). Per meter
(`creditDebitMeters`), billable units are usage above the include;
`credit_debit_progress` records units handled. Funded wallets pay the cost delta
(`creditDebitCostMicroUsd`, about 2x Cloudflare list). Unfunded wallets advance
progress without charge, so a later top-up never back-charges; a newly funded
wallet also advances to the current rollups. Ledger ids are deterministic, so an
overlapping run rolls back instead of double-charging. `credit_debit_cursor`
keeps the bounded sweep's keyset position. Only `customer_code_cpu_ms` counts
toward CPU debits ($0.04 per million CPU-ms). Platform and capability proxy CPU,
local CPU, DO duration, RunLog rows and email are never debited. Nobody is
invoiced for overage. See
[ADR 0109](../decisions/0109-bill-customer-code-cpu.md).

**Chat attachments.**
[UserMeter's Chat usage table](../../../packages/worker/src/billing/chat-usage.ts)
records successful chunk reads and writes, daily peak stored bytes, and the
closing balance. It retains the current and prior UTC months plus the last
earlier closing balance. Charge calculation fills idle days from the last
closing balance without writing daily rows.
[Chat rates](../../guides/credits-and-usage.md#chat-attachments) apply to the
monthly total, rounded down to whole microdollars. The same sweep appends
[`chat_r2` settlement](../../../packages/worker/src/billing/chat-charges.ts) to
each month's compute debit batch. The progress row stores cumulative cost; the
Chat wallet update requires the batch to advance from its expected starting
point. The
[shared wallet update](../../../packages/worker/src/billing/credit-debit-statement.ts)
checks that the org is live, its entitlement inputs still match, and the balance
is positive before debiting. A prior month that exhausts the wallet leaves the
next month uncharged.

The [wallet baseline](../../../packages/worker/src/billing/credit-wallet.ts)
accounts for earlier usage before an empty wallet is funded or a wallet becomes
eligible, including through delayed welcome credits. A Pro gift or referral
applies that baseline when it unlocks a wallet from Free, not when it extends an
active overlay. Monthly Credits totals sum committed Chat debits across the full
UTC month independently of the ten recent ledger rows. Chat charges stay at org
level.

**Org budgets.** One Analytics Engine query supplies the monthly totals and each
member's and automation's share of those totals. The sweep splits each meter's
committed debits separately. The debit id ends in the starting past-include
unit. Together with the ledger's unit count, it identifies the paid interval.
All usage advances the org's shared include, but forgiven units carry no budget
spend. A day with both paid and forgiven overage needs hourly shares. When
funding changes within an hour, the sweep uses event order to keep earlier
forgiven work out of later charges. If the order is ambiguous or the sample
falls short of the last paid unit, UserMeter retains that meter’s last verified
shares. It adds them to the verified spend on the other meters before raising
the member and automation counters. A complete replay replaces all estimates.
UserMeter stores the split and live counters in one transaction. Its
`budget_spend_by_meter` table resets each UTC month (schema v18).

**Settlement.** The return handler and `checkout.session.completed` webhook can
still settle completed top-ups through
[`applyCreditTopUpFromCheckoutSession`](../../../packages/worker/src/billing/credit-top-ups.ts).
[Auto-refill](../../../packages/worker/src/billing/credit-auto-refill.ts) can
reconcile a successful charge missing its ledger entry.

**Admin grants.** `adminOrgCreditGrant` (and the Credits panel on
`/admin/orgs/$orgSlug`) adds house credit with a required reason, a ledger row
and an admin audit event. Optional `idempotencyKey` (1 to 200 chars): a retry
with the same key, org and amount returns `replayed: true`; reuse with different
org or amount is a caller error
([test](../../../packages/worker/src/admin/org-billing-mutations.node.test.ts)).
Deprecated `adminCreditGrant` and `adminCreditWalletGet` target the personal
org.

**Signup welcome credits.** Each new person account gets
`signupWelcomeCreditCents` as an `admin_grant` with id
`signup_welcome:{stableUserId}`. The balance is held until the account is
credit-eligible Pro. Best-effort: inserts set
`orgs.signup_welcome_credits_pending = 1`; logins and usage loads call
`reconcileSignupWelcomeCreditsIfPending`. When Stripe later turns eligibility
on, `forgiveCreditUsageBeforeUnlock` keeps Free-period usage from being charged.

**Admin eligibility without Stripe:** set the manual plan to `pro`
(`adminOrgPlanSet`), fund it (`adminOrgCreditGrant`), then
`adminOrgCreditEligibilitySet` with `creditsEligible: true` and a reason, in any
order. Whichever write unlocks first calls `forgiveCreditUsageBeforeUnlock`.
`false` clears eligibility and holds the balance. Takes effect within the 60 s
entitlement cache.

## Compute rate limits

`execute_unique_workers_per_day`, `outbound_fetches_per_day`, `job_runs_per_day`
and `automation_invocations_per_day` are UserMeter daily counters. Public Free,
Standard and Pro also cap execute and outbound per UTC week (Monday to Sunday,
summed from the daily rows); whichever window hits first blocks. `max` and
legacy are daily-only. Counters consume only when the context has a `userId`,
keyed by the billing org (`ownerIdFromCaller`).

- **Unique execute workers** count what Cloudflare bills: one unit per new
  Dynamic Worker per org per UTC day. The execute tool passes a capped claim
  ([execute-admission.ts](../../../packages/worker/src/mcp/execute-admission.ts))
  that runs after the worker id is minted and before `LOADER.get`
  (`UserMeter.claimDynamicWorkerDayWithinLimit`). Repeats are free; calls
  refused before load never count. A denial releases a keyed call's idempotency
  key.
- **Runaway brake.** `UserMeter.admitExecuteCall` refuses past
  `execute_calls_per_minute` (`executeCallsPerMinutePerSeat` x seats, min one
  seat) before any work, warm repeats included. Overridable.
- **Loop brake.** The same admission refuses more than
  `identicalExecuteCallsPerWindow` identical calls (credential, user,
  `conversationId`, code or target, params) per `identicalExecuteCallWindowMs`
  with "Execute loop detected". Refused calls are not recorded. Both brakes are
  in memory, bounded to 1,000 keys per org.
- **Usage in every response.** Signed-in hosted execute results carry
  `structuredContent.usage` (`unit`, `day`, optional `week`; `used`, `limit`,
  `remaining`, `resetsAt`). Best effort; omitted when the meter read fails.
- **Denial-of-wallet guards**
  ([wallet-guards.ts](../../../packages/worker/universal/wallet-guards.ts),
  `enforceWalletGuard`) are equal-on-every-plan ceilings normal use never hits:
  a burst and a UTC-day window per org, and per person at half. Guards:
  `execute`, `git`, `publish`, `check`, `repo_change`, `run_read` (windows in
  the source). A capability opts in with `walletGuard`; `defineCapability`
  enforces it. Refusal is `WalletGuardLimitError`: HTTP 429 with `Retry-After`
  and `rate_limited` on Open API, plain 429 on git smart HTTP, same message in
  MCP, naming key, window, wait and `support@kody.codes`. Logs
  `wallet_guard_limit_hit`. Artifacts-token git requests count only after
  Artifacts accepts the token. An unreachable meter admits (cost ceiling, not
  access check). Raise per org with an override on the guard key.
- **Outbound fetches** consume in
  [`executeGatewayFetch`](../../../packages/worker/src/mcp/fetch-gateway.ts)
  before secret expansion, against the billed org (the visiting org for an
  internal package app). No billed id skips the charge; an unknown id uses Free.
- **Job runs** consume at the top of `executeJobOnce` before sandbox work.
  Separate from `scheduled_jobs` stock.
- **Automation invocations** consume in `runSavedPackageModuleOnce` for
  top-level webhooks, subscriptions and workflow steps; nested invokes do not.
  Webhook floods never burn execute quota and vice versa.
- **Job interval floor** (`minJobIntervalMs`, `0` means none) is asserted on
  create and on schedule change (`JobIntervalFloorError`); identity-only
  refreshes keep a faster existing schedule.

## UserMeter

Per-org Durable Object (`USER_METER`;
`packages/worker/src/entitlements/user-meter-do.ts`, `user-meter-client.ts`;
naming in [Data storage](./data-storage.md)). It is the only authority for:

- daily counters (`email_sends_per_day`, `email_receives_per_day`,
  `execute_unique_workers_per_day`, `outbound_fetches_per_day`,
  `job_runs_per_day`, `automation_invocations_per_day`). D1 has no daily counter
  table.
- current-month member and automation budgets, reconciled from D1 ledger debits.
- D1 payload [storage bytes](#d1-payload-storage-bytes-usermeter-authority).
- [account-deletion write leases](#account-deletion-write-fencing).
- first-seen Dynamic Worker ids per UTC day (for `dynamic_worker_day` metering)
  and inbound MCP OAuth last-used stamps (Account, Agents page).

Missing `USER_METER` fails closed on every consume, refund, read, reserve and
lease path.

**Consume.** `consumeDailyEntitlement` and `consumeInboundDelivery` check and
increment inside the DO with revision-guarded updates, so concurrent consumes
cannot overshoot. A missing `(resource, day)` row returns `needs_bootstrap`; the
service calls `UserMeter.initialize()` (`INSERT OR IGNORE`) and retries. Warm
enforcement never touches D1. Attempts, not successes, are counted.

**Inbound idempotency.** `consumeInboundDelivery` claims `delivery_id` and
consumes one receive unit in one transaction. Retries (including across UTC
days) replay with `replayed: true`. A claim stays charged if storage later
fails; production inbound does not refund except on
`RetryableInboundStorageError`.

**Monthly includes.** `PlanLimits.maxUniqueWorkerDaysPerMonth`,
`maxDurableObjectRowsReadPerMonth` and `maxDynamicWorkerCpuMsPerMonth` are the
credit debit meters. Free and credit-eligible Pro include 50M CPU-ms per org
regardless of seats. The [$0 stop](#prepaid-credits) applies to empty eligible
wallets. [Monthly safety caps](#monthly-safety-caps) apply across plans. Durable
Object duration is observed, never charged
([usage metering](./usage-metering.md)).

**Reads.** `readCurrentEntitlementResourceUsage` routes each resource to its
authority: APP_DB rows (`repos`, `saved_packages`, `secrets`), `jobsData`
(`scheduled_jobs`), `RepoSessionIndex` (`repo_sessions`), Mailbox
(`stored_email_messages`), RunLog (`concurrent_workflows`), UserMeter (daily and
`storage_bytes`). Per-item limits (`email_message_bytes`) take a candidate from
the caller. Account usage, `usageGet` and Waiting use one
`UserMeter.readUsageSnapshot` RPC for every counter they show. Other readers:

- [account usage UI](../../../packages/worker/src/app/account-usage-data.ts)
  (see [workspace data loads](../app-performance.md#workspace-data-loads)) and
  the
  [email usage panel](../../../packages/worker/src/app/account-email-data.ts).
- `usageGet` reports the connection's bound org (`ownerIdFromCaller`), the same
  org enforcement uses.
- `usageTrendGet` (`GET /v1/account/usage/trend`) and `usageByPackageGet`
  (`GET /v1/account/usage/by-package`, monthly meter units and past-include
  credit attribution plus `adHocConnections` from `usage_connection_daily`).
- [`readAccountComputeOverage`](../../../packages/worker/src/billing/compute-overage-account.ts)
  for customer meters and overage cost.
- admin per-user drill-down and the fleet pressure panel via
  `readAdminEntitlementConsumption`.

**Usage page and warnings.** `/@<slug>/-/usage` shows activity first, included
compute capped at 100% with past-include usage as dollars, and one credits alarm
only when access is at risk (`universal/usage-presentation.ts`). The `usageGet`
warning rows are also scoped to stop risk
(`computeIncludeWarningPutsAccessAtRisk`: empty Pro wallet). `/account/usage`
and `/account/credits` redirect to the personal org. The hourly lane:

- mails 80% and 100% monthly compute include warnings for funded and empty
  wallets. Compute claims are scoped to the UTC month and do not change when the
  wallet runs out. These warnings are separate from low-balance notices.
- mails entitlement warnings once per crossing per resource (KV
  `entitlement-warning-user:v3`; daily keys add the UTC day, stock claims have a
  30-day refreshed TTL). The execute claim that lands on 80% or 100% mails
  immediately (`sendEntitlementWarningNow`) and writes the same claim.
  Organization owners can turn off usage warnings in Organization settings.
- keeps all 100 regular checks and rotates through up to 40 more wallets near
  the CPU include. These additional checks read only monthly compute. An org on
  both lists gets one check.
- emits `fleet.entitlement.crossed` to admin packages (KV
  `fleet-entitlement-crossing:v1`) scored on the effective plan, except
  `email_receives_per_day`, which uses the base plan like inbound enforcement.
- feeds the [usage campaign](./usage-metering.md#usage-campaign).

Hosted execute adds one in-response heads-up per org per month at 80% of the
Unique worker-days include (KV `execute-compute-include-heads-up:v1`).

### D1 payload storage bytes: UserMeter authority

<a id="d1-payload-storage-bytes--usermeter-authority"></a>

`storage_bytes` has two components.

1. **D1 payload bytes** (UserMeter `storage_bytes_state`): user-owned D1 rows
   with durable payloads (email raw size and bodies, attachments, values,
   secrets, memories, package projections, jobs, repo metadata, invocation
   results, artifact metadata). RunLog run records are excluded (observability,
   not content). Artifacts repos, KV bodies, R2 listings and Vectorize are not
   scanned.
2. **DO bucket estimates** (`user_storage_buckets.estimated_bytes` for
   StorageRunner and RepoSession). Check-only: writers pass `getCurrent` with
   meter bytes plus bucket estimates; nothing is reserved.

**Reserve** (`assertWithinStorageBytesEntitlement`):

1. Resolve the limit from the 60 s plan cache (the counter itself is always
   fresh).
2. `UserMeter.reserveStorageBytes({ requested, limit })`.
3. On `needs_bootstrap`: if no live owner row exists, apply Free allow or deny
   without creating a DO. Otherwise await a deduped
   `enqueueOwnerD1StorageReconcile` physical sum and retry (max 2). Never
   zero-init after a failed scan; scan failures fail closed.
4. Not reserved: throw `EntitlementLimitError`.

**Bucket estimates.** Only the written bucket and unmeasured buckets are probed
live; others use stored estimates. Probes persist with UPDATE-only statements
(never recreate a deleted row). Read-only SQL skips the baseline. One run shares
a baseline cache. Each live read waits about 2 s and retries with backoff
(`storageEstimateReadRetryDelaysMs`) on the same in-flight promise before
failing closed; a scheduled job that fails here stays `running` so the scheduler
retries the same `scheduledFor`. The `storage_bucket_estimate_backfill` lane
measures new rows. Reporting can lag enforcement briefly.

**Reconcile.** The `d1_storage_reconciliation` lane and
`adminUserMeterStorageReconcile` (batch default and max 8) walk live owners
(personal and team orgs) by keyset from `d1_storage_reconcile_cursor`. Per
owner: capture the meter revision, recompute `calculateUserD1StorageBytes`,
apply with revision-guarded CAS. Results: `updated`; `deferred` (a live reserve
bumped the revision or another caller won cold init; not a failure, rotated to
the back); `failed` (retried next wrap). Never writes bytes to D1. Safe to
repeat.

**Parity** (`adminUserMeterParity`, input `stable_user_id`, read-only): treat
each gate separately. Daily counters are meter-only (`needsBootstrap` on cold
accounts). `storage.parity` and `deletion.deletingAtParity` must match; alert on
unexplained non-zero `deletion.activeLeaseCount` after writers are verified
stopped. Cold `needsBootstrap` is a bootstrap gap, not a pass.

**Export and purge.** `UserMeter.exportCounters` returns storage state,
sanitized deletion state (count and `acquiredAt`, never token or holder) and
inbound last-used only on the first page. `purge()` deletes everything then
restores an existing deletion tombstone; origin clears it after the D1 `users`
row is gone (`clearUserMeterDeletionTombstone`).

### Account-deletion write fencing

D1 `users.deleting_at` is the permanent gate. UserMeter (schema v8,
`account_write_leases`) owns lease acquire, held, release and count; D1
`account_write_lease_repairs` is the repair audit log. Nested leases reuse via
ALS per `stableUserId`.

- MCP `/mcp` takes the lease only for mutating JSON-RPC; `initialize`,
  `tools/list`, `ping` and `search` check `deleting_at` only and still return
  `409 account_deleting`.
- `markAccountDeleting` sets D1 (idempotent `COALESCE`) then the DO tombstone,
  returning the active lease count; a DO failure rolls back a fence this call
  created.
- `abortAccountDeleting` drops only a matching tombstone this invocation created
  (`expectedDeletingAt`). Cleanup failures keep the fence for retry. Operators
  clear a leftover with `adminAccountDeletionAbort` (stable user id and audit
  reason).
- Repair is DO-only and audit-first: prepare (stable `repairId`, lease held),
  write and verify the D1 audit row, finalize the exact pending repair. Failures
  fail closed; retries resume from the audit row. Pending repair counts as held
  until finalize, then `AccountWriteLeaseLostError`.
- A live D1 user with a leftover meter tombstone heals on the next acquire (D1
  re-checked before and after the clear).

Runbook: [account write-lease repair](../account-write-lease-repair.md).

## Assigning plans

New accounts, admin-created accounts and seeds start `free` via
`resolvePlanWrite`. Stripe writes only `orgs.stripe_plan`. Admins write
`orgs.plan` (validated with `parsePlanName`, audited) through the Plan panel on
`/admin/orgs/$orgSlug` (`setAdminOrgPlan`) or `adminOrgPlanSet`. A downgrade to
free is blocked when it exceeds an owner's two-free-org cap. Daily counters
accumulate on every plan, so a new plan binds against today's usage at once.
Leftover `adminUserUpdate` and `POST /admin/users.json` `update_plan` forward to
the personal org (unknown plan is `400`).

#### Comped seat cap

`orgs.comped_seats` (`adminOrgCompedSeatsSet`, `seats.comped` in `adminOrgGet`)
records a manual grant's seat count. While purchases are closed,
[`compedSeatCapFullSql`](../../../packages/worker/src/orgs/billing.ts) returns
`(0)` and the cap does not restrict membership.

## Admin limit overrides

Admins raise any daily, weekly, monthly or per-minute cap for one org without a
plan change. Overrides are data; no code names an org.

- **Keys:** `limitOverrideKeys`, `walletGuardLimitKeys` and
  `monthlySafetyCapLimitKeys` in `plans.ts`. Value is a whole number or
  `'unlimited'`, optional `expires_at`, required reason.
- **Storage:** D1 `org_limit_overrides`, key `(org_id, limit_key)`, the only
  source of truth. Expired rows stay for history.
- **Resolution:** `resolveEntitlementLimits` computes plan limits then applies
  `applyLimitOverrides`. Every path with an entitlement uses
  `resolveEntitlementLimit` / `resolveWeeklyEntitlementLimit`; `resolvePlan*`
  only answers what a plan gives.
- **Raise only:** enforced value is `max(plan, override)`. Weekly keys do
  nothing where the plan has no weekly window. The fail-closed Free fallback
  never carries overrides.
- **Freshness:** every counted check reads overrides live from D1 in parallel
  with the cached entitlement, so changes bind on the next check.
- **Caps, never prices:** daily keys do not lift the
  $0 monthly stop. Monthly
  keys move only the $0 stop threshold
  (`resolvePastIncludeStop`); debits still use the plan include, so an empty
  wallet runs free between include and override. Usage page, alarm and warnings
  use `resolvePastIncludeStopLimits`. Users see only the effective limit.

Admin capabilities (all `requiredRole: 'admin'`): `adminOrgGet`,
`adminOrgLimitsGet`, `adminOrgLimitOverridesSet` (`value: null` removes),
`adminOrgPlanSet`, `adminOrgCreditGrant`, `adminOrgCreditEligibilitySet`,
`adminOrgCompedSeatsSet`, and the panels on `/admin/orgs/$orgSlug`. Each write
records org audit events (`limit_override.set|changed|removed`,
`admin_plan_set`, `admin_credits_granted`, `admin_credit_eligibility_set`,
`admin_comped_seats_set`).

## Plan lookup

MCP `userId` is `users.stable_user_id` (minted by `mintPersonId`, kept across
email changes). `getUserPlan(db, { userId, email })` always returns a plan:

1. No `userId`: `free`.
2. Not a 64-char hex id: `free` without touching D1.
3. With email: read plan, Stripe, ladder and overlay expiry columns where
   `email = ? AND stable_user_id = ?`; mismatch or missing row is `free`.
4. Without email: reverse-resolve by `stable_user_id`, so background jobs,
   workflows and webhooks enforce the real plan.

Package jobs refresh caller identity on every sync and rehydrate the user from
the job row before running. Inbound email resolves its owner by username
(`findPublicUserIdentityByUsername`).

**Cache:** `getCachedUserEntitlement` is a 60 s per-isolate TTL keyed by D1
binding, stable id and normalized email; failures are not cached. Only the limit
can be stale; usage is always fresh. Display surfaces call `getUserEntitlement`
directly.

## The error shape

Every enforcement point throws `EntitlementLimitError`
(`entitlements/errors.ts`). `details` is the stable contract:

```ts
{
	code: 'entitlement_limit_exceeded',
	resource: EntitlementResource, // e.g. 'scheduled_jobs'
	plan: PlanName, // always a known plan name (including `max`)
	limit: number,
	current: number,
	upgradeHint: string,
}
```

`message` comes from `buildEntitlementLimitMessage`, the one user-facing string
for MCP and UI. The hint follows the resource window in
`entitlementResourceWindows` (`utc_day` says when it resets, weekly says Monday
00:00 UTC, `standing` says remove or finish existing, `per_item` says use fewer
per request).
[The hint builder](../../../packages/worker/src/entitlements/errors.ts) includes
the org usage link when supplied. With purchases closed,
`entitlementCreditsOffer` returns `null` and `hasHigherPublicPlan` is false for
every plan. Monthly compute denials default to the meter’s reduction guidance.

Rules:

- Never compose a custom denial or append a CTA at the enforcement point; change
  the builder.
- Never catch and rewrap; detect with `isEntitlementLimitError`. The message
  carries full context across DO and RPC boundaries.
- MCP `search` and `execute` denials also attach `structuredContent.entitlement`
  from the same `details` (no secrets, prices or billing records;
  [entitlement-metadata.ts](../../../packages/worker/src/mcp/entitlement-metadata.ts)).
- Execution-context registration reports its cap as HTTP 429
  ([registration limits](../../use/execution-contexts.md#registration-limits)).

## Counting strategy

- **Row counts** (saved packages, secrets) use built-in D1 counters in
  `service.ts`. `scheduled_jobs` counts through `jobsData(...).countJobsForUser`
  and `repo_sessions` through active rows in `RepoSessionIndex` (pass
  `getCurrent`). `repo_session_cleanup` sweeps unused sessions after 30 minutes
  idle and checkpointed ones after 7 days. `concurrent_workflows` reserve
  atomically in RunLog (`reserveWorkflowProjectionSlot`,
  [run records](./run-records.md)).
- **Rates** consume in UserMeter on every attempt (see above); execute spends
  only for new workers at the load gate.
- **Per-unit size** (`email_message_bytes`) passes the candidate via
  `getCurrent` with `requested: 0`.
- **Storage bytes:** see
  [D1 payload storage bytes](#d1-payload-storage-bytes-usermeter-authority).

### Concurrency

Row-count limits are check-then-insert, so a burst can overshoot by a few rows.
Accepted: they are order-of-magnitude denial-of-wallet caps, and conditional
inserts would couple entitlements to every write path. UserMeter rates do not
have this window.

## How to add an enforcement point

Exemplar: `syncPackageJobsForPackage` in `packages/worker/src/jobs/service.ts`.

1. Enforce in the service function that creates the resource, before side
   effects. Not on updates.
2. Thread `userId` and account email there (`requireMcpUser(ctx.callerContext)`
   in MCP, the session user in app handlers).
3. Call the helper and let it throw:

```ts
import { assertWithinEntitlement } from '#worker/entitlements/service.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'

await assertWithinEntitlement({
	db: env.APP_DB,
	userId,
	email: userEmail,
	resource: 'scheduled_jobs',
	getCurrent: () => jobsData(env).countJobsForUser({ userId }),
})
```

4. A new resource registers in `plans.ts` (`entitlementResources`, `PlanLimits`,
   `planLimits`, `entitlementResourceLabels`, `entitlementResourceWindows`) and
   gets a built-in counter when D1-countable.
5. Test denial at the limit (`details.code`, `resource`, `plan`, `limit`,
   `current`) with `testStableUserIdFromEmail(email)`, and that a mismatched
   email and stable id resolves `free`.

## Enforcement points

| Resource                         | Enforcement point                                                                                              |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `scheduled_jobs`                 | `syncPackageJobsForPackage` full-addition preflight (same-sync removals subtracted) plus `minJobIntervalMs`    |
| `saved_packages`                 | new-package branch of `packageSave` and projection insert                                                      |
| `repo_sessions`                  | `repoOpenSession` before creating a session                                                                    |
| `email_sends_per_day`            | `sendOutboundEmail`                                                                                            |
| `email_receives_per_day`         | `handleInboundEmail` (`consumeInboundDelivery`)                                                                |
| `stored_email_messages`          | `handleInboundEmail` before storage (live Mailbox `countMessages`; users free slots with `emailMessageDelete`) |
| `email_message_bytes`            | `handleInboundEmail` after reduction; over 25 MiB (`maxSurvivableInboundRawBytes`) rejects at SMTP             |
| `secrets`                        | new-entry branch of `saveSecret` (`packages/worker/src/secrets/service.ts`)                                    |
| `concurrent_workflows`           | `createDynamicCallableWorkflow` (`reserveWorkflowProjectionSlot`)                                              |
| `execute_unique_workers_per_day` | execute capped claim (`consumeExecuteUniqueWorkerDay`)                                                         |
| `outbound_fetches_per_day`       | `executeGatewayFetch` before secret expansion                                                                  |
| `job_runs_per_day`               | `executeJobOnce` (cron, interval, run-now)                                                                     |
| `automation_invocations_per_day` | `runSavedPackageModuleOnce` (top-level only)                                                                   |
| `storage_bytes`                  | `assertWithinStorageBytesEntitlement`; StorageRunner writes use check-only `getCurrent`                        |

## Billing

Stripe via raw `fetch` in `packages/worker/src/billing/` (no SDK;
`STRIPE_API_BASE_URL` for mocks). Without `STRIPE_SECRET_KEY`, only manual
plans. Configured Pro prices identify existing subscriptions. Env and deploy
wiring: [environment variables](../environment-variables.md).

**Retained purchase flows.** The checkout, plan change and promotion code paths
below run with purchases enabled in tests. Production accepts ordinary billing
portal sessions and refuses subscription update confirmations.

**Checkout.** `startCheckout`
([billing-mutations.ts](../../../packages/worker/start/server/billing-mutations.ts))
takes `{ orgSlug, plan: "pro", interval, promoCode? }`, needs a session and
[`billing:write`](../../../packages/worker/src/app/handlers/org-billing.ts).
Session: `mode=subscription`, quantity = live seats (min 1), signed
`client_reference_id`, `metadata.kody_org_id`, Stripe automatic tax and business
tax-id collection.

**Plan changes** for a customer with one plan-retaining Kody subscription
(`active`, `trialing`, `past_due`) and an item id go through a Billing Portal
`subscription_update_confirm` flow (prorated, `always_invoice`,
`mode: 'portal_update'`, returns to `?billing=updated`). Multiple subscriptions
or no item id get the plain portal (`mode: 'portal'`). Same price is "You are
already on that plan." Only orgs without one get Checkout. `openBillingPortal`
uses `STRIPE_BILLING_PORTAL_CONFIGURATION_ID` when set.

### Promotion codes

`allow_promotion_codes` is omitted: monthly and annual Pro share one Stripe
product, so a one-month coupon would zero a year. Customers enter codes on the
Kody page;
[`resolveCheckoutPromotionCode`](../../../packages/worker/src/billing/checkout-promo.ts)
validates expiry, redemptions and `kody_interval` metadata (`year` or `month`;
untagged is monthly; unknown is invalid) and attaches
`discounts[0][promotion_code]`. Rejected when the customer already has a
plan-retaining subscription.

Claims are per person across all orgs. No `kody_claim_scope`: key `lifetime`,
any earlier claim blocks. `kody_claim_scope: campaign`: key `campaign:<id>`
(`kody_campaign`, case-insensitive, default the promo code id). Unknown scope,
or `kody_campaign` without the campaign scope, shows "That promo code isn't set
up correctly. Please contact support." Conflict check and reservation are one
SQL statement
([tests](../../../packages/worker/src/app/handlers/org-billing.node.test.ts)).

### Checkout session lifecycle

[Session helpers](../../../packages/worker/src/billing/org-checkout-session.ts)
read the org's Checkout Session pointer and promo-claim candidates. The handler
expires open candidates, stops on a completed or paid one (except the current
pointer when its subscription is canceled or incomplete-expired), and releases
promo reservations on confirmed expiry. It publishes the new pointer by
compare-and-set (batched with promo claim attachment); losing the race expires
the new session and returns a retry.

`GET /@<slug>/-/billing/success`
[verifies `client_reference_id`](../../../packages/worker/src/billing/subscription-sync.ts)
before linking `orgs.stripe_customer_id`, refreshes `stripe_plan`, and
best-effort re-syncs Discord roles ([social login](../social-login.md)).

### Admin organization billing and seat reporting

Deprecated user-targeted billing tools forward to org mutations.
[Seat sync](../../../packages/worker/src/billing/seat-sync.ts) skips billed
quantity increases while purchases are closed, applies decreases and writes
`billing_seat_quantity_synced` audit events.
[`adminOrgSeatQuantityReport`](../../../packages/worker/src/mcp/capabilities/admin/admin-org-seat-quantity-report.ts)
returns aggregates, never org or Stripe ids.

### Account deletion refunds

The only automatic refund (Terms of Service). Before destructive steps,
`deleteUserAccount` refunds the unused remainder of each `active` or `trialing`
subscription with one credit note, then cancels; other statuses cancel without
refund.

- Per invoice line:
  `floor(lineAmount * (period.end - now) / (period.end - period.start))`, gross
  like the invoice line. Stripe prorates discounts and tax.
- Cap: `invoice.amount_paid` minus every issued credit note total (a portal
  upgrade invoice nets a negative unused-time line). Listings page through
  `has_more` up to `creditNoteListMaxPages` (20); still more throws
  `StripeCreditNoteListIncompleteError`, treated as cap zero.
- Over the cap: scale lines by `cap / previewedTotal` and re-preview up to
  `creditNoteCapFitAttempts` (6). Still unfittable: log
  `account_deletion_refund_unfittable`, audit `account_deletion_refund_skipped`,
  cancel without refund (a missed refund is a ticket; a blocked deletion breaks
  a promise).
- Any other refund failure is `AccountDeletionBillingError`: the account is kept
  for retry. Rejections log `account_deletion_refund_rejected` (ids and amounts,
  no PII). Retries are idempotent on the `kody_account_deletion=1` credit note
  marker.

Full flow:
[account deletion inventory](./data-storage.md#account-deletion-inventory).

### Moving a Pro plan to another org

[Plan transfer](../../../packages/worker/src/billing/plan-transfer.ts) previews
and starts return `purchases_closed`. Existing transfers retain the following
recovery steps.

- **Steps:** `org_plan_transfers` (one open row per source and per target) takes
  a two-minute lease, then credit note on the source (same math as deletion, no
  card refund), cancel source, negative customer balance on the target, refresh
  both. Idempotency keys `kody-plan-transfer-<id>-*`.
- **Point of no return:** the recorded credit note; after it the row only
  resumes (`needs_retry`). Advanced idempotently from
  `checkout.session.completed`, the success page and billing page loads.

### Webhooks (primary sync)

`POST /webhooks/stripe` verifies `Stripe-Signature` with `STRIPE_WEBHOOK_SECRET`
(HMAC-SHA256 of `${t}.${rawBody}`, about 300 s tolerance); unset secret
returns 503.

- `checkout.session.completed`: link and refresh (or credit the wallet when
  `metadata.kody_credit_top_up=1`).
- `customer.subscription.updated` / `.deleted`, `invoice.payment_failed`:
  refresh by `orgs.stripe_customer_id` (no user email).
- `invoice.paid`: stamp `referral_first_paid_at`, then the referral path.
- Unknown types: `200`.

After verification, claim the event in `stripe_webhook_events` by unique
`event_id`. Only the active delivery may clear its processing ID on success or
remove the claim on failure. During processing, `processed_at` records the lease
start. Concurrent deliveries receive `503` so Stripe retries. After five minutes
a retry can take over an abandoned claim. Handlers must remain idempotent in
case a worker stops after doing the work. Completed duplicates get `200` without
repeating the work. Rows prune after 30 days.

### Activity-driven backup

No global customer scan. Checkout and webhooks refresh immediately and arm the
one-shot `StripePlanRefresh` DO alarm for an hour later; `/@<slug>/-/billing`
refreshes on view and re-arms. If checkout cannot arm the backstop, a failed
refresh stays an error so the caller or Stripe retries.

## Monthly safety caps

Every org has a hard stop per UTC month on eleven meters, whatever its plan or
wallet. The table, the usage mapping and the error text are in
`packages/worker/universal/monthly-safety-caps.ts`.

| Meter                               | Cap            |
| ----------------------------------- | -------------- |
| `tracked_cost_cents`                | $150           |
| `worker_compute_days`               | 60,000         |
| `dynamic_worker_cpu_ms`             | 100,000,000    |
| `customer_code_cpu_ms`              | 75,000,000     |
| `durable_object_gb_seconds`         | 2,800,000      |
| `durable_object_rows_read`          | 20,000,000,000 |
| `durable_object_platform_rows_read` | 11,000,000,000 |
| `executes`                          | 1,000,000      |
| `job_runs`                          | 500,000        |
| `package_exports`                   | 600,000        |
| `outbound_fetches`                  | 20,000,000     |

Each cap is about ten times the busiest org's use of that meter in December
2026, projected to a full month and rounded to a clean number no lower than
eight times. Durable Object duration read zero for every org then, so that meter
is not populated yet and its cap is a placeholder. The
`monthly-safety-cap-enforce` feature flag is the off switch: turned off globally
or for one org, a reached cap is logged as `monthly-safety-cap-would-reject` and
work continues. A failed flag read also leaves enforcement off. The Worker
caches usage and flag decisions separately for one minute.

- **Usage:** month-to-date D1 `usage_rollups`, so a stop can trail real usage by
  about an hour. Dynamic Worker CPU adds the platform and customer code rows.
  Tracked cost prices worker-compute days, Dynamic Worker CPU, Durable Object
  duration and rows read at Cloudflare list rates.
- **Write attribution:** Admin Insights reports Durable Object writes at $1 per
  million rows. The estimate covers SQL cursor writes including indexes,
  successful key changes and alarm operations. A bulk reset counts once. Session
  objects wait for verified ownership. Preview buckets, preview deployments,
  global objects and implicit runtime writes are excluded. Usage pricing counts
  attributable writes at 5x list price before analytics sampling. Exclude the
  counter's own bookkeeping to prevent recursive charges.
- **Gate:** `assertWithinMonthlySafetyCaps`
  (`packages/worker/src/entitlements/monthly-safety-caps.ts`) runs before every
  daily counter, on hosted execute admission, and on the package app and
  realtime compute check. At 100% of any meter it throws `MonthlySafetyCapError`
  with `code: 'monthly_safety_cap_reached'`, the meter, current usage, cap,
  month and `resetAt`. Open API maps it to HTTP `429` with that code; MCP
  carries the same details as entitlement metadata.
- **Overrides:** each meter has a `*_safety_cap_per_month` key in
  `limitOverrideKeys`, set with `adminOrgLimitOverridesSet`. When the
  entitlement includes override data,
  [the gate](../../../packages/worker/src/entitlements/monthly-safety-caps.ts)
  uses live overrides before enforcing a stop or allowing work at or above a
  default cap. It reuses overrides already read for the request.
- **Crossings:** after each hourly rollup the `usage_aggregation` lane records
  the first time an org passes 25, 50, 75 or 100 percent of a meter in D1
  `monthly_safety_cap_crossings`, unique per
  `(org_id, meter, threshold, month)`. On the first UTC day, a second sweep
  covers late rollups for the previous month. The first edit or removal of each
  existing cap saves its month-end value, ceiling flag and expiry in
  `monthly_safety_cap_snapshots` in the same D1 batch. The sweep uses these rows
  for changed keys and includes orgs with a lower ceiling at month-end.
- **Admin primitives:** `adminMonthlySafetyCapUtilization` (one org, every
  meter), `adminMonthlySafetyCapHeavyOrgs` (top orgs by percent of cap or
  tracked cost), `adminMonthlySafetyCapCrossingsList` (cursor by `afterId`,
  filter by month and lowest threshold) and
  `adminMonthlySafetyCapCrossingsAcknowledge`. Core sends no alerts; a package
  reads these and delivers them.
- **Telemetry:** log lines `monthly-safety-cap-check` (each sweep),
  `monthly-safety-cap-threshold-crossed` (each new crossing) and
  `monthly-safety-cap-rejected` (each hard stop, with the gate surface).
