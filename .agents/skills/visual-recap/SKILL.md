---
name: visual-recap
description:
  Show changed primitives, risk and flow in a GitHub PR recap. Use for
  non-trivial plans, PR creation or updates, and visual recap requests.
---

# System recap

Keep one [recap block](./references/block-format.md) in the PR description.
Prefer Mermaid sequence diagrams; use another graph when clearer. Read the diff,
not just the recap.

## When

Plan: `**Mode:** plan`; say if no primitive changes (lowest risk). Recap
replaces the plan using `git diff <base>...HEAD` and `--stat`. Session context
explains intent, not changes.

Run the classifier; choose `composes` vs `extends` from the diff. Roll up
`adds` > `extends` > `composes`. Cite a touched invariant at every risk.

| Rollup     | Risk   | Action                                                                                                            |
| ---------- | ------ | ----------------------------------------------------------------------------------------------------------------- |
| `composes` | low    | Wiring only                                                                                                       |
| `extends`  | medium | Seeded [local proof](../control-kody/SKILL.md); [preview](../preview-manual-test/SKILL.md) only when local cannot |
| `adds`     | high   | New map entry, `pnpm run primitives:check`, same proof                                                            |

Update `primitives.yaml` for added, removed or materially reshaped primitives
(ID, meaning or ownership roots), not ordinary summary edits. Read the touched
`adrs` from the classifier. New entries list their decisions (`adrs: []` if
none); sync added or superseded decisions under `docs/contributing/decisions/`.

## Command

```bash
node .agents/skills/visual-recap/scripts/classify-primitives.mjs --base <base> --head HEAD --json
node .agents/skills/visual-recap/scripts/upsert-recap-block.mjs <pr-number> <block-file>
```

Rerun both after significant pushes. Upsert checks Mermaid and replaces or
appends only the marker block.

## Failure

- Mermaid nonzero: fix the diagram; no `;` in sequence notes/messages.
  `pnpm run docs:check` uses the same parser.
- Start/end the file with `<!-- system-recap:start -->` and
  `<!-- system-recap:end -->`.
- `gh pr edit`: `Resource not accessible by integration (updatePullRequest)`.
  Apply the printed merged body with Cursor ManagePullRequest, not Kody.
- Health/login smoke is not medium/high proof. Do not cat session cookies into
  curl or Python.
