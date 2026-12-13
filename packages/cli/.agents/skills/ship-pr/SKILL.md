---
name: ship-pr
description: >
  Take a pull request through review and CI, then merge when authorized, verify
  publication, and send the ship summary.
---

Follow the [repo ship-pr skill](../../../../../.agents/skills/ship-pr/SKILL.md).
For medium-risk changes, wait for AI review and address valid feedback before
merging. After publishing, post the summary to the factory card with
`kody:@kody-ops/kody-factory/cards/report` as described in the repo skill.
