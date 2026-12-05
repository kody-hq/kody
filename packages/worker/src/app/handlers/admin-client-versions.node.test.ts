import { expect, test, vi } from 'vitest'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { loadClientVersionReport } from '#worker/usage/admin-client-version-data.ts'
import { handleAdminClientVersions } from './admin-client-versions.ts'

vi.mock('#app/authenticated-user.ts', () => ({
	readAuthenticatedAppUser: vi.fn(),
}))
vi.mock('#worker/usage/admin-client-version-data.ts', () => ({
	loadClientVersionReport: vi.fn(),
}))

test('admin JSON checks a session and site-admin role before reading aggregates', async () => {
	const auth = vi.mocked(readAuthenticatedAppUser)
	const load = vi.mocked(loadClientVersionReport)
	const env = {} as Env
	const request = new Request(
		'https://kody.test/admin/insights/client-versions.json?days=200',
	)
	const user = { roles: [] } as unknown as NonNullable<
		Awaited<ReturnType<typeof readAuthenticatedAppUser>>
	>
	auth
		.mockResolvedValueOnce(null)
		.mockResolvedValueOnce(user)
		.mockResolvedValueOnce({ ...user, roles: ['admin'] })
	expect((await handleAdminClientVersions(request, env)).status).toBe(401)
	expect((await handleAdminClientVersions(request, env)).status).toBe(403)
	expect(load).not.toHaveBeenCalled()
	const report = {
		asOf: '2026-08-01T00:00:00.000Z',
		activeDays: 30,
		series: [],
	}
	load.mockResolvedValueOnce(report)
	const result = await handleAdminClientVersions(request, env)
	expect(result.status).toBe(200)
	expect(result.headers.get('Cache-Control')).toBe('private, no-store')
	expect(await result.json()).toEqual(report)
	expect(load).toHaveBeenCalledWith(env, 200)
})
