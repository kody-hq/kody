/**
 * Counters for the outbound MCP client. They share the `MCP_PROTOCOL_EVENTS`
 * Analytics Engine dataset with the inbound lanes under the lane value
 * `outbound`, which the inbound readouts filter out. No arguments, URIs,
 * names or content are recorded. Recording never throws.
 *
 * ```sql
 * SELECT blob2 AS kind, blob3 AS detail, blob4 AS outcome,
 *   SUM(_sample_interval * double1) AS total
 * FROM kody_mcp_protocol_events
 * WHERE timestamp > NOW() - INTERVAL '7' DAY AND blob1 = 'outbound'
 * GROUP BY kind, detail, outcome
 * ORDER BY total DESC
 * ```
 */
export type McpClientEventKind =
	| 'connect'
	| 'call'
	| 'input_required'
	| 'input_expired'
	| 'input_url_opened'
	| 'task'
	| 'event_poll'
	| 'event_delivery'
	| 'event_gap'
	| 'event_webhook_rejected'
	| 'event_webhook_subscribed'
	| 'event_webhook_signature_failed'
	| 'listen_open'
	| 'listen_close'
	| 'change'
	| 'alarm_wake'
	| 'alarm_remote_calls'

type McpClientEventEnv = { MCP_PROTOCOL_EVENTS?: AnalyticsEngineDataset }

export function recordMcpClientEvent(
	env: McpClientEventEnv,
	input: {
		kind: McpClientEventKind
		/** Method, era, change kind or task status. Never caller data. */
		detail?: string
		outcome?: string
		count?: number
	},
) {
	try {
		env.MCP_PROTOCOL_EVENTS?.writeDataPoint({
			indexes: ['outbound'],
			blobs: ['outbound', input.kind, input.detail ?? '', input.outcome ?? ''],
			doubles: [input.count ?? 1],
		})
	} catch (error) {
		console.warn('mcp-client-event-failed', error)
	}
}
