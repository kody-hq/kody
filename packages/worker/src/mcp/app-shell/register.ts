import type { McpRegistrationAgent } from '#mcp/mcp-registration-agent.ts'
import {
	buildKodyAppShellHtml,
	kodyAppShellMimeType,
	kodyAppShellResourceUri,
} from './shell-html.ts'

/**
 * `_meta` that ties a tool to the shell. Permanent: hosts built against the
 * first MCP Apps draft read the flat `ui/resourceUri` key, later ones the
 * nested `ui.resourceUri`, and Kody cannot tell which host is connected.
 */
export const kodyAppShellToolMeta = {
	ui: { resourceUri: kodyAppShellResourceUri },
	'ui/resourceUri': kodyAppShellResourceUri,
} as const

function kodyOriginOf(agent: McpRegistrationAgent) {
	try {
		return new URL(agent.getCallerContext().baseUrl).origin
	} catch {
		return null
	}
}

/**
 * Predeclares the one app shell, as MCP Apps requires: hosts fetch UI
 * resources up front, so every app renders through this single resource and
 * no tool is added for it.
 */
export function registerKodyAppShell(agent: McpRegistrationAgent) {
	const kodyOrigin = kodyOriginOf(agent)
	const domains = kodyOrigin ? [kodyOrigin] : []
	const uiMeta = {
		ui: {
			// Advertise Kody as the resource and connection origin so client
			// modules can import scripts and fetch bundled .wasm assets from it.
			csp: { resourceDomains: domains, connectDomains: domains },
			prefersBorder: true,
		},
	}
	agent.server.registerResource(
		'kody-app-shell',
		kodyAppShellResourceUri,
		{
			title: 'Kody app shell',
			description:
				'Renders Kody apps inline. Tool results carry the data, buttons, and actions.',
			mimeType: kodyAppShellMimeType,
			_meta: uiMeta,
		},
		() => ({
			contents: [
				{
					uri: kodyAppShellResourceUri,
					mimeType: kodyAppShellMimeType,
					text: buildKodyAppShellHtml({ kodyOrigin }),
					_meta: uiMeta,
				},
			],
		}),
	)
}
