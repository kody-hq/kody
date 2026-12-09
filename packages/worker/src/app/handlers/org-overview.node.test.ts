import { DatabaseSync } from 'node:sqlite'
import { beforeEach, expect, test, vi } from 'vitest'
import { consoleError } from '#worker/test-support/console-spies.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'

const mocks = vi.hoisted(() => ({
	readAuthenticatedAppUser: vi.fn(),
	loadOrgRepositoriesData: vi.fn(),
	loadOrgOpenableAppsData: vi.fn(),
	loadOverviewRunHistory: vi.fn(),
	loadOverviewRunLocations: vi.fn(),
	loadOverviewUpcomingJobs: vi.fn(),
	canReadOrgBilling: vi.fn(),
	loadOrgBillingSummary: vi.fn(),
	loadSkillMetrics: vi.fn(),
}))

vi.mock('#app/skill-metrics.ts', () => ({
	loadSkillMetrics: mocks.loadSkillMetrics,
}))
vi.mock('#app/handlers/org-usage.ts', () => ({
	canReadOrgBilling: mocks.canReadOrgBilling,
	loadOrgBillingSummary: mocks.loadOrgBillingSummary,
}))
vi.mock('#app/org-repositories-data.ts', () => ({
	loadOrgRepositoriesData: mocks.loadOrgRepositoriesData,
}))
vi.mock('#app/org-apps-data.ts', () => ({
	loadOrgOpenableAppsData: mocks.loadOrgOpenableAppsData,
}))
vi.mock('#app/workspace-overview-data.ts', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	loadOverviewRunHistory: mocks.loadOverviewRunHistory,
	loadOverviewRunLocations: mocks.loadOverviewRunLocations,
	loadOverviewUpcomingJobs: mocks.loadOverviewUpcomingJobs,
}))

vi.mock('#app/authenticated-user.ts', () => ({
	readAuthenticatedAppUser: (...args: Array<unknown>) =>
		mocks.readAuthenticatedAppUser(...args),
}))

