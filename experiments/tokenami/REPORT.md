# Tokenami vertical-slice trial

Evaluation only. Do not merge or deploy. Baseline: main at `3bf3dcce`. Rubric
frozen in `eddf07dd0`. See [setup notes](NOTES.md).

**Verdict: try later when Tokenami matures.** Tokenami caught two selector
mistakes with its own check, but the combined checks caught the same number of
planted mistakes as Emotion. The smaller SSR documents did not offset the extra
tooling and the cost of changing shared primitives while both runtimes remained.

| Axis                           |  Weight | Emotion | Tokenami | Rationale                                                                                                                                                          |
| ------------------------------ | ------: | ------: | -------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Type safety and bug prevention |      25 |      16 |       16 | Both caught 6/10 with their available checks. Emotion caught token names at compile time; Tokenami found invalid selector names with a separate check.             |
| Agent ergonomics               |      20 |      17 |       12 | Tokenami's selector keys are compact for simple cases. Shared styles need named selector configuration, static extraction rules, generated CSS and a second check. |
| Build, bundle and Worker SSR   |      20 |      17 |       15 | Smaller HTML across all three routes, but more CSS and JS, slower sampled builds and no removal of Emotion.                                                        |
| Visual and test parity         |      20 |      20 |       18 | Pricing was pixel-identical. The pinned gallery initially failed, then passed after fixing Tabs font inheritance. Some exact-pixel differences remain.             |
| Migration cost and coexistence |      15 |      14 |       10 | The slice works alongside Emotion and preserves deliberate local overrides. The dual helper paths and cascade rules add maintenance cost.                          |
| **Total**                      | **100** |  **84** |   **71** |                                                                                                                                                                    |

## Scope and cost

Migrated Button, Badge, Alert, Field, standalone Input and both Tabs variants;
plus page-owned styles for Login, Pricing and Community (including auth layout
and listing content). App shell and unmigrated components still run Emotion. The
reusable Emotion button, field and badge helpers stay available to callers
styling other elements. InputGroup, InputAddon, Textarea and Select keep their
Emotion paths; some page-level composition remains Emotion, including
Community's radius override for touch pointers.

The 11 component and page implementation files changed by 792 insertions and 759
deletions, before helpers, configuration and tests. Authoring friction was most
visible in equivalent responsive and descendant declarations: an Emotion nested
declaration can move to one Tokenami line, but each new named selector adds a
config entry. Dynamic options still need runtime merging; the underline Tab
inherits its font through a native inline declaration because assigning the
literal CSS keyword `inherit` to a custom property inherits the variable, not
the destination property. No uniform characters-per-element measure was run.
Rough implementation time is in [NOTES.md](NOTES.md).

Unlayered Emotion overrides normal layered Tokenami rules without relying on
stylesheet order; the Community touch layout spec exercises that path. The
unchanged gallery wraps the migrated primitives with existing Emotion
components, but that does not establish parity for every use across the app. A
full rewrite would require auditing roughly 448 Start files that use the Emotion
css prop, replacing shared helper call sites, and revalidating SSR, browser
state and cascade per route group. This trial does not support a credible
calendar estimate.

## Planted bugs

Each cell lists detections by **plain tsc / Tokenami CLI / oxlint / runtime
mismatch**. A runtime mismatch means computed style changed from the correct
control, with no styling exception. Row 06 intentionally renders identically
because the raw length matches the token's current value.

| ID  | Mistake                 | Emotion             | Tokenami            |
| --- | ----------------------- | ------------------- | ------------------- |
| 01  | Typo in text token      | yes / no / no / yes | no / no / no / yes  |
| 02  | Missing surface token   | yes / no / no / yes | no / no / no / yes  |
| 03  | Invalid breakpoint      | yes / no / no / yes | no / yes / no / yes |
| 04  | Invalid hover selector  | no / no / no / yes  | no / yes / no / yes |
| 05  | Boolean display         | yes / no / no / yes | yes / no / no / yes |
| 06  | Raw spacing value       | no / no / no / no   | no / no / no / no   |
| 07  | Invalid variant name    | yes / no / no / yes | yes / no / no / yes |
| 08  | Invalid variant value   | yes / no / no / yes | yes / no / no / yes |
| 09  | Misspelled CSS property | no / no / no / yes  | yes / no / no / yes |
| 10  | Invalid CSS unit        | no / no / no / yes  | no / no / no / yes  |
|     | **Totals**              | **6 / 0 / 0 / 9**   | **4 / 2 / 0 / 9**   |

Tokenami 0.0.105 was tested with arbitrary values enabled for faithful
translation of existing styles. These results do not measure strict mode or
editor diagnostics.

## Build and SSR

