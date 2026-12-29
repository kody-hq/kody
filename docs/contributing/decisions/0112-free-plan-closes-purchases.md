# 0112: One Free plan, with new purchases closed

- **Status:** amended by [0113](./0113-tracked-cost-allowance.md). The blanket
  credit purchase closure, delayed pricing release and bulk migration procedure
  below are historical. Keep the migration tool in dry-run mode.
- **Date:** 2026-12-28
- **Amends:** [0065](./0065-org-seats-and-prepaid-credits.md): seats and prepaid
  credits are no longer sold, and the two free orgs per user limit is gone

## Context

Kody is moving to one Free plan with no seat pricing, unlimited organizations
and unlimited members. Existing paid subscriptions and credit wallets still
exist until a separate migration cancels and refunds them.

## Decision

Free carries the limits Pro had, and the monthly safety caps
([0110](./0110-monthly-safety-caps.md)) are the stop. Every other plan table is
floored at Free, so no org resolves below it while paid rows remain.

`billing/paid-purchases.ts` closes everything that starts a new charge: plan
checkout, plan moves, credit top-ups, auto-refill charges and added seats. The
Stripe client refuses those calls as a last line of defense under every entry
point. Webhooks, the billing portal, cancellation, refunds and seat decreases
stay open so existing subscriptions can be managed and migrated.

The free org limit and the comped seat cap no longer bind.

Public pricing copy (page metadata, share image, discovery listing, FAQ limits
and the mobile pricing route) stays on the paid wording behind
`freePricingCopyReleased` in `universal/free-plan.ts`. Turn it on with, or right
after, the migration, so nothing public says Free while a subscriber is still
charged.

## Consequences

- The paid plan names, Stripe columns and credit ledger stay in the schema until
  the migration has run; removing them is a later cleanup.
- Tests of the retained Stripe flows reopen purchases through the shared test
  setup. Production has no way to reopen them.

## Operator procedure

After deployment, an authenticated site admin with the repo CLI built can run
`pnpm exec node tools/free-plan-migration.ts` for a **dry run**. The private
JSON report groups by Stripe customer (org when unlinked), includes subscription
and paid-credit refunds in cents, and shows house balances and wallet totals in
micro-USD. Do not paste the report into issue trackers or public logs.
`adminFreePlanMigration` audits each page, including dry runs. Neither a preview
nor deploying the tool changes Stripe, plans or wallets.

1. Verify purchase closure, cap enforcement and crossings in production. Check
   Stripe notification settings separately. The tool sends no customer mail.
2. Review the full preview, including wallets without subscriptions. Require an
   empty `blockers` list. Reconcile past-due and price-only subscriptions,
   discrepancies and in-flight payments first. Do not execute without separate
   approval for cancellations, refunds and wallet changes.
3. Only after approval, pass **both** `--execute` and
   `--confirm=migrate-paid-to-free` to the same command. Run one operator at a
   time. Each page is independent, not a fleet transaction. Stop on any error.
   Reconcile pending Stripe operations before restarting from the beginning.
4. Repeat the preview. Check for no blockers, remaining subscriptions, refunds
   or balances, and confirm plan sync before releasing pricing copy. Accounts
   are retained.

The subscription pass walks Stripe in stable order including canceled rows for
pagination. It selects active and trialing subscriptions with Kody metadata.
Trials and zero-paid latest invoices (including fully discounted lifetime
promos) get no credit note. The prorated note is bounded by the latest amount
paid and previous credits. A note is marked before cancellation, so a retry can
complete the cancellation without issuing a second refund.

The wallet pass replays the entire ledger in order. Spend house grants first,
then oldest paid funds. A later grant never replenishes spent paid funds. Only
verified Stripe payments (top-ups and charged automatic refills) can be
refunded. Refund whole cents per payment, clear sub-cent residue, grants and
negative balances without charging anyone. A conditional D1 batch records refund
reservations and clears each wallet before contacting Stripe. On restart the
reservation and Stripe metadata identify outstanding refunds even after Stripe
idempotency keys expire. Failed or canceled refund attempts allow a new attempt
with the same reservation. Pending refunds require reconciliation. No new ledger
table is needed.
