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

Kody meters unique worker-days, rows read and hosted CPU time. See
[Credits and usage](./credits-and-usage.md) for includes and rates. Reuse stable
code with different inputs to avoid counting a new worker. Runs on your own
[execution context](./execution-contexts.md) use zero cloud worker units unless
they fall back.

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
(republishing changes it); Kody deploys do not add a charge. Local runs cost
zero unless they fall back. `execute` reports `ranOn.workerUnits`.

See **Unique worker-days** under `/@<slug>/-/usage` or `usageGet`. Pro meters
past its monthly include against prepaid credits, then stops; no overage
invoice. Free compute over the include never emails, charges, or blocks. Free
and retired/gifted Pro without prepaid credits keep execute caps. See
[Pricing](https://kody.codes/pricing).

Hosted execute that starts a new worker at or above 80% adds one `warnings`
notice per workspace per UTC month. Free and plans without a wallet do not get
it.

### Usage warnings

Billing contacts get emails at 80% and 100% of each monthly include for unique
worker-days, rows read and CPU time, even when the wallet is funded. With
credits available, usage past the include draws from the shared balance and runs
can continue. The email lists usage, overage rates and the available balance.
With no credits, runs past the include stop until credits are added. Plans
without a wallet do not get monthly include emails.

For what counts and ways to use less, see
[Unique worker-days](#unique-worker-days), [CPU time](#cpu-time), and
[Rows read](#rows-read).

The 80% and 100% usage emails and the execute heads-up are on by default. An
Owner can turn all of them off for an org (personal or team) in **Organization
settings**, **Usage warnings**, with `orgUpdate` (`PATCH /v1/orgs`), or from the
CLI:

```sh
kody api orgUpdate --params '{"usage_warnings":false}'
```

Turning them off stops only the warnings. Limits, credits, and the usage page
(`usageByPackageGet`) are unchanged, and Kody admins still see the crossings.

To see what starts the most workers, open **Where it went** on the usage page or
call `usageByPackageGet`. Each package shows the month's units per meter, even
inside the include. Packages rank by credits first, then by unique worker-days,
rows read, and CPU time in that order. Expand a row on the usage page to see its
meter totals. The Ad hoc row also lists which connections started the most Ad
hoc workers (`adHocConnections`). That list counts unique worker-days (inside
and past the include) for at most the last 14 days of the month.

## CPU time

Each hosted invocation counts the milliseconds your code spends on the CPU. A
warm worker saves worker days but still uses CPU. Cache repeated calculations
and use [local execute](./local-execute.md) for one-off work. Time waiting for
I/O and CPU used by Kody’s platform and capability proxy are excluded. Check
`customer_code_cpu_ms` in `usageGet` or `customerCodeCpuMs` in the monthly
`usageTrendGet` series.

## Rows read

Storage SQL that examines a lot of rows is allowed. Those rows count toward the
monthly **Rows read** include, and usage past the include is billed from
credits, same as unique worker-days. `warning` on the SQL result is set once a
statement examines at least 1,000,000 rows. One read stops after 1,000,000,000
rows examined. Narrow with `LIMIT` or `WHERE`. The separate 1,000-row return cap
only limits how many rows come back in one response.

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
