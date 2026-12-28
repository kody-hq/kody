/**
 * A package preview renders its app through the same shell an MCP host
 * uses. The preview origin serves a small host page at
 * `/-/mcp-app-preview` that embeds the shell and speaks the host side of
 * MCP Apps, so one code path draws the inline view and the preview.
 *
 * `?app=<id>` mounts that `type: "mcp"` app's client, built from the
 * preview's source; `?data=<json>` is the data it gets. Without `app`, the
 * shell frames the preview's server-rendered app.
 */
import {
	listPackageMcpApps,
	normalizePackageWorkspacePath,
} from '#worker/package-registry/manifest.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import { buildKodyAppClientBundle } from '#worker/package-runtime/module-graph-client-bundle.ts'
import { readMcpAppClientWasm } from './client-wasm.ts'
import { isPackageAppId } from '@kody-internal/shared/package-app-id.ts'
import {
	buildKodyAppShellHtml,
	kodyAppShellPreviewMessage,
	kodyAppShellProtocolVersion,
} from './shell-html.ts'

const mcpAppPreviewPath = '/-/mcp-app-preview'
const clientPathPrefix = `${mcpAppPreviewPath}/client/`

const hostScript = String.raw`
(() => {
	const frame = document.getElementById('shell')
	const app = JSON.parse(document.getElementById('app').textContent)
	const send = (message) => frame.contentWindow.postMessage(message, '*')
	window.addEventListener('message', (event) => {
		if (event.source !== frame.contentWindow) return
		const message = event.data
		if (!message || message.jsonrpc !== '2.0') return
		const reply = (result) => message.id != null && send({ jsonrpc: '2.0', id: message.id, result })
		const refuse = (text) => message.id != null && send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: text } })
		switch (message.method) {
			case 'ui/initialize':
				reply({
					protocolVersion: __PROTOCOL_VERSION__,
					hostInfo: { name: 'kody-preview', version: '1' },
					hostCapabilities: {},
					hostContext: { displayMode: 'inline' },
				})
				break
			case 'ui/notifications/initialized':
				send({ type: __PREVIEW_MESSAGE__, app })
				break
			case 'ui/notifications/size-changed':
				if (!app.frameUrl && message.params && message.params.height) {
					frame.style.height = Math.max(120, message.params.height) + 'px'
				}
				break
			case 'ui/open-link':
				if (message.params && /^https?:/.test(message.params.url)) window.open(message.params.url, '_blank', 'noopener')
				reply({})
				break
			case 'tools/call':
				refuse('A preview does not call Kody tools. Publish the package to try actions in an MCP host.')
				break
			default:
				refuse('The preview host does not support ' + message.method + '.')
		}
	})
})()
`

function escapeHtmlAttribute(value: string) {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('"', '&quot;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
}

/** JSON safe to place inside a `<script type="application/json">` element. */
function scriptJson(value: unknown) {
	return JSON.stringify(value).replaceAll('<', '\\u003c')
}

function hostPage(input: { origin: string; app: Record<string, unknown> }) {
	const shell = buildKodyAppShellHtml({ kodyOrigin: input.origin })
	const script = hostScript
		.replace(
			'__PROTOCOL_VERSION__',
			JSON.stringify(kodyAppShellProtocolVersion),
		)
		.replace('__PREVIEW_MESSAGE__', JSON.stringify(kodyAppShellPreviewMessage))
	const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>App preview</title>
<style>html,body{margin:0;height:100%}iframe{display:block;width:100%;height:100%;border:0}</style>
</head>
<body>
<iframe id="shell" title="Kody app shell" sandbox="allow-scripts allow-same-origin allow-forms allow-popups" srcdoc="${escapeHtmlAttribute(shell)}"></iframe>
<script type="application/json" id="app">${scriptJson(input.app)}</script>
<script>${script}</script>
</body>
</html>
`
	return new Response(html, {
		status: 200,
		headers: {
			'Content-Type': 'text/html; charset=utf-8',
			'X-Content-Type-Options': 'nosniff',
		},
	})
}

function notFound(message: string) {
	return new Response(message, { status: 404 })
}

function readModuleSource(module: unknown) {
	if (typeof module === 'string') return module
	if (
		module &&
		typeof module === 'object' &&
		typeof (module as { js?: unknown }).js === 'string'
	) {
		return (module as { js: string }).js
	}
	return null
}

/** Serves the preview shell page and its client modules; other paths return null. */
export async function servePreviewAppShell(input: {
	env: Env
	request: Request
	restPath: string
	manifest: AuthoredPackageJson
	sourceFiles: Record<string, string>
}): Promise<Response | null> {
	const { restPath } = input
	if (
		restPath !== mcpAppPreviewPath &&
		!restPath.startsWith(clientPathPrefix)
	) {
		return null
	}
	if (input.request.method !== 'GET' && input.request.method !== 'HEAD') {
		return new Response('Method not allowed', { status: 405 })
	}
	const url = new URL(input.request.url)
	const mcpApps = listPackageMcpApps(input.manifest)
	const buildClient = async (appId: string) => {
		const definition = mcpApps.find((each) => each.appId === appId)?.definition
		if (!definition) return null
		return await buildKodyAppClientBundle({
			env: input.env,
			sourceFiles: input.sourceFiles,
			entryPoint: normalizePackageWorkspacePath(
				typeof definition.client === 'string'
					? definition.client
					: definition.client.entry,
			),
		})
	}

	if (restPath.startsWith(clientPathPrefix)) {
		const [appId = '', ...moduleParts] = restPath
			.slice(clientPathPrefix.length)
			.split('/')
			.map(decodeURIComponent)
		const modulePath = moduleParts.join('/')
		if (!isPackageAppId(appId) || !modulePath) return notFound('Not found')
		const client = await buildClient(appId)
		const modules = client?.modules as Record<string, unknown> | undefined
		const wasm = await readMcpAppClientWasm({
			env: input.env,
			modules,
			modulePath,
		})
		if (wasm) {
			return new Response(wasm, {
				status: 200,
				headers: {
					'Content-Type': 'application/wasm',
					'X-Content-Type-Options': 'nosniff',
				},
			})
		}
		const source = modules
			? readModuleSource(modules[modulePath] ?? modules[`./${modulePath}`])
			: null
		if (source == null) return notFound('Not found')
		return new Response(source, {
			status: 200,
			headers: {
				'Content-Type': 'text/javascript; charset=utf-8',
				'X-Content-Type-Options': 'nosniff',
			},
		})
	}

	const appId = url.searchParams.get('app')?.trim().toLowerCase()
	if (!appId) {
		return hostPage({
			origin: url.origin,
			app: { frameUrl: '/', data: { title: input.manifest.name }, actions: [] },
		})
	}
	const client = isPackageAppId(appId) ? await buildClient(appId) : null
	if (!client) {
		return notFound(
			`This preview has no MCP app "${appId}". Declare it as kody.app.${appId} with type "mcp".`,
		)
	}
	let data: unknown = null
	const rawData = url.searchParams.get('data')
	if (rawData) {
		try {
			data = JSON.parse(rawData)
		} catch {
			return new Response('The data query parameter must be JSON.', {
				status: 400,
			})
		}
	}
	const mainModule = client.mainModule
		.replace(/^\.?\/+/, '')
		.split('/')
		.map(encodeURIComponent)
		.join('/')
	return hostPage({
		origin: url.origin,
		app: {
			package: input.manifest.name,
			app: appId,
			moduleUrl: `${url.origin}${clientPathPrefix}${appId}/${mainModule}`,
			data,
			actions: [],
		},
	})
}
