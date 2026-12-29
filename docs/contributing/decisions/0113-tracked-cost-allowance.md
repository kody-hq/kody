# 0113: A monthly tracked-cost allowance per organization

- **Status:** accepted
- **Date:** 2026-12-29
- **Amends:** [0112](./0112-free-plan-closes-purchases.md)

## Context

Organizations can have unlimited members and users can belong to unlimited
organizations. Each organization pays for its own usage. New subscriptions, plan
changes and added seats stay closed.

## Decision

Free includes $5 of tracked cost each UTC calendar month. Unused allowance
expires at the end of the month. Count new worker days, verified customer CPU
and both classes of Durable Object rows read. Exclude duration and writes from
the allowance and wallet calculation. Start at deployment or a later switch.
Never import prior usage from analytics. Sampling can change the reported
month-to-date total even when the underlying events stay the same.

UserMeter coalesces concurrent deltas into a monthly row before acknowledging
them. It keeps both exact usage and the portion covered at the time of use. Both
sides of a UTC month boundary reserve against the same wallet. The hourly wallet
sweep reads cumulative totals and posts only whole microdollars above the
allowance that the ledger has yet to debit. The ledger entry, wallet debit and
checkpoint commit together. On retry the ledger determines the amount already
paid. A lagging checkpoint catches up from UserMeter and a restored UserMeter
recovers at least the last committed checkpoint. Organizations without a wallet
fall outside the sweep. UserMeter saves their covered usage to D1 when they
cross a whole dollar of allowance, at most five times per month.

Excess consumes the organization's prepaid balance. Stop new work when the
allowance and balance are exhausted. Keep the existing wallet, micro-dollar
ledger and payment references. Owners can buy credits and opt into automatic
refills. At or below the selected threshold, refill toward the target within the
remaining UTC calendar-month maximum. The defaults are $5, $25 and $100
respectively. A saved card alone gives no authority to charge it.

Existing subscribers keep their plans. An owner can preview the exact value of
the unused paid period and explicitly convert it into credits once. Keep the
bulk migration tool in dry-run mode. Public pricing describes both paths
directly, retiring the old `freePricingCopyReleased` gate.

## Consequences

Ship the billing controls before enforcing the allowance. The
[absolute safety caps](./0110-monthly-safety-caps.md) still apply with a
positive wallet. Larger limits require contacting the team about Enterprise.
Enterprise arrears and customer spend limits continue on their existing path.
