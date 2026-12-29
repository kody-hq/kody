# 0110: Monthly per-org safety caps with pull-based alert primitives

- **Status:** accepted
- **Date:** 2026-12-28
- **Amends:** [0051](./0051-include-credits-stop.md): the include stop stays,
  and a second stop now applies to every org

## Context

Kody is moving to one Free plan. Without a price to bound usage, one org can run
up a large Cloudflare bill before anyone notices. The existing monthly stop only
covers three meters and only an empty credit wallet.

## Decision

Give every org a hard stop per UTC month on twelve meters. Each cap is about ten
times the busiest org's use of that meter in December 2026, internal orgs
included, projected to a full month and rounded to a clean number. Keep one cap
table in `universal/monthly-safety-caps.ts` and spread it into every plan, so
the caps ride the existing `org_limit_overrides` path and an admin can raise one
meter for one org.

Read usage from the hourly D1 rollups, the same source as the include stop. Do
not query Analytics Engine on the request path.

Record the first crossing of 25, 50, 75 and 100 percent per org, meter and month
in D1. Core exposes utilization, heavy orgs and crossings through admin
capabilities with a cursor and an acknowledgement. Core sends no alerts and
names no chat or mail vendor; a package decides who hears about a crossing.

## Consequences

A stop can trail real usage by about an hour. An org that is stopped gets a
structured error with the meter, usage, cap and reset time, and stays stopped
until the month ends or an admin raises the cap.

Durable Object duration read zero for every org when the caps were sized, so
that meter is not populated yet and its cap is a placeholder.

The `monthly-safety-cap-enforce` feature flag, on by default, is the off switch.
With it off globally or for one org, a reached cap is logged and work continues.

Tracked cost is priced at Cloudflare list rates from the other meters, including
org-attributable Durable Object writes at $1 per million rows. This estimates
platform cost, not customer charges. Do not allocate global writes to orgs.
