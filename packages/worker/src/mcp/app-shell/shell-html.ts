/**
 * Kody's one MCP Apps shell (`ui://kody/app-shell`, SEP-1865
 * `io.modelcontextprotocol/ui`). The host downloads it once and reuses it for
 * every `execute` result. It is client only: nothing here is server rendered.
 *
 * A tool result's `structuredContent.kodyApp` carries the data, the buttons,
 * and the actions. The shell renders them itself, or hands them to the
 * package's `type: "mcp"` client module when the result names one. A click
 * asks the host to call a Kody tool (`tools/call`); the shell never talks to
 * Kody directly except to import that client module.
 */
export const kodyAppShellResourceUri = 'ui://kody/app-shell'
export const kodyAppShellMimeType = 'text/html;profile=mcp-app'
export const kodyAppShellProtocolVersion = '2026-01-26'
/** The `structuredContent` key (and execute return marker) the shell reads. */
const kodyAppResultKey = 'kodyApp'
export const kodyAppReturnMarker = '__kodyApp'
/** `postMessage` type the preview page uses to feed the shell a result. */
export const kodyAppShellPreviewMessage = 'kody-app-shell-preview'

const shellStyles = `
:root{color-scheme:light dark;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;font-size:14px;line-height:1.45}
*{box-sizing:border-box}
body{margin:0;padding:12px;background:transparent;color:CanvasText}
#kody-app-root:empty{display:none}
.kody-card{display:grid;gap:10px}
.kody-title{margin:0;font-size:1.05rem;font-weight:600}
.kody-text{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.kody-fields{display:grid;grid-template-columns:max-content 1fr;gap:4px 12px;margin:0}
.kody-fields dt{opacity:.7}
.kody-fields dd{margin:0;overflow-wrap:anywhere}
.kody-items{display:grid;gap:6px;margin:0;padding:0;list-style:none}
.kody-items li{padding:8px 10px;border:1px solid color-mix(in srgb,CanvasText 18%,transparent);border-radius:8px}
.kody-item-title{font-weight:600}
.kody-actions{display:flex;flex-wrap:wrap;gap:8px}
.kody-actions button{font:inherit;padding:6px 12px;border-radius:8px;border:1px solid color-mix(in srgb,CanvasText 25%,transparent);background:Canvas;color:CanvasText;cursor:pointer}
.kody-actions button[data-variant="primary"]{background:CanvasText;color:Canvas}
.kody-actions button:disabled{opacity:.55;cursor:progress}
.kody-frame{display:block;width:100%;height:calc(100vh - 24px);border:0}
.kody-status{margin:0;font-size:.9em;opacity:.75}
.kody-status[data-error]{opacity:1;color:#c0392b}
`

/**
 * The shell's script. Plain ES2020 with no imports so it runs in any host
 * sandbox. `__KODY_ORIGIN__` is replaced with the Kody origin client modules
 * may load from.
 */
