import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { resolveCliDestination, runCli } from '../src/cli.js'
import { clearOpenApiRouteCache } from '../src/open-api-client.js'

const previewMcpUrl = 'https://pr-1234.example.workers.dev/mcp'
const previewApiUrl = 'https://pr-1234-api.example.workers.dev'
const explicitApiUrl = 'https://staging-api.example.test'
const envApiUrl = 'https://env-api.example.test'

const envKeys = [
	'HOME',
	'XDG_CONFIG_HOME',
	'APPDATA',
	'KODY_API_TOKEN',
	'KODY_ORG',
	'KODY_MCP_URL',
	'KODY_API_URL',
	'KODY_TARGET',
] as const

async function withDispatch(
	env: Partial<Record<(typeof envKeys)[number], string>>,
	run: (origins: Array<string>) => Promise<void>,
) {
	const home = mkdtempSync(join(tmpdir(), 'kody-cli-destination-'))
	const previous = Object.fromEntries(
		envKeys.map((key) => [key, process.env[key]]),
	)
	for (const key of envKeys) delete process.env[key]
	process.env.HOME = home
	process.env.XDG_CONFIG_HOME = home
	process.env.APPDATA = home
	Object.assign(process.env, env)
	const previousFetch = globalThis.fetch
	const origins: Array<string> = []
	globalThis.fetch = (async (
		input: Parameters<typeof fetch>[0],
		init?: RequestInit,
	) => {
		const url = new URL(input instanceof Request ? input.url : String(input))
		if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') {
			return previousFetch(input, init)
		}
		origins.push(url.origin)
		if (url.pathname === '/openapi.json') {
			return Response.json({ paths: {} })
		}
		return Response.json({
			content: [{ type: 'text', text: 'ok' }],
			structuredContent: { result: 'ok' },
		})
	}) as typeof fetch
	clearOpenApiRouteCache()
	try {
		await run(origins)
	} finally {
		globalThis.fetch = previousFetch
		clearOpenApiRouteCache()
		for (const key of envKeys) {
			if (previous[key] === undefined) delete process.env[key]
			else process.env[key] = previous[key]
		}
		rmSync(home, { recursive: true, force: true })
	}
}

async function cli(args: Array<string>) {
	let stderr = ''
	const code = await runCli(args, {
		stdout: () => {},
		stderr: (text) => {
			stderr += text
		},
	})
	return { code, stderr }
}

const searchArgs = [
	'search',
	'files',
	'--token',
	'kody_at_test',
	'--org',
	'acme',
]
const executeArgs = [
	'execute',
	'--remote',
	'--code',
	'async () => 1',
	'--token',
	'kody_at_test',
	'--org',
	'acme',
]

for (const [name, args] of [
	['search', searchArgs],
	['execute', executeArgs],
] as const) {
	test(`${name} with only --mcp-url on a preview talks to the paired preview API`, async () => {
		await withDispatch({}, async (origins) => {
			const { code, stderr } = await cli([...args, '--mcp-url', previewMcpUrl])
			assert.equal(code, 0, stderr)
			assert.ok(origins.length > 0)
			assert.deepEqual([...new Set(origins)], [previewApiUrl])
		})
	})

	test(`${name} with KODY_MCP_URL on a preview talks to the paired preview API`, async () => {
		await withDispatch({ KODY_MCP_URL: previewMcpUrl }, async (origins) => {
			const { code, stderr } = await cli([...args])
			assert.equal(code, 0, stderr)
			assert.deepEqual([...new Set(origins)], [previewApiUrl])
		})
	})

	test(`${name} with explicit --api-url uses it over the paired preview API`, async () => {
		await withDispatch({ KODY_API_URL: envApiUrl }, async (origins) => {
			const { code, stderr } = await cli([
				...args,
				'--mcp-url',
				previewMcpUrl,
				'--api-url',
				explicitApiUrl,
			])
			assert.equal(code, 0, stderr)
			assert.deepEqual([...new Set(origins)], [explicitApiUrl])
		})
	})

	test(`${name} with KODY_API_URL uses it over the paired preview API`, async () => {
		await withDispatch({ KODY_API_URL: envApiUrl }, async (origins) => {
			const { code, stderr } = await cli([...args, '--mcp-url', previewMcpUrl])
			assert.equal(code, 0, stderr)
			assert.deepEqual([...new Set(origins)], [envApiUrl])
		})
	})
}

test('search --target mock talks only to the local mock, not the preview or production API', async () => {
	await withDispatch({}, async (origins) => {
		const { code, stderr } = await cli([
			'search',
			'files',
			'--target',
			'mock',
			'--mcp-url',
			previewMcpUrl,
		])
		assert.equal(code, 0, stderr)
		assert.deepEqual(origins, [])
	})
})

test('resolveCliDestination resolves MCP and API once with documented precedence', () => {
	assert.deepEqual(resolveCliDestination({ 'mcp-url': previewMcpUrl }, {}), {
		mcpUrl: previewMcpUrl,
		apiUrl: previewApiUrl,
	})
	assert.deepEqual(
		resolveCliDestination(
			{ 'mcp-url': previewMcpUrl },
			{ KODY_API_URL: envApiUrl },
		),
		{ mcpUrl: previewMcpUrl, apiUrl: envApiUrl },
	)
	assert.deepEqual(
		resolveCliDestination(
			{ 'mcp-url': previewMcpUrl, 'api-url': explicitApiUrl },
			{ KODY_API_URL: envApiUrl },
		),
		{ mcpUrl: previewMcpUrl, apiUrl: explicitApiUrl },
	)
	assert.deepEqual(resolveCliDestination({}, { KODY_MCP_URL: previewMcpUrl }), {
		mcpUrl: previewMcpUrl,
		apiUrl: previewApiUrl,
	})
	assert.deepEqual(resolveCliDestination({}, {}), {
		mcpUrl: 'https://kody.codes/mcp',
		apiUrl: 'https://api.kody.codes',
	})
})
