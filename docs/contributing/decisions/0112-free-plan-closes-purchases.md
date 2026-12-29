# 0112: One Free plan, with new purchases closed

- **Status:** accepted
- **Date:** 2026-12-28
- **Amends:** [0065](./0065-org-seats-and-prepaid-credits.md): seats and prepaid
  credits are no longer sold, and the two free orgs per user limit is gone

## Context

Kody is moving to one Free plan with no seat pricing, unlimited organizations
and unlimited members. Existing paid subscriptions and credit wallets still
remain in place. An owner can choose to end an individual subscription and
convert its unused paid value to prepaid credits.

## Decision

Free carries the limits Pro had, and the monthly safety caps
([0110](./0110-monthly-safety-caps.md)) are the stop. Every other plan table is
floored at Free, so no org resolves below it while paid rows remain.

`billing/paid-purchases.ts` closes everything that starts a new charge: plan
checkout, plan moves, credit top-ups, auto-refill charges and added seats. The
Stripe client refuses those calls as a last line of defense under every entry
point. Webhooks, the billing portal, cancellation, refunds and seat decreases
stay open so existing subscriptions can be managed.

The free org limit and the comped seat cap no longer bind.

Public pricing copy (page metadata, share image, discovery listing, FAQ limits
and the mobile pricing route) stays on the paid wording behind
`freePricingCopyReleased` in `universal/free-plan.ts`. Turn it on with, or right
after, the migration, so nothing public says Free while a subscriber is still
charged.

## Consequences

- Keep paid plan names, Stripe columns and the credit ledger for existing
  subscribers and their wallet balances.
- Tests of the retained Stripe flows reopen purchases through the shared test
  setup. Production has no way to reopen them.

## Owner-confirmed conversion

An organization owner can preview a switch from an active subscription to usage
billing. The preview fixes the unused paid value for up to five minutes and
expires before renewal. Confirmation rechecks ownership, eligibility and the
billing source. The provider cancellation carries a receipt that lets a retry or
signed webhook complete the conversion. One database transaction clears the
subscription projection, adds the quoted amount to the existing wallet and marks
the receipt complete.

## Operator preview

An authenticated site admin with the repo CLI built can run
`pnpm exec node tools/free-plan-migration.ts` for a **dry run**. The private
report groups by Stripe customer (org when unlinked), includes hypothetical
subscription and paid-credit refunds in cents, and shows house balances and
wallet totals in micro-USD. Keep the report out of issue trackers and public
logs.

`adminFreePlanMigration` audits each page of the preview. Both the admin
capability and the CLI reject execution requests. Existing subscriptions and
wallets stay intact. The preview and owner switch share the same paid-value
calculation and read-only credit note preview.
