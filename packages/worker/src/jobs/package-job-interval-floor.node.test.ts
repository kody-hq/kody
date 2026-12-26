import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'

const mockModule = vi.hoisted(() => ({
	rows: [] as Array<unknown>,
	resolveBackgroundMcpUser: vi.fn(async () => ({ email: '' })),
}))

vi.mock('./jobs-data.ts', () => ({
	jobsData: () => ({
		listJobsForUser: async () => mockModule.rows,
	}),
}))

vi.mock('#worker/identity/background-mcp-user.ts', () => ({
	resolveBackgroundMcpUser: mockModule.resolveBackgroundMcpUser,
}))

const { findPackageJobIntervalFloorViolation } =
	await import('./package-job-interval-floor.ts')

const env = { APP_DB: {} } as unknown as Env
const userId = ownerIdFromStored('org-1')
const everyTen = { type: 'cron' as const, expression: '*/10 * * * *' }

beforeEach(() => {
	mockModule.rows = []
	mockModule.resolveBackgroundMcpUser.mockClear()
})

function find(input: { sourceId?: string; timezone?: string }) {
	return findPackageJobIntervalFloorViolation({
		env,
		userId,
		...(input.sourceId ? { sourceId: input.sourceId } : {}),
		jobs: {
			poll: {
				entry: './src/poll.ts',
				schedule: everyTen,
				...(input.timezone ? { timezone: input.timezone } : {}),
			},
		},
	})
}

test('a new job more frequent than the plan floor is refused with its path', async () => {
	const message = await find({})
	expect(message).toContain('kody.jobs.poll.schedule')
	expect(message).toContain('"free"')
	expect(message).toContain('15 minutes')
})

test('a job at the floor passes', async () => {
	await expect(
		findPackageJobIntervalFloorViolation({
			env,
			userId,
			jobs: {
				poll: {
					entry: './src/poll.ts',
					schedule: { type: 'interval', every: '15m' },
				},
			},
		}),
	).resolves.toBeNull()
})

test('no jobs need no account or schedule lookup', async () => {
	await expect(
		findPackageJobIntervalFloorViolation({
			env,
			userId,
			sourceId: 'source-1',
			jobs: {},
		}),
	).resolves.toBeNull()
	expect(mockModule.resolveBackgroundMcpUser).not.toHaveBeenCalled()
})

test('an unchanged published schedule keeps passing, a rescheduled one does not', async () => {
	mockModule.rows = [
		{
			name: 'poll',
			source_id: 'source-1',
			record: { schedule: everyTen, timezone: 'UTC' },
		},
		{
			name: 'poll',
			source_id: 'source-other',
			record: { schedule: everyTen, timezone: 'America/Denver' },
		},
	]
	await expect(find({ sourceId: 'source-1' })).resolves.toBeNull()
	await expect(
		find({ sourceId: 'source-1', timezone: 'America/Denver' }),
	).resolves.toContain('15 minutes')
	await expect(find({ sourceId: 'source-new' })).resolves.toContain(
		'kody.jobs.poll.schedule',
	)
})

test('an unreadable schedule is reported with its path, as job sync would', async () => {
	const message = await findPackageJobIntervalFloorViolation({
		env,
		userId,
		jobs: {
			poll: {
				entry: './src/poll.ts',
				schedule: { type: 'cron', expression: 'not a cron' },
			},
		},
	})
	expect(message).toContain('kody.jobs.poll.schedule')
	expect(message).toContain('5-field')
})
