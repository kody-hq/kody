---
id: flake_hunter
title: Flake Hunter
summary:
  Homepage cron example: a package-owned daily job that scans CI for flaky
  end-to-end runs, stays quiet on a clean day, and only acts when a flake
  signal is present. Load this when someone asks how Flake Hunter works or how
  to hang a schedule on a package they own.
category: platform
---

# Flake Hunter

Schedule a package to scan CI for flaky end-to-end jobs, stay quiet on a clean
day, and wake an agent only when it finds a signal. Search Community for
`e2e-flake-hunter` to reuse a scanner. See [Triggers](./triggers.md) for
schedule setup.

## The job

At 4 a.m. America/Denver, scan 24 hours of GitHub Actions runs on the configured
repo. Start at most one investigation when a job reports an end-to-end flake. A
clean day is silent. Optionally wake a Cursor Cloud Agent: ship obvious fixes
through the repository's review flow and email recommendations for harder cases.
A fork can stop at scan and notify.

## Package shape

Declare the schedule in `package.json#kody.jobs` so it travels with the code it
runs:

```json
{
	"kody": {
		"jobs": {
			"daily": {
				"entry": "./src/daily.ts",
				"schedule": { "type": "cron", "expression": "0 4 * * *" },
				"timezone": "America/Denver",
				"enabled": false
			}
		}
	}
}
```

Publish with `"enabled": false`. The entry's default export receives the job's
`params` (set with `jobUpdate`) as its first argument; this one needs none. The
usual shape is a thin module that calls a callable export and notifies only when
there is news:

```ts
import sweep from './sweep.ts'

export default async function daily() {
	return await sweep()
}
```

Keep the scan itself callable from `execute` so you can prove it before the
clock does:

```ts
import scan from 'kody:@you/e2e-flake-hunter/scan'

export default async function main() {
	return await scan()
}
```

- Shared implementation accepts an optional cursor (`since` / last seen run id)
  and returns `{ flakes, message }`.
- A read-only `./scan` export never spawns work and never sends mail. Use it
  from chat and from the scheduled wrapper's dry path.
- A `./sweep` export runs the scan, records the newest run id in
  `packageStorage()`, and only then starts one investigation or `emailSend`.
- `emailSend` only mails the account's own verified address. Skip it when
  `flakes.length === 0`. An empty digest every morning trains people to ignore
  the real one.
- Each job run gets a job-scoped scratch bucket. The cursor belongs in
  `packageStorage()`, not in the scratch bucket.

`jobRunNow` fires one run for debugging. `jobUpdate` flips `enabled` after that
run looks right. Name and source stay in the repo.

## Example prompts

> Fork a flake scanner into my org and adapt it to my repository. Run its
> read-only `./scan` first; then test `./daily` and enable the schedule. Show
> the next tick and the result. To pause alerts temporarily, use the package's
> `./pause` rather than disabling its schedule.

## What you see

Find schedule and next tick on **Jobs**, past runs on **Activity**, and dedupe
state or alert pause in package storage.

## Where to go next

- [Jobs, workflows, and webhooks](./triggers.md) - when to pick a job versus a
  webhook, a subscription, or the inbox.
- [Package lifecycle](./package-lifecycle.md) - test a scheduled wrapper before
  enabling it.
- [How Kody works](./how-kody-works.md) - the quieter daily-email loop this
  example is built on.
- [Sentry Issues](./sentry-issues.md) - the webhook sibling on the same homepage
  row.
