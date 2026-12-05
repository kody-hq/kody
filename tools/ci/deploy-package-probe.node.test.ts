import { expect, test, vi } from 'vitest'
import {
	measurePackageProbe,
	runPackageProbes,
} from './deploy-package-probe.ts'

const config = {
	mcpOrigin: 'https://mcp.example.test',
	apiOrigin: 'https://api.example.test',
	mcpToken: 'fake-mcp-token',
	apiToken: 'fake-api-token',
	packageImport: 'kody:@synthetic/probe',
}

test.each([
	[0, 'pass', 1],
	[1, 'passed-on-retry', 2],
	[2, 'failed-twice', 2],
] as const)(
	'records %i initial failures without conflating retry recovery and sustained failure',
	async (failures, outcome, attempts) => {
		let calls = 0
		await expect(
			measurePackageProbe(async () => {
				if (++calls <= failures) throw new Error('fixture failure')
			}),
		).resolves.toBe(outcome)
		expect(calls).toBe(attempts)
	},
)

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