const shellScript = String.raw`
(() => {
	const kodyOrigin = __KODY_ORIGIN__
	const protocolVersion = __PROTOCOL_VERSION__
	const resultKey = __RESULT_KEY__
	const previewMessage = __PREVIEW_MESSAGE__
	const root = document.getElementById('kody-app-root')
	const host = window.parent !== window ? window.parent : null
	let nextId = 1
	const pending = new Map()
	const dataListeners = new Set()
	const contextListeners = new Set()
	let hostContext = {}
	let current = null
	let mounted = null
	let renderSeq = 0

	function post(message) {
		if (host) host.postMessage(message, '*')
	}
	/** Low-level primitive: one JSON-RPC request to the host. */
	function request(method, params) {
		if (!host) return Promise.reject(new Error('No MCP host is attached.'))
		const id = nextId++
		return new Promise((resolve, reject) => {
			pending.set(id, { resolve, reject })
			post({ jsonrpc: '2.0', id, method, params: params ?? {} })
		})
	}
	/** Low-level primitive: one JSON-RPC notification to the host. */
	function notify(method, params) {
		post({ jsonrpc: '2.0', method, params: params ?? {} })
	}
	async function callTool(name, args) {
		const result = await request('tools/call', { name, arguments: args ?? {} })
		if (result && result.isError) {
			const text = (result.content || [])
				.filter((block) => block && block.type === 'text')
				.map((block) => block.text)
				.join('\n')
			const error = new Error(text || 'The ' + name + ' tool call failed.')
			error.result = result
			throw error
		}
		return result
	}
	function structured(result) {
		return result && result.structuredContent ? result.structuredContent : null
	}
	const kody = {
		request,
		notify,
		callTool,
		/** Run Kody code. Resolves to the module's return value. */
		async execute(code, params, options) {
			const result = await callTool('execute', { ...options, code, ...(params && { params }) })
			show(result)
			const content = structured(result)
			return content ? content.result : undefined
		},
		async search(args) {
			return structured(await callTool('search', args))
		},
		async api(args) {
			return structured(await callTool('api', args))
		},
		/** Run one declared action, as a button click does. */
		runAction,
		sendMessage(text) {
			return request('ui/message', { role: 'user', content: [{ type: 'text', text: String(text) }] })
		},
		openLink(url) {
			return request('ui/open-link', { url: String(url) })
		},
		updateModelContext(context) {
			return request('ui/update-model-context', typeof context === 'string' ? { content: [{ type: 'text', text: context }] } : { structuredContent: context })
		},
		requestDisplayMode(mode) {
			return request('ui/request-display-mode', { mode })
		},
		get hostContext() {
			return hostContext
		},
		onData(listener) {
			dataListeners.add(listener)
			return () => dataListeners.delete(listener)
		},
		onHostContext(listener) {
			contextListeners.add(listener)
			return () => contextListeners.delete(listener)
		},
		resize: reportSize,
	}

	async function runAction(action) {
		if (!action || typeof action !== 'object') throw new Error('Unknown action.')
		if (action.type === 'link') return kody.openLink(action.url)
		if (action.type === 'message') return kody.sendMessage(action.text)
		const tool = action.tool || 'execute'
		if (tool !== 'execute' && tool !== 'search' && tool !== 'api') {
			throw new Error('Actions may call the search, execute, or api tool.')
		}
		const result = await callTool(tool, action.arguments || {})
		show(result)
		return result
	}

	function element(tag, className, text) {
		const node = document.createElement(tag)
		if (className) node.className = className
		if (text != null) node.textContent = String(text)
		return node
	}
	function setStatus(text, isError) {
		let status = document.getElementById('kody-app-status')
		if (!text) {
			if (status) status.remove()
			return
		}
		if (!status) {
			status = element('p', 'kody-status')
			status.id = 'kody-app-status'
			document.body.append(status)
		}
		status.textContent = text
		if (isError) status.setAttribute('data-error', '')
		else status.removeAttribute('data-error')
		reportSize()
	}
	function renderActions(actions) {
		const bar = element('div', 'kody-actions')
		for (const action of actions) {
			if (!action || typeof action.label !== 'string') continue
			const button = element('button', '', action.label)
			button.type = 'button'
			if (action.variant) button.setAttribute('data-variant', action.variant)
			button.addEventListener('click', async () => {
				const buttons = bar.querySelectorAll('button')
				buttons.forEach((each) => (each.disabled = true))
				setStatus('')
				// The pending label replaces the button's own text at a held
				// width, so a click never moves the content around it.
				button.style.minWidth = button.getBoundingClientRect().width + 'px'
				button.textContent = action.pendingLabel || 'Working...'
				button.setAttribute('aria-busy', 'true')
				try {
					await runAction(action)
				} catch (error) {
					setStatus(error && error.message ? error.message : String(error), true)
				} finally {
					button.textContent = action.label
					button.style.minWidth = ''
					button.removeAttribute('aria-busy')
					buttons.forEach((each) => (each.disabled = false))
				}
			})
			bar.append(button)
		}
		return bar
	}
	/** The generic view: title, text, fields, items, and action buttons. */
	function renderGeneric(app) {
		const data = app.data && typeof app.data === 'object' ? app.data : {}
		const card = element('div', 'kody-card')
		if (data.title) card.append(element('h2', 'kody-title', data.title))
		if (data.text) card.append(element('p', 'kody-text', data.text))
		if (data.fields && typeof data.fields === 'object') {
			const list = element('dl', 'kody-fields')
			for (const [key, value] of Object.entries(data.fields)) {
				list.append(element('dt', '', key), element('dd', '', typeof value === 'string' ? value : JSON.stringify(value)))
			}
			card.append(list)
		}
		if (Array.isArray(data.items)) {
			const list = element('ul', 'kody-items')
			for (const item of data.items) {
				const row = element('li')
				if (item && typeof item === 'object') {
					if (item.title) row.append(element('div', 'kody-item-title', item.title))
					if (item.text) row.append(element('div', 'kody-text', item.text))
					if (Array.isArray(item.actions)) row.append(renderActions(item.actions))
				} else {
					row.textContent = String(item)
				}
				list.append(row)
			}
			card.append(list)
		}
		if (Array.isArray(app.actions) && app.actions.length > 0) card.append(renderActions(app.actions))
		root.replaceChildren(card)
	}
	function unmount() {
		if (mounted && typeof mounted.cleanup === 'function') {
			try { mounted.cleanup() } catch (error) { console.error(error) }
		}
		mounted = null
	}
	async function render(app) {
		const seq = ++renderSeq
		current = app
		setStatus('')
		for (const listener of dataListeners) listener(app.data, app)
		// A preview frames a server-rendered app, which only Kody may ask for.
		if (typeof app.frameUrl === 'string') {
			unmount()
			const frameUrl = new URL(app.frameUrl, kodyOrigin || undefined)
			if (!kodyOrigin || frameUrl.origin !== kodyOrigin) {
				setStatus('This app is not served by Kody.', true)
				return
			}
			const frame = element('iframe', 'kody-frame')
			frame.src = frameUrl.href
			frame.title = (app.data && app.data.title) || 'App preview'
			root.replaceChildren(frame)
			reportSize()
			return
		}
		const moduleUrl = typeof app.moduleUrl === 'string' ? app.moduleUrl : null
		if (!moduleUrl) {
			unmount()
			renderGeneric(app)
			if (app.clientError) setStatus('Showing the basic view: ' + app.clientError, true)
			reportSize()
			return
		}
		if (mounted && mounted.moduleUrl === moduleUrl && typeof mounted.update === 'function') {
			mounted.update({ data: app.data, actions: app.actions || [] })
			reportSize()
			return
		}
		try {
			if (!kodyOrigin || new URL(moduleUrl).origin !== kodyOrigin) {
				throw new Error('This app client is not served by Kody.')
			}
			const module = await import(moduleUrl)
			if (seq !== renderSeq) return
			const mount = module.default || module.mount || module.render
			if (typeof mount !== 'function') {
				throw new Error('The app client must export a default mount function.')
			}
			unmount()
			root.replaceChildren()
			const handle = await mount({ root, data: app.data, actions: app.actions || [], app, kody })
			if (seq !== renderSeq) {
				// A newer render owns the root now: drop this stale mount.
				const stale = typeof handle === 'function' ? handle : handle && handle.unmount
				if (typeof stale === 'function') stale()
				return
			}
			mounted = {
				moduleUrl,
				cleanup: typeof handle === 'function' ? handle : handle && handle.unmount,
				update: handle && typeof handle === 'object' ? handle.update : null,
			}
		} catch (error) {
			console.error(error)
			if (seq !== renderSeq) return
			unmount()
			renderGeneric(app)
			setStatus('Showing the basic view: ' + (error && error.message ? error.message : String(error)), true)
		}
		reportSize()
	}
	/** Render a tool result when it carries an app; other results are ignored. */
	function show(result) {
		const content = structured(result)
		const app = content && content[resultKey]
		if (app && typeof app === 'object') void render(app)
	}
	let reportedSize = ''
	/** Silent until an app has rendered, so the host never sizes an empty frame. */
	function reportSize() {
		if (!current) return
		const rect = document.documentElement.getBoundingClientRect()
		const size = { width: Math.ceil(rect.width), height: Math.ceil(rect.height) }
		const key = size.width + 'x' + size.height
		if (key === reportedSize) return
		reportedSize = key
		notify('ui/notifications/size-changed', size)
	}

	window.addEventListener('message', (event) => {
		if (event.source !== host) return
		const message = event.data
		if (!message || typeof message !== 'object') return
		if (message.type === previewMessage) {
			show({ structuredContent: { [resultKey]: message.app } })
			return
		}
		if (message.jsonrpc !== '2.0') return
		if (message.id != null && !message.method) {
			const waiter = pending.get(message.id)
			if (!waiter) return
			pending.delete(message.id)
			if (message.error) waiter.reject(new Error(message.error.message || 'The host refused the request.'))
			else waiter.resolve(message.result)
			return
		}
		switch (message.method) {
			case 'ui/notifications/tool-result':
				show(message.params)
				break
			case 'ui/notifications/host-context-changed':
				hostContext = { ...hostContext, ...message.params }
				for (const listener of contextListeners) listener(hostContext)
				break
			case 'ui/resource-teardown':
				// Also retires a render whose import or mount is still pending.
				renderSeq++
				unmount()
				if (message.id != null) post({ jsonrpc: '2.0', id: message.id, result: {} })
				break
			case 'ping':
				if (message.id != null) post({ jsonrpc: '2.0', id: message.id, result: {} })
				break
		}
	})
	if (typeof ResizeObserver === 'function') new ResizeObserver(reportSize).observe(document.documentElement)
	window.kody = kody

	request('ui/initialize', {
		protocolVersion,
		appInfo: { name: 'kody-app-shell', version: '1' },
		appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] },
	}).then(
		(result) => {
			hostContext = (result && result.hostContext) || {}
			notify('ui/notifications/initialized')
		},
		() => {},
	)
})()
`

/** The shell document. `kodyOrigin` is where app client modules load from. */
export function buildKodyAppShellHtml(input: { kodyOrigin: string | null }) {
	const script = shellScript
		.replace('__KODY_ORIGIN__', JSON.stringify(input.kodyOrigin))
		.replace(
			'__PROTOCOL_VERSION__',
			JSON.stringify(kodyAppShellProtocolVersion),
		)
		.replace('__RESULT_KEY__', JSON.stringify(kodyAppResultKey))
		.replace('__PREVIEW_MESSAGE__', JSON.stringify(kodyAppShellPreviewMessage))
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Kody app</title>
<style>${shellStyles}</style>
</head>
<body>
<div id="kody-app-root"></div>
<script type="module">${script}</script>
</body>
</html>
`
}
