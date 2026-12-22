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
| Unique worker-days |           50 days |        2,000 days | $0.004 per unique worker-day |
| Rows read          |       500 million |         5 billion |      $0.002 per million rows |
| CPU time           | 20 million CPU-ms | 50 million CPU-ms |     $0.04 per million CPU-ms |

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

## When credits run out

On Pro, usage past each include draws from the organization's prepaid balance.
At $0 you keep the full include. If a meter is already over, new cloud work
stops until you add credits or the month resets. You never receive an overage
invoice. Adding credits covers future usage.

On Free the monthly meters are informational. Daily, weekly and other hard
limits still apply. Plans without a credit wallet have no usage charges. See
[Pricing](https://kody.codes/pricing) for the plan comparison.

## Check a charge

In **Usage**, open **Credits** for the rate card and ledger. **Where it went**
breaks down monthly meter units and estimated past-include spend by package. Use
`usageByPackageGet` for the same breakdown or `usageTrendGet` for monthly CPU
totals. See [Runtime and efficiency](./platform-efficiency.md) for ways to use
less and [Who pays for visits](./package-apps.md#who-pays-for-visits) for shared
apps.
