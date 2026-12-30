import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import { expect, test, vi } from 'vitest'
import type * as memoryRepo from '#mcp/memory/repo.ts'
import type { McpMemoryRow } from '#mcp/memory/types.ts'
import type * as secretsService from '#worker/secrets/service.ts'
import type { ListedSecret } from '#worker/secrets/types.ts'
import type * as guildMembership from '#worker/discord/guild-membership.ts'
import type * as packageViewerAccess from '#worker/authorization/package-viewer-access.ts'
import type { EffectivePermissions } from '#worker/authorization/authorize.ts'
import type * as hubClient from '#worker/mcp-client/hub-client.ts'
import type * as mcpSettings from '#worker/mcp-client/settings-service.ts'
import { persistIntegrationTokens } from '#worker/integrations/credentials.ts'
import { inferIntegrationRefreshPolicy } from '#worker/integrations/refresh-policy.ts'
import { writeIntegrationAuthFailure } from '#worker/integrations/repo.ts'
import type * as integrationsService from '#worker/integrations/service.ts'
import type { JoinedIntegration } from '#worker/integrations/types.ts'
import type * as jobsDataModule from '#worker/jobs/jobs-data.ts'
import type * as packageRepo from '#worker/package-registry/repo.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import type * as runRecordsService from '#worker/run-records/service.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { accountActivitySummaryWindowMs } from '#universal/account-activity-filters.ts'
import {
	buildWaitingItems,
	buildWaitingStatusItems,
	waitingFirstUseIds,
} from '#universal/waiting.ts'
import {
	collectWaitingOnboardingItems,
	collectWaitingSignals,
	collectWaitingStatus,
} from './derive-waiting.ts'

type CountJobsForUser = ReturnType<
	typeof jobsDataModule.jobsData
>['countJobsForUser']

const mockModule = vi.hoisted(() => ({
	summarizeRunRecords: vi.fn<typeof runRecordsService.summarizeRunRecords>(
		async () => ({
			since: new Date(0).toISOString(),
			total: 0,
			errors: 0,
			ignored: 0,
			resolved: 0,
			running: 0,
			bySurface: [],
		}),
	),
	listJoinedIntegrations: vi.fn<
		typeof integrationsService.listJoinedIntegrations
	>(async () => []),
	listSecrets: vi.fn<typeof secretsService.listSecrets>(async () => []),
	listSavedPackagesByUserId: vi.fn<
		typeof packageRepo.listSavedPackagesByUserId
	>(async () => []),
	listMemoriesByUserId: vi.fn<typeof memoryRepo.listMemoriesByUserId>(
		async () => [],
	),
	countJobsForUser: vi.fn<CountJobsForUser>(async () => 0),
	readOfficialDiscordMembershipForUser: vi.fn<
		typeof guildMembership.readOfficialDiscordMembershipForUser
	>(async () => false),
	viewerAccess: vi.fn<() => EffectivePermissions | null>(() => ownerAccess),
	listMcpServerSettings: vi.fn<typeof mcpSettings.listMcpServerSettings>(
		async () => [],
	),
	getCachedMcpClientHubServers: vi.fn<
		typeof hubClient.getCachedMcpClientHubServers
	>(async () => ({ servers: [] }) as never),
}))

const ownerAccess = vi.hoisted((): EffectivePermissions => ({
	orgId: 'user-aaa' as EffectivePermissions['orgId'],
	permissions: new Set(),
	isOwner: true,
	resourcePermissions: new Map(),
	credentialScopes: null,
}))

vi.mock(
	'#worker/authorization/package-viewer-access.ts',
	async (importOriginal) => {
		const actual = await importOriginal<typeof packageViewerAccess>()
		return {
			...actual,
			loadSavedPackageViewerAccess: async () => {
				const access = mockModule.viewerAccess()
				return access ? ({ access } as never) : null
			},
		}
	},
)

vi.mock('#worker/mcp-client/settings-service.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof mcpSettings>()
	return {
		...actual,
		listMcpServerSettings: (
			...args: Parameters<typeof mcpSettings.listMcpServerSettings>
		) => mockModule.listMcpServerSettings(...args),
	}
})

