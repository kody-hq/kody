---
id: agent_wiki_repository
title: Start work in a Kody repository
summary:
  Use Git or a Kody MCP repo session. Promote to a package only if needed.
category: platform
audience: agents
---

# Start work in a Kody repository

Use the repository name, workspace, clone URL and MCP URL in the prompt. If the
person hasn't said what to build, ask before writing code. Check what's already
there; an existing repository may have work to preserve.

## With a shell and Git

1. Use Node 22.19 or newer. Run `npx @kodycodes/cli@latest login --org <org>`,
   then run `npx @kodycodes/cli@latest auth setup-git` once. If Git
   authentication fails, follow
   [the Git credential helper guide](./auth-setup-git.md) and retry.
2. Run `git clone <clone-url>` with the URL in the prompt, then work in that
   checkout.
3. Commit and push to `main`. Pushes go live immediately; there's no publish
   step for a plain repository.

If this becomes a Kody package (a root `package.json` with a `kody` section),
run `npx @kodycodes/cli@latest dev check --org <org>` before pushing. Use
`repoPromoteToPackage` to turn it into a package. For later changes use
`npx @kodycodes/cli@latest package publish @<org>/<repo> --org <org>`. See
[Package lifecycle](./package-lifecycle.md) for package checks and publishing.

## Without a shell

Use the org-scoped Kody MCP URL from the prompt. Open a session with
`repoOpenSession` and `target: { kind: "repo", name: "<repo>" }`. Edit files in
that session and save with `repoPublishSession`. If you can't open the session,
check that the connection is in the right workspace and has repo access before
retrying.