| Metric                                        |                 Emotion |                Tokenami |
| --------------------------------------------- | ----------------------: | ----------------------: |
| Build seconds, three runs                     |   36.34 / 30.96 / 31.67 |   36.82 / 33.39 / 36.48 |
| Median seconds                                |                   31.67 |                   36.48 |
| Client CSS bytes, raw / gzip                  |        483,328 / 93,077 |        496,701 / 95,846 |
| Client JS bytes, raw / gzip                   |  26,132,937 / 7,266,920 |  26,149,369 / 7,272,043 |
| Worker output JS and WASM bytes, raw / gzip   | 55,266,166 / 15,421,788 | 55,287,524 / 15,427,525 |
| Emotion-containing client chunks, raw / gzip  |          20,652 / 8,376 |          20,652 / 8,376 |
| Tokenami-containing client chunks, raw / gzip |                   0 / 0 |          13,031 / 4,696 |
| Login SSR bytes / Emotion tags                |             76,566 / 53 |             72,410 / 38 |
| Pricing SSR bytes / Emotion tags              |             79,587 / 55 |             74,316 / 38 |
| Community SSR bytes / Emotion tags            |             78,640 / 54 |             71,307 / 40 |

Chunk sizes include all code in chunks whose source maps identify the named
runtime, not just runtime bytes. Worker output is the Vite build directory, not
the slim origin upload. Origin upload size and isolate startup were not
measured. Builds ran on the same VM but other checks ran concurrently. The first
two Tokenami build samples preceded the final underline Tab font fix; bundle
sizes are from the third build, which included it. Timing is directional.

All three SSR routes returned 200. The SSR-linked dev route stylesheet contains
the generated Tokenami rules, and a production Vite root CSS artifact contains
the same token aliases. The screenshot recorder's URL substring test does not
detect Tokenami when it is bundled into the root stylesheet. Emotion style tags
were in the head and absent from the body at measurement time; CLS was zero in
all 18 route captures per system. The capture did not directly sample first
paint to rule out a transient flash.

## Visual evidence

The table reports the exact changed-pixel percentage, including pixels outside a
shorter image, for all 66 pairs. Values below 0.0005% round to zero. Native
disabled examples are visible in the gallery captures. The pinned gallery uses
an antialiasing tolerance; this table does not.

| Screenshot    | Light 390 | Light 800 | Light 1280 | Dark 390 | Dark 800 | Dark 1280 |
| ------------- | --------: | --------: | ---------: | -------: | -------: | --------: |
| Community     |     0.010 |     0.000 |      0.000 |    0.010 |    0.000 |     0.000 |
| Alert         |     0.175 |     0.133 |      0.088 |    0.170 |    0.128 |     0.085 |
| Badge         |     0.209 |     0.170 |      0.113 |    0.203 |    0.166 |     0.111 |
| Button        |     0.282 |     0.304 |      0.225 |    0.276 |    0.300 |     0.222 |
| Button hover  |     0.282 |     0.317 |      0.225 |    0.276 |    0.300 |     0.222 |
| Field         |     0.000 |     0.000 |      0.000 |    0.000 |    0.000 |     0.000 |
| Field focus   |     0.000 |     0.001 |      0.000 |    0.000 |    0.000 |     0.000 |
| Tabs          |     0.910 |     0.677 |      0.461 |    0.901 |    0.667 |     0.454 |
| Tabs selected |     0.824 |     0.617 |      0.418 |    0.820 |    0.610 |     0.413 |
| Login         |     0.000 |     0.000 |      1.715 |    0.000 |    0.000 |     1.258 |
| Pricing       |     0.000 |     0.000 |      0.000 |    0.000 |    0.000 |     0.000 |

See [evidence](evidence/) for machine-readable results and example screenshot
pairs. Use `node experiments/tokenami/screenshots.mjs emotion` or `tokenami`
against the matching local branch's E2E server, then
`node experiments/tokenami/compare.mjs`. The build and planted-bug scripts run
from the repository root and write to `experiments/tokenami/.local`. The Emotion
comparison point is `e4cba6ae5`, which adds measurement scripts to the unchanged
application.

## Checks

- `npm run typecheck`: all 13 projects and seven dependencies passed.
- `npm run lint`: exited 0 with warnings.
- Focused Vitest: nine tests passed across Tabs, Emotion hoisting and Login
  sections; both Tabs tests passed after the font fix.
- Community mobile Playwright: four tests passed, including hydration
  diagnostics and touch-radius assertions.
- Focused pinned UI verification: Login passed in four settings. The gallery
  passed all four settings after restoring the underline Tab's inherited font.
  No baselines were replaced.
- Full `npm run validate` and PR CI were not run.