vi.mock('#worker/mcp-client/hub-client.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof hubClient>()
	return {
		...actual,
		getCachedMcpClientHubServers: (
			...args: Parameters<typeof hubClient.getCachedMcpClientHubServers>
		) => mockModule.getCachedMcpClientHubServers(...args),
	}
})

vi.mock('#worker/run-records/service.ts', () => ({
	summarizeRunRecords: (
		...args: Parameters<typeof runRecordsService.summarizeRunRecords>
	) => mockModule.summarizeRunRecords(...args),
}))

vi.mock('#worker/integrations/service.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof integrationsService>()
	return {
		...actual,
		listJoinedIntegrations: (
			...args: Parameters<typeof integrationsService.listJoinedIntegrations>
		) => mockModule.listJoinedIntegrations(...args),
	}
})

vi.mock('#worker/secrets/service.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof secretsService>()
	return {
		...actual,
		listSecrets: (...args: Parameters<typeof secretsService.listSecrets>) =>
			mockModule.listSecrets(...args),
	}
})

vi.mock('#worker/package-registry/repo.ts', () => ({
	listSavedPackagesByUserId: (
		...args: Parameters<typeof packageRepo.listSavedPackagesByUserId>
	) => mockModule.listSavedPackagesByUserId(...args),
}))

vi.mock('#mcp/memory/repo.ts', () => ({
	listMemoriesByUserId: (
		...args: Parameters<typeof memoryRepo.listMemoriesByUserId>
	) => mockModule.listMemoriesByUserId(...args),
}))

vi.mock('#worker/jobs/jobs-data.ts', () => ({
	jobsData: () => ({
		countJobsForUser: (...args: Parameters<CountJobsForUser>) =>
			mockModule.countJobsForUser(...args),
	}),
}))

vi.mock('#worker/discord/guild-membership.ts', () => ({
	readOfficialDiscordMembershipForUser: (
		...args: Parameters<
			typeof guildMembership.readOfficialDiscordMembershipForUser
		>
	) => mockModule.readOfficialDiscordMembershipForUser(...args),
}))

function createStubDb(
	stamps?: {
		first_search_at?: string | null
		first_execute_at?: string | null
		first_saved_package_at?: string | null
		onboarding_checklist_dismissed_at?: string | null
		saved_package_count?: number
	},
	queries: Array<string> = [],
) {
	return {
		prepare(query: string) {
			const normalized = query.replace(/\s+/g, ' ').trim().toLowerCase()
			queries.push(normalized)
			return {
				bind() {
					return {
						async first() {
							if (!stamps) return null
							if (normalized.includes('from saved_packages')) {
								return { count: stamps.saved_package_count ?? 0 }
							}
							if (normalized.includes('from users')) {
								return {
									first_search_at: stamps.first_search_at ?? null,
									first_execute_at: stamps.first_execute_at ?? null,
									first_saved_package_at: stamps.first_saved_package_at ?? null,
									onboarding_checklist_dismissed_at:
										stamps.onboarding_checklist_dismissed_at ?? null,
								}
							}
							return null
						},
						async all() {
							return { results: [] }
						},
					}
				},
			}
		},
	} as unknown as D1Database
}

const user = {
	userId: 11,
	stableUserId: ownerIdFromStored('user-aaa'),
	personId: personIdFromStored('user-aaa'),
	email: 'waiting@example.com',
	username: 'waiting',
	emailVerified: true,
}

