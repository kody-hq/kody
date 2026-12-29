# 0112: One Free plan, with new purchases closed

- **Status:** accepted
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
