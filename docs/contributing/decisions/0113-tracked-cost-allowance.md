# 0113: A monthly credit allowance per organization

- **Status:** proposed
- **Date:** 2026-12-29
- **Amends:** [0112](./0112-free-plan-closes-purchases.md)

## Context

Organizations can have unlimited members and users can belong to unlimited
organizations. Each organization pays for its own usage. New subscriptions, plan
changes and added seats stay closed.

## Decision

The launch migration records the UTC cutoff once in
`tracked_usage_start.started_at`. The standard monthly allowance is
$10. Preserve existing
allowances at the cutoff. At the start of each month, the included balance resets to its full
amount. Unused included credit expires. Usage draws from this balance first.
Purchased and other wallet credits carry over. Usage shows both balances
separately, accounting for wallet usage awaiting settlement. Switching a
subscription preserves the creation cohort. Both the allowance and prepaid usage
use the same rates. Apply them once at accrual.
Retain existing balances and pending welcome grants, and end new welcome grants.
The organization usage page shows an in-app alert at 50%, 75% and 100% of the
monthly allowance. Count new worker days, verified customer CPU, both classes of
Durable Object rows read and writes by customer code to storage or app state.
Count each new run record for an execute, job, trigger or webhook once.
Runs cost $0.02
in credits per 1,000 runs. Package app HTTP requests stay on the request and
worker time meters.

Attribute observable SQL, index, key-value and alarm writes per organization.
Kody bookkeeping writes contribute to internal cost in Admin Insights and to the
monthly ceiling. They consume zero included or prepaid credit. Exclude global
objects without an owner, unbound sessions and previews without verified billing
identity, implicit runtime writes without observable row counts, and the
counter's own writes to avoid charging recursively. Duration has no reliable
measured cost yet. Other Dynamic Worker CPU can include platform overhead that
cannot be separated reliably from customer code. Count toward the monthly cap
from deployment and start Free settlement at deployment or a later switch. Never
import prior usage from analytics. Sampling can change the reported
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
cross a whole dollar or exhaust the allowance. Each delivery attempt carries the
original send time and identifier. UserMeter admits deliveries within one minute
of that send time and pins replay history at batch entry through any queue or
database waits. A delivery outside that window raises an accrual error because
the meter can no longer establish whether it already committed.

Excess consumes the organization's prepaid balance. Stop new work when the
allowance and balance are exhausted. If the balance check fails or times out,
deny admission, including public package app traffic, until the meter can verify
headroom under the combined ceiling. Keep the existing wallet, micro-dollar
ledger and payment references. Owners can buy credits and opt into automatic
refills. Below the selected threshold, refill toward the target within the
remaining UTC calendar-month maximum. Auto-refill starts off. The defaults are
$25, $500 and $2,500 respectively. A saved card alone gives no authority to
charge it.

Existing subscribers and manual Pro organizations keep their plan limits and
legacy wallet rules, including compute and chat overages. They receive no Free
allowance and incur no new settlement debit. An owner can preview the exact
value of the unused monthly or annual period based on the amount actually paid
and explicitly convert it into credits once. Keep the bulk migration tool in
dry-run mode. Public pricing describes both paths directly, retiring the old
`freePricingCopyReleased` gate.

## Consequences

Ship the billing controls before enforcing the allowance. Launch grants require
separate approval. Every organization has one $2,500 monthly credit ceiling
including internal overhead and usage funded by the allowance, manually
purchased credits, grants and automatic refills. The
[per-meter caps](./0110-monthly-safety-caps.md) become reporting thresholds. Add
posted legacy compute and chat debits for the usage month at face value to the
exact metered total. Read those debits directly from the ledger so retries and
checkpoint restores count them once. The combined total drives the 50%, 75% and
100% alerts and stops new work at 100%. Switching preserves that total and only
subsequent usage can draw the Free allowance and prepaid balance. Unpriced
operations have no fixed credit equivalent. Guest trials retain their explicit
ceilings until claim. Larger limits require contacting the team about
Enterprise. Enterprise arrears and customer spend limits continue on their
existing path.

## Amendment 2026-12-30: activity counters and fetch safety

For credit-billed organizations, meter unique execute worker days, scheduled
runs and automation invocations without separate daily or weekly quotas.
Preserve the worker-day claim for billing. Outbound fetches have a shared
1,000-per-minute guard and a 100,000-per-UTC-day ceiling, with no weekly window.
The burst permits ten simultaneous batches of 100 requests.

Apply these defaults before overrides. Guest ceilings and existing subscription
limits continue. Keep monthly credits, budgets, the monthly safety cap and other
resource guards. For credit-billed orgs, skip customer emails for retired quotas
and suppress 80% approaching alerts for customers and admins. Keep customer
emails and admin events at 100% of retained safety limits. In-app allowance
alerts remain at 50%, 75% and 100%.