test('waiting signals read MCP OAuth grants from OAUTH_KV when the provider helpers are absent', async () => {
	const { kv } = createMemoryKvNamespace({
		'grant:user-aaa:grant-1': JSON.stringify({
			id: 'grant-1',
			userId: ownerIdFromStored('user-aaa'),
			clientId: 'host-client',
			scope: ['mcp'],
		}),
		'grant:user-bbb:grant-2': JSON.stringify({
			id: 'grant-2',
			userId: ownerIdFromStored('user-bbb'),
			clientId: 'host-client',
			scope: ['mcp'],
		}),
	})
	const connected = await collectWaitingSignals({
		env: { APP_DB: createStubDb(), OAUTH_KV: kv } as Env,
		user,
	})
	expect(connected.onboardingRemaining).not.toContain('connect-agent')

	const disconnected = await collectWaitingSignals({
		env: { APP_DB: createStubDb(), OAUTH_KV: kv } as Env,
		user: { ...user, stableUserId: ownerIdFromStored('user-ccc') },
	})
	expect(disconnected.onboardingRemaining).toContain('connect-agent')

	const env = { APP_DB: createStubDb(), OAUTH_KV: kv } as Env
	const initialSignals = await collectWaitingSignals({
		env,
		user,
		includeOnboarding: false,
	})
	expect(initialSignals.onboardingRemaining).toEqual([])
	expect(
		(
			await collectWaitingOnboardingItems({ env, user, orgSlug: 'waiting' })
		).map((item) => item.id),
	).toEqual(['onboarding:connect-second-agent'])
	expect(
		await collectWaitingOnboardingItems({
			env: {
				...env,
				APP_DB: createStubDb({
					onboarding_checklist_dismissed_at: '2026-01-01',
				}),
			} as Env,
			user,
			orgSlug: 'waiting',
		}),
	).toEqual([])

	const noOAuthSurface = await collectWaitingSignals({
		env: { APP_DB: createStubDb() } as Env,
		user,
	})
	expect(noOAuthSurface.onboardingRemaining).toContain('connect-agent')
})

const stampedAt = '2026-09-01T00:00:00.000Z'
const allStamped = {
	first_search_at: stampedAt,
	first_execute_at: stampedAt,
	first_saved_package_at: stampedAt,
	onboarding_checklist_dismissed_at: stampedAt,
}
const fixtureTimestamp = '2026-08-01T00:00:00.000Z'
const demoPackage: SavedPackageRecord = {
	id: 'pkg-1',
	userId: ownerIdFromStored('user-aaa'),
	name: 'demo',
	kodyId: 'demo',
	description: '',
	tags: [],
	searchText: null,
	sourceId: 'source-1',
	hasApp: false,
	hasSkills: false,
	hidden: false,
	isPrivate: false,
	isInternetVisible: false,
	lockedAt: null,
	createdAt: fixtureTimestamp,
	updatedAt: fixtureTimestamp,
}

const commuteMemory: McpMemoryRow = {
	id: 'mem-1',
	user_id: ownerIdFromStored('user-aaa'),
	category: null,
	status: 'active',
	subject: 'Commute',
	summary: '',
	details: '',
	tags_json: '[]',
	source_uris_json: '[]',
	dedupe_key: null,
	created_at: fixtureTimestamp,
	updated_at: fixtureTimestamp,
	last_accessed_at: null,
	deleted_at: null,
}

const githubIntegration: JoinedIntegration = {
	lane: 'user',
	app: {
		userId: ownerIdFromStored('user-aaa'),
		slug: 'github',
		provider: 'github',
		label: null,
		clientId: 'github-client-id',
		hasClientSecret: true,
		tokenUrl: 'https://github.com/login/oauth/access_token',
		authorizeUrl: 'https://github.com/login/oauth/authorize',
		deviceAuthorizationUrl: null,
		apiBaseUrl: 'https://api.github.com',
		flow: 'confidential',
		usePkce: null,
		tokenExchangeStyle: null,
		scopeSeparator: null,
		extraAuthorizeParams: {},
		createdAt: fixtureTimestamp,
		updatedAt: fixtureTimestamp,
	},
	connection: {
		userId: ownerIdFromStored('user-aaa'),
		credentialId: 'cred-integration',
		name: 'github',
		appSlug: 'github',
		platformAppSlug: null,
		accountLabel: null,
		description: '',
		scopes: [],
		requiredHosts: [],
		usageMode: 'any',
		allowedPackageIds: [],
		connectedAt: fixtureTimestamp,
		tokenRefreshedAt: null,
		createdAt: fixtureTimestamp,
		updatedAt: fixtureTimestamp,
		lastAuthFailure: null,
	},
}

