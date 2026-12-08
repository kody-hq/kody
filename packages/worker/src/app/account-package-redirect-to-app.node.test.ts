import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { beforeEach, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	loadWritableAccountSavedPackage: vi.fn(),
	updateSavedPackage: vi.fn(),
}))

vi.mock('#app/account-package-write-access.ts', () => ({
	loadWritableAccountSavedPackage: (...args: Array<unknown>) =>
		mocks.loadWritableAccountSavedPackage(...args),
}))
vi.mock('#worker/package-registry/repo.ts', () => ({
	updateSavedPackage: (...args: Array<unknown>) =>
		mocks.updateSavedPackage(...args),
}))
vi.mock('#worker/orgs/org-audit.ts', () => ({
	optionalOrgAuditWriter: () => null,
}))

const { setAccountPackageRedirectToApp } =
	await import('./account-package-redirect-to-app.ts')

const user = {
	userId: 1,
	username: 'owner',
} as unknown as NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

const input = {
	env: { APP_DB: {} } as unknown as Env,
	request: new Request('https://heykody.dev/settings'),
	user,
	packageId: ' package-1 ',
}

function writablePackage(hasApp: boolean) {
	return {
		ok: true,
		package: {
			ownerUserId: 'owner-1',
			savedPackage: { id: 'package-1', hasApp },
		},
	}
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.loadWritableAccountSavedPackage.mockResolvedValue(writablePackage(true))
	mocks.updateSavedPackage.mockResolvedValue(true)
})

test('requires package:write and saves the setting both ways', async () => {
	await expect(
		setAccountPackageRedirectToApp({ ...input, redirectPageToApp: true }),
	).resolves.toMatchObject({ status: 200 })
	expect(mocks.loadWritableAccountSavedPackage).toHaveBeenCalledWith(
		expect.objectContaining({
			packageId: 'package-1',
			permission: 'package:write',
		}),
	)
	expect(mocks.updateSavedPackage).toHaveBeenLastCalledWith(
		expect.anything(),
		expect.objectContaining({
			userId: 'owner-1',
			packageId: 'package-1',
			redirectPageToApp: true,
		}),
	)

	await setAccountPackageRedirectToApp({ ...input, redirectPageToApp: false })
	expect(mocks.updateSavedPackage).toHaveBeenLastCalledWith(
		expect.anything(),
		expect.objectContaining({ redirectPageToApp: false }),
	)
})

test('refuses to turn the redirect on for a package without an app', async () => {
	mocks.loadWritableAccountSavedPackage.mockResolvedValue(
		writablePackage(false),
	)
	await expect(
		setAccountPackageRedirectToApp({ ...input, redirectPageToApp: true }),
	).resolves.toMatchObject({ status: 400 })
	expect(mocks.updateSavedPackage).not.toHaveBeenCalled()
})

test('does not update the package without write access', async () => {
	mocks.loadWritableAccountSavedPackage.mockResolvedValue({ ok: false })
	await expect(
		setAccountPackageRedirectToApp({ ...input, redirectPageToApp: true }),
	).resolves.toMatchObject({ status: 404 })
	expect(mocks.updateSavedPackage).not.toHaveBeenCalled()
})
