---
id: credits_and_usage
title: Credits and usage
summary:
  Check your monthly unique worker-days, rows read and hosted CPU time. See what
  Pro credits pay for and what happens when they run out.
category: platform
---

# Credits and usage

Open **Usage** in your organization (`/@<slug>/-/usage`) or call `usageGet`. The
monthly meters reset on the first day of each UTC month and update about once an
hour. Everyone in the organization shares the same monthly amounts.

## What counts

| Meter              |    Free guideline |      Pro includes |    Pro rate past the include |
| ------------------ | ----------------: | ----------------: | ---------------------------: |
| Unique worker-days |        2,000 days |        2,000 days | $0.004 per unique worker-day |
| Rows read          |         5 billion |         5 billion |      $0.002 per million rows |
| CPU time           | 50 million CPU-ms | 50 million CPU-ms |     $0.04 per million CPU-ms |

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

The workspace hosting a [Chat](./chat.md) room pays for its attachments and
recordings. The **Chat attachments** ledger line combines storage, successful
chunk writes and successful reads. Eligible Pro wallets pay Cloudflare R2
Standard rates plus 5%. Storage costs
$0.01575 per GB-month through March 14,
2027 UTC and $0.019425 from March 15,
2027 UTC. Writes cost $4.725 per million
and reads cost $0.378 per million. Kody
charges no transfer or deletion fee.

Kody adds each UTC day's peak stored bytes. Thirty days at one billion bytes
each count as one GB-month. An upload or download can use multiple chunk
requests. Fractional charges accumulate before hourly settlement, so one funded
interval may take the wallet below zero. These charges belong to the workspace
and do not appear in the per-package breakdown.

When an eligible wallet runs out, new uploads stop. You can still read or delete
existing media. Plans without a wallet keep their storage limit. Account export
reads use a separate path and carry no Chat read charge.

## When credits run out

For Pro organizations with an eligible wallet, usage past each include draws
from the prepaid balance. At $0 you keep the full include. If a meter is over
its include and the wallet is empty, affected cloud runs stop until the balance
is positive or the UTC month resets.
[Credit purchases and automatic refill charges are closed](../../packages/worker/src/billing/paid-purchases.node.test.ts).

On Free these three guidelines are informational. Separate monthly safety caps
apply across plans, alongside daily and weekly limits. If you see
`monthly_safety_cap_reached`, check the meter, cap and reset time in the error.

## Check a charge

In **Usage**, open **Credits** for the rate card and ledger. The Chat
attachments total covers the current UTC month, including charges outside the
ten most recent ledger entries. **Where it went** breaks down monthly meter
units and estimated past-include spend by package. Use `usageByPackageGet` for
the same breakdown or `usageTrendGet` for monthly CPU totals. See
[Runtime and efficiency](./platform-efficiency.md) for ways to use less and
[Who pays for visits](./package-apps.md#who-pays-for-visits) for shared apps.