const apiKeySecret: ListedSecret = {
	credentialId: 'cred-api-key',
	name: 'apiKey',
	scope: 'user',
	description: '',
	packageId: null,
	allowedHosts: [],
	allowedPackages: [],
	createdAt: fixtureTimestamp,
	updatedAt: fixtureTimestamp,
	expiresAt: null,
	ttlMs: 60,
	placement: null,
	disconnected: false,
}

function stubEnv(stamps?: Parameters<typeof createStubDb>[0]) {
	return { APP_DB: createStubDb(stamps) } as Env
}

test.each([
	{ name: 'under the include', usage: 1_999, balance: 0 },
	{ name: 'at the include', usage: 2_000, balance: 0 },
	{ name: 'over the include with credits', usage: 2_001, balance: 1_000_000 },
	{
		name: 'over the include without credits',
		usage: 2_001,
		balance: 0,
		title: 'Unique worker-days monthly include used up',
	},
	{
		name: 'over the include without credits or saved apps',
		usage: 2_001,
		balance: 0,
		hasApp: false,
	},
	{
		name: 'over the rows read include without credits',
		metric: 'durable_object_rows_read',
		usage: 5_000_000_001,
		balance: 0,
		title: 'Rows read monthly include used up',
	},
	{
		name: 'over the hosted CPU include without credits',
		metric: 'customer_code_cpu_ms',
		usage: 1,
		cpu: 50_000_001,
		balance: 0,
		title: 'CPU time (ms) monthly include used up',
	},
	{
		name: 'proxy CPU never pauses apps for a monthly credit limit',
		metric: 'capability_proxy_cpu',
		usage: 1,
		cpu: 50_000_001,
		balance: 0,
	},
	{
		name: 'below the configured app pause threshold',
		usage: 2_001,
		balance: 0,
		appThreshold: '110',
	},
	{
		name: 'over the include without billing access',
		usage: 2_001,
		balance: 0,
		mayReadBilling: false,
	},
])(
	'waiting status shows the app pause only when applicable: $name',
	async ({
		usage,
		balance,
		title,
		metric = 'dynamic_worker_day',
		cpu = 0,
		appThreshold,
		hasApp = true,
		mayReadBilling = true,
	}) => {
		using sqlite = new DatabaseSync(':memory:')
		applyAllMigrations(sqlite, new URL('../../../migrations/', import.meta.url))
		const orgId = ownerIdFromStored('a'.repeat(64))
		const now = new Date('2026-09-15T00:00:00.000Z')
		const timestamp = now.toISOString()
		sqlite
			.prepare(
				`INSERT INTO orgs (id, slug, plan, admin_credits_eligible, created_at, updated_at)
			 VALUES (?, 'example-team', 'pro', 1, ?, ?)`,
			)
			.run(orgId, timestamp, timestamp)
		sqlite
			.prepare(
				`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, has_app)
				 VALUES ('package', ?, 'Package', 'package', '', 'source', ?)`,
			)
			.run(orgId, Number(hasApp))
		sqlite
			.prepare(
				`INSERT INTO usage_rollups (user_id, metric, month, event_count, total_cpu_ms)
			 VALUES (?, ?, '2026-09', ?, ?)`,
			)
			.run(orgId, metric, usage, cpu)
		sqlite
			.prepare(
				`INSERT INTO credit_wallets (user_id, balance_micro_usd, created_at, updated_at)
			 VALUES (?, ?, ?, ?)`,
			)
			.run(orgId, balance, timestamp, timestamp)
		const status = await collectWaitingStatus({
			env: {
				...createInMemoryUserMeterEnv().env,
				APP_DB: createD1FromSqlite(sqlite),
				PACKAGE_APP_USAGE_BREAKER_LIMIT_PERCENT: appThreshold,
			} as Env,
			user: { ...user, stableUserId: orgId },
			now,
			access: Promise.resolve({
				...ownerAccess,
				orgId,
				isOwner: false,
				permissions: new Set(mayReadBilling ? ['billing:read'] : ['org:read']),
			}),
		})
		const items = buildWaitingStatusItems(
			{ ...status, firstUseMissing: [] },
			'example-team',
		).filter((item) => item.kind === 'entitlement' && item.severity === 'block')
		if (title) {
			expect(items).toEqual([
				expect.objectContaining({
					title,
					why: expect.stringContaining('Package apps are paused'),
					doLabel: 'Review usage',
					href: '/@example-team/-/usage',
				}),
			])
		} else {
			expect(items).toEqual([])
		}
	},
)

