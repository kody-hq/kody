# 0004: Status page as a separate worker with its own storage

- **Status:** accepted
- **Date:** 2026-08-04

## Context

The platform needed a public status page. A status page's core job is to stay up
while the product is down, so serving it from the main `kody` worker would
defeat the point: a bad deploy, a worker-level exception, or an `APP_DB` outage
would take the status page down with the product. Third-party hosted status
services were considered and rejected as a new external vendor for a small,
self-contained need; the repo already had a second-worker precedent in
`packages/backup-control-plane/`.

## Decision

The status page is an independently deployed worker (`packages/status/`,
`status.kody.build`) that observes the product strictly from the outside via
public endpoints (and a jobs-worker service binding, not a public jobs
hostname), and stores probe history, incidents, and notification state in its
own Durable Object — never in `APP_DB`. The main worker exposes
`GET /health/components` (cheap per-binding checks) so the prober can report
storage subsystems individually. Operator alert email goes through the
Cloudflare Email REST API under a strict policy: one email per outage episode,
one reminder per day while unresolved, one all-clear on recovery, all under a
daily cap.

Status data is global operational telemetry, not user data, so the per-user
isolation invariant is not implicated; the status worker holds no user state and
no `APP_DB` access.

## Consequences

Public cards are product-affecting surfaces. Operator-only bindings such as
`AUDIT_DB` stay on `GET /health/components` and are not public cards.

The status page survives main-worker deploy failures, code regressions, and D1
outages, but shares Cloudflare as a platform — a full Cloudflare outage takes
both down. If that residual risk ever matters, add an external ping service on
top; do not move the status page into the main worker. The status worker
duplicates a small amount of email-sending code rather than importing from
`packages/worker` (import boundaries keep it dependency-free). Incident records
are probe-derived only; manually posted incident narratives are a possible later
addition, not built now (see the 2026-09-02 update).

The canonical hostname is `status.kody.build`, in a separate DNS zone from the
product so incidents affecting the product's domain do not also take down its
status hostname. The status worker still attaches `status.kody.codes` for a
path- and query-preserving 308 redirect, with authenticated maintenance routes
served on both hosts for existing callers.

## Later update (2026-09-01)

`status.heykody.dev` is no longer a worker custom domain or deploy healthcheck
fallback. At the time, `status.kody.codes` became the sole attached hostname.
See [0044](./0044-retired-brand-domains-stay-retired.md).

## Later update (2026-09-02)

Operator-authored retrospectives are now a supported attachment on a
probe-derived incident, not a second incident system. Probes still open and
resolve incidents. A resolved incident may carry an optional public writeup
(what happened, impact, timeline, cause, what we did, what we will change)
stored on the status Durable Object and rendered on `/` and `/status.json`.

The write path is `POST /__maintenance/incidents/:id/retrospective` on
`status.kody.build`, authenticated with the existing
`STATUS_INCIDENT_EVENT_SECRET` bearer. It does not go through origin or
`APP_DB`, so a down main worker cannot block a retrospective. There is no public
unauthenticated write. Open incidents cannot receive a writeup until probes
resolve them.

`DELETE /__maintenance/incidents/:id` uses the same bearer to remove a resolved
incident whose impact check showed no user impact (health-check-only), and
recomputes that day's rollup so the day bar clears. Open incidents cannot be
deleted.
