import type { McpServerInputLoaderData } from '#universal/loader-data.ts'
import { orgSectionRestPath } from '#universal/org-section-hrefs.ts'
import { readMcpInputUrl } from '#worker/mcp-client/hub-client.ts'
import { waitUntil } from 'cloudflare:workers'
import { loadMcpServerPageContext } from './org-mcp-server-authorize.ts'

/**
 * The page a person opens when a remote MCP server asks them to visit a
 * URL. The calling agent only ever sees this Kody page; the provider URL
 * is read from the hub here, for a signed-in member who may use the server.
 */
export async function loadMcpServerInputData(input: {
	env: Env
	request: Request
	params: { orgSlug: string; serverId: string; inputId: string }
}) {
	const page = await loadMcpServerPageContext({
		...input,
		permission: 'integration:use',
		forbiddenTitle: 'MCP server request unavailable',
	})
	if ('kind' in page) return page
	const stored = await readMcpInputUrl({
		env: input.env,
		userId: page.user.request.org.id,
		waitUntil,
		serverId: page.setting.id,
		id: input.params.inputId,
	})
	let target: McpServerInputLoaderData['target'] = null
	if (stored) {
		try {
			const url = new URL(stored.url)
			// A server may only send a person to a web page.
			if (url.protocol === 'https:' || url.protocol === 'http:') {
				target = { url: url.href, host: url.host, message: stored.message }
			}
		} catch {
			target = null
		}
	}
	const payload: McpServerInputLoaderData = {
		ok: true,
		orgSlug: page.orgSlug,
		serverId: page.setting.id,
		serverName: page.setting.name,
		serverHref: orgSectionRestPath(
			page.orgSlug,
			'mcp-servers',
			page.setting.id,
		),
		target,
	}
	return { kind: 'ready' as const, payload }
}
