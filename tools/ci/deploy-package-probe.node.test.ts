import { expect, test, vi } from 'vitest'
import {
	d1OverloadHeaderValue,
	transientOverloadHeader,
} from '@kody-internal/shared/d1-retry.ts'
import { runPackageProbes } from './deploy-package-probe.ts'

const config = {
	mcpOrigin: 'https://mcp.example.test',
	apiOrigin: 'https://api.example.test',
	mcpToken: 'fake-mcp-token',
	apiToken: 'fake-api-token',
	packageImport: 'kody:@synthetic/probe',
}

test('requires the saved package result on both lanes', async () => {
	const calls: Array<string> = []
	await expect(
		runPackageProbes(config, {
			async mcp(input, code) {
				expect(input.mcpOrigin).toBe(config.mcpOrigin)
				expect(code).toContain(JSON.stringify(config.packageImport))
				calls.push('mcp')
				return 'kody-deploy-probe-import-ok'
			},
			async api(input, code) {
				expect(input.apiOrigin).toBe(config.apiOrigin)
				expect(code).toContain(JSON.stringify(config.packageImport))
				calls.push('api')
				return 'kody-deploy-probe-import-ok'
			},
		}),
	).resolves.toBeUndefined()
	expect(calls).toEqual(['mcp', 'api'])
})

test('selects the synthetic org for a user-owned API token', async () => {
	const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
		const url = new URL(String(input))
		if (url.pathname === '/v1/execute') {
			expect(url.searchParams.get('org')).toBe('synthetic')
		}
		return new Response(null, { status: 401 })
	})
	vi.stubGlobal('fetch', fetch)
	try {
		await expect(
			runPackageProbes({ ...config, apiOrg: 'synthetic' }),
		).rejects.toThrow('Saved-package probe failed')
		expect(
			fetch.mock.calls.some(
				([url]) =>
					String(url) === 'https://api.example.test/v1/execute?org=synthetic',
			),
		).toBe(true)
	} finally {
		vi.unstubAllGlobals()
	}
})

test('fails closed without forwarding upstream errors or package names', async () => {
	await expect(
		runPackageProbes(config, {
			async mcp() {
				throw new Error(config.packageImport)
			},
			async api() {
				return { inProgress: true }
			},
		}),
	).rejects.toThrow(
		/^Saved-package probe failed: MCP execute, public API execute\.$/,
	)
})

test.each([
	{
		status: 503,
		marker: d1OverloadHeaderValue,
		transientD1Overload: true,
		retryAfterSeconds: 15,
	},
	{
		status: 503,
		marker: null,
		transientD1Overload: false,
		retryAfterSeconds: undefined,
	},
	{
		status: 500,
		marker: d1OverloadHeaderValue,
		transientD1Overload: false,
		retryAfterSeconds: undefined,
	},
])(
	'classifies API probe failure only for a marked 503: %j',
	async ({ status, marker, transientD1Overload, retryAfterSeconds }) => {
		const headers = new Headers({ 'Retry-After': '300' })
		if (marker) headers.set(transientOverloadHeader, marker)
		vi.stubGlobal('fetch', async (input: RequestInfo | URL) =>
			new URL(String(input)).pathname === '/mcp'
				? new Response('private upstream detail', {
						status: 503,
						headers: {
							[transientOverloadHeader]: d1OverloadHeaderValue,
							'Retry-After': '5',
						},
					})
				: new Response('private upstream detail', { status, headers }),
		)
		try {
			await expect(runPackageProbes(config)).rejects.toMatchObject({
				message: 'Saved-package probe failed: MCP execute, public API execute.',
				failures: [
					{
						lane: 'MCP execute',
						transientD1Overload: true,
						retryAfterSeconds: 5,
					},
					{
						lane: 'public API execute',
						transientD1Overload,
						retryAfterSeconds,
					},
				],
			})
		} finally {
			vi.unstubAllGlobals()
		}
	},
)
