# UI audit

`pnpm run ui-audit` checks layout at scale. It signs in to the local dev server
as a large seeded account and an empty one, screenshots key routes in light and
dark at desktop (1440px) and narrow (390px) widths, runs layout checks inside
each page, and compares the findings to a committed baseline.

Use it after UI work that touches spacing, lists, cards, or buttons, and before
claiming a page holds up with lots of data. It complements
[UI verify](./ui-verify.md) (axe, keyboard, pixel baselines on the E2E server).

## Run it

```sh
pnpm run control-kody -- doctor          # local D1, Playwright, deps
pnpm run control-kody -- dev             # app at http://localhost:3742
pnpm run ui-audit -- --seed              # seed scale data, then audit
pnpm run ui-audit                        # audit again without reseeding
pnpm run ui-audit -- --check             # same; exits 1 on new findings
pnpm run ui-audit -- --route credentials --variant light-desktop
pnpm run ui-audit -- --update-baseline   # accept current findings
```

`--route` matches part of a route key such as `owner /@{org}/-/jobs` and may
repeat. `--variant` takes `light-desktop`, `dark-desktop`, `light-mobile`, or
`dark-mobile` and may repeat. The audit signs in by itself with
`control-kody login` when a cookie file is missing or stale.

## Scale seed

`node tools/seed-scale-data.ts` (or `--seed`) writes local D1 only, through
wrangler with `--local`. It refuses `--remote`. Run
`node tools/seed-test-data.ts --local` first so the seed users exist. It adds,
for `jane@example.com`:

- 220 packages, every 20th with a very long name
- a credential, `ACME_SHARED_API_TOKEN`, locked to every package
- 60 more credentials, 150 memories, 120 jobs, 60 webhooks
- usage this month with 120 visitors on
  `acme-visitor-analytics-dashboard-with-a-really-long-package-name` and 2 on
  `acme-pair-app` (create both first with
  `pnpm run control-kody -- package-create --package-name <name>`; the seed
  skips their usage rows when they are missing)
- a team org, `@acme`, with 120 members

It also adds `empty@example.com` (`empty-user`, password `ilikecode`) with no
data. Rerunning the seed is safe.

## Routes

Every authenticated route in `tools/app-perf/routes.txt` runs as the owner.
`tools/ui-audit/routes.txt` adds credential detail, package settings for the
two-visitor package, the team org, and the empty account pages. Lines are
`<account> <path>` with `{org}`, `{package}`, `{pairPackage}`, `{team}`,
`{credential}`, and `{empty}` placeholders.

## Checks

All thresholds and selectors live in `tools/ui-audit/config.ts`.

| Check                 | Flags                                                                                |
| --------------------- | ------------------------------------------------------------------------------------ |
| `overlap`             | Sibling interactive or text elements whose boxes cross                               |
| `zero-gap`            | Stacked siblings inside a card (`section`, `[data-account-section]`, ...) that touch |
| `horizontal-overflow` | Page or card `scrollWidth > clientWidth`, or elements past the viewport              |
| `clipped-text`        | Text cut by its own box with no ellipsis or line clamp                               |
| `raw-button`          | Buttons without the shared `Button` marker (`data-button`)                           |
| `unbounded`           | Pages over 6 viewports, lists over 30 rows with no search or paging, very long text  |
| `small-target`        | Focusable controls under 24px with another target inside the 24px zone               |

Rows meant to sit flush (table rows, list items, `dd`, `[role=group]`,
`[data-joined]`) are skipped by `zero-gap`. Buttons inside shared primitives
(tabs, menus, listboxes, comboboxes, switches, dialog close) are allowlisted for
`raw-button`.

## Output

| Path                         | What                                                   |
| ---------------------------- | ------------------------------------------------------ |
| `.tmp/ui-audit/report.md`    | Counts by check and route, then each finding with crop |
| `.tmp/ui-audit/results.json` | Captures, findings, and new or gone vs baseline        |
| `.tmp/ui-audit/screenshots/` | One full page per route, account, and variant          |
| `.tmp/ui-audit/crops/`       | One crop per finding                                   |

## Baseline

`tools/ui-audit/baseline.json` maps each route key to finding fingerprints
(`<variant> <check> <selector>`). The audit exits 1 when a finding is missing
from the baseline or a capture fails. Fix the finding, or accept it with
`--update-baseline` and commit the file. Partial runs (`--route`, `--variant`)
only compare the routes they audited.
