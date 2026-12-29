import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { isUserCodeError } from '#worker/user-code-error.ts'
import {
	PackageServingUpdateQueue,
	updatePackageServing,
} from './package-serving-update.ts'

const settle = vi.hoisted(() => vi.fn<() => Promise<void>>())
vi.mock('#worker/package-capabilities/serving-commit-advance.ts', () => ({
	recoverServingCommitJobSync: async () => ({
		sourceId: 'source',
		userId: 'org-owner',
		packageId: 'pkg',
		servingCommit: 'current',
	}),
	settleServingCommitProjection: settle,
}))
vi.mock('./entity-sources.ts', () => ({
	readEntitySourceById: async () => ({
		user_id: 'org-owner',
		serving_commit: 'current',
	}),
}))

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

test.each(['cleanup', 'reschedule'])(
	'recovery attributes %s writes to the pending actor after a stale refresh',
	async (action) => {
		const env = {} as Env
		const userId = ownerIdFromStored('org-owner')
		const pending = {
			userId,
			sourceId: 'source',
			actor: { userId: personIdFromStored('person-original') },
			commit: 'current',
			attempts: 0,
			scheduledAt: 1,
		}
		let actor: string | undefined
		const writes: Array<[string, string | undefined]> = []
		const queue = new PackageServingUpdateQueue(
			{
				get: async <T>() => pending as T,
				put: async () => {
					writes.push(['put', actor])
				},
				delete: async () => {
					writes.push(['delete', actor])
				},
				setAlarm: async () => {
					writes.push(['alarm', actor])
				},
			},
			undefined,
			(_, person) => {
				actor = person
			},
		)
		if (action === 'reschedule') consoleWarn.mockImplementationOnce(() => {})
		settle.mockImplementationOnce(async () => {
			await queue.run(env, {
				kind: 'refresh-jobs',
				userId,
				sourceId: pending.sourceId,
				packageId: 'pkg',
				baseUrl: 'https://kody.codes',
				expectedServingCommit: 'old',
				actor: { userId: personIdFromStored('person-other') },
			})
			if (action === 'reschedule') throw new Error('projection unavailable')
		})
		expect(await queue.retryPendingJobSync(env)).toBe(action === 'cleanup')
		if (action === 'reschedule') {
			expect(consoleWarn).toHaveBeenCalledWith(
				'serving-job-sync-projection-settle-retry',
				expect.objectContaining({ commit: pending.commit }),
			)
		}
		expect(writes).toEqual(
			action === 'cleanup'
				? [['delete', 'person-original']]
				: [
						['put', 'person-original'],
						['alarm', 'person-original'],
					],
		)
	},
)
