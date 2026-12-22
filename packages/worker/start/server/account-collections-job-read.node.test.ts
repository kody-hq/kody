import { DatabaseSync } from 'node:sqlite'
import { beforeEach, expect, test, vi } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'

const mocks = vi.hoisted(() => ({
	readAuthenticatedAppUser: vi.fn(),
	loadAccountJobList: vi.fn(),
	loadAccountJobDetail: vi.fn(),
	loadAccountJobParams: vi.fn(),
	loadAccountJobRecentRuns: vi.fn(),
	loadAccountWorkflowsData: vi.fn(),
	loadAccountWorkflowDetail: vi.fn(),
}))
const native = vi.hoisted(() => ({
	env: {} as Env,
	request: new Request('https://kody.test/@acme/-/jobs'),
}))

vi.mock('#app/account-jobs-data.ts', () => ({
	loadAccountJobList: mocks.loadAccountJobList,
	loadAccountJobDetail: mocks.loadAccountJobDetail,
	loadAccountJobParams: mocks.loadAccountJobParams,
	loadAccountJobRecentRuns: mocks.loadAccountJobRecentRuns,
}))
vi.mock('#app/account-workflows-data.ts', () => ({
	loadAccountWorkflowsData: mocks.loadAccountWorkflowsData,
	loadAccountWorkflowDetail: mocks.loadAccountWorkflowDetail,
}))
vi.mock('./document-head.ts', () => ({ loadDocumentHead: () => null }))
vi.mock('#app/page-auth.ts', () => ({
	requireAuthenticatedPageUser: async (
		_request: Request,
		_env: Env,
		{ redirectTo }: { redirectTo: string },
	) =>
		(await mocks.readAuthenticatedAppUser()) ??
		Response.redirect(
			'https://kody.test/login?' + new URLSearchParams({ redirectTo }),
			302,
		),
}))
vi.mock('@tanstack/react-start', () => ({
	createServerOnlyFn: <T>(fn: T) => fn,
	createServerFn: () => {
		const builder = {
			validator: () => builder,
			handler:
				(fn: (input: { data: unknown }) => unknown) =>
				(input: { data: unknown }) =>
					fn(input),
		}
		return builder
	},
}))
vi.mock('cloudflare:workers', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	get env() {
		return native.env
	},
}))
vi.mock('@tanstack/react-start/server', () => ({
	getRequest: () => native.request,
	setResponseHeader: vi.fn(),
	setResponseStatus: vi.fn(),
}))
vi.mock('#app/env.ts', () => ({ getEnv: () => native.env }))

const {
	loadJobDetail,
	loadJobParams,
	loadJobRecentRuns,
	loadJobsPage,
	loadWorkflowDetail,
	loadWorkflowsPage,
} = await import('./account-collections.ts')

const adaId = 'person-ada'
const bobId = 'person-bob'
const grantedJob = 'package-job:pkg-1:granted'
const otherJob = 'package-job:pkg-1:other'

async function createEnv(role: string) {
	const sqlite = new DatabaseSync(':memory:')
	const db = createD1FromSqlite(sqlite)
	await ensureOrgsTestSchema(db)
	const now = '2026-01-01T00:00:00.000Z'
	sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, display_name, created_at, updated_at)
			 VALUES ('org-acme', 'acme', 'acme', ?, ?)`,
		)
		.run(now, now)
	sqlite
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES ('org-acme', ?, ?, ?)`,
		)
		.run(adaId, role, now)
	native.env = {
		APP_DB: db,
		COOKIE_SECRET: 'test-cookie-secret-0123456789abcdef0123456789',
	} as unknown as Env
	return native.env
}

async function grantJobRead(
	env: Env,
	resource: { type: 'org' | 'job'; id: string },
) {
	const grantId = `grant-${resource.type}-${resource.id}`
	await env.APP_DB.prepare(`INSERT INTO grants (
		id, org_id, resource_type, resource_id, subject_type, subject_id,
		preset, created_by_user_id, created_at, updated_at
	) VALUES (?, 'org-acme', ?, ?, 'user', ?,
		'custom', ?, '2026-01-01', '2026-01-01')`)
		.bind(grantId, resource.type, resource.id, adaId, bobId)
		.run()
	await env.APP_DB.prepare(
		`INSERT INTO grant_permissions (grant_id, permission) VALUES (?, 'job:read')`,
	)
		.bind(grantId)
		.run()
	await env.APP_DB.prepare(
		`UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = 'org-acme'`,
	).run()
}

const jobInput = { data: { orgSlug: 'acme', jobId: otherJob } }
const workflowInput = { data: { orgSlug: 'acme', workflowId: 'dynwf-1' } }

beforeEach(() => {
	vi.clearAllMocks()
	mocks.readAuthenticatedAppUser.mockResolvedValue({
		username: 'ada',
		mcpUser: { userId: adaId },
	})
	mocks.loadAccountJobList.mockResolvedValue({
		ok: true,
		jobs: [{ id: grantedJob }, { id: otherJob }],
	})
	mocks.loadAccountJobDetail.mockResolvedValue({ id: otherJob })
	mocks.loadAccountJobParams.mockResolvedValue(null)
	mocks.loadAccountJobRecentRuns.mockResolvedValue([])
	mocks.loadAccountWorkflowsData.mockResolvedValue({ ok: true, workflows: [] })
	mocks.loadAccountWorkflowDetail.mockResolvedValue({ id: 'dynwf-1' })
})

