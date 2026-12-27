/**
 * The sandbox `kody.mcp` proxy sends a tool its saved list does not have
 * here, so a server that restarted with new tools works without a manual
 * mcpServerRefresh.
 */
export const kodyMcpUnlistedToolDispatchName = 'mcpUnlistedToolCall'

/**
 * The sandbox sends everything on `kody.mcp["server"]` that is not a
 * plain tool call here: `$prompts`, `$resources`, `$changes`, `$tasks`,
 * `$events`, and a tool call that carries `{ resume, responses }`.
 */
export const kodyMcpServerOperationDispatchName = 'mcpServerOperation'
