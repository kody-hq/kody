# 0109 — Bill customer-code CPU, never platform CPU

- **Status:** accepted
- **Date:** 2026-12-18
- **Amends:** [0051](./0051-include-credits-stop.md) and
  [0065](./0065-org-seats-and-prepaid-credits.md) to add a third monthly meter

## Context

Worker days measure distinct code. Running the same worker many times also costs
CPU. A request's total CPU can include Kody's routing, credential checks, proxy
work and bugs. Passing that cost through would make customers pay for work they
cannot control.

## Decision

Apply [include → credits → stop](./0051-include-credits-stop.md) to CPU used by
customer code in hosted sandbox and package-app isolates, with one monthly
include per [billing org](./0065-org-seats-and-prepaid-credits.md). Charge $0.04
per million CPU-ms above it, about twice Cloudflare list. Kody's own work,
including capability proxy CPU, never draws credits. Local runs use the
customer's CPU.

Follow [ADR 0095](./0095-cross-org-package-app-visits-bill-the-visitor-org.md)
for app requests. The org paying for a request's metered work pays for its CPU.
The publisher keeps the worker day and realtime CPU.

## Consequences

Use Cloudflare's measured CPU on eligible invocations. Never infer it from wall
time, request counts, Activity samples, or total platform CPU. Keep zero-CPU
traces for coverage. Historical observations without trusted attribution stay
outside the meter. A miss in best-effort tail delivery can undercount usage.

Keep the budget subject through settlement. Hosted sandbox isolates can stay
warm for one member or automation source. Changing the budget subject never
costs an extra worker day. App requests carry signed attribution per visit.

After classification starts, use a
[forward fix](../rollback.md#d-the-target-predates-customer-code-cpu-billing) to
preserve the meter. An older aggregator can remove the derived CPU totals while
leaving wallet debits in place.

A new runtime can join this meter only when it can separate customer execution
from platform work. A platform protection budget belongs outside billing. See
[usage metering](../architecture/usage-metering.md).
