## Intent

<!-- Overarching goal of this change — what it is for, not how it works. -->

**Door:** `two-way` | `one-way`
<!--
`two-way`: cheap to reverse — ship and change if wrong.
`one-way`: expensive to undo (stored shapes, public contracts, deleted user data) — spend the review here.
-->

**Cleanup:** `none` | `needed` | `done`
<!--
`none`: no leftover old lane.
`needed`: migration left something to delete later — fill What to delete below.
Link a Factory card or PR; create one if missing.
`done`: leftovers already removed in this PR.
-->

**What to delete:** <!-- only when Cleanup is `needed` -->

## Why

<!-- Why this change is needed. -->

## Summary

<!-- What changed. Short bullets are fine. -->

### May break packages

<!--
Optional. Use this heading when the change can break existing published
packages or saved credentials at runtime (not only at publish time). Keep it
short: what breaks, who is affected, and the fix. Prefer counts over handles
in public text. See docs/contributing/release-notes.md.
-->

## Featured screenshot(s)

<!--
Only if there are relevant and interesting UI changes.
These images may be featured in public release posts, so hold a high bar:
only polished, user-facing UI worth showing off. No real user names, private
packages, or secrets visible. Add a one-line caption under each image; it
becomes the alt text.
-->

## Referenced issues and PRs

<!--
Use a GitHub closing keyword (Fixes / Closes / Resolves #1234) when this PR
actually fixes an issue so merge auto-closes it. A bare #1234 mention does not
close issues. For related work that this PR does not fully fix, use a
non-closing reference (Related to #1234, or a plain link). Never write
"does not close #N" — GitHub still treats the substring "close #N" as a
closing keyword.
-->

<!--
Factory cards: reference a card by its link, the same way as an issue.
Closes https://factory.kody.build/c/<card id>
Fixes https://factory.kody.build/c/<card id>
A closing keyword (Closes / Fixes / Resolves) marks the card shipped when this
PR merges and links the PR on the card. A bare link only links the PR:
Related to https://factory.kody.build/c/<card id>
The short form factory:<card id> works too (Closes factory:<card id>).
Copy the link from the card's "Card link" row. Same caution as issues: never
write "does not close <card link>"; the substring still counts as closing.
-->

## Testing

<!-- What you ran or verified (validate, focused suites, local control-kody,
     preview only when local cannot exercise the change, production evidence).
     Reviewers: scrutinize test-expectation/assertion changes made in the same
     PR as the code they test; push back when an assertion was rewritten to
     match a behavior change without justification. -->

### New tests

No new tests needed.

<!-- Or, for each new long-lived test: the behavior it protects and why existing
     tests do not cover it. See docs/contributing/writing-tests.md. -->

### Variants checked

<!-- Security fixes only; delete otherwise. Where else the same pattern could
     live and what you found: sibling kinds of the same operation, the other
     repo (kody vs kody-celld), and docs that describe the behavior. See
     docs/contributing/security.md#variant-check. -->

## System changes

<!-- Optional for non-trivial work: primitives touched and risk. See visual-recap skill. -->
