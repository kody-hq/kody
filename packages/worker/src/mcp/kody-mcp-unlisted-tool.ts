/**
 * The `kody.mcp` proxies send an unlisted plain tool call on a connected
 * server here. The dispatcher checks the latest registry and tries a refresh
 * on a miss.
 */
export const kodyMcpUnlistedToolDispatchName = 'mcpUnlistedToolCall'

/**
 * The `kody.mcp` proxies send `$prompts`, `$resources`, `$changes`, `$tasks`,
 * `$events`, and tool calls with resume options here.
 */
export const kodyMcpServerOperationDispatchName = 'mcpServerOperation'
