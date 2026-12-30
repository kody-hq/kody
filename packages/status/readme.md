# kody status worker

The public status page for kody, served at
[status.kody.build](https://status.kody.build). It is deliberately a separate
Cloudflare Worker with its own storage so it stays up when the main worker's
deploys, code, or database are broken (see decision record 0004).

## How it works

- A cron trigger runs one probe pass per minute:
  - `GET /health` and `GET /health/components` on the primary origin
    (`kody.codes`)
  - the unauthenticated OAuth challenge on `/mcp`
  - package-runtime liveness `GET /__runtime/health` on `kody.run` (JSON
    `status: "ok"`; an apex 302 is not up)
  - jobs-worker `GET /health` and `GET /health/components` over a service
    binding (no public jobs hostname; JOBS_DB rides on the Jobs component)
  - **Package execution** imports a real package and uses a stored credential
    once per minute. The verifier expects the default scoped Key injection
    (`Authorization: Bearer`) and records success against the nonce for the
    active run. The execute client allows 30 seconds for a response. If that
    response fails, a matching callback within 32 seconds of the request start
    still counts as a successful check. A valid execute result also counts as
    success on its own. See [canary provisioning](./fixtures/canary/README.md).
    A transient platform error is retried once only if execute confirms the
    module never started and it is safe to retry. Both attempts share the
    original 30-second execute deadline. When the canary still fails, a fresh
    `/health/components` read can corroborate working execution. A successful
    live MCP or `/v1/execute` run must have finished between two minutes before
    the check started and the end of the check, at least 45 seconds after the
    latest recorded live platform failure, if any. This accounts for subsequent
    failures that may coalesce into that record. Only confirmed live heartbeats
    qualify; unmarked legacy heartbeats do not. The live evidence excludes both
    status probes and contains no caller or run data. The contradicted sample is
    stored as failed, with its reason and an evidence note, but does not count
    toward downtime or paging. It breaks the failure and recovery streaks
    without changing the component state. Missing, stale, or unreadable evidence
    leaves normal canary accounting in place. An open incident still needs two
    successful canary checks to recover.
  - Execute health: a successful live execute completion in the previous minute
    (read from `/health/components`) skips the hourly MCP synthetic. Otherwise
    the worker runs at most one authenticated
    `POST /__maintenance/mcp-execute-health` per rolling hour. Failed attempts
    consume that budget. Public `/` and `/status.json` never trigger that
    execute. When the Durable Object's last-success timestamp is already outside
    the one-minute skip window, those public reads refresh `executeEvidence`
    from origin `GET /health/components` (same cheap timestamp-only field the
    cron uses; a down origin fails open to stored state; persist and cron
    synthetic writes merge with any newer timestamp written during those
    fetches). The public card treats organic or synthetic success in the last
    hour as recently verified — organic traffic alone keeps the card green; the
    hourly synthetic is an optional fallback when traffic is quiet. Missing or
    stale telemetry is unknown, not an outage, and does not change overall
    status or hide other incidents.
- Public storage cards are the main-worker bindings that take the product down
  (`app_db`, `kv`, `assets`). They move only when `GET /health/components`
  returns a JSON report for that binding. An origin HTTP 503 or unreachable
  fetch during a deploy is the App card, not a storage outage. Operator
  `GET /health/components` reports `audit_db` as well; it is not a public card
  and does not open incidents or send alert email.
- A single `StatusStore` Durable Object (SQLite) stores per-minute samples (25
  h), daily uptime rollups (90 days), incidents, and sent notifications.
- A component opens and pages an incident only after three independent,
  consecutive checks agree it failed (about three minutes). A failed probe
  response with independent success evidence stays in the sample log without
  counting toward an incident or downtime. Two consecutive successes resolve an
  incident. The thresholds are independent (`failureThreshold` and
  `recoveryThreshold` in `incidents.ts`), and apply to every component.
- Day bars and the uptime percentage follow those opened incidents. Isolated
  probe failures below the threshold stay in the 25h sample log only. They do
  not increment daily failed counts or paint a day amber. A day turns amber when
  an incident covered it for under an hour and under 5% of that day's probes
  failed; red when the incident lasted an hour or more, or at least 5% of probes
  failed. Every card reserves 90 slots; untracked days remain vacant.
- Incident transitions page operators via the Cloudflare Email REST API
  (`ALERT_EMAIL_TO`), the official Discord bot, and Web Push from this Worker.
  Probe incidents also get a daily email reminder while they remain open. Alert
  links use `STATUS_PAGE_URL`. Per-channel results and bounded retries are
  stored separately; one failed channel does not prevent the others. Status
  transitions and Sentry each have their own rolling daily budgets.

## Independent operator paging

Deploy syncs the official `DISCORD_BOT_TOKEN` to the status Worker as
`STATUS_OPS_DISCORD_BOT_TOKEN`, using the existing private ops channel in
`STATUS_OPS_DISCORD_CHANNEL_ID`. It also syncs the existing `VAPID_PRIVATE_KEY`
and optional `VAPID_SUBJECT`.

- For browser push, use `adminStatusPushEnrollment({})` to mint a single-use,
  five-minute enrollment code as a Kody site admin. On the status page open
  **Ops notifications (Kody admins)**, enter the code in the browser to
  subscribe, and enable notifications. On iOS, install the app from the status
  page first and use the installed app. Disable that browser from the same form
  with a fresh code. Admin authorization is checked when minting the code. The
  status worker verifies it and stores the browser subscription in its own
  Durable Object; sends have no dependency on the app or its database. Expired
  endpoints are removed on HTTP 404 or 410. Re-enroll after migrating the status
  hostname because browser subscriptions are origin-bound.
- For Sentry, set GitHub secret `STATUS_SENTRY_WEBHOOK_SECRET` to the internal
  integration's signing secret and target the status worker's
  `POST /__maintenance/sentry-alert` route. Use issue alert and metric alert
  rules. Deliveries must carry `sentry-hook-signature` and
  `sentry-hook-resource`. Unsupported signed resources return 200 without
  paging. The route queues delivery before acknowledging; same-issue deliveries
  in a given hour are deduplicated by level. Keep any existing triage
  integration separate from this paging integration.

## Review 90 completed UTC days

Use the [offline review](../../tools/status-window.ts) with a public
[status snapshot](https://status.kody.build/status.json). The date argument is
the exclusive UTC end. With the snapshot alone, omit the date to use its
generation date. When supplying daily aggregates, pass the date first and the
file path second. For the same default, use the UTC date from the snapshot's
`generatedAt` field.

```sh
node -e "fetch('https://status.kody.build/status.json').then(r => r.text()).then(t => process.stdout.write(t))" | node tools/status-window.ts
node tools/status-window.ts "$UTC_END" "$PRIVATE_DAILY_AGGREGATES" < "$PUBLIC_SNAPSHOT"
```

The live feed includes today's partial slot. One snapshot therefore has at most
89 earlier dates. Zero samples and absent rows contribute no successes. The
cadence counts compare recorded probes to 1,440 per UTC day. Even a matching
count cannot prove every minute was observed. Declared outage minutes are
separate from probe counts. Older snapshots can double count overlapping
intervals. Totals above 1,440 minutes remain visible as incidents with unknown
duration and do not count towards `incidentDaysMeasured`. The probe counts
remain usable. Smaller overlaps cannot be recovered from daily totals alone.
Compare components side by side. Never sum their minutes into user downtime.
Follow-through counts cover listed probe incidents starting inside the window,
after excluding corrections marked for removal. The lists are bounded and
retrospective presence is measured at snapshot time.

For the optional second input, use only approved daily aggregates outside the
checkout. Supply arrays named `deploys` and `workloads` with rows like these.

```json
{
	"deploys": [{ "day": "2026-06-01", "count": 2 }],
	"workloads": [
		{
			"day": "2026-06-01",
			"surface": "package",
			"attempts": 50,
			"failures": 1,
			"retries": 2,
			"limited": 1,
			"latencyMs": { "samples": 40, "p50": 60, "p95": 250, "p99": 600 }
		}
	]
}
```

Keep `scheduled`, `package`, `publish` and `interactive` attempts separate.
Every workload row requires `day`, `surface` and `attempts`. Omit the row if the
attempt count is unknown. Count retries as attempts and limited attempts as the
ones hitting resource limits. Include `latencyMs` only when you know its
`samples` count. Percentiles need at least one sample. Omit unmeasured
percentiles and counters. A deployment row requires both `day` and `count`.

Each counter has its own measured days and denominator. Daily percentiles retain
their sample counts. Do not average them into a window percentile. Use a
consistent deployment source and day definition, such as successful production
workflow runs by UTC creation day. A workflow can skip a publish. Compare
incident dates with adjacent dates and verify actual rollout times before
attributing a symptom. Missing workload metrics, unobserved dates and incomplete
follow-through stay open for operator evidence.

## Manual incidents

Site admins can call `adminStatusIncident` to list, create, update, or resolve
manual incidents. Production sets `STATUS_MANUAL_INCIDENT_ORIGIN` to
`https://status.kody.build` in `packages/worker/wrangler.jsonc`; no GitHub
Actions variable is needed. To target another status worker, set the Worker
environment variable to its HTTPS origin. Keep the existing shared
`STATUS_INCIDENT_EVENT_SECRET` configured.

```ts
import { kody } from 'kody:runtime'

export default () =>
	kody.adminStatusIncident({
		action: 'create',
		title: 'Delays in package execution',
		bodyMarkdown:
			'We are investigating intermittent delays in package execution.',
		impact: 'degraded',
		components: ['package_execution'],
		confirmPublic: true,
	})
```

Create requires `title`, `bodyMarkdown`, and `impact` (`degraded`,
`partial_outage`, `major_outage`, or `maintenance`). Update and resolve require
the returned `id`; updates can change the published copy or append a timeline
`note`, including on resolved incidents. Every write requires
`confirmPublic: true` after reviewing the text for private identifiers and
credentials; there is no separate approval URL. Create and resolve send real
pages. The public `manualIncidents` array in `/status.json` is additive: the
existing probe `openIncidents` and `recentIncidents` arrays are unchanged.

The same site-admin capability also accepts audited historical corrections:

- `exclude` takes a resolved **probe** incident `id` and a public `reason`.
  Apply it while the incident's entire sample window is still retained. It
  persists exact per-day counts from the span, removes its failed attempts from
  both the uptime numerator inputs and denominator, and removes the span from
  severity. The public incident remains visible with the exclusion reason. The
  original samples and rollups are not edited.
- `attach` takes a resolved **manual** incident `id`, one `component`, and
  `windows` containing ISO UTC `startedAt` and `resolvedAt` timestamps. It moves
  the published body under that component and keeps the original fragment link.
  Use it for days without probe coverage: it counts only the declared outage
  minutes, not the full day, and rejects dates with recorded probe samples to
  avoid double-counting. No probe samples are created.

Both require `confirmPublic: true`. They record the actor and time with the
correction, and do not send an incident notification.

When an incident opens or resolves, the worker also POSTs a small JSON payload
to the main worker (`POST /__maintenance/status-incidents`) when the shared
Worker secret `STATUS_INCIDENT_EVENT_SECRET` is set. That path fans
`status.incident.opened` / `status.incident.resolved` to admin package
subscriptions. The notify is fire-and-forget with a short timeout so a down or
missing secret cannot stall probes or email. When the secret is unset, packages
can reconcile from `GET /status.json`.

That event rides the main origin, so it cannot fire when `kody.codes` itself is
down (the 2026-11-20 Western Europe outage timed out all five event POSTs). For
that case the worker also wakes a Grok Bot directly, never through the main
origin:

- After each probe tick, every incident that opened in that tick goes out as one
  wake: component names, probe detail, `startedAt`, and the status page link.
  When every woken incident has resolved and nothing is open, one all-clear wake
  follows.
- Sent wakes are recorded in `StatusStore` (`bot_wakes` and
  `bot_wake_incidents`) before the POST, so retries and flaps never resend for
  the same incident ids. A daily cap (`STATUS_GROK_BOT_WAKE_DAILY_LIMIT`,
  default 12) bounds wakes during a flapping day.
- The POST body is `{ id, name, prompt }` (`STATUS_GROK_BOT_ID` and
  `STATUS_GROK_BOT_NAME` vars, currently `cole`) to the Worker secret
  `STATUS_GROK_BOT_WAKE_URL` (full HTTPS webhook URL) with
  `Authorization: Bearer $STATUS_GROK_BOT_WAKE_TOKEN`. Every `{` that starts a
  `{{` sequence is serialized as `\u007b`, so the body never carries a raw
  placeholder opener.
- The wake is fire-and-forget in `waitUntil` with a 5 second timeout, so it
  never stalls probes or alert email. When either secret is unset the wake is
  skipped with one `status-grok-bot-wake-skipped` warning per batch.

The deploy workflow syncs both Worker secrets from the GitHub Actions secrets of
the same names when they are present and skips them when they are absent.

Resolved incidents may also carry an optional operator retrospective (what
happened, impact, timeline, cause, what we did, what we will change). Probes
remain the source of truth for open vs resolved. The writeup is attached
narrative, stored on `StatusStore`, and shown on the public page inside a
`<details>` block so the incident list stays glanceable. `/status.json` includes
`retrospective` on each incident (`null` when none is published).

Site admins and their authorized agents can publish or replace a resolved probe
incident's retrospective in one audited call. Use the incident id from
`recentIncidents` in `/status.json`. Review all text for public release first.

```ts
import { kody } from 'kody:runtime'

export default () =>
	kody.adminStatusIncident({
		action: 'retrospective',
		id: 10,
		confirmPublic: true,
		retrospective: {
			whatHappened: 'Job processing paused.',
			impact: 'Scheduled jobs ran late.',
			timeline: [{ at: '2026-09-02T21:57:54Z', note: 'Processing paused.' }],
			cause: 'The queue reached capacity.',
			whatWeDid: 'Restored capacity.',
			whatWeWillChange: 'Alert on queue depth.',
		},
	})
```

Each narrative field takes 1 to 2,000 characters. Include 1 to 24 timeline
entries with nonempty `at` (up to 80 characters) and `note` (up to 500). Verify
the returned `publishedAt` and the copy in `/status.json`. Publishing again
replaces the writeup and stamps a new publication time.

If the main origin is down, run `status-incident-retrospective.yml` from main
with `incident_ids` (comma-separated), `retrospective_json` (the serialized
retrospective object alone), and
`confirm: publish status retrospective <incident_ids>`. For an existing
committed payload, supply `retrospective_file` under
`packages/status/retrospectives/` instead of `retrospective_json`. Both the
admin call and inline workflow work without committing a file or deploying a
change.

The workflow posts directly to the status worker using the Actions secret.
Operators with the bearer can also call this endpoint directly:

```bash
curl -fsS -X POST \
  "https://status.kody.build/__maintenance/incidents/10/retrospective" \
  -H "Authorization: Bearer $STATUS_INCIDENT_EVENT_SECRET" \
  -H "Content-Type: application/json" \
  --data @packages/status/retrospectives/jobs-2026-09-02.json
```

`STATUS_INCIDENT_EVENT_SECRET` is the same Worker secret already synced from
GitHub Actions. When it is unset, the route returns 503. Open incidents return
409; unknown ids return 404. There is no public unauthenticated write.

The 2026-09-02 Jobs incident payload lives at
`packages/status/retrospectives/jobs-2026-09-02.json` (status incident id 10).
The 2026-11-20 Western Europe outage payload lives at
`packages/status/retrospectives/app-2026-11-20.json` (status incident ids 12 to
16).

A resolved incident that turned out to be health-check-only can be deleted with
a bearer `DELETE` on the same host:

```bash
curl -fsS -X DELETE \
  "https://status.kody.build/__maintenance/incidents/11" \
  -H "Authorization: Bearer $STATUS_INCIDENT_EVENT_SECRET"
```

The secret lives only in GitHub Actions, so the usual way to run this is the
`🧹 Status Incident Delete` workflow (`status-incident-delete.yml`) from main
with `incident_id` and `confirm: delete status incident <id>`. Agents dispatch
it through `@kentcdodds/github` as kody-bot.

The delete removes the incident row and recomputes `daily_stats.failed` for the
days it covered, so the day bar loses its amber or red marker. Days no other
incident covers drop to zero failed. Days shared with another incident only lose
the deleted span's failed samples, or one failure per incident minute once those
samples are past the 24h retention. Open incidents return 409, unknown ids 404,
and an unset secret 503. Alert emails and `status.incident.*` package events
already sent for the incident are not retracted.

## Retrospectives

Every resolved incident gets an impact check. The outcome decides whether it
gets a public retrospective or is deleted.

1. **Start with the impact-check queries** for the incident window (open time
   minus a few minutes through resolve time):
   - Workers analytics per minute for the main worker: requests, errors, and 5xx
     by status.
   - Sentry events for the window compared with the baseline before it.
   - D1 analytics for the affected database: read and write queries, rows, and
     latency per minute.
   - Run errors: failed jobs and execute runs in the window.
2. **Real user impact** means Workers errors, 5xx responses, or Sentry events
   above baseline during the window. That incident requires a retrospective,
   published within 3 business days of resolve:
   - Review the narrative and timeline for public release.
   - Publish with `adminStatusIncident` or the inline workflow above and verify
     the resolved incident in `/status.json`.
3. **Health-check-only** means the probe failed but none of those signals moved.
   Record the evidence (the query results and the likely cause) in the PR,
   issue, or thread that approved the cleanup, then remove the incident with
   `DELETE /__maintenance/incidents/:id`. Example: status incident 11 (`app_db`,
   2026-10-12 13:21:14Z–13:22:11Z) had 0 Workers errors, 0 Sentry events, and
   normal D1 reads; a D1 write burst likely slowed the probe, so it was deleted.

Changing incident-opening thresholds is a separate decision; do not adjust them
as part of an incident cleanup.

## Provider incidents (Cloudflare)

Each cron tick also fetches Cloudflare's public Statuspage feed
(`incidents/unresolved.json`, no auth, short timeout) and caches a filtered
subset in the Durable Object (~60s refresh, stale-tolerant for a few minutes).
Only incidents whose affected components intersect products kody runs on are
kept: Workers, D1, R2, Workers KV, Durable Objects, Queues, Vectorize, Email
Routing, and Access. Regional PoPs, Stream, Magic Transit, and other unrelated
products are dropped.

When that filtered list is non-empty, the status page renders a clearly
separated **Provider incidents (Cloudflare)** section. It is provider-declared
context only — never merged into kody's measured health or uptime numbers. If
the Statuspage API is slow or unreachable, the page omits the section (fail
soft). Outage alert emails get one annotation line per active relevant incident
(`Possibly related Cloudflare incident: …`); alerts are never gated or
suppressed based on provider status.

## Routes

| Path                                              | Purpose                                                                         |
| ------------------------------------------------- | ------------------------------------------------------------------------------- |
| `/`                                               | Public status page (HTML)                                                       |
| `/status.json`                                    | Snapshot as JSON                                                                |
| `POST /__maintenance/incidents/:id/retrospective` | Operator writeup on a resolved incident (bearer `STATUS_INCIDENT_EVENT_SECRET`) |
| `DELETE /__maintenance/incidents/:id`             | Delete a resolved health-check-only incident (same bearer)                      |
| `/health`                                         | Liveness for the status worker itself                                           |
| `/favicon-operational.png`                        | Favicon when all measured components are up                                     |
| `/favicon-down.png`                               | Favicon while a kody incident is open                                           |
| `/favicon-unknown.png`                            | Favicon when status data is unavailable                                         |
| `/favicon.ico`                                    | 302 to the current overall-status PNG (30s cache)                               |
| `/status-breakout*.js`                            | Browser modules for the opt-in "while you wait" game                            |

The HTML `<link rel="icon">` (and apple-touch icon) is chosen from
`overallStatus` on each render. The page checks for updates every 60 seconds, so
an open tab picks up a new icon when an incident opens or resolves.
`/favicon.ico` follows the same snapshot so clients that ignore `<link>` tags
stay in sync. Provider incidents do not change the favicon — they stay
corroborating context only.

## While you wait (Breakout)

When `overallStatus` is not `operational`, the page offers **Play while you
wait**: Breakout played with the page itself. The cards fly into a brick wall,
and the ball shatters real words, status dots, and day bars into falling debris.
Red incident days explode, amber days split off another ball, and a card or the
banner shatters once everything inside it is gone. While a game runs it polls
`/status.json` every 20 seconds and shows a "Kody is back" toast when the
overall status turns operational. While everything is operational, the only
entry point is a low-key **Play Breakout** link at the end of the footer. Add
`?play` to the URL to show the full **Play while you wait** button anyway (for
testing).

The game is progressive enhancement in `public/status-breakout*.js` (plain
browser modules, no dependencies, nothing loaded from the main worker). Without
JavaScript, the Refresh link requests the current status. With JavaScript, an
independent timer updates the displayed status, incidents and icons in place.
Readers can pause updates. Starting a game or focusing the enrollment field
pauses the timer and cancels pending requests. Quitting the game reloads the
page. The pure collision math in `status-breakout-physics.js` has node tests,
and `tsconfig.browser.json` typechecks the modules against DOM types.

## Deploy

Deployed by `.github/workflows/deploy.yml` (path-filtered job, like the backup
control plane) with `pnpm run status:deploy`. The `CLOUDFLARE_API_TOKEN` Worker
secret is synced at deploy time from the Email Sending-only
`CLOUDFLARE_STATUS_API_TOKEN` GitHub secret (never the deploy token); the deploy
fails when that secret is unset. Without the Worker secret, alert emails are
skipped and logged.

Wrangler attaches `status.kody.build` as a custom domain. The deploy healthcheck
probes that host's `/health`. Other component probes do not depend on the status
hostname. The legacy `status.kody.codes` custom domain returns a 308 to the new
host, preserving the path and query. Authenticated `/__maintenance/*` requests
are handled directly on either host so their bearer tokens are not lost on a
cross-origin redirect.
