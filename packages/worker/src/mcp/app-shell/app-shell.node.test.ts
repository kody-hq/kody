import { expect, test } from 'vitest'
import {
	splitKodyAppMarker,
	resolveKodyAppPayload,
	withoutKodyAppMarker,
} from './app-result.ts'
import {
	buildMcpAppClientModuleUrl,
	createMcpAppClientToken,
	verifyMcpAppClientToken,
} from './client-module.ts'
import { buildKodyAppShellHtml, kodyAppShellResourceUri } from './shell-html.ts'
import { kodyAppShellToolMeta, registerKodyAppShell } from './register.ts'

const env = { COOKIE_SECRET: 'x'.repeat(40) } as Env
const claims = {
	userId: 'org_1',
	sourceId: 'src_1',
	commit: 'abc123',
	artifactName: 'mcp:board',
	entryPoint: 'src/board.client.ts',
}

test('the execute tool predeclares the one shell in both meta keys', () => {
	expect(kodyAppShellToolMeta.ui.resourceUri).toBe(kodyAppShellResourceUri)
	expect(kodyAppShellToolMeta['ui/resourceUri']).toBe(kodyAppShellResourceUri)
})

test('registerKodyAppShell advertises the Kody origin in both resourceDomains and connectDomains', () => {
	const register = (baseUrl: string) => {
		let meta: unknown
		let handler: (() => { contents: Array<{ _meta: unknown }> }) | undefined
		registerKodyAppShell({
			getCallerContext: () => ({ baseUrl }),
			server: {
				registerResource: (
					_name: string,
					_uri: string,
					metadata: unknown,
					read: () => { contents: Array<{ _meta: unknown }> },
				) => {
					meta = metadata
					handler = read
				},
			},
		} as never)
		return { meta, contentsMeta: handler?.().contents[0]?._meta }
	}

	const valid = register('https://kody.codes/mcp')
	const expectedCsp = {
		resourceDomains: ['https://kody.codes'],
		connectDomains: ['https://kody.codes'],
	}
	expect(valid.meta).toMatchObject({ _meta: { ui: { csp: expectedCsp } } })
	expect(valid.contentsMeta).toMatchObject({ ui: { csp: expectedCsp } })

	const invalid = register('not-a-url')
	const emptyCsp = { resourceDomains: [], connectDomains: [] }
	expect(invalid.meta).toMatchObject({ _meta: { ui: { csp: emptyCsp } } })
	expect(invalid.contentsMeta).toMatchObject({ ui: { csp: emptyCsp } })
})

test('the shell only imports client modules from the Kody origin', () => {
	const html = buildKodyAppShellHtml({ kodyOrigin: 'https://kody.codes' })
	expect(html).toContain('const kodyOrigin = "https://kody.codes"')
	expect(html).toContain("request('ui/initialize'")
	expect(html).toContain("request('tools/call'")
	expect(html).not.toContain('__KODY_ORIGIN__')
})

test('a client module token round trips and rejects tampering', async () => {
	const token = await createMcpAppClientToken({ env, claims })
	expect(await verifyMcpAppClientToken({ env, token })).toEqual(claims)
	const [payload, signature] = token.split('.')
	expect(
		await verifyMcpAppClientToken({ env, token: `${payload}x.${signature}` }),
	).toBeNull()
	expect(
		await verifyMcpAppClientToken({
			env: { COOKIE_SECRET: 'y'.repeat(40) } as Env,
			token,
		}),
	).toBeNull()
	expect(
		buildMcpAppClientModuleUrl({
			baseUrl: 'https://kody.codes',
			token: 't',
			mainModule: './board.client.js',
		}),
	).toBe('https://kody.codes/mcp-app-client/t/board.client.js')
})

test('the marker leaves the model-visible result', () => {
	expect(splitKodyAppMarker({ ok: true })).toBeNull()
	expect(splitKodyAppMarker([{ __kodyApp: {} }])).toBeNull()
	expect(
		splitKodyAppMarker({ __kodyApp: { data: { title: 'Hi' } }, count: 2 }),
	).toEqual({ marker: { data: { title: 'Hi' } }, rest: { count: 2 } })
	expect(splitKodyAppMarker({ __kodyApp: {} })).toEqual({
		marker: {},
		rest: null,
	})
})

test('removing the marker rebuilds the generated result text', () => {
	const value = { __kodyApp: { data: { title: 'Done' } }, count: 1 }
	const generated = withoutKodyAppMarker(
		{
			content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
			structuredContent: { result: value, logs: [] },
		},
		{ count: 1 },
	)
	expect(generated.content).toEqual([
		{ type: 'text', text: JSON.stringify({ count: 1 }, null, 2) },
	])
	expect(generated.structuredContent).toEqual({
		result: { count: 1 },
		logs: [],
	})
	const authored = withoutKodyAppMarker(
		{
			content: [{ type: 'text', text: 'custom' }],
			structuredContent: { result: value },
		},
		{ count: 1 },
	)
	expect(authored.content).toEqual([{ type: 'text', text: 'custom' }])
})

test('a marker without a package renders through the generic view', async () => {
	const resolved = await resolveKodyAppPayload({
		env,
		callerContext: { baseUrl: 'https://kody.codes' } as never,
		marker: {
			data: { title: 'Inbox' },
			actions: [
				{ label: 'Refresh', tool: 'execute', arguments: { code: 'x' } },
			],
		},
	})
	expect(resolved).toEqual({
		payload: {
			data: { title: 'Inbox' },
			actions: [
				{ label: 'Refresh', tool: 'execute', arguments: { code: 'x' } },
			],
		},
	})
})

test('actions may only call the public Kody tools', async () => {
	const resolved = await resolveKodyAppPayload({
		env,
		callerContext: { baseUrl: 'https://kody.codes' } as never,
		marker: { actions: [{ label: 'Go', tool: 'shell' }] },
	})
	expect(resolved).toHaveProperty('error')
})

test('a client that cannot load degrades to the generic view', async () => {
	const resolved = await resolveKodyAppPayload({
		env,
		callerContext: { baseUrl: 'https://kody.codes' } as never,
		marker: { package: '@acme/crm', app: 'board', data: 1 },
	})
	expect(resolved).toMatchObject({
		payload: {
			package: '@acme/crm',
			clientError: 'Sign in to load an MCP app.',
		},
	})
})
