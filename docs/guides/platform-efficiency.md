---
id: platform_efficiency
title: Runtime and efficiency
summary:
  How unique Dynamic Worker days work across execute, jobs, package exports, and
  other surfaces, and how the acting user plus a stable module graph reuse one
  isolate per UTC day.
category: platform
---

# Runtime and efficiency

Kody meters runs, unique worker-days, verified customer code CPU, Durable Object
rows read (customer and platform), and writes your code makes to storage or app
state. See [Credits and usage](./credits-and-usage.md) for pricing. Reuse stable
code with different inputs to avoid counting a new worker. Runs on your own
[execution context](./execution-contexts.md) use zero cloud worker units unless
they fall back.

## Runs

Runs cost $0.02 in credits per 1,000 runs at the 5x rate. Each run record
created by an `execute` call, job, trigger or webhook counts once, even when the
same worker handles multiple runs. Package app HTTP requests count toward
requests and worker time, not runs.

## Unique worker-days

Saved packages, jobs and apps reuse one worker per UTC day for the same code and
context, no matter how many times they run. Each distinct ad hoc `execute`
script counts as its own worker per UTC day.

To use fewer unique worker-days:

- Keep saved package code stable and reuse the same module graph. Pass changing
  inputs through `params` instead of generating new code.
- Consolidate one-off executes into a saved package or job when you can reuse
  the same code.
- For work that does not need to run on Kody, use
  [local execute with the CLI](./local-execute.md).

`unique_worker_days` / `dynamic_worker_day` counts the first use of a worker ID
per UTC day. Identity follows actor, storage context, code, and your modules
(republishing changes it); Kody deploys do not add a charge. Local runs use zero
cloud worker units unless they fall back. `execute` reports `ranOn.workerUnits`.

See **Unique worker-days** under `/@<slug>/-/usage` or `usageGet`. Under current
prepaid pricing, new organizations get
$10 in free credits each UTC calendar month.
Organizations that existed at launch get $15
each UTC calendar month. Unused allowance does not roll over. Usage draws on
that allowance first, then on prepaid credits. All meters share a single $2,500
usage credit ceiling per organization per UTC calendar month, including usage
paid with manually purchased credits. See
[Credits and usage](./credits-and-usage.md#when-credits-run-out).

### Usage warnings

Kody shows in-app alerts at 50%, 75% and 100% of the monthly allowance. If you
use the full allowance and run out of prepaid credits, new runs stop until you
add credits or the next UTC calendar month starts.

To see what starts the most workers, open **Where it went** on the usage page or
call `usageByPackageGet`. Open a package to see its meter totals. Open Ad hoc to
see which connections started the most Ad hoc workers (`adHocConnections`). That
list counts unique worker-days for at most the last 14 days of the month.

## CPU time

Each hosted invocation counts the milliseconds your code spends on the CPU. A
warm worker saves worker days but still uses CPU. Cache repeated calculations
and use [local execute](./local-execute.md) for one-off work. Time waiting for
I/O and CPU used by Kody’s platform and capability proxy are excluded. Check
`customer_code_cpu_ms` in `usageGet` or `customerCodeCpuMs` in the monthly
`usageTrendGet` series.

## Rows read

Storage SQL charges are based on rows examined. `warning` on the SQL result is
set once a statement examines at least 1,000,000 rows. One read stops after
1,000,000,000 rows examined. Narrow with `LIMIT` or `WHERE`. The separate
1,000-row return cap only limits how many rows come back in one response.

## Surfaces

The unique worker-days meter is tagged with the surface that minted the isolate.

| Surface                      | Typical mint                                |
| ---------------------------- | ------------------------------------------- |
| `execute`                    | Ad hoc MCP / capability `execute`           |
| `job`                        | Package-owned scheduled or `jobRunNow` work |
| `package_export`             | A saved-package export invocation           |
| `workflow`                   | A Cloudflare Workflow run                   |
| `subscription`               | A package subscription handler              |
| `app_fetch` / `app_realtime` | A package app HTTP or websocket isolate     |
| `webhook`                    | Authenticated inbound webhook delivery      |

Stable published module graphs reuse isolates. Ad hoc identity follows actor and
module graph; vary `params` and `packageContext` instead of literals, e.g.
`execute({ code, params: { subject: 'Hello', text: 'Hi' } })` with a stable
export calling `kody.emailSend(params)`.

## Choosing a surface

Search first, then pick the smallest durable home that matches the work:

- A built-in capability or an existing saved-package export, called from
  `execute` or another package.
- A saved package when the behavior will be reused, scheduled, tested, or
  evolved - see [Package lifecycle](./package-lifecycle.md) and
  [Package authoring](./package-authoring.md).
- A [workflow](../use/workflows.md) for durable multi-step or deferred work.

`execute` is the exploration and composition surface. Durable named behavior
lives in a package so later runs share that package's module graph.

## Related

- [Jobs, workflows, and webhooks](./triggers.md) - which surface starts a run
- [Execute and workflows](../use/execute.md)
- [Plans and pricing](https://kody.codes/pricing)
- Contributor metering schema:
  [Usage metering](../contributing/architecture/usage-metering.md)
