import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	listJobsForUser: vi.fn(),
	hydrateJobViewsFromRunLog: vi.fn(),
}))

vi.mock('./jobs-data.ts', () => ({
	jobsData: () => ({ listJobsForUser: mocks.listJobsForUser }),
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

test('a Jobs worker that ignores packageId still yields a package-scoped page', async () => {
	const userId = ownerIdFromStored('org-1')
	const env = {} as Env
	const ids = [
		'package-job:pkg-10:a',
		'package-job:pkg-1:b',
		'package-job:pkg-1:c',
	]
	mocks.listJobsForUser.mockResolvedValue(ids.map((id) => ({ record: { id } })))
	mocks.hydrateJobViewsFromRunLog.mockImplementation(
		async (input: { jobs: Array<unknown> }) => input.jobs,
	)
	const input = { userId, env, packageId: 'pkg-1', limit: 1 }
	expect(await listJobs({ ...input, offset: 1 })).toEqual([{ id: ids[2] }])
	expect(mocks.listJobsForUser).toHaveBeenCalledWith({
		userId,
		packageId: 'pkg-1',
	})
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

test('visible jobs are paged and hydrated before the rest are read', async () => {
	const rows = Array.from({ length: 150 }, (_, index) => ({
		record: { id: `job-${index}` },
	}))
	mocks.listJobsForUser.mockResolvedValue(rows)
	mocks.hydrateJobViewsFromRunLog.mockImplementation(
		async (input: { jobs: Array<unknown> }) => input.jobs,
	)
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
	expect(mocks.listJobsForUser).toHaveBeenCalledWith({ userId })
	expect(mocks.hydrateJobViewsFromRunLog).toHaveBeenCalledWith({
		env,
		userId,
		jobs: [{ id: 'job-130' }, { id: 'job-140' }],
	})
})
