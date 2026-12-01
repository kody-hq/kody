/**
 * Trailing marker on every `IntegrationTokenRefreshCallerError` message. MCP
 * observability and Sentry `beforeSend` match this so reconnectable OAuth
 * state stays on structured `mcp-event` logs and out of Sentry, without
 * over-matching unrelated "Integration ..." strings elsewhere or pulling the
 * full token-refresh module graph into `sentry-options.ts`.
 */
export const integrationTokenRefreshCallerMarker =
	'(integrationTokenRefresh caller state)'

export function isIntegrationTokenRefreshCallerMessage(message: string) {
	return message.includes(integrationTokenRefreshCallerMarker)
}
