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
