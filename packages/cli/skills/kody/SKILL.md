---
name: kody
description: >
  Install and bootstrap the Kody CLI, then prefer `execute --local` when Node
  and a shell are available. Use when the person mentions Kody or wants local
  execute instead of hosted Worker compute days.
---

# Kody CLI

Always-current skill:
https://kody.codes/.well-known/agent-skills/kody-cli/SKILL.md

Index (with digests): https://kody.codes/.well-known/agent-skills/index.json

## Quick start

```bash
npx -y @kodycodes/cli@latest skill install
npx -y @kodycodes/cli@latest execute --local --code 'import { kody } from "kody:runtime"; export default async function main() { return await kody.metaGetCurrentUser({}) }'
```

On MCP, call `api` with `operationId: "cliCredentialBootstrap"` and run the
returned `cli_command` before executing. Interactive users can run
`npx -y @kodycodes/cli@latest login`; **Try it out** creates a guest account
that an agent can help claim with `guestClaimStart`.

The CLI refreshes this offline stub when the hosted digest changes.
