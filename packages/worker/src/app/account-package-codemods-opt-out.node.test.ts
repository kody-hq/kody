import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { beforeEach, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	loadWritableAccountSavedPackage: vi.fn(),
	setSavedPackageCodemodsOptedOutAt: vi.fn(),
}))

vi.mock('#app/account-package-write-access.ts', () => ({
	loadWritableAccountSavedPackage: (...args: Array<unknown>) =>
		mocks.loadWritableAccountSavedPackage(...args),
}))
vi.mock('#worker/package-registry/repo.ts', () => ({
	setSavedPackageCodemodsOptedOutAt: (...args: Array<unknown>) =>
		mocks.setSavedPackageCodemodsOptedOutAt(...args),
}))

const { setAccountPackageCodemodsOptOut } =
	await import('./account-package-codemods-opt-out.ts')

const user = {
	userId: ownerIdFromStored('owner-1'),
	username: 'owner',
	displayName: 'Owner',
	email: 'owner@example.com',
} as NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>

beforeEach(() => {
	vi.clearAllMocks()
	mocks.loadWritableAccountSavedPackage.mockResolvedValue({
		ok: true,
		package: {
			ownerUserId: 'owner-1',
			savedPackage: { id: 'package-1' },
		},
	})
	mocks.setSavedPackageCodemodsOptedOutAt.mockResolvedValue(true)
})

test('requires package:publish and records opt-out and opt-in timestamps', async () => {
	const input = {
		env: { APP_DB: {} } as unknown as Env,
		request: new Request('https://heykody.dev/settings'),
		user,
		packageId: ' package-1 ',
	}

	await expect(
		setAccountPackageCodemodsOptOut({ ...input, optedOut: true }),
	).resolves.toMatchObject({ status: 200 })
	expect(mocks.loadWritableAccountSavedPackage).toHaveBeenCalledWith(
		expect.objectContaining({
			packageId: 'package-1',
			permission: 'package:publish',
		}),
	)
	expect(mocks.setSavedPackageCodemodsOptedOutAt).toHaveBeenLastCalledWith(
		expect.anything(),
		expect.objectContaining({
			packageId: 'package-1',
			optedOutAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
		}),
	)

	await setAccountPackageCodemodsOptOut({ ...input, optedOut: false })
	expect(mocks.setSavedPackageCodemodsOptedOutAt).toHaveBeenLastCalledWith(
		expect.anything(),
		expect.objectContaining({ packageId: 'package-1', optedOutAt: null }),
	)
})

test('does not update the package when package:publish access is missing', async () => {
	mocks.loadWritableAccountSavedPackage.mockResolvedValue({ ok: false })

	await expect(
		setAccountPackageCodemodsOptOut({
			env: { APP_DB: {} } as unknown as Env,
			request: new Request('https://heykody.dev/settings'),
			user,
			packageId: 'package-1',
			optedOut: true,
		}),
	).resolves.toMatchObject({ status: 404 })
	expect(mocks.setSavedPackageCodemodsOptedOutAt).not.toHaveBeenCalled()
})
