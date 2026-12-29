import { expect, test, vi } from 'vitest'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'

vi.mock('#worker/package-runtime/module-graph-client-bundle.ts', () => ({
	buildKodyAppClientBundle: vi.fn(async () => ({
		mainModule: './board.client.js',
		modules: { 'board.client.js': 'export default () => {}' },
	})),
}))

const { servePreviewAppShell } = await import('./preview-host.ts')

const manifest = parseAuthoredPackageJson({
	content: JSON.stringify({
		name: '@acme/billing',
		exports: { '.': './index.ts' },
		kody: {
			id: 'billing',
			description: 'Billing',
			app: {
				default: { entry: 'app/router.ts' },
				board: { type: 'mcp', client: 'mcp/board.client.ts' },
			},
		},
	}),
})

function serve(path: string) {
	const url = new URL(path, 'https://preview---abc.kody.run')
	return servePreviewAppShell({
		env: {} as Env,
		request: new Request(url),
		restPath: url.pathname,
		manifest,
		sourceFiles: {},
	})
}

test('other preview paths fall through to the app', async () => {
	expect(await serve('/')).toBeNull()
	expect(await serve('/-/mcp-app-previews')).toBeNull()
})

test('the preview frames the server app inside the shell', async () => {
	const response = await serve('/-/mcp-app-preview')
	const html = await response!.text()
	expect(html).toContain('id="shell"')
	expect(html).toContain('"frameUrl":"/"')
	expect(html).toContain('kody-app-shell-preview')
})

test('an MCP app mounts its client built from the preview source', async () => {
	const response = await serve(
		'/-/mcp-app-preview?app=board&data=%7B%22title%22%3A%22%3C%2Fscript%3E%22%7D',
	)
	const html = await response!.text()
	expect(html).toContain(
		'"moduleUrl":"https://preview---abc.kody.run/-/mcp-app-preview/client/board/board.client.js"',
	)
	expect(html).not.toContain('"title":"</script>"')
	const client = await serve('/-/mcp-app-preview/client/board/board.client.js')
	expect(client!.headers.get('Content-Type')).toContain('text/javascript')
	expect(await client!.text()).toBe('export default () => {}')
})

test('an undeclared app or bad data is refused', async () => {
	expect((await serve('/-/mcp-app-preview?app=nope'))!.status).toBe(404)
	expect((await serve('/-/mcp-app-preview?app=board&data=%7B'))!.status).toBe(
		400,
	)
	expect((await serve('/-/mcp-app-preview/client/nope/x.js'))!.status).toBe(404)
})
