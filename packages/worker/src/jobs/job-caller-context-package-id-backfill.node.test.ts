import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { expect, test, vi } from 'vitest'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { buildPackageJobId } from '@kody-internal/shared/jobs/package-job-id.ts'
import {
	backfillJobCallerContextPackageIds,
	jobCallerContextNeedsPackageIdRepair,
} from './job-caller-context-package-id-backfill.ts'

const mockListJobsPage = vi.hoisted(() => vi.fn())
const mockUpdateJobCallerContextJson = vi.hoisted(() => vi.fn())
const mockCreatePackageJobCallerContext = vi.hoisted(() => vi.fn())
const mockSerializeCallerContext = vi.hoisted(() =>
	vi.fn((ctx: unknown) => JSON.stringify(ctx)),
)

vi.mock('./jobs-data.ts', () => ({
	jobsData: () => ({
		listJobsPage: mockListJobsPage,
		updateJobCallerContextJson: mockUpdateJobCallerContextJson,
	}),
}))

vi.mock('./service.ts', () => ({
	createPackageJobCallerContext: (
		...args: Parameters<typeof mockCreatePackageJobCallerContext>
	) =>
		Effect.tryPromise({
			try: () => Promise.resolve(mockCreatePackageJobCallerContext(...args)),
			catch: (cause) => cause,
		}),
	serializeCallerContext: mockSerializeCallerContext,
}))

const packageId = 'pkg-repair-1'
const jobName = 'nightly'
const jobId = buildPackageJobId(packageId, jobName)
const orgId = ownerIdFromStored('user-repair')

function damagedRow() {
	return {
		id: jobId,
		user_id: String(orgId),
		name: jobName,
		deleted_at: null,
		caller_context_json: JSON.stringify({
			baseUrl: 'https://example.com',
			executionOrigin: 'interactive',
			user: { userId: personIdFromStored('user-repair') },
			storageContext: {
				sessionId: 'sess-1',
				appId: null,
				packageId: null,
				storageId: null,
			},
		}),
		record: {
			id: jobId,
			userId: orgId,
			name: jobName,
			sourceId: 'source-1',
			publishedCommit: 'commit-1',
			storageId: `job:${jobId}`,
			schedule: { type: 'interval', every: '1h' },
			timezone: 'UTC',
			enabled: true,
			killSwitchEnabled: false,
			expiresAt: null,
			createdAt: '2026-10-19T00:00:00.000Z',
			updatedAt: '2026-10-19T00:00:00.000Z',
			nextRunAt: '2026-10-20T00:00:00.000Z',
			runCount: 0,
			successCount: 0,
			errorCount: 0,
		},
	}
}

test('jobCallerContextNeedsPackageIdRepair detects missing and mismatched package ids', () => {
	expect(
		jobCallerContextNeedsPackageIdRepair({
			jobId,
			callerContextJson: damagedRow().caller_context_json,
		}),
	).toEqual({ needsRepair: true, packageId })
	expect(
		jobCallerContextNeedsPackageIdRepair({
			jobId,
			callerContextJson: JSON.stringify({
				storageContext: { packageId },
			}),
		}),
	).toEqual({ needsRepair: false, packageId })
	// Whitespace around a matching id still needs repair (do not trim for eq).
	expect(
		jobCallerContextNeedsPackageIdRepair({
			jobId,
			callerContextJson: JSON.stringify({
				storageContext: { packageId: ` ${packageId} ` },
			}),
		}),
	).toEqual({ needsRepair: true, packageId })
	expect(
		jobCallerContextNeedsPackageIdRepair({
			jobId: 'not-a-package-job',
			callerContextJson: '{}',
		}),
	).toEqual({ needsRepair: false, packageId: null })
})

test('backfill dryRun counts repairs without writing; apply rebuilds package caller context', async () => {
	const env = { APP_DB: {} } as Env
	const rebuilt = {
		baseUrl: 'https://example.com',
		executionOrigin: 'background',
		user: { userId: personIdFromStored('user-repair') },
		storageContext: {
			sessionId: null,
			appId: packageId,
			packageId,
			storageId: null,
		},
		repoContext: null,
	}
	mockCreatePackageJobCallerContext.mockResolvedValue(rebuilt)
	mockUpdateJobCallerContextJson.mockResolvedValue(true)

	mockListJobsPage.mockResolvedValueOnce([damagedRow()])
	const dry = await runEdge(
		backfillJobCallerContextPackageIds({
			env,
			dryRun: true,
			baseUrl: 'https://admin.example.com',
		}),
	)
	expect(dry.counts).toMatchObject({
		scanned: 1,
		repaired: 1,
		alreadyOk: 0,
		failed: 0,
	})
	expect(mockUpdateJobCallerContextJson).not.toHaveBeenCalled()
	expect(mockCreatePackageJobCallerContext).not.toHaveBeenCalled()

	const damaged = damagedRow()
	mockListJobsPage.mockResolvedValueOnce([damaged])
	const applied = await runEdge(
		backfillJobCallerContextPackageIds({
			env,
			dryRun: false,
			baseUrl: 'https://admin.example.com',
		}),
	)
	expect(applied.counts.repaired).toBe(1)
	expect(mockCreatePackageJobCallerContext).toHaveBeenCalledWith(
		expect.objectContaining({
			packageId,
			userId: orgId,
			// Prefer the damaged row's stored baseUrl over the admin request.
			baseUrl: 'https://example.com',
		}),
	)
	expect(mockUpdateJobCallerContextJson).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: orgId,
			jobId,
			expectedCallerContextJson: damaged.caller_context_json,
			callerContextJson: JSON.stringify(rebuilt),
		}),
	)

	mockListJobsPage.mockResolvedValueOnce([
		{
			...damagedRow(),
			caller_context_json: JSON.stringify({
				storageContext: { packageId },
			}),
		},
	])
	const again = await runEdge(
		backfillJobCallerContextPackageIds({
			env,
			dryRun: false,
			baseUrl: 'https://example.com',
		}),
	)
	expect(again.counts).toMatchObject({
		repaired: 0,
		alreadyOk: 1,
	})
})
