import { beforeEach, expect, test, vi } from 'vitest'
import {
	installD1ReplicaReads,
	refreshD1ReplicaReadRollout,
} from '#worker/d1-replica-reads.ts'
import { fakeReplicatedD1 } from '#worker/test-support/replicated-d1.ts'
import { testOidcSigningEnv } from '#worker/test-support/oidc-signing-env.ts'
import {
	documentActorHeader,
	documentDestinationHeader,
} from '../session-identity.ts'

const state = vi.hoisted(() => ({
	request: new Request('https://kody.test'),
	env: {} as Env,
	auth: vi.fn(),
	status: vi.fn(),
	scope: vi.fn(),
	access: vi.fn(),
	permission: vi.fn(),
	read: vi.fn(),
	usage: vi.fn(),
}))
vi.mock('@tanstack/react-start', () => ({
	createServerFn: () => {
		const builder = {
			validator: (_schema: unknown) => builder,
			handler: (run: (input: { data: unknown }) => unknown) => run,
		}
		return builder
	},
}))
vi.mock('@tanstack/react-start/server', () => ({
	getRequest: () => state.request,
	setResponseStatus: state.status,
}))
vi.mock('cloudflare:workers', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	get env() {
		return state.env
	},
}))
vi.mock('../../src/app/request-auth-cache.ts', () => ({
	loadResolvedRequestAuth: state.auth,
}))
vi.mock('./collection-context.ts', () => ({
	loadPersonalCollection: async () => ({
		bindings: { APP_DB: {} },
		request: new Request('https://kody.test'),
		user: { mcpUser: { userId: 'person' } },
	}),
	loadScopedCollection: state.scope,
}))
vi.mock('#worker/orgs/repo.ts', () => ({
	loadOrgBindingForSlug: async () => ({ org: { id: 'team' } }),
}))
vi.mock('#worker/request-context/request-context.ts', () => ({
	deriveRequestContext: () => ({}),
}))
vi.mock('../../src/app/org-management-access.ts', () => ({
	resolveOrgManagementAccess: state.access,
	orgHasPermission: state.permission,
}))
vi.mock('../../src/app/handlers/org-members.ts', () => ({
	loadOrgMembersData: state.read,
}))
vi.mock('../../src/app/handlers/org-settings.ts', () => ({
	loadOrgSettingsData: state.read,
	loadCustomDomainsView: state.read,
}))
vi.mock('../../src/app/handlers/org-teams.ts', () => ({
	loadOrgTeamsData: state.read,
}))
vi.mock('../../src/app/handlers/org-grants.ts', () => ({
	loadOrgGrantsData: state.read,
	loadOrgWideAccessSubjects: state.read,
}))
vi.mock('../../src/app/handlers/org-collaborators.ts', () => ({
	loadOrgCollaboratorsData: state.read,
}))
vi.mock('../../src/app/handlers/org-billing.ts', () => ({
	resolveOrgBillingAccess: state.access,
	loadOrgBillingPageData: state.read,
}))
vi.mock('../../src/billing/subscription-switch.ts', () => ({
	subscriptionSwitchAvailability: async () => 'eligible',
}))
vi.mock('../../src/app/handlers/org-usage.ts', () => ({
	loadOrgUsagePageResult: state.usage,
}))
vi.mock('./document-head.ts', () => ({
	loadDocumentHead: () => ({ title: 'Page' }),
}))
import {
	loadOrgMembers,
	loadOrgSettings,
	loadOrgSettingsCustomDomains,
	loadOrgTeams,
	loadOrgGrants,
	loadOrgWideAccess,
	loadOrgCollaborators,
} from './org-management.ts'
import { loadBillingPage, loadUsagePage } from './account-collections.ts'
import { createHttpRequestHandler } from '../http-entry.ts'
import { verifyBrowserDocument } from './document-actor.ts'

beforeEach(() => {
	vi.resetAllMocks()
	state.scope.mockResolvedValue({
		bindings: { APP_DB: {} },
		request: new Request('https://kody.test'),
		user: { mcpUser: { userId: 'person' } },
	})
	state.access.mockResolvedValue({ ok: true, org: { id: 'team' } })
	state.read.mockResolvedValue({ items: ['visible'] })
	state.usage.mockResolvedValue({
		kind: 'loaded',
		payload: { items: ['visible'] },
	})
})

