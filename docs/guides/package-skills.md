---
id: package_skills
title: Ship Agent Skills in a package
summary:
  Put skills/<name>/SKILL.md in a package, publish, and expose them over MCP to
  hosts that support Skills-over-MCP.
category: platform
audience: agents
---

# Ship Agent Skills in a package

A package skill is an [Agent Skill](https://agentskills.io/specification) that
lives inside a Kody package. The package stays the source of truth; Kody
validates it at publish and, for hosts that ask, serves it over MCP.

> [!WATCH] https://www.youtube.com/watch?v=MWdrwqbWqSo Watch: Kody package
> skills: ship Agent Skills with your package

## Layout

```text
my-package/
├── package.json
├── README.md
├── AGENTS.md
├── src/index.ts
└── skills/
    └── hello-skill/
        ├── SKILL.md          # required
        ├── references/
        │   └── checklist.md  # optional
        ├── scripts/          # optional
        └── assets/           # optional
```

One directory per skill; `<name>` is lowercase letters, digits and single
hyphens (max 64) and equals frontmatter `name`. There is no `kody.skills` key.

## Minimal `SKILL.md`

```md
---
name: hello-skill
description:
  Greets the user by name. Use when the user asks for a friendly hello or wants
  to see how package skills work.
---

# Hello skill

1. Ask for the person's name if you do not have it.
2. Reply with a short greeting.
3. Read `references/checklist.md` before sending anything longer than a
   sentence.
```

Required: `name`, `description` (max 1024 characters; what and when). Optional:
`license`, `compatibility`, `allowed-tools`, string-to-string `metadata`.

## Publish

Publish adds a `skills` check; a malformed skill fails publish and nothing goes
live. Success stores a content-free digest index per version. Packages without
`skills/` are unaffected.

```text
skills ok   Validated 1 package skill: hello-skill.
skills fail Skill "skills/hello-skill/SKILL.md" is missing frontmatter "name".
```

## Browse skills in Kody

**Skills** in the sidebar lists published skills from packages you can read
(**All skills** or **By package**; search covers names, descriptions, packages).
No MCP connection needed.

- Markdown has rendered and raw views; other text shows source; binaries
  download.
- **History** shows archived published versions (commit, time, publisher when
  recorded); **Show changes** diffs a file against another version, including
  added and removed files. Versions before indexing are not reconstructed.
- With write access, **Restore this version** then **Restore and publish**
  restores only that skill directory as a new revision, through normal checks
  and approvals. Reload first if the package changed. Read-only collaborators
  can browse and compare.

## Over MCP

Clients on the 2026-07-28 lane that declare `io.modelcontextprotocol/skills` in
the request's `_meta` client capabilities (stateless; no initialize) get skills
([registration](../../packages/worker/src/mcp/skills/register-package-skills.node.test.ts);
no feature flag):

```text
skills/list              -> [{ name, description, uri: "skill://you/my-package/hello-skill/SKILL.md", ... }]
skills/get               -> one skill's SKILL.md plus its file index (uri, digest, size)
resources/read           -> skill://you/my-package/hello-skill/references/checklist.md
```

Scoped to packages the connection can read. While a publish is held for
approval, MCP lists and serves skills from the prior serving commit, if it
exists;
[the catalog test](../../packages/worker/src/mcp/skills/skills-catalog.node.test.ts)
covers both indexing and resource reads. Tools stay `search`, `execute`, `api`.

## Which hosts support it

Per the
[extension matrix](https://modelcontextprotocol.io/extensions/client-matrix):

| Host                               | Skills over MCP                     |
| ---------------------------------- | ----------------------------------- |
| ChatGPT                            | Partial (import at submission time) |
| fast-agent                         | Partial                             |
| MCP Inspector                      | Partial                             |
| Claude Desktop / claude.ai, Cursor | No (empty Skills cell)              |

Other hosts use search:
`search({ entity: 'package:@you/my-package#skills/hello-skill/SKILL.md' })`.

## Skill registries

A package with many `skills/<name>/` directories is a registry. A platform-wide
personal registry is out of scope. Decision:
[0058](../contributing/decisions/0058-skills-over-mcp-progressive-enhancement.md).

## Read metrics

The Skills page and the Skills section on Home show 30 days of instruction
reads, supporting-file reads, distinct people, top skills and recent readers.

- **Counted:** authenticated org reads via MCP skill resources, search file
  results, `repoReadFile` (draft reads log a digest, no commit), the Skills
  viewer, the package file viewer and raw file requests. Browser
  acknowledgements are signed, bound to reader and snapshot, and deduplicated.
- **Not counted:** discovery and index requests, failures, HEAD, preloads,
  anonymous visitors, local Git reads, cached or offline reads. No backfill.
- **Events** are content-free (org, person or automation, connection, channel,
  time, package, skill, file, version, digest), live in the org RunLog beyond
  the 30-day window, appear in exports, are deleted with the account, and are
  filtered by read permission.

A read shows delivery, not that an agent followed the skill.
