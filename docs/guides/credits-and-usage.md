---
id: credits_and_usage
title: Credits and usage
summary:
  Check monthly usage, buy prepaid credits and set a maximum for automatic
  refills. See what happens when credits run out.
category: platform
---

# Credits and usage

Open **Usage** in your organization (`/@<slug>/-/usage`) or call `usageGet`. The
monthly meters reset on the first day of each month and update about once an
hour. Everyone in the organization shares the same monthly amounts.

## What counts

Each organization gets $10 in free credits each calendar month.

**Usage** shows included credit and purchased or other credit separately. Usage
spends included credit first. At the start of each month, included credit resets
to the full allowance. Unused included credit expires. The reset leaves
purchased and other credit balances untouched.

After the allowance, usage draws from purchased or other credit.

**Runs** cost $0.02 of credit per 1,000 runs. Each execute, job, trigger or
webhook that creates a run record counts as one run. Package app HTTP requests
are billed separately for requests and worker time. Storage and app state writes
by your code also use credits.

Usage stops when credits run out. The $2,500 usage cap per organization per UTC
month counts the allowance and all prepaid credits used, including manual
top-ups and automatic refills. It applies even with a positive balance. Contact
us about Enterprise for higher limits. Once usage billing is active, Kody shows
alerts only in the app at 50%, 75% and 100% of the monthly allowance.

## Activity and outbound requests

On Free, unique execute workers, job runs and automation invocations show usage
without separate activity quotas. The organization shares a safety limit of
1,000 outbound fetches per minute and 100,000 per UTC day. Space out large
batches. Guest limits and existing subscription limits still apply.

The app shows credit alerts at 50%, 75% and 100%. Free organizations using
credits receive limit emails only when they reach a safety limit.

## Buy credits and set up auto-refill

An owner or billing admin can open **Credits** from **Usage** or **Billing**.
Add $5 to $2,500 with a new or saved card in Stripe Checkout. A
$25 payment adds
$25 to the organization balance. You can start on the monthly
allowance without a card.

Auto-refill starts off. After saving a card, choose a threshold, target and
monthly maximum, check the authorization box and select **Save auto-refill**.
With the suggested settings, the balance must fall below
$25 for a refill to
$500. Automatic payments have a
$2,500 UTC monthly maximum. At exactly $25 there is no charge. At
$24.99 the charge is $475.01. Changing the card requires fresh authorization.
Uncheck the box and save to turn off future automatic charges.

Refills round up to a whole cent and use at most the remaining monthly maximum.
For example, if $10 remains, the final refill adds up to $10. Below the
[Stripe minimum of $0.50 for USD](https://docs.stripe.com/currencies#minimum-and-maximum-charge-amounts),
refills pause until the next month. A declined charge turns off auto-refill. A
pending payment pauses additional purchases and refills until it settles.

## Scheduled jobs

When the prepaid balance is zero or negative and auto-refill is off, Kody limits
each scheduled job to one run per hour, even if you still have included credit.
**Jobs** marks affected schedules as hourly. Kody skips intervening runs and
checks again at the next scheduled time. A positive balance or enabled
auto-refill restores the original frequency automatically.

**Usage** warns when scheduled jobs could use your remaining credits within 24
hours. The estimate combines upcoming runs with recent scheduled CPU time, rows
read and worker-days. It accounts for the monthly spending cap. Open **Jobs** to
review frequent schedules.

On Free, Kody emails workspace owners after at least 7 days of inactivity. If
the package and workspace stay idle for another 3 days after the warning, Kody
can pause the package's schedules and triggers. In **Jobs**,
[workspace owners](../../packages/worker/src/jobs/idle-job-controls.ts) can
choose **Keep running** before the pause or **Resume jobs** afterward. Missed
events are skipped.

## Existing Pro subscriptions

| Meter              |      Pro includes |    Pro rate past the include |
| ------------------ | ----------------: | ---------------------------: |
| Unique worker-days |        2,000 days | $0.004 per unique worker-day |
| Rows read          |         5 billion |      $0.002 per million rows |
| CPU time           | 50 million CPU-ms |     $0.04 per million CPU-ms |

- **Unique worker-days** count each distinct worker once per UTC day. Reusing a
  worker that day does not add another count. See
  [how unique worker-days work](./platform-efficiency.md#unique-worker-days).
- **Rows read** counts rows examined by your Durable Object storage queries.
- **CPU time** measures milliseconds spent running your code on Kody. Hosted
  execute, package exports, apps, jobs and workflows count, including repeated
  runs on the same worker. Waiting for network or storage responses, local
  execution, and Kody's own platform and capability proxy work are excluded.

For example, if Pro uses 51 million CPU-ms in a month, the first 50 million are
included. The extra million costs $0.04 in credits. Each meter has its own
include.

## Chat attachments

Existing Pro subscriptions use a separate rate for Chat. The workspace hosting a
[Chat](./chat.md) room pays for its attachments and recordings. The **Chat
attachments** ledger line combines storage, successful chunk writes and
successful reads. Eligible Pro wallets pay Cloudflare R2 Standard rates plus 5%.
Storage costs $0.01575 per GB-month through March 14,
2027 UTC and $0.019425 from
March 15, 2027 UTC. Writes cost $4.725 per million
and reads cost $0.378 per
million. Kody charges no transfer or deletion fee.

Kody adds each UTC day's peak stored bytes. Thirty days at one billion bytes
each count as one GB-month. An upload or download can use multiple chunk
requests. Fractional charges accumulate before hourly settlement, so one funded
interval may take the wallet below zero. These charges belong to the workspace
and do not appear in the per-package breakdown.

When an eligible wallet runs out, new uploads stop. You can still read or delete
existing media. Plans without a wallet keep their storage limit. Account export
reads use a separate path and carry no Chat read charge.

## When credits run out

On usage billing, once both the monthly allowance and prepaid balance are
exhausted, buy credits in **Credits** or wait for the next month. At the monthly
safety cap, contact us about Enterprise to discuss a higher limit.

For Pro organizations with an eligible wallet, usage past each include draws
from the prepaid balance. At $0 you keep the full include. If a meter is over
its include and the wallet is empty, affected cloud runs stop until the balance
is positive or the month resets.

## Check a charge

In **Usage**, open **Credits** for the rate card and ledger. The Chat
attachments total covers the current UTC month, including charges outside the
ten most recent ledger entries. **Where it went** breaks down monthly meter
units and estimated past-include spend by package. Use `usageByPackageGet` for
the same breakdown or `usageTrendGet` for monthly CPU totals. See
[Runtime and efficiency](./platform-efficiency.md) for ways to use less and
[Who pays for visits](./package-apps.md#who-pays-for-visits) for shared apps.