test.each([
	[undefined, undefined, '/@acme/-/jobs'],
	['1e3', undefined, '/@acme/-/jobs?work=1e3'],
	[
		'receipts',
		otherJob,
		'/@acme/-/jobs/' + encodeURIComponent(otherJob) + '?work=receipts',
	],
	['a&view=all', undefined, '/@acme/-/jobs?work=a%26view%3Dall'],
] as const)(
	'signing in returns to the requested Jobs view for %s',
	async (work, jobId, expected) => {
		mocks.readAuthenticatedAppUser.mockResolvedValueOnce(null)
		await expect(
			loadJobsPage({ data: { orgSlug: 'acme', work, jobId } }),
		).rejects.toMatchObject({
			options: {
				href:
					'https://kody.test/login?' +
					new URLSearchParams({ redirectTo: expected }),
			},
		})
		expect(mocks.loadAccountJobList).not.toHaveBeenCalled()
	},
)

test('each detail-only read keeps the work filter when a cached Jobs list outlives the session', async () => {
	for (const read of [loadJobDetail, loadJobParams, loadJobRecentRuns]) {
		mocks.readAuthenticatedAppUser.mockResolvedValueOnce(null)
		await expect(
			read({ data: { orgSlug: 'acme', jobId: otherJob, work: 'a&view=all' } }),
		).rejects.toMatchObject({
			options: {
				href:
					'https://kody.test/login?' +
					new URLSearchParams({
						redirectTo:
							'/@acme/-/jobs/' +
							encodeURIComponent(otherJob) +
							'?work=a%26view%3Dall',
					}),
			},
		})
	}
})

test('an Owner reads every job and workflow', async () => {
	await createEnv('owner')
	await loadJobsPage({ data: { orgSlug: 'acme' } })
	expect(mocks.loadAccountJobList).toHaveBeenCalledWith(
		expect.not.objectContaining({ visibleJobIds: expect.anything() }),
	)
	await expect(loadJobDetail(jobInput)).resolves.toEqual({ id: otherJob })
	await expect(
		loadWorkflowsPage({ data: { orgSlug: 'acme' } }),
	).resolves.toBeTruthy()
	await expect(loadWorkflowDetail(workflowInput)).resolves.toEqual({
		id: 'dynwf-1',
	})
})

test('a Member without job:read reads no jobs or workflows', async () => {
	await createEnv('member')
	await loadJobsPage({ data: { orgSlug: 'acme', work: 'report' } })
	expect(mocks.loadAccountJobList).toHaveBeenCalledWith(
		expect.objectContaining({ work: 'report', visibleJobIds: new Set() }),
	)
	for (const read of [loadJobDetail, loadJobParams, loadJobRecentRuns]) {
		await expect(read(jobInput)).rejects.toMatchObject({
			name: 'AuthorizationError',
		})
	}
	await expect(
		loadJobsPage({ data: { orgSlug: 'acme', jobId: otherJob } }),
	).rejects.toMatchObject({ name: 'AuthorizationError' })
	await expect(
		loadWorkflowsPage({ data: { orgSlug: 'acme' } }),
	).rejects.toMatchObject({ name: 'AuthorizationError' })
	await expect(loadWorkflowDetail(workflowInput)).rejects.toMatchObject({
		name: 'AuthorizationError',
	})
	expect(mocks.loadAccountJobDetail).not.toHaveBeenCalled()
	expect(mocks.loadAccountJobParams).not.toHaveBeenCalled()
	expect(mocks.loadAccountJobRecentRuns).not.toHaveBeenCalled()
	expect(mocks.loadAccountWorkflowsData).not.toHaveBeenCalled()
	expect(mocks.loadAccountWorkflowDetail).not.toHaveBeenCalled()
})

test('a Member with one job grant reads only that job', async () => {
	const env = await createEnv('member')
	await grantJobRead(env, { type: 'job', id: grantedJob })
	await loadJobsPage({ data: { orgSlug: 'acme' } })
	expect(mocks.loadAccountJobList).toHaveBeenCalledWith(
		expect.objectContaining({ visibleJobIds: new Set([grantedJob]) }),
	)
	await expect(
		loadJobDetail({ data: { orgSlug: 'acme', jobId: grantedJob } }),
	).resolves.toEqual({ id: otherJob })
	await expect(loadJobDetail(jobInput)).rejects.toMatchObject({
		name: 'AuthorizationError',
	})
	await expect(
		loadWorkflowsPage({ data: { orgSlug: 'acme' } }),
	).rejects.toMatchObject({ name: 'AuthorizationError' })
})

test('a Member with org-wide job:read reads jobs and workflows', async () => {
	const env = await createEnv('member')
	await grantJobRead(env, { type: 'org', id: 'org-acme' })
	await loadJobsPage({ data: { orgSlug: 'acme' } })
	expect(mocks.loadAccountJobList).toHaveBeenCalledWith(
		expect.not.objectContaining({ visibleJobIds: expect.anything() }),
	)
	await expect(loadJobDetail(jobInput)).resolves.toEqual({ id: otherJob })
	await expect(loadWorkflowDetail(workflowInput)).resolves.toEqual({
		id: 'dynwf-1',
	})
})
