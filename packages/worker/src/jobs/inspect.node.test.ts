import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	listJobsForUser: vi.fn(),
	listScopedJobsForUser: vi.fn(),
	hydrateJobViewsFromRunLog: vi.fn(),
}))

vi.mock('./jobs-data.ts', () => ({
	jobsData: () => ({
		listJobsForUser: mocks.listJobsForUser,
		listScopedJobsForUser: mocks.listScopedJobsForUser,
	}),
}))
vi.mock('./schedule.ts', () => ({
	toJobView: (record: { id: string }) => ({ id: record.id }),
}))
vi.mock('./job-run-observability-hydrate.ts', () => ({
	hydrateJobViewFromRunLog: vi.fn(),
	hydrateJobViewsFromRunLog: mocks.hydrateJobViewsFromRunLog,
}))
vi.mock('./manager-client.ts', () => ({ getJobManagerDebugState: vi.fn() }))

const { listJobs } = await import('./inspect.ts')

function jobPages(ids: Array<string>) {
	mocks.listScopedJobsForUser
		.mockReset()
		.mockRejectedValue(
			new TypeError(
				'The RPC receiver does not implement the method "listScopedJobsForUser".',
			),
		)
	mocks.listJobsForUser
		.mockReset()
		.mockImplementation(
			async ({ limit, offset = 0 }: { limit?: number; offset?: number }) =>
				ids
					.slice(offset, limit === undefined ? undefined : offset + limit)
					.map((id) => ({ record: { id } })),
		)
	mocks.hydrateJobViewsFromRunLog.mockImplementation(
		async (input: { jobs: Array<unknown> }) => input.jobs,
	)
}

test('a later work page delegates the offset and limit to Jobs in one call', async () => {
	const userId = ownerIdFromStored('org-1')
	const id = 'package-job:pkg-1:400'
	jobPages([])
	mocks.listScopedJobsForUser.mockResolvedValueOnce([{ record: { id } }])
	const jobs = await listJobs({
		env: {} as Env,
		userId,
		packageId: 'pkg-1',
		limit: 101,
		offset: 400,
	})
	expect(jobs).toEqual([{ id }])
	expect(mocks.listScopedJobsForUser).toHaveBeenCalledExactlyOnceWith({
		userId,
		packageId: 'pkg-1',
		limit: 101,
		offset: 400,
	})
	expect(mocks.listJobsForUser).not.toHaveBeenCalled()
})

test('a scoped query failure does not trigger an unfiltered read', async () => {
	jobPages([])
	mocks.listScopedJobsForUser.mockRejectedValueOnce(new Error('read failed'))
	await expect(
		listJobs({
			env: {} as Env,
			userId: ownerIdFromStored('org-1'),
			packageId: 'pkg-1',
			limit: 101,
		}),
	).rejects.toThrow('read failed')
	expect(mocks.listJobsForUser).not.toHaveBeenCalled()
})

test('a previous Jobs worker still yields a package-scoped page', async () => {
	const userId = ownerIdFromStored('org-1')
	const env = {} as Env
	const ids = [
		'package-job:pkg-10:a',
		'package-job:pkg-1:b',
		'package-job:pkg-1:c',
	]
	jobPages([
		...Array.from({ length: 101 }, (_, i) => 'package-job:other:' + i),
		...ids,
	])
	const input = { userId, env, packageId: 'pkg-1', limit: 1 }
	expect(await listJobs({ ...input, offset: 1 })).toEqual([{ id: ids[2] }])
	expect(mocks.listJobsForUser).toHaveBeenCalledExactlyOnceWith({ userId })
	expect(
		await listJobs({
			...input,
			visibleJobIds: new Set(['package-job:pkg-10:a', 'package-job:pkg-1:c']),
		}),
	).toEqual([{ id: ids[2] }])
	expect(mocks.hydrateJobViewsFromRunLog).toHaveBeenLastCalledWith({
		env,
		userId,
		jobs: [{ id: ids[2] }],
	})
})

test('a legacy listing uses one snapshot even if the last job in a batch completes', async () => {
	const userId = ownerIdFromStored('org-1')
	const ids = [
		...Array.from({ length: 100 }, (_, i) => 'hidden-' + i),
		'a',
		'b',
	]
	jobPages(ids)
	const read = mocks.listJobsForUser.getMockImplementation()!
	mocks.listJobsForUser.mockImplementationOnce(async (input) => {
		const page = await read(input)
		ids.splice(100, 2, 'b', 'a')
		return page
	})
	const jobs = await listJobs({
		env: {} as Env,
		userId,
		visibleJobIds: new Set(['a', 'b']),
		limit: 2,
		runnableAt: '2026-12-22T00:00:00Z',
	})
	expect(jobs).toEqual([{ id: 'a' }, { id: 'b' }])
	expect(mocks.listJobsForUser).toHaveBeenCalledExactlyOnceWith({
		userId,
		runnableAt: '2026-12-22T00:00:00Z',
	})
})

test('a legacy listing filters and slices visible jobs before hydration', async () => {
	jobPages(Array.from({ length: 150 }, (_, i) => 'job-' + i))
	const env = {} as Env
	const userId = ownerIdFromStored('org-1')
	const visibleJobIds = new Set(['job-120', 'job-130', 'job-140'])

	const jobs = await listJobs({
		env,
		userId,
		limit: 2,
		offset: 1,
		visibleJobIds,
	})

	expect(jobs).toEqual([{ id: 'job-130' }, { id: 'job-140' }])
	expect(mocks.listJobsForUser).toHaveBeenCalledExactlyOnceWith({ userId })
	expect(mocks.hydrateJobViewsFromRunLog).toHaveBeenCalledWith({
		env,
		userId,
		jobs: [{ id: 'job-130' }, { id: 'job-140' }],
	})
})
