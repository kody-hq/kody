# Schedules and freshness

| When (UTC)                       | Who               | What                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `*/5` during 00:30–06:10         | Production worker | Staging export: resume the oldest stranded day (progress without summary, today − ≤14 days), else stage today (cheap no-op once complete)                                                                                                                                                                                                                                                  |
| Every 5 min outside 00:30–06:10  | Production worker | Staging catch-up: resume the oldest stranded day (progress without summary, today − ≤14 days); cheap no-op otherwise                                                                                                                                                                                                                                                                       |
| 06:15                            | Production worker | Staging watchdog: missing today's summary with no older stranded days, today complete while earlier days are stranded, catch-up with no advance for 2h, or the oldest stranded day 2+ UTC days behind, fails → Sentry. A one-day backlog that is still advancing does not page                                                                                                             |
| Every 15 min                     | Control plane     | Seal recent complete days from the sealed paced D1 nights and staging summaries. Already-sealed days verify only their signed full manifest.                                                                                                                                                                                                                                               |
| 09:00, then hourly               | Control plane     | Today's full manifest still missing at the start of the scan → Sentry, fingerprint `dr / full-seal-blocked / full-seal-deadline-missed`. The scan still attempts the seal.                                                                                                                                                                                                                 |
| Every 15 min                     | Control plane     | Yesterday's full seal still blocked (any reason except a missing staging summary) → Sentry, fingerprint `dr / full-seal-blocked / <reason>` or `<reason>:<source>`.                                                                                                                                                                                                                        |
| Every 15 min                     | Control plane     | The scan stops admitting R2 calls after 10 minutes or at 20,000 calls, including retries. It logs `full-backup-seal-scan-stopped` with `seal-scan-wall-budget-exhausted` or `r2-call-budget-exhausted`; the next scan reuses completed immutable copies. Hitting the Workers subrequest limit also stops the scan and reports `dr / seal-scan-subrequest-limit / worker-subrequest-limit`. |
| On skip                          | Production worker | A storage identity left out after 3 aborted attempts → Sentry, fingerprint `dr / export-storage-identity-skipped`                                                                                                                                                                                                                                                                          |
| `*/5` during 00:30–06:10         | Production worker | Paced D1 walk (`dr_d1_paced_backup`): APP_DB, AUDIT_DB, and JOBS_DB                                                                                                                                                                                                                                                                                                                        |
| Every 5 min outside 00:30–06:10  | Production worker | Paced D1 catch-up: resume the oldest incomplete paced night (today − ≤14 days)                                                                                                                                                                                                                                                                                                             |
| 06:15                            | Production worker | Paced D1 watchdog: tonight's paced staging still missing, or yesterday's staged night unsealed → Sentry. A source staged but still sealing does not page                                                                                                                                                                                                                                   |
| Hourly `:45` outside 00:30–06:10 | Production worker | Paced D1 freshness: staged sources that have yet to seal → Sentry, for yesterday and, from 12:00, today                                                                                                                                                                                                                                                                                    |
| Sunday 07:00–08:59               | Production worker | Paced D1 restore drill: resumable per source, verify tip checksums; failure → Sentry                                                                                                                                                                                                                                                                                                       |

## Stranded staging days (manual finish)

Failure mode: the nightly exporter hard-stops when the window closes, so a night
with too much work leaves `staging/{day}/exporter/progress.json` without
`exporter/summary.json`. The 06:15 watchdog pages when tonight is genuinely
incomplete and not deferred for older backlog; without a summary the day can
never seal. Nightly and daytime catch-up ticks (table above) should finish a day
well inside 24h: Mailbox and RunLog read 8 owners at a time, and each nightly
tick budgets 150s of staging work. Daytime catch-up and operator ticks budget
45s. The storage export logs both pages processed and dumps completed, since one
large dump can advance across multiple ticks. When more than one day in the
lookback is stranded, both lanes finish the oldest first so earlier days seal
before later nights stack more backlog. The hourly control-plane seal (16-day
lookback, matched to catch-up plus overnight gap) then seals it — no operator
action needed.

Operate manually when catch-up is stuck, the day has already fallen outside the
catch-up lookback, or you want the day finished immediately:

```sh
DAY='YYYY-MM-DD'
curl --fail-with-body \
  --request POST "$PRIMARY_WORKER_ORIGIN/__maintenance/dr-export" \
  --header "Authorization: Bearer $DR_RESTORE_SECRET" \
  --header "Content-Type: application/json" \
  --data "{\"day\": \"$DAY\"}"
```

Each request runs up to 5 resume ticks (`maxTicks`, 1–10) with the normal ~45 s
budget and lease semantics, so it is safe alongside scheduled catch-up ticks.
Repeat until the response reports `"summaryWritten": true` (or
`"reason": "already-complete"`). The endpoint is resume-only: a day with no
staged progress returns `"reason": "no-staged-progress"` instead of starting a
fresh export for a past day. After the summary exists, the next hourly
control-plane seal covers the day if it is within the 16-day seal lookback;
otherwise seal it from the admin UI (`POST /actions/seal-day`).

From Kody MCP `execute`, pass `"maxTicks": 1` and loop until `summaryWritten` or
`already-complete`. Each tick can use the full ~45 s export budget; `maxTicks`
2+ holds the MCP request open past the client timeout (~60 s). Shell `curl` can
keep the default of 5.

Page yourself on paced freshness or watchdog Sentry issues, seal failures
(`paced-d1-seal-missing`, `paced-d1-seal-corrupt`), paced drill failures, or
unexpected disablement of the enable gates. REST-era days are not restorable;
their immutable media stays unchanged until it ages out.

## Paced D1 seals

The paced walk seals each finished table before walking the next table. Staging
keeps a cursor per table tied to the staged table manifest digest. A tick
checkpoints a bounded unit before yielding on time: a validated index part, a
copied part pair, or a completed table seal. No part is copied until its table's
index has passed ordering validation. The sealed night manifest is published
only after all tables are sealed. Older nights that already have a staging
manifest resume through their existing source seal cursor
(`seal-progress-v1.json`) without walking D1 again.

During the nightly window, the delta walk has a 90 second budget excluding time
spent in the table sealer. Catch-up and operator delta ticks have a 45 second
walk budget. Both have a 120 second combined budget. Full-base nights retain a
180 second combined budget. These are soft deadlines checked after bounded
units, not limits on the number of tables per tick.

In `dr_d1_paced_backup_tick`, use `sealProgress` to compare the frontier across
ticks for the same day and source `binding`. Its entries report the next
`phase`, `table` and `nextPart`, cumulative `tablesSealed` out of `totalTables`,
and this tick's `tablesSealedThisTick`, `partsValidated`, `partsSealed` and seal
`elapsedMs`. The top-level `tablesCompleted` only counts staging work. Use
`walkProgress` for this tick's rows read, UTF-8 bytes staged (data and index),
current table on yield, and yield reason. If the frontier stops moving, check
the scheduled lane's failure logs and the staging seal cursor.
