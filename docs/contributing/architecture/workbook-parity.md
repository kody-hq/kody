# Google Sheets parity backlog

Pick this up when a user reports a missing workflow. Capture a sample workbook
or formula, the result they expect, and whether the gap affects editing,
collaboration, or import and export.

| Gap                                           | Where to pick up                                                                                                                                                                  |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Protected sheets and ranges                   | Decide whether users need warnings, enforced restrictions, or both. Enforced restrictions need the same rules for browser edits, multiplayer updates, and Execute and MCP writes. |
| Named functions                               | Add workbook-scoped definitions with parameters, then cover recalculation, sheet copies, and import and export. Named ranges already exist.                                       |
| Structured table references                   | Start with formulas that refer to a table and its columns by name. Check what should happen when a user renames a column or adds rows.                                            |
| Cross-workbook formulas such as `IMPORTRANGE` | Decide whose access counts and what happens to cached results when the source is changed, moved, or unshared.                                                                     |
| Advanced reporting                            | Revisit pivot calculated fields, slicers, and workbook formulas reported by users. For `QUERY`, known gaps include `now()`, `dateDiff()`, and `toDate()`.                         |
| Macros, add-ons, and connected data           | Start with the workflow users want to automate. Check what Kody packages, jobs, and agents already cover before designing a workbook runtime or connector.                        |
| XLSX and large workbook compatibility         | Get a real workbook and verify the reported behavior. Prioritize round trips that lose data, formulas that change results, and slow edits or navigation.                          |

The workbook editor is in
[workspace-workbook-grid.tsx](../../../packages/worker/start/pages/workspace-workbook-grid.tsx).
Start formula work in
[workbook-formulas.ts](../../../packages/worker/universal/workbook-formulas.ts)
and add the reported example to the
[calculation regressions](../../../packages/worker/universal/workspace-workbook-calculation.node.test.ts).
The [Chromium workbook flows](../../../e2e/workspace-office.spec.ts) cover
editing and recalculation through Files.
