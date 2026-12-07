import { expect, test, vi } from 'vitest'
import {
	d1OverloadHeaderValue,
	transientOverloadHeader,
} from '@kody-internal/shared/d1-retry.ts'
import { consoleError } from '#worker/test-support/console-spies.ts'
import {
	deployPackageProbeConfigFromEnv,
	measurePackageProbe,
	runPackageProbes,
} from './deploy-package-probe.ts'
import { refreshProductionProbeAccessToken } from './deploy-probe-oauth.ts'

const config = {
	mcpOrigin: 'https://mcp.example.test',
	apiOrigin: 'https://api.example.test',
	mcpToken: 'fake-mcp-token',
	apiToken: 'fake-api-token',
	packageImport: 'kody:@synthetic/probe',
}

const production = {
	DEPLOY_PROBE_MCP_ORIGIN: config.mcpOrigin,
	DEPLOY_PROBE_API_ORIGIN: config.apiOrigin,
	DEPLOY_PROBE_API_TOKEN: config.apiToken,
	DEPLOY_PROBE_PACKAGE_IMPORT: config.packageImport,
	DEPLOY_PROBE_MCP_CLIENT_ID: 'client-id',
	DEPLOY_PROBE_MCP_CLIENT_SECRET: 'client-secret',
	DEPLOY_PROBE_MCP_REFRESH_TOKEN: 'refresh-token',
}

test.each([
	'DEPLOY_PROBE_MCP_CLIENT_ID',
	'DEPLOY_PROBE_MCP_CLIENT_SECRET',
	'DEPLOY_PROBE_MCP_REFRESH_TOKEN',
	'DEPLOY_PROBE_API_TOKEN',
	'DEPLOY_PROBE_PACKAGE_IMPORT',
] as const)('fails before executing a probe if %s is missing', async (name) => {
	const fetcher = vi.fn<typeof fetch>()
	await expect(
		deployPackageProbeConfigFromEnv(
			{ ...production, [name]: '' },
			(origin, env) =>
				refreshProductionProbeAccessToken(origin, env, { fetcher }),
		),
	).rejects.toThrow(`Missing production secret: ${name}.`)
	expect(fetcher).not.toHaveBeenCalled()
})

test('refreshes the access token and persists a rotated grant before probing', async () => {
	consoleError.mockImplementation(() => {})
	const fetcher = vi.fn<typeof fetch>(async (input, init) => {
		expect(String(input)).toBe(`${config.mcpOrigin}/oauth/token`)
		expect(init?.redirect).toBe('error')
		expect(Object.fromEntries(init?.body as URLSearchParams)).toEqual({
			grant_type: 'refresh_token',
			refresh_token: production.DEPLOY_PROBE_MCP_REFRESH_TOKEN,
			client_id: production.DEPLOY_PROBE_MCP_CLIENT_ID,
			client_secret: production.DEPLOY_PROBE_MCP_CLIENT_SECRET,
			resource: `${config.mcpOrigin}/mcp`,
		})
		return Response.json({
			access_token: config.mcpToken,
			refresh_token: 'rotated-grant',
		})
	})
	const persist = vi.fn(async () => {})
	const live = await deployPackageProbeConfigFromEnv(
		production,
		(origin, env) =>
			refreshProductionProbeAccessToken(origin, env, { fetcher, persist }),
	)
	expect(persist).toHaveBeenCalledExactlyOnceWith(
		'DEPLOY_PROBE_MCP_REFRESH_TOKEN',
		'rotated-grant',
	)
	expect(live).toEqual(config)
	expect(consoleError).toHaveBeenCalledExactlyOnceWith(
		'Production MCP OAuth refresh grant rotated and stored.',
	)
})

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
