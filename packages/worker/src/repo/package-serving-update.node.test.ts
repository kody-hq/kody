import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { expect, test, vi } from 'vitest'
import { PackageServingUpdateQueue } from './package-serving-update.ts'

const mocks = vi.hoisted(() => ({ advance: vi.fn(), refresh: vi.fn() }))

vi.mock('#worker/package-capabilities/serving-commit-advance.ts', () => ({
	advancePackageServingCommit: mocks.advance,
}))
vi.mock('#worker/jobs/service.ts', () => ({
	syncPublishedPackageJobs: mocks.refresh,
}))

test('serving updates run in order and a failed update unblocks the next', async () => {
	const queue = new PackageServingUpdateQueue()
	const env = {} as Env
	const source = { sourceId: 'source', userId: ownerIdFromStored('owner') }
	const error = new Error('advance failed')
	const started = Promise.withResolvers<void>()
	const advance = Promise.withResolvers<never>()
	mocks.advance.mockImplementationOnce(() => {
		started.resolve()
		return Effect.tryPromise({
			try: () => advance.promise,
			catch: (cause) => cause,
		})
	})
	mocks.refresh.mockReturnValueOnce(Effect.succeed(undefined))

	const first = Effect.runPromise(
		Effect.result(
			queue.run(env, { ...source, kind: 'advance', commit: 'head' }),
		),
	)
	await started.promise
	const second = Effect.runPromise(
		queue.run(env, {
			...source,
			kind: 'refresh-jobs',
			packageId: 'package',
			baseUrl: 'https://kody.codes',
		}),
	)
	expect(mocks.refresh).not.toHaveBeenCalled()
	advance.reject(error)
	expect(await first).toEqual(Result.fail(error))
	await expect(second).resolves.toEqual({ advanced: false })
	expect(mocks.refresh).toHaveBeenCalledOnce()
})
