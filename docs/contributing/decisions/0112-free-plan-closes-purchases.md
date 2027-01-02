# 0112: Usage billing with new subscriptions closed

- **Status:** accepted
- **Date:** 2026-12-28, amended 2026-12-29
- **Amends:** [0065](./0065-org-seats-and-prepaid-credits.md). New subscriptions
  and paid seats are closed. The two free organizations per user limit is gone.

## Context

Existing subscribers can keep their current plans. An owner can choose to end an
individual subscription and convert its unused paid value to prepaid credits.

## Decision

The purchase closure in `billing/paid-purchases.ts` covers new subscription
checkout, plan moves and paid seat increases. Webhooks, the billing portal,
cancellation and seat decreases stay open for existing subscriptions. The free
organization limit and the comped seat cap no longer bind.

Usage-billed organizations can buy prepaid credits and opt into auto-refill.
[Checkout](../../../packages/worker/src/billing/credit-top-ups.ts) and
[auto-refill](../../../packages/worker/src/billing/usage-payments.ts) share one
pending payment per organization. Each reserves the payment before contacting
Stripe and uses its ID for idempotency. An uncertain charge stays pending until
reconciliation. Refill starts off. Customers can adjust its $25 threshold, $500
target and $2,500 UTC monthly refill maximum. Existing balances and pending
grants are honored when new signup bonuses end.

## Consequences

Keep paid plan names, Stripe columns and the credit ledger for existing
subscribers and their wallet balances. Show usage alerts at 50%, 75% and 100% in
the product. This change sends no customer email.

## Owner-confirmed conversion

Grandfathered subscriptions have unlimited members and continue until the owner
opts in. For monthly and annual invoices, the
[preview](../../../packages/worker/src/billing/subscription-value-preview.ts)
prorates eligible lines and caps the credit by the unused share of the actual
payment and the amount left after prior credits. Preserve balances and refill
preferences.

When an owner switches, the organization receives its monthly allowance. The
standard amount is \$10. Unused monthly credits expire. Usage draws on the
monthly allowance and then prepaid credits. It stops at exhaustion or the
\$2,500 monthly usage cap. Usage paid with manually added credits counts toward
that cap. Higher caps require an Enterprise conversation. The spending rate
applies only to usage.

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