function mockFirstUseProbesPresent(discordMember: boolean) {
	mockModule.listMemoriesByUserId.mockResolvedValue([commuteMemory])
	mockModule.listSavedPackagesByUserId.mockResolvedValue([demoPackage])
	mockModule.countJobsForUser.mockResolvedValue(1)
	mockModule.listJoinedIntegrations.mockResolvedValue([githubIntegration])
	mockModule.listSecrets.mockResolvedValue([apiKeySecret])
	mockModule.readOfficialDiscordMembershipForUser.mockResolvedValue(
		discordMember,
	)
}

test('waiting error-rate card uses open Activity errors, not monthly rollups', async () => {
	const now = new Date('2026-09-05T00:00:00.000Z')
	const since = new Date(
		now.getTime() - accountActivitySummaryWindowMs,
	).toISOString()
	const env = stubEnv()
	const summary = { since, running: 0, bySurface: [] }

	mockModule.summarizeRunRecords.mockResolvedValueOnce({
		...summary,
		total: 162103,
		errors: 0,
		ignored: 800,
		resolved: 407,
	})
	const triaged = await collectWaitingSignals({ env, user, now })
	expect(mockModule.summarizeRunRecords).toHaveBeenCalledWith({
		env,
		userId: user.stableUserId,
		since,
	})
	expect(triaged.errorRate).toEqual({ errorCount: 0, eventCount: 162103 })
	expect(
		buildWaitingItems(triaged, 'ada').map((item) => item.kind),
	).not.toContain('error-rate')

	mockModule.summarizeRunRecords.mockResolvedValueOnce({
		...summary,
		total: 20,
		errors: 12,
		ignored: 0,
		resolved: 0,
	})
	const open = await collectWaitingSignals({ env, user, now })
	expect(open.errorRate).toEqual({ errorCount: 12, eventCount: 20 })
	expect(
		buildWaitingItems(open, 'ada').find((item) => item.id === 'error-rate'),
	).toEqual(
		expect.objectContaining({
			title: 'Error rate is elevated',
			href: '/@ada/-/activity',
		}),
	)
})

test('waiting first-use signals emit cards only when the probe knows they are missing', async () => {
	const missing = await collectWaitingSignals({
		env: stubEnv({
			first_search_at: null,
			first_execute_at: null,
			first_saved_package_at: null,
			onboarding_checklist_dismissed_at: stampedAt,
		}),
		user,
	})
	expect(missing.firstUseMissing).toEqual([...waitingFirstUseIds])
	expect(buildWaitingItems(missing, 'ada').map((item) => item.id)).toEqual(
		waitingFirstUseIds.map((id) => `first-use:${id}`),
	)
	expect(missing.onboardingDismissed).toBe(true)

	mockFirstUseProbesPresent(true)
	const present = await collectWaitingSignals({
		env: stubEnv(allStamped),
		user,
	})
	expect(present.firstUseMissing).toEqual([])
	expect(
		buildWaitingItems(present, 'ada').filter(
			(item) => item.kind === 'first-use',
		),
	).toEqual([])

	mockModule.listMemoriesByUserId.mockRejectedValueOnce(new Error('d1 blip'))
	mockModule.countJobsForUser.mockRejectedValueOnce(new Error('jobs down'))
	mockModule.listJoinedIntegrations.mockRejectedValueOnce(
		new Error('integrations down'),
	)
	mockModule.listSecrets.mockRejectedValueOnce(new Error('secrets down'))
	mockModule.listSavedPackagesByUserId.mockRejectedValueOnce(
		new Error('packages down'),
	)
	mockModule.readOfficialDiscordMembershipForUser.mockResolvedValueOnce(null)
	const unknown = await collectWaitingSignals({ env: stubEnv(), user })
	expect(unknown.firstUseMissing).toEqual([])

	mockFirstUseProbesPresent(false)
	const discordOpen = await collectWaitingSignals({
		env: stubEnv(allStamped),
		user,
	})
	expect(discordOpen.firstUseMissing).toEqual(['discord'])
	expect(buildWaitingItems(discordOpen, 'ada').map((item) => item.id)).toEqual([
		'first-use:discord',
	])

	mockFirstUseProbesPresent(true)
	mockModule.listSecrets.mockResolvedValueOnce([
		{ ...apiKeySecret, disconnected: true },
	])
	const disconnectedOnly = await collectWaitingSignals({
		env: stubEnv(allStamped),
		user,
	})
	expect(disconnectedOnly.firstUseMissing).toEqual(['secret'])
})