test('Billing RPC pins identity and loader reads to primary without opting out neighboring RPCs', async () => {
	const { db, served, sessions } = fakeReplicatedD1({
		enabled: 1,
		rollout_percent: null,
	})
	const env = {
		COOKIE_SECRET: 'LOCAL_TEST_COOKIE_SECRET_32_CHARS_MINIMUM',
		SECRET_STORE_KEY: 'LOCAL_TEST_SECRET_STORE_KEY_32_CHARS_MINIMUM',
		...testOidcSigningEnv,
		APP_DB: db,
		BUNDLE_ARTIFACTS_KV: {},
		JOB_MANAGER: {},
		STORAGE_RUNNER: {},
		PACKAGE_REALTIME_SESSION: {},
		PACKAGE_APP_RATE_LIMIT_BUCKET: {},
		MCP_CLIENT_HUB: {},
	} as unknown as Env
	state.env = env
	installD1ReplicaReads(env)
	await refreshD1ReplicaReadRollout(env)
	served.length = 0
	state.auth.mockImplementation(async () => {
		await env.APP_DB.prepare('SELECT identity').first()
		return { user: { mcpUser: { userId: 'person' } } }
	})
	state.scope.mockImplementation(async () => {
		await env.APP_DB.prepare('SELECT session').first()
		return {
			bindings: env,
			request: state.request,
			user: { mcpUser: { userId: 'person' } },
		}
	})
	state.access.mockImplementation(async () => {
		await env.APP_DB.prepare('SELECT role').first()
		return { ok: true, org: { id: 'team' } }
	})
	state.read.mockImplementation(async () => {
		await env.APP_DB.prepare('UPDATE orgs SET stripe_plan_refreshed_at = ?')
			.bind('2026-01-01T00:00:00.000Z')
			.run()
		return { items: ['visible'] }
	})
	const handle = createHttpRequestHandler(async (request) => {
		state.request = request
		const id = new URL(request.url).pathname.split('/').at(-1)!
		const runBilling = id === 'billing'
		await verifyBrowserDocument({
			name: runBilling ? 'loadBillingPage' : 'loadBillingReferrals',
			filename: 'packages/worker/start/server/account-collections.ts',
		})
		if (runBilling)
			await loadBillingPage({
				data: { orgSlug: 'team', billing: null, error: null },
			})
		return new Response('ok')
	})
	const request = (id: string) =>
		new Request(`https://kody.test/_serverFn/${id}`, {
			headers: {
				[documentActorHeader]: '"person"',
				[documentDestinationHeader]: '/@team/-/billing',
			},
		})
	vi.stubEnv('TSS_SERVER_FN_BASE', '/_serverFn/')
	try {
		expect((await handle(request('billing'), env)).status).toBe(200)
		expect(served).toEqual([
			'primary:SELECT identity',
			'primary:SELECT session',
			'primary:SELECT role',
			'primary:UPDATE orgs SET stripe_plan_refreshed_at = ?',
			'primary-session:SELECT 1',
		])
		served.length = 0
		expect((await handle(request('referrals'), env)).status).toBe(200)
		expect(served).toEqual(['replica:SELECT identity'])
		expect(sessions).toEqual(['first-primary', 'first-unconstrained'])
	} finally {
		vi.unstubAllEnvs()
	}
})

const reads = [
	['members', () => loadOrgMembers({ data: { slug: 'team' } })],
	['settings', () => loadOrgSettings({ data: { slug: 'team' } })],
	[
		'custom domains',
		() => loadOrgSettingsCustomDomains({ data: { slug: 'team' } }),
	],
	['teams', () => loadOrgTeams({ data: { slug: 'team' } })],
	['grants', () => loadOrgGrants({ data: { slug: 'team' } })],
	['collaborators', () => loadOrgCollaborators({ data: { slug: 'team' } })],
	[
		'billing',
		() =>
			loadBillingPage({
				data: { orgSlug: 'team', billing: null, error: null },
			}),
	],
	[
		'usage',
		() =>
			loadUsagePage({
				data: {
					orgSlug: 'team',
					credits: null,
					error: null,
					topup: null,
					sessionId: null,
				},
			}),
	],
] as const

test.each(reads)(
	'%s rejects permission errors as serializable Error, with HTTP status',
	async (_name, read) => {
		state.access.mockResolvedValue({
			ok: false,
			status: 403,
			error: 'Permission required',
		})
		state.usage.mockResolvedValue({
			kind: 'denied',
			status: 403,
			error: 'Permission required',
		})
		const pending = read()
		await expect(pending).rejects.toBeInstanceOf(Error)
		await expect(pending).rejects.toThrow('Permission required')
		expect(state.status).toHaveBeenCalledWith(403)
		expect(state.read).not.toHaveBeenCalled()
	},
)
test.each(reads)(
	'%s preserves native not-found for inaccessible organizations',
	async (_name, read) => {
		state.access.mockResolvedValue({
			ok: false,
			status: 404,
			error: 'Organization unavailable',
		})
		state.usage.mockResolvedValue({
			kind: 'denied',
			status: 404,
			error: 'Organization unavailable',
		})
		await expect(read()).rejects.toMatchObject({ isNotFound: true })
		expect(state.read).not.toHaveBeenCalled()
	},
)
test.each(reads)(
	'%s keeps authorized payloads unchanged',
	async (name, read) => {
		const value = await read()
		const payload = {
			items: ['visible'],
			...(name === 'billing' ? { switchAvailability: 'eligible' } : {}),
		}
		expect(value).toEqual(
			name === 'billing' || name === 'usage'
				? { payload, head: { title: 'Page' } }
				: payload,
		)
		expect(state.status).not.toHaveBeenCalled()
	},
)

test('billing plan disappearing after access resolution becomes native not-found', async () => {
	state.read.mockResolvedValue(null)
	await expect(
		loadBillingPage({ data: { orgSlug: 'team', billing: null, error: null } }),
	).rejects.toMatchObject({ isNotFound: true })
	expect(state.status).not.toHaveBeenCalledWith(500)
})

test('custom domain reads require organization write access', async () => {
	await loadOrgSettingsCustomDomains({ data: { slug: 'team' } })
	expect(state.access).toHaveBeenCalledWith(
		expect.objectContaining({ orgSlug: 'team', permission: 'org:write' }),
	)
	expect(state.read).toHaveBeenCalledWith({ APP_DB: {} }, 'team')
})

test('organization-wide access choices require permission to manage members', async () => {
	state.permission.mockResolvedValue(false)
	await expect(loadOrgWideAccess({ data: { slug: 'team' } })).rejects.toThrow(
		'You cannot manage access in this organization.',
	)
	expect(state.permission).toHaveBeenCalledWith(
		expect.anything(),
		expect.anything(),
		'member:write',
	)
	expect(state.status).toHaveBeenCalledWith(403)
	expect(state.read).not.toHaveBeenCalled()
})
