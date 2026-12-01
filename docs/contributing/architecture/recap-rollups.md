# Recap rollups

Long-term monthly activity summaries per person and per org for a future yearly
recap, kept separate from billing `usage_rollups` (24 months). Implementation
lives in `packages/worker/src/usage/recap-rollups.ts`,
`packages/worker/src/usage/recap-rollups-build.ts`,
`packages/worker/src/usage/recap-archive.ts`, and
`packages/worker/src/usage/record-recap-event.ts`.

## Storage

| Data                         | Home                                     | Retention                                                                                                             |
| ---------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Monthly rollups              | D1 `recap_monthly_rollups` (APP_DB)      | Until account deletion                                                                                                |
| Current-year hourly activity | R2 `RECAP_ARCHIVE` under `recap-raw/v1/` | The calendar year; pruned once its recap is built (`recapWrappedBuiltYears`), or from March 1 next year as a backstop |
| Recap-only events            | Analytics Engine `RECAP_EVENTS`          | About 90 days (AE window)                                                                                             |

D1 holds the rollups because account export, account deletion, fleet
enumeration, and recap reads need indexed rows; one row is a few hundred bytes,
so a year is a few kilobytes per person. The raw year lives in R2 so it does not
grow `APP_DB`. Analytics Engine feeds both inside its retention window.

## Recap events

`recordRecapEvent()` writes the closed `RecapEventType` union
(`packages/worker/universal/recap-event-types.ts`): `search`, `package_publish`,
`app_open`, `credential_connect`. These are user actions nothing bills, so they
never enter `USAGE_EVENTS` or `usage_rollups`.

Production dataset `kody_recap_events` (preview: `kody_recap_events_preview`),
bound on origin and platform. Schema: `index1` org id, `blob1` org id, `blob2`
event type, `blob3` actor person id, `blob4` entity id (package id or
integration slug, empty for search), `double1` = 1. No query text, source,
emails, secret values, or conversation text. Writes need both an org and an
actor, are synchronous, never throw, and no-op without the binding.

Chokepoints:

- MCP `search` completion
  (`packages/worker/src/mcp/tools/search-tool-runner.ts`)
- Package publish (`packages/worker/src/package-registry/service.ts`)
- Signed-in package app session creation (handoff in
  `packages/worker/src/app/package-app-origin.ts`, OAuth host auth in
  `packages/worker/src/app/package-app-oauth-host-auth.ts`)
- New integration connections (`packages/worker/src/integrations/service.ts`)

## Rollup fields

- **Counts:** `executes`, `package_runs` (`package_export`), `job_runs`,
  `workflow_runs`, `git_pushes`, `emails_sent` from `USAGE_EVENTS`; `searches`,
  `publishes`, `app_opens`, `credentials_connected` from `RECAP_EVENTS` (`NULL`
  for months before `2026-12`, never invented).
- **Interactive shape:** `active_days`, `busiest_day`, `busiest_day_events`,
  `longest_streak_days` count only events with an actor person (automation
  counts toward org totals, not streaks).
- **Top entities:** `top_json` holds at most five of the subject's own package
  names (a package the event's org owns) and integration slugs, each with a
  count. Lifetime firsts stay on the `users` activation stamps.
- **Subject key:** Org rows cover all activity in the org; person rows cover
  activity the person performed. A person and their personal org share an id, so
  the key is `(user_id, subject_kind, month)`.

## Scheduled lane

`recap_rollups` runs hourly at minute 40. Each run:

1. Recomputes the current month (and the previous month during its first seven
   days) from Analytics Engine. A recompute, not an increment, so reruns are
   idempotent.
2. Backfills up to four older months (24 months back), newest first. A month
   fully inside the AE window (85 days) rebuilds from events; older months copy
   per-org counts from `usage_rollups` with person rows, shape fields, and
   recap-event counts left `NULL`. A `usage_rollups` row never overwrites an
   `events` row. Each finished month writes a marker under
   `recap-state/v2/backfill/` in `RECAP_ARCHIVE`, so the backfill resumes and
   never repeats.
3. Archives finished UTC days still in the AE window to
   `recap-raw/v1/{year}/{user|org}/{id}/{day}.ndjson` (hourly counts: event
   type, org or interactive flag, package or integration id, count), 500 puts
   per run, resuming after the last written key, with a done marker per day.
4. Prunes prior raw years once listed in `recapWrappedBuiltYears` or from March
   1 of the next year as a backstop, 5,000 deletes per run until the year is
   empty.

## Deletion and export

Account deletion and org hard purge delete the D1 rows (`data-targets.ts`) and
every archive object for the id (`deleteRecapArchiveForSubject`). Account export
includes the D1 rows. The raw archive is excluded: it is a short-lived
correction buffer of hourly ids and counts (no content), pruned once its year's
recap is built (`recapWrappedBuiltYears`), or from March 1 of the next year as a
backstop.

## Related

- [Usage metering](./usage-metering.md) — billing `USAGE_EVENTS` and
  `usage_rollups`
- [Data storage](./data-storage.md) — D1, R2, and account lifecycle inventories