test('waiting onboarding checklist reuses first-use probes and falls back to its own package count when the probe fails', async () => {
	mockModule.listSavedPackagesByUserId.mockResolvedValueOnce([demoPackage])
	const queries: Array<string> = []
	const signals = await collectWaitingSignals({
		env: {
			APP_DB: createStubDb(
				{
					first_search_at: null,
					first_execute_at: null,
					first_saved_package_at: stampedAt,
				},
				queries,
			),
		} as Env,
		user,
	})

	expect(signals.onboardingRemaining).not.toContain('give-access')
	expect(signals.onboardingRemaining).not.toContain('install-starter')
	expect(mockModule.listMemoriesByUserId).toHaveBeenCalledTimes(1)
	// Only the entitlement-caps snapshot counts saved packages.
	expect(
		queries.filter((query) => query.includes('from saved_packages')),
	).toHaveLength(1)
	expect(
		queries.filter(
			(query) =>
				query.includes('first_search_at') || query.includes('first_execute_at'),
		),
	).toHaveLength(1)

	mockModule.listSavedPackagesByUserId.mockRejectedValueOnce(
		new Error('packages down'),
	)
	const fallback = await collectWaitingSignals({
		env: stubEnv({
			first_search_at: null,
			first_execute_at: null,
			saved_package_count: 2,
		}),
		user,
	})
	expect(fallback.onboardingRemaining).not.toContain('give-access')
	expect(fallback.onboardingRemaining).not.toContain('install-starter')
})

test('waiting shows missing_refresh_token only for connections whose refresh is expected', async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../../migrations/', import.meta.url))
	const env = {
		APP_DB: createD1FromSqlite(sqlite),
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
		...createInMemoryUserMeterEnv().env,
	} as Env
	const actual = await vi.importActual<typeof integrationsService>(
		'#worker/integrations/service.ts',
	)
	for (const [name, tokenPayload] of [
		['github-bot', { access_token: 'gho_bot' }],
		['github-kent', { access_token: 'gho_kent', scope: 'repo' }],
		['google', { access_token: 'ya29', expires_in: 3599 }],
	] as const) {
		await actual.upsertIntegration({
			env,
			userId: user.stableUserId,
			config: {
				name,
				tokenUrl: 'https://example.com/oauth/token',
				flow: 'pkce',
				clientId: `${name}-client`,
				requiredHosts: ['example.com'],
			},
			audit: null,
		})
		await persistIntegrationTokens({
			env,
			userId: user.stableUserId,
			name,
			accessToken: tokenPayload.access_token,
			refreshPolicy: inferIntegrationRefreshPolicy(tokenPayload),
			audit: null,
		})
		await writeIntegrationAuthFailure({
			db: env.APP_DB,
			userId: user.stableUserId,
			name,
			reason: 'missing_refresh_token',
			reconnectable: true,
			expectedTokenRefreshedAt: null,
		})
	}
	mockModule.listJoinedIntegrations.mockResolvedValueOnce(
		await actual.listJoinedIntegrations({
			env,
			userId: user.stableUserId,
		}),
	)

	const signals = await collectWaitingSignals({ env: stubEnv(), user })
	expect(signals.integrationAuth).toEqual([
		expect.objectContaining({
			name: 'google',
			reason: 'missing_refresh_token',
		}),
	])
	expect(
		buildWaitingItems(signals, 'ada')
			.filter((item) => item.kind === 'integration-auth')
			.map((item) => [item.id, item.href]),
	).toEqual([
		['integration-auth:google', '/connect/oauth?provider=google&org=ada'],
	])
})

