# Packages

## Seed / reach

Preview: create a package first. Local: `node tools/seed-test-data.ts --local`
may already have fixtures.

```bash
pnpm run control-kody -- login
pnpm run control-kody -- package-create --package-name demo-pkg
pnpm run control-kody -- request GET /@jane --contains 'Repositories'
pnpm run control-kody -- request GET /@jane/-/repositories --contains 'Packages live here too'
pnpm run control-kody -- request GET /account/packages.json --contains 'packages'
```

Local `pnpm run dev` mocks Artifacts; use preview for real Artifacts. See
[control-kody](../../../../../docs/contributing/control-kody.md) and
[local limitations](../../../../../docs/contributing/cloud-agents.md#local-limitations).

## Apps

Create `kody.app.entry` with `control-kody execute`. As a member on
`/@{$orgSlug}/-/apps`, verify opening, search, visibility, sort, icon/card/list
URL state and device preference on a bare URL. Exclude non-app packages.

Empty workspace: `workspace-apps-empty`, `data-entity-explainer="apps"`, Copy a
prompt for my agent (creates nothing), and `workspace-apps-explore-forks` to
`/community?category=apps&org={$orgSlug}`. No match with apps present:
`workspace-apps-filtered-empty`.

## Assert

- Profile/detail: `/@{$username}`, `/@{$username}/$kodyId`,
  `/@{$username}/$kodyId/settings`, `/@{$username}/$kodyId/approve-publish`.
  Forks count links to `/@{$username}/$kodyId/forks`; both include public and
  readable private forks. Raw: `/@{$username}/$kodyId/raw/$ref/$`.
- `/@{$orgSlug}/-/repositories` (legacy `/@{$orgSlug}/-/packages`: 301). **New
  repository** (`repositories-new`) opens `/@{$orgSlug}/-/repositories/new`:
  name and personal or org owner allowing `package:create`. `repoCreate` shows
  `repository-start-prompt`, **Copy prompt** and **Open repository**.
- JSON: `/account/packages.json`.
- One **Open app** (`open-package-app`), no `package-app-origin-link` in the
  title actions. Runners get the `packages/…/open` handoff (not Start); public
  readers of internet-visible apps get the hosted URL directly. Both prefer
  verified custom hostnames over `{username}.kody.run/{name}`.

## Skills viewer

- Open Skills: `/@{$orgSlug}/-/skills`. Publish two local fixture packages with
  `skills/<name>/SKILL.md`, supporting Markdown and source through
  `control-kody execute` on mock Artifacts.
- Check All skills, By package, name/description/package search and no matches.
  Open instructions, raw Markdown and supporting files. Back preserves search
  and grouping; direct URLs preserve selection. Repeat on narrow screens.
- With MCP skills flag off, verify the viewer still works. Without package read
  access, neither listings nor direct file URLs expose the skill.

## Skill history

- **History**: pick a published version and file. **Show changes** distinguishes
  added/removed lines and files without relying on color.
- Readers compare, not restore. Writers use **Restore this version** then
  **Restore and publish** for a new checked revision of only that directory.
  Verify binaries, later-deleted files and untouched neighbors. Protected
  packages use merge requests merged by the owner on the website.
- Publish after opening history: stale restore fails. Refresh after a successful
  restore to verify persistence.
