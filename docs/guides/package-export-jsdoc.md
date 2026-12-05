---
id: package_export_jsdoc
title: Write export JSDoc for a package
summary:
  Per-export JSDoc rules for Kody packages: what search's Exports Purpose column
  reads, the required what/when line, @param, @returns, and an importing
  @example, and where JSDoc must sit for types files and re-exports.
category: platform
audience: agents
---

# Write export JSDoc for a package

Search detail (`entity: "package:…"`) shows an Exports table whose **Purpose**
comes from each export's JSDoc, or the generic `Package export.` when missing.
Agents pick sibling exports from that column, so treat a generic Purpose as
unfinished, like a missing README `## Intent`. Types say call shape, not when or
why, and do not protect `execute` callers
([Runtime input checking](./package-authoring.md#runtime-input-checking)).
Export limits and gotchas live here, not in MCP instructions or memories
([Where agent guidance lives](./agent-guidance.md)). Never add a manifest field
or other primitive to track purpose.

For each new or materially changed public export, write JSDoc directly above the
exported function (or above `export default` for a local binding):

1. One line: **what** it does and **when** to call it.
2. `@param` per input, `@returns`.
3. `@example` that **imports** `kody:@scope/id/export` and **calls** it.

With a `types` condition in the `exports` entry, put JSDoc in that types file
(search reads it). JSDoc on an imported re-export is not attributed; implement
the function in the export file.

```ts
/**
 * Format a Discord moderation report for a channel.
 * Use when a human or job needs a readable summary of recent flags.
 *
 * @param input - Channel id and optional lookback window
 * @returns Markdown report body
 *
 * @example
 * import formatReport from 'kody:@scope/discord/format-report'
 *
 * const report = await formatReport({ channelId: '123' })
 */
export default async function formatReport(input: {
	channelId: string
	lookbackHours?: number
}): Promise<{ markdown: string }> {
	return { markdown: '' }
}
```
