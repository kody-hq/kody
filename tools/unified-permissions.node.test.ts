import { expect, test, vi } from 'vitest'
import { runUnifiedPermissions } from './unified-permissions.ts'

test('maintenance CLI includes the server error and handles a non-JSON failure', async () => {
	const fetch = vi.spyOn(globalThis, 'fetch')
	try {
		fetch
			.mockResolvedValueOnce(
				Response.json(
					{ ok: false, error: 'File inventory deadline exceeded.' },
					{ status: 500 },
				),
			)
			.mockResolvedValueOnce(new Response('upstream failure', { status: 502 }))
		const input = {
			url: 'https://example.invalid',
			cookieSecret: 'test',
			mode: 'dry_run',
		} as const
		await expect(runUnifiedPermissions(input)).rejects.toThrow(
			'Unified permissions maintenance returned HTTP 500: File inventory deadline exceeded.',
		)
		await expect(runUnifiedPermissions(input)).rejects.toThrow(
			'Unified permissions maintenance returned HTTP 502.',
		)
	} finally {
		fetch.mockRestore()
	}
})

test('coverage prints both credential preflight buckets and rejects a stale Worker response', async () => {
	const fetch = vi.spyOn(globalThis, 'fetch')
	const log = vi.spyOn(console, 'log').mockImplementation(() => {})
	try {
		const result = {
			total: 1,
			verified: 0,
			activated: 0,
			legacy: 1,
			preflight: { observedGranted: 2, configuredUnobserved: 3 },
		}
		fetch
			.mockResolvedValueOnce(Response.json(result))
			.mockResolvedValueOnce(
				Response.json({ total: 1, verified: 1, activated: 0 }),
			)
		const input = {
			url: 'https://example.invalid',
			cookieSecret: 'test',
			mode: 'coverage',
		} as const
		await runUnifiedPermissions(input)
		expect(log).toHaveBeenCalledExactlyOnceWith(JSON.stringify(result))
		await expect(runUnifiedPermissions(input)).rejects.toThrow(
			'Coverage did not return credential preflight counts.',
		)
	} finally {
		log.mockRestore()
		fetch.mockRestore()
	}
})
