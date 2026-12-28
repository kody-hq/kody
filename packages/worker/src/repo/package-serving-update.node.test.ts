import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { isUserCodeError } from '#worker/user-code-error.ts'
import { updatePackageServing } from './package-serving-update.ts'

test('an owner refusal raised in the serving Durable Object stays an owner refusal for the publisher', async () => {
	// RPC delivers a thrown error as a plain Error that keeps its name.
	const updateRejectedWith = async (name: string) =>
		await updatePackageServing(
			{
				REPO_SESSION: {
					idFromName: (id: string) => id,
					get: () => ({
						updatePackageServing: async () => {
							throw Object.assign(new Error('Use credential(key).'), { name })
						},
					}),
				},
			} as unknown as Env,
			{
				kind: 'advance',
				sourceId: 'source-site',
				userId: ownerIdFromStored('org-owner'),
				commit: 'commit-b',
			},
		).catch((error: unknown) => error)

	const refusal = await updateRejectedWith('UserCodeError')
	expect(isUserCodeError(refusal)).toBe(true)
	expect(refusal).toMatchObject({ message: 'Use credential(key).' })
	expect(isUserCodeError(await updateRejectedWith('Error'))).toBe(false)
})