vi.mock('#app/page-auth.ts', () => ({
	requireAuthenticatedPageUser: async () =>
		(await mocks.readAuthenticatedAppUser()) ??
		Response.redirect('https://kody.test/login', 302),
}))
const native = vi.hoisted(() => ({
	env: {} as Env,
	request: new Request('https://example.com/login'),
	setResponseHeader: vi.fn(),
}))
vi.mock('@tanstack/react-start', () => ({
	createServerOnlyFn: <T>(fn: T) => fn,
	createServerFn: () => {
		let validate:
			| ((data: unknown) => unknown)
			| { parse(data: unknown): unknown } = (data) => data
		const builder = {
			validator: (fn: typeof validate) => {
				validate = fn
				return builder
			},
			handler:
				(fn: (input: { data: unknown }) => unknown) =>
				(input: { data: unknown }) =>
					fn({
						data:
							typeof validate === 'function'
								? validate(input.data)
								: validate.parse(input.data),
					}),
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
	setResponseHeader: native.setResponseHeader,
}))
vi.mock('#app/env.ts', () => ({ getEnv: () => native.env }))

const {
	loadOrgOverview,
	loadOrgOverviewBilling,
	loadOrgOverviewRepositories,
	loadOrgOverviewRunLocations,
	loadOrgOverviewSkills,
	loadOrgOverviewUpcomingJobs,
} = await import('../../../start/server/org-management.ts')

const adaId = 'person-ada'
const bobId = 'person-bob'

async function createEnv() {
	const sqlite = new DatabaseSync(':memory:')
	const db = createD1FromSqlite(sqlite)
	await ensureOrgsTestSchema(db)
	const now = '2026-01-01T00:00:00.000Z'
	for (const [id, slug] of [
		[adaId, 'ada'],
		[bobId, 'bob'],
		['org-acme', 'acme'],
	] as const) {
		sqlite
			.prepare(
				`INSERT INTO orgs (id, slug, display_name, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?)`,
			)
			.run(id, slug, slug, now, now)
	}
	for (const [orgId, userId] of [
		[adaId, adaId],
		[bobId, bobId],
		['org-acme', adaId],
	] as const) {
		sqlite
			.prepare(
				`INSERT INTO org_memberships (org_id, user_id, role, created_at)
				 VALUES (?, ?, 'owner', ?)`,
			)
			.run(orgId, userId, now)
	}
	return {
		APP_DB: db,
		COOKIE_SECRET: 'test-cookie-secret-0123456789abcdef0123456789',
	} as unknown as Env
}

async function getOverview(env: Env, orgSlug: string) {
	native.env = env
	native.request = new Request(`https://kody.test/@${orgSlug}/-/overview`)
	return loadOrgOverview({ data: { slug: orgSlug } })
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.loadOrgRepositoriesData.mockResolvedValue({ packages: [] })
	mocks.loadOrgOpenableAppsData.mockResolvedValue({ username: '', apps: [] })
	mocks.loadOverviewRunHistory.mockResolvedValue({
		charts: { since: '2026-01-01T00:00:00.000Z' },
		summary: { total: 0, errors: 0, running: 0 },
		runs: [],
	})
	mocks.loadOverviewUpcomingJobs.mockResolvedValue([])
	mocks.loadOrgBillingSummary.mockResolvedValue(null)
	mocks.loadSkillMetrics.mockResolvedValue({ skillCount: 0 })
	mocks.readAuthenticatedAppUser.mockReset()
	native.setResponseHeader.mockClear()
	mocks.readAuthenticatedAppUser.mockResolvedValue({
		username: 'ada-renamed',
		mcpUser: { userId: adaId },
	})
	mocks.canReadOrgBilling.mockResolvedValue(true)
})

test('signed-out visitors go to login', async () => {
	mocks.readAuthenticatedAppUser.mockResolvedValue(null)
	await expect(getOverview(await createEnv(), 'ada')).rejects.toMatchObject({
		options: { href: expect.stringContaining('/login') },
	})
})

test('the signup org overview renders without remembering the org', async () => {
	const overview = await getOverview(await createEnv(), 'ada')
	expect(overview.slug).toBe('ada')
	expect(native.setResponseHeader).toHaveBeenCalledWith(
		'Cache-Control',
		'private, no-store',
	)
})
async function setAcmeRole(env: Env, role: string) {
	await env.APP_DB.prepare(
		'UPDATE org_memberships SET role = ? WHERE org_id = ?',
	)
		.bind(role, 'org-acme')
		.run()
}

async function grantOrgJobRead(env: Env) {
	await env.APP_DB.prepare(`INSERT INTO grants (
		id, org_id, resource_type, resource_id, subject_type, subject_id,
		preset, created_by_user_id, created_at, updated_at
	) VALUES ('grant-read', 'org-acme', 'org', 'org-acme', 'user', ?,
		'custom', ?, '2026-01-01', '2026-01-01')`)
		.bind(adaId, bobId)
		.run()
	await env.APP_DB.prepare(
		`INSERT INTO grant_permissions (grant_id, permission) VALUES ('grant-read', 'job:read')`,
	).run()
	await env.APP_DB.prepare(
		`UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = 'org-acme'`,
	).run()
}

test.each(['owner', 'member', 'billing'])(
	'a team org %s gets a dashboard scoped to the org',
	async (role) => {
		const env = await createEnv()
		const canReadBilling = role !== 'member'
		mocks.canReadOrgBilling.mockResolvedValue(canReadBilling)
		await setAcmeRole(env, role)
		mocks.loadOrgRepositoriesData.mockResolvedValue({
			packages: [{ kodyId: 'team-repo' }],
		})
		mocks.loadOrgOpenableAppsData.mockResolvedValue({
			username: 'acme',
			apps: [{ kodyId: 'team-app', appHref: '/@acme/packages/team-app/open' }],
		})
		const result = await getOverview(env, 'acme')
		expect(result.slug).toBe('acme')
		expect(result.canReadBilling).toBe(canReadBilling)
		expect(result.apps).toEqual([
			{ kodyId: 'team-app', appHref: '/@acme/packages/team-app/open' },
		])
		expect(mocks.loadOrgOpenableAppsData).toHaveBeenCalledWith(
			expect.objectContaining({
				binding: expect.objectContaining({
					org: expect.objectContaining({ id: 'org-acme' }),
					role,
				}),
				user: expect.objectContaining({
					mcpUser: expect.objectContaining({ userId: adaId }),
				}),
				limit: 12,
			}),
		)
		expect(mocks.loadOrgRepositoriesData).not.toHaveBeenCalled()
		expect(mocks.loadOverviewUpcomingJobs).not.toHaveBeenCalled()
		await expect(
			loadOrgOverviewRepositories({ data: { slug: 'acme' } }),
		).resolves.toEqual([{ kodyId: 'team-repo' }])
		expect(mocks.loadOrgRepositoriesData).toHaveBeenCalledWith(
			expect.objectContaining({
				binding: expect.objectContaining({
					org: expect.objectContaining({ id: 'org-acme' }),
				}),
				query: '',
				limit: 5,
			}),
		)
		mocks.loadOverviewUpcomingJobs.mockResolvedValue([{ id: 'job-1' }])
		const upcoming = await loadOrgOverviewUpcomingJobs({
			data: { slug: 'acme' },
		})
		if (role === 'owner') {
			expect(upcoming).toEqual([{ id: 'job-1' }])
			expect(mocks.loadOverviewUpcomingJobs).toHaveBeenCalledWith({
				env,
				userId: 'org-acme',
			})
		} else {
			expect(upcoming).toEqual([])
			expect(mocks.loadOverviewUpcomingJobs).not.toHaveBeenCalled()
		}
	},
)

test('the personal org overview reads repositories like any org', async () => {
	const env = await createEnv()
	await getOverview(env, 'ada')
	await loadOrgOverviewRepositories({ data: { slug: 'ada' } })
	expect(mocks.loadOrgRepositoriesData).toHaveBeenCalledWith(
		expect.objectContaining({
			binding: expect.objectContaining({
				org: expect.objectContaining({ id: adaId }),
				role: 'owner',
			}),
			limit: 5,
		}),
	)
})

test('a rejected billing access check does not fail Overview', async () => {
	const env = await createEnv()
	const error = new Error('Billing access unavailable')
	mocks.canReadOrgBilling.mockRejectedValue(error)
	consoleError.mockImplementation(() => {})

	const result = await getOverview(env, 'ada')

	expect(result.canReadBilling).toBe(true)
	expect(consoleError).toHaveBeenCalledWith(
		'overview billing access check failed',
		error,
	)
})

test('an Owner gets org run history on the dashboard', async () => {
	const env = await createEnv()
	const result = await getOverview(env, 'acme')
	expect(result.runHistory).not.toBeNull()
	expect(mocks.loadOverviewRunHistory).toHaveBeenCalledWith({
		env,
		userId: 'org-acme',
	})
})

test.each(['member', 'billing'])(
	'a %s without org-wide job:read gets no run history, same as runList',
	async (role) => {
		const env = await createEnv()
		await setAcmeRole(env, role)
		const result = await getOverview(env, 'acme')
		expect(result.runHistory).toBeNull()
		expect(mocks.loadOverviewRunHistory).not.toHaveBeenCalled()
		// Upcoming jobs need job:read too, same as jobList.
		await expect(
			loadOrgOverviewUpcomingJobs({ data: { slug: 'acme' } }),
		).resolves.toEqual([])
		expect(mocks.loadOverviewUpcomingJobs).not.toHaveBeenCalled()
	},
)

test('a Member with an org job:read grant gets upcoming jobs', async () => {
	const env = await createEnv()
	await setAcmeRole(env, 'member')
	await grantOrgJobRead(env)
	await getOverview(env, 'acme')
	mocks.loadOverviewUpcomingJobs.mockResolvedValue([{ id: 'job-1' }])
	await expect(
		loadOrgOverviewUpcomingJobs({ data: { slug: 'acme' } }),
	).resolves.toEqual([{ id: 'job-1' }])
})

test('a Member with an org job:read grant gets run history', async () => {
	const env = await createEnv()
	await setAcmeRole(env, 'member')
	await grantOrgJobRead(env)
	const result = await getOverview(env, 'acme')
	expect(result.runHistory).not.toBeNull()
	expect(mocks.loadOverviewRunHistory).toHaveBeenCalledWith({
		env,
		userId: 'org-acme',
	})
})

test('Run locations is deferred and checks run-history access on its own request', async () => {
	const env = await createEnv()
	await setAcmeRole(env, 'member')
	await getOverview(env, 'acme')
	await expect(
		loadOrgOverviewRunLocations({ data: { slug: 'acme' } }),
	).resolves.toBeNull()
	expect(mocks.loadOverviewRunLocations).not.toHaveBeenCalled()

	await grantOrgJobRead(env)
	await getOverview(env, 'acme')
	expect(mocks.loadOverviewRunLocations).not.toHaveBeenCalled()

	mocks.loadOverviewRunLocations.mockResolvedValue(null)
	await loadOrgOverviewRunLocations({ data: { slug: 'acme' } })
	expect(mocks.loadOverviewRunLocations).toHaveBeenCalledExactlyOnceWith({
		env,
		userId: 'org-acme',
	})
})

test('an org you do not belong to is a 404 for every overview read', async () => {
	const env = await createEnv()
	for (const read of [
		loadOrgOverview,
		loadOrgOverviewBilling,
		loadOrgOverviewRunLocations,
		loadOrgOverviewSkills,
	]) {
		native.env = env
		native.request = new Request('https://kody.test/@bob/-/overview')
		await expect(read({ data: { slug: 'bob' } })).rejects.toMatchObject({
			isNotFound: true,
		})
	}
	expect(mocks.loadOrgRepositoriesData).not.toHaveBeenCalled()
	expect(mocks.loadOrgOpenableAppsData).not.toHaveBeenCalled()
	expect(mocks.loadOverviewRunHistory).not.toHaveBeenCalled()
	expect(mocks.loadOverviewUpcomingJobs).not.toHaveBeenCalled()
	expect(mocks.loadOrgBillingSummary).not.toHaveBeenCalled()
	expect(mocks.loadSkillMetrics).not.toHaveBeenCalled()
})

test('grant-only collaborators cannot read the org dashboard', async () => {
	const env = await createEnv()
	await env.APP_DB.prepare('DELETE FROM org_memberships WHERE org_id = ?')
		.bind('org-acme')
		.run()
	await env.APP_DB.prepare(`INSERT INTO grants (
		id, org_id, resource_type, resource_id, subject_type, subject_id,
		preset, created_by_user_id, created_at, updated_at
	) VALUES ('grant-ada', 'org-acme', 'package', 'pkg-shared', 'user', ?,
		'use', ?, '2026-01-01', '2026-01-01')`)
		.bind(adaId, bobId)
		.run()
	await expect(getOverview(env, 'acme')).rejects.toMatchObject({
		isNotFound: true,
	})
	native.request = new Request('https://kody.test/@acme/-/overview')
	await expect(
		loadOrgOverviewBilling({ data: { slug: 'acme' } }),
	).rejects.toMatchObject({ isNotFound: true })
	expect(mocks.loadOrgRepositoriesData).not.toHaveBeenCalled()
	expect(mocks.loadOrgOpenableAppsData).not.toHaveBeenCalled()
	expect(mocks.loadOverviewRunHistory).not.toHaveBeenCalled()
	expect(mocks.loadOverviewUpcomingJobs).not.toHaveBeenCalled()
	expect(mocks.loadOrgBillingSummary).not.toHaveBeenCalled()
})

test('billing and skills are separate reads scoped to the org', async () => {
	const billing = {
		whereItWent: { rows: [] },
		includedCompute: [],
		creditsAlarm: null,
	}
	mocks.loadOrgBillingSummary.mockResolvedValue(billing)
	const env = await createEnv()
	const overview = await getOverview(env, 'ada')
	expect(overview).not.toHaveProperty('billing')
	expect(overview).not.toHaveProperty('skillMetrics')
	expect(mocks.loadOrgBillingSummary).not.toHaveBeenCalled()
	expect(mocks.loadSkillMetrics).not.toHaveBeenCalled()

	const result = await loadOrgOverviewBilling({ data: { slug: 'ada' } })
	expect(result).toEqual({ billing })
	expect(mocks.loadOrgBillingSummary).toHaveBeenCalledWith(
		expect.objectContaining({
			orgSlug: 'ada',
			user: expect.objectContaining({
				request: expect.objectContaining({
					org: expect.objectContaining({ id: adaId }),
				}),
			}),
		}),
	)
	const skills = await loadOrgOverviewSkills({ data: { slug: 'ada' } })
	expect(skills).toEqual({ skillMetrics: { skillCount: 0 } })
})
