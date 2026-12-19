# Tokenami experiment rubric

## Rubric (fixed now; score each axis for Emotion baseline and Tokenami, with evidence)

1. Type safety and bug prevention for agents (25). Plant the SAME set of about
   10 realistic styling mistakes in both systems on equivalent code, for
   example: typo in a token name, nonexistent token, invalid responsive
   breakpoint name, invalid state/selector name, wrong value type, arbitrary raw
   value where a token is required, invalid variant name, passing a variant
   value that does not exist, misspelled CSS property, wrong unit. For each,
   record whether plain tsc catches it, whether tokenami check catches it,
   whether lint (oxlint) catches it, and whether it fails silently at runtime.
   Report counts.
2. Agent ergonomics and authoring friction (20). Diff size and readability of
   the migrated slice (lines changed, characters per styled element), how
   dynamic and conditional styles read, config and tooling gotchas hit during
   the migration (setup steps, generated files, watch mode, editor vs CLI type
   checking), and how many new concepts an agent must learn.
3. Build, bundle and Cloudflare Workers SSR impact (20). Before/after: total CSS
   bytes raw and gzip (including generated Tokenami CSS), client JS bytes raw
   and gzip (Emotion runtime vs @tokenami/css runtime, and whether Emotion can
   be dropped from migrated routes via code splitting or stays because of
   coexistence), origin Worker bundle size and startup if measurable, vite build
   time (median of 3), SSR HTML size for the three routes, and SSR/hydration
   parity (no flash of unstyled content, no layout shift; check the Emotion
   hoisting behavior is not broken).
4. Visual and test parity (20). Screenshots of the three routes plus primitives
   in light and dark, at mobile (about 390px), tablet (about 800px) and desktop
   (about 1280px), plus hover/focus/disabled/selected states where relevant.
   Compare before and after with pixel diffs and report the diff percentage per
   screenshot. Existing unit, typecheck, lint and relevant Playwright e2e tests
   must pass on the branch.
5. Migration cost and incremental coexistence (15). Effort (files touched, rough
   time), whether Tokenami and Emotion coexist cleanly on the same pages
   (cascade layers vs Emotion specificity, style order), whether shared
   primitives used by unmigrated pages still work when migrated, and what a full
   migration would plausibly cost.

Give each axis a score out of its weight for each system, a total out of 100,
and a verdict: adopt, adopt partially, try later when Tokenami matures, or do
not adopt. Be honest; do not favor either side. If a measurement cannot be run,
say so instead of estimating.

## Planted mistakes

Each fixture starts with a correct version and contains exactly one styling
mistake in its planted version. Use each system's normal authoring conventions,
and compare both the diagnostics and the rendered result to the corresponding
correct version.

| ID  | Intended style                                     | Planted mistake                                                         |
| --- | -------------------------------------------------- | ----------------------------------------------------------------------- |
| 01  | Color uses the primary text token                  | Transpose letters in the token name                                     |
| 02  | Background uses an existing surface color token    | Reference a nonexistent surface color token                             |
| 03  | Padding changes at the tablet breakpoint           | Use an unregistered breakpoint name                                     |
| 04  | Color changes on hover                             | Misspell the hover selector as `hvoer`                                  |
| 05  | Display uses `flex`                                | Use a boolean instead                                                   |
| 06  | Padding uses a spacing token                       | Substitute the same length as a literal raw CSS value                   |
| 07  | A selected variant is passed under the `tone` key  | Pass it under the nonexistent `toen` key                                |
| 08  | The `tone` variant supports `neutral` and `accent` | Pass the nonexistent `subtle` value                                     |
| 09  | Set background color                               | Misspell the CSS property as `backgroun-color` (camel-cased in Emotion) |
| 10  | Set margin to `8px`                                | Write the invalid unit `8p`                                             |