test('waiting shows a plain member only the org signals their permissions read', async () => {
	const failedIntegration: JoinedIntegration = {
		...githubIntegration,
		connection: {
			...githubIntegration.connection,
			lastAuthFailure: {
				reason: 'missing_refresh_token',
				reconnectable: true,
			} as NonNullable<JoinedIntegration['connection']['lastAuthFailure']>,
		},
	}
	const expiredSecret = { ...apiKeySecret, ttlMs: 0 }
	const mcpServer = {
		id: 'cred-mcp',
		name: 'team-mcp',
		enabled: true,
	} as Awaited<ReturnType<typeof mcpSettings.listMcpServerSettings>>[number]
	function mockOrgSignals() {
		mockModule.listSavedPackagesByUserId.mockResolvedValue([demoPackage])
		mockModule.listJoinedIntegrations.mockResolvedValue([failedIntegration])
		mockModule.listSecrets.mockResolvedValue([expiredSecret])
		mockModule.listMcpServerSettings.mockResolvedValue([mcpServer])
		mockModule.getCachedMcpClientHubServers.mockResolvedValue({
			servers: [{ serverId: 'cred-mcp', state: 'failed', error: 'boom' }],
		} as never)
		mockModule.summarizeRunRecords.mockClear()
		mockModule.countJobsForUser.mockClear()
	}

	mockOrgSignals()
	const owner = await collectWaitingSignals({ env: stubEnv(allStamped), user })
	expect(owner.mcpServers.map((server) => server.id)).toEqual(['cred-mcp'])
	expect(owner.integrationAuth.map((item) => item.name)).toEqual(['github'])
	expect(owner.expiredSecrets.map((item) => item.name)).toEqual(['apiKey'])
	expect(owner.firstUseMissing).not.toContain('package')
	expect(mockModule.summarizeRunRecords).toHaveBeenCalled()

	mockOrgSignals()
	mockModule.viewerAccess.mockReturnValue({
		...ownerAccess,
		isOwner: false,
		permissions: new Set(['org:read']),
	})
	try {
		const member = await collectWaitingSignals({
			env: stubEnv(allStamped),
			user,
		})
		expect(member.mcpServers).toEqual([])
		expect(member.integrationAuth).toEqual([])
		expect(member.expiredSecrets).toEqual([])
		expect(member.heldPublishes).toEqual([])
		expect(member.errorRate).toBeNull()
		expect(member.entitlementCaps).toEqual([])
		expect(mockModule.summarizeRunRecords).not.toHaveBeenCalled()
		expect(mockModule.countJobsForUser).not.toHaveBeenCalled()
		expect(
			buildWaitingItems(member, 'ada').filter((item) =>
				['mcp-server', 'integration-auth', 'expired-secret'].includes(
					item.kind,
				),
			),
		).toEqual([])

		mockOrgSignals()
		mockModule.viewerAccess.mockReturnValue({
			...ownerAccess,
			isOwner: false,
			permissions: new Set(['org:read']),
			resourcePermissions: new Map<string, ReadonlySet<OrgPermission>>([
				['credential:cred-mcp', new Set(['integration:read'])],
				['credential:cred-api-key', new Set(['secret:use'])],
			]),
		})
		const granted = await collectWaitingSignals({
			env: stubEnv(allStamped),
			user,
		})
		expect(granted.mcpServers.map((server) => server.id)).toEqual(['cred-mcp'])
		expect(granted.integrationAuth).toEqual([])
		expect(granted.expiredSecrets.map((item) => item.name)).toEqual(['apiKey'])

		mockModule.viewerAccess.mockReturnValue(null)
		mockOrgSignals()
		const unbound = await collectWaitingSignals({
			env: stubEnv(allStamped),
			user,
		})
		expect(unbound.mcpServers).toEqual([])
		expect(unbound.integrationAuth).toEqual([])
		expect(unbound.expiredSecrets).toEqual([])
		expect(unbound.errorRate).toBeNull()
	} finally {
		mockModule.viewerAccess.mockReturnValue(ownerAccess)
	}
})
