import type { McpServer, ServerContext } from '@modelcontextprotocol/server'

type Handler = (
	request: { params?: { name?: string } },
	context: ServerContext,
) => Promise<Record<string, unknown>>
type WrapHandler = (method: string, handler: Handler) => Handler

export function installMcpTasksAdapter(
	server: McpServer,
	takeTask: () => Record<string, unknown> | undefined,
) {
	// Remove this adapter once the SDK ships ext/tasks.
	const protocol = server.server as unknown as { _wrapHandler: WrapHandler }
	const wrap = protocol._wrapHandler.bind(protocol)
	protocol._wrapHandler = (method, handler) => {
		const validated = wrap(method, handler)
		if (method !== 'tools/call') return validated
		return async (request, context) => {
			const ordinary = await validated(request, context)
			if (request.params?.name !== 'execute' || ordinary.isError)
				return ordinary
			return takeTask() ?? ordinary
		}
	}
}
