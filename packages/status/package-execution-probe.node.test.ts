import { globSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test, vi } from 'vitest'
import { applyProbeResult, initialComponentProbeState } from './incidents.ts'
import {
	probePackageExecution,
	verifyPackageCanary,
} from './package-execution-probe.ts'

const config = {
	apiOrigin: 'https://api.example.com',
	statusUrl: 'https://status.example.com',
	token: 'synthetic-token',
	credential: 'synthetic-credential',
}

test('requires a real, nonce-bound verifier response and never publishes raw errors', async () => {
	let replay = ''
	let inject = true
	const fetcher = (async (url, init) => {
		expect(String(url)).toBe('https://api.example.com/v1/execute')
		expect(init?.redirect).toBe('manual')
		expect(new Headers(init?.headers).get('Authorization')).toBe(
			`Bearer ${config.token}`,
		)
		const body = JSON.parse(String(init?.body))
		expect(body.code).toContain(
			'import check from "kody:@kody-ops/status-canary/check"',
		)
		const verified = await verifyPackageCanary(
			new Request(body.params.verifierUrl, {
				method: 'POST',
				headers: {
					'X-Canary-Nonce': body.params.nonce,
					...(inject ? { Authorization: `Bearer ${config.credential}` } : {}),
				},
			}),
			config.credential,
		)
		if (inject) {
			expect(verified.status).toBe(200)
			replay = await verified.text()
		} else {
			expect(verified.status).toBe(401)
		}
		return Response.json({
			isError: false,
			structuredContent: { result: replay },
		})
	}) as typeof fetch
	expect(await probePackageExecution(fetcher, config)).toMatchObject({
		ok: true,
		detail: null,
	})
	inject = false
	let state = initialComponentProbeState
	for (const transition of [null, null, 'opened']) {
		const result = await probePackageExecution(fetcher, config)
		expect(result).toMatchObject({
			ok: false,
			detail: 'Package execution check failed.',
		})
		const applied = applyProbeResult(state, result.ok)
		expect(applied.transition).toBe(transition)
		state = applied.state
	}
	inject = true
	for (const transition of [null, 'resolved']) {
		const result = await probePackageExecution(fetcher, config)
		const applied = applyProbeResult(state, result.ok)
		expect(applied.transition).toBe(transition)
		state = applied.state
	}
})

test('status Worker requests do not use the unsupported error redirect mode', () => {
	const statusDir = fileURLToPath(new URL('.', import.meta.url))
	const files = [
		...globSync('**/*.ts', { cwd: statusDir, exclude: ['**/*.test.ts'] }),
		'../shared/src/web-push.ts',
		'../worker/src/mcp/capabilities/admin/admin-status-incident.ts',
	]
	const invalidRedirect = /\bredirect\s*:\s*['"]error['"]/
	expect(
		files.filter((file) =>
			invalidRedirect.test(
				readFileSync(new URL(file, import.meta.url), 'utf8'),
			),
		),
	).toEqual([])
})

test('rejects a redirect response without making another execute request', async () => {
	const fetcher = vi
		.fn<typeof fetch>()
		.mockResolvedValue(Response.redirect('https://elsewhere.example.com', 307))
	expect(await probePackageExecution(fetcher, config)).toMatchObject({
		ok: false,
		detail: 'Package execution check failed.',
	})
	expect(fetcher).toHaveBeenCalledTimes(1)
})

test('retries a classified pre-start platform failure and shares the execute deadline', async () => {
	const fetcher = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(
			Response.json({
				isError: true,
				structuredContent: {
					executionFailure: {
						started: false,
						safe_to_retry: true,
						kind: 'd1_transient',
					},
				},
			}),
		)
		.mockImplementationOnce(async (_url, init) => {
			const { params } = JSON.parse(String(init?.body))
			const verified = await verifyPackageCanary(
				new Request(params.verifierUrl, {
					method: 'POST',
					headers: {
						Authorization: `Bearer ${config.credential}`,
						'X-Canary-Nonce': params.nonce,
					},
				}),
				config.credential,
			)
			return Response.json({
				isError: false,
				structuredContent: { result: await verified.text() },
			})
		})
	expect(await probePackageExecution(fetcher, config)).toMatchObject({
		ok: true,
		detail: null,
	})
	expect(fetcher).toHaveBeenCalledTimes(2)
	expect(fetcher.mock.calls[1]?.[1]?.signal).toBe(
		fetcher.mock.calls[0]?.[1]?.signal,
	)
})

test.each([true, null])(
	'never retries D1 failures when started is %s',
	async (started) => {
		const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(
			Response.json({
				isError: true,
				structuredContent: {
					error: 'D1 DB is overloaded. Private details must not be returned.',
					executionFailure: {
						started,
						safe_to_retry: false,
						kind: 'd1_transient',
					},
				},
			}),
		)
		expect(await probePackageExecution(fetcher, config)).toMatchObject({
			ok: false,
			detail: 'Package execution check failed: D1 DB is overloaded.',
		})
		expect(fetcher).toHaveBeenCalledTimes(1)
	},
)

test('does not retry a pre-start failure when the shared deadline is too close', async () => {
	const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
	try {
		const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(async () => {
			clock.mockReturnValue(1_029_800)
			return Response.json({
				isError: true,
				structuredContent: {
					executionFailure: {
						started: false,
						safe_to_retry: true,
						kind: 'd1_transient',
					},
				},
			})
		})
		expect(await probePackageExecution(fetcher, config)).toMatchObject({
			ok: false,
			detail: 'Package execution check failed: d1_transient.',
		})
		expect(fetcher).toHaveBeenCalledTimes(1)
	} finally {
		clock.mockRestore()
	}
})

test.each([
	{},
	{ Authorization: 'Bearer wrong' },
	{ Authorization: config.credential },
	{ 'X-Canary-Credential': config.credential },
])(
	'rejects credentials without a valid bearer header (%j)',
	async (headers) => {
		const request = new Request(
			'https://status.example.com/__maintenance/package-canary-verify',
			{
				method: 'POST',
				headers: new Headers(
					Object.entries({ ...headers, 'X-Canary-Nonce': 'a'.repeat(32) }),
				),
			},
		)
		expect((await verifyPackageCanary(request, config.credential)).status).toBe(
			401,
		)
	},
)

test('skips missing configuration without calling execute', async () => {
	const fetcher = vi.fn<typeof fetch>()
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	expect(
		await probePackageExecution(fetcher, { ...config, token: '' }),
	).toMatchObject({ ok: false, skip: true })
	expect(fetcher).not.toHaveBeenCalled()
	expect(warn).toHaveBeenCalledWith('status-package-execution-not-configured')
	warn.mockRestore()
})
