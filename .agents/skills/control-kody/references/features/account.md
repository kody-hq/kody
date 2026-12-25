# Account hub

## Seed / reach

```bash
pnpm run control-kody -- login
pnpm run control-kody -- request GET /account --contains 'Account'
pnpm run control-kody -- browse --path /account
pnpm run control-kody -- request GET /account/organizations --contains 'Organizations'
pnpm run control-kody -- browse --path /account/organizations/new
```

Create a team in the signed-in UI or with MCP `orgCreate` via `execute`; no
direct POST (Start server function). Open `/@<slug>/-/…`.

## Assert

- Person: `/account`, `/account/security`, `/account/data`,
  `/account/organizations`, `/account/organizations/new`; export:
  `GET /account/export.json`. Person-only rail; `account-workspace-note` links
  `/@{$orgSlug}/-/overview` (username slug) and `/account/organizations`.
- Feedback: `/account/feedback` lists only the signed-in user's submissions.
  Open a submission at `/account/feedback/$feedbackId` to see its details. Other
  users' submissions return 404, the same as an unknown ID.
- Team paths under `/@{$orgSlug}/-/`: `overview`, `settings`, `members`,
  `teams`, `grants`, `collaborators`, `grants/user/$userId`. Owner sees
  **Access** on member/collaborator rows: direct package/app/credential grants,
  read-only team/everyone grants, **Give access** batch form. Users without
  membership or grants get 404. Invite: `/join/$token`.
- Signed out: `request GET /@<slug>` is 200 for public orgs (public non-hidden
  packages only, no members); private equals unknown (404). Public-org members
  see **Organization home** (`/@<slug>?view=home`). Set `orgUpdate`
  `{ profile_visibility }` or Settings radios.

Do not delete the shared preview seed to prove account deletion.

## Search and commands

Use the avatar-side search or Cmd+K (Ctrl+K on Windows/Linux) in either header.

- Arrows select, Enter opens, Escape backs out and restores focus.
- Filters: `repo:`, `job:`, `credential:`, `memory:`, `workflow:`, `doc:`; `>`
  limits to commands/destinations. Switch workspace: results stay scoped, with
  no member-only results/navigation for collaborators or credential values.
- Cmd/Ctrl+P favorites persist after reopening/reload. Cmd/Ctrl+Right opens
  actions: job run/pause/resume with confirmation; active workflow cancellation;
  MCP tool refresh; repository tabs.
- Keyboard shortcuts record, detect conflicts, reset and save navigation
  bindings without breaking typing.

Coverage: `e2e/command-menu.spec.ts` and command model, catalog and server
search unit tests.
