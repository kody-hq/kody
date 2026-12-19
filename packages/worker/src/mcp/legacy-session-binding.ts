import { parseMcpCallerContext, type McpServerProps } from './context.ts'

export function legacyMcpSessionBinding(props: McpServerProps | undefined) {
	if (!props?.user) return null
	if (props.orgRouting) {
		const { mode, orgIds, version, pinnedSlug } = props.orgRouting
		return {
			orgId: null,
			personId: props.user.userId as string,
			profileId: null,
			routingKey: JSON.stringify([
				props.oauthClientId,
				mode,
				orgIds,
				version,
				pinnedSlug,
			]),
		}
	}
	const { request } = parseMcpCallerContext(props, { kind: 'mcp-oauth' })
	if (!request?.actor) return null
	return {
		orgId: request.org.id as string,
		personId: request.actor.userId as string,
		profileId: request.credential.profileId ?? null,
	}
}

export type LegacyMcpSessionBinding = NonNullable<
	ReturnType<typeof legacyMcpSessionBinding>
>

export function matchesLegacyMcpSessionBinding(
	stored: LegacyMcpSessionBinding | null,
	current: LegacyMcpSessionBinding,
) {
	return (
		stored?.orgId === current.orgId &&
		stored.personId === current.personId &&
		stored.profileId === current.profileId &&
		stored.routingKey === current.routingKey
	)
}

export async function rejectMismatchedLegacyMcpSession(input: {
	request: Request
	props: McpServerProps | undefined
	checkBinding: (
		key: string,
		binding: LegacyMcpSessionBinding,
	) => Promise<boolean>
}) {
	const sessionId = input.request.headers.get('Mcp-Session-Id')
	if (!sessionId) return null
	const binding = legacyMcpSessionBinding(input.props)
	const key = `streamable-http:${sessionId}`
	if (binding && key.length <= 256 && (await input.checkBinding(key, binding)))
		return null
	return Response.json(
		{
			jsonrpc: '2.0',
			id: null,
			error: {
				code: -32001,
				message:
					'MCP session not found for this connection. Start a new MCP session.',
			},
		},
		{ status: 404 },
	)
}
