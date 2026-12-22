import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import type * as MemoryToolContext from '#mcp/tools/memory-tool-context.ts'
import type * as entitlementsService from '#worker/entitlements/service.ts'
import type * as searchRateLimit from '#worker/search-rate-limit.ts'
import type { CapabilityContext } from '../types.ts'

const mockModule = vi.hoisted(() => ({
	getCapabilityRegistryForContext: vi.fn(async () => ({
		capabilityDomains: [
			{
				name: 'meta',
				description: 'Search and registry metadata.',
			},
		],
		capabilitySpecs: {
			search_docs: {
				name: 'search_docs',
				description: 'Search docs capability',
				domain: 'meta',
				keywords: [],
				inputFields: [],
				requiredInputFields: [],
				outputFields: [],
				readOnly: true,
				idempotent: true,
				destructive: false,
				inputSchema: { type: 'object', properties: {} },
			},
		},
	})),
	getSavedPackageById: vi.fn(),
	resolveSavedPackageRef: vi.fn(),
	loadRelevantMemoriesForTool: vi.fn(async () => null),
}))

vi.mock('#mcp/capabilities/registry.ts', () => ({
	getCapabilityRegistryForContext: mockModule.getCapabilityRegistryForContext,
}))

vi.mock('#worker/community/fork-listing-relation.ts', () => ({
	applySavedPackageForkListingAncestry: async ({
		records,
	}: {
		records: Array<unknown>
	}) => records,
}))

vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageWithCommunityProvenanceById: mockModule.getSavedPackageById,
	resolveSavedPackageRefWithCommunityProvenance:
		mockModule.resolveSavedPackageRef,
	listSavedPackagesWithCommunityProvenanceByUserId: async () => [],
}))
vi.mock('#worker/secrets/service.ts', () => ({
	listUserSecretsForSearch: async () => [],
}))
vi.mock('#worker/integrations/service.ts', () => ({
	listJoinedIntegrations: async () => [],
}))
vi.mock('#mcp/tools/memory-tool-context.ts', async (importOriginal) => ({
	...(await importOriginal<typeof MemoryToolContext>()),
	loadRelevantMemoriesForTool: mockModule.loadRelevantMemoriesForTool,
}))
const mockUserPlan = vi.hoisted(() => ({
	plan: 'free' as 'free' | 'standard' | 'pro' | 'max',
}))

vi.mock('#worker/entitlements/service.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof entitlementsService>()
	return {
		...actual,
		getUserPlan: async () => mockUserPlan.plan,
	}
})

vi.mock('#worker/search-rate-limit.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof searchRateLimit>()
	return {
		...actual,
		consumeSearchRateLimit: vi.fn(async () => mockUserPlan.plan),
	}
})

const { searchCapability } = await import('./search.ts')

const packageId = '550e8400-e29b-41d4-a716-446655440000'

function createContext(
	user: { userId: string; username: string } | null,
): CapabilityContext {
	return {
		env: {
			APP_DB: {},
			WRANGLER_IS_LOCAL_DEV: 'true',
		} as unknown as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			user: user
				? {
						...user,
						userId: personIdFromStored(user.userId),
						email: 'user@example.com',
						displayName: 'User',
					}
				: null,
		}),
	}
}

function createSavedPackage(hidden = false) {
	return {
		id: packageId,
		userId: ownerIdFromStored('user-1'),
		name: '@user/daily-notes',
		kodyId: 'daily-notes',
		description: 'Daily notes package',
		tags: ['notes'],
		searchText: null,
		sourceId: 'source-1',
		hasApp: false,
		hidden,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-02T00:00:00.000Z',
	}
}

test.each([
	['Get me set up with kody.codes', null],
	['getting started setup onboarding', null],
	['How do I get started?', null],
	['How can I set up?', null],
	['How do I connect my assistant to Kody?', null],
	['How can I set up Kody?', null],
	['How do I set up Kody on ChatGPT?', '/with/chatgpt'],
	['Connect the ChatGPT desktop app to Kody', '/with/chatgpt'],
	['Add Kody as an MCP server in Codex', '/with/codex'],
	['ChatGPT.com setup', '/with/chatgpt'],
	['ChatGPT setup onboarding', '/with/chatgpt'],
	['Install Kody in GitHub Copilot', '/with/copilot'],
	['Connect Kody to claude.ai', '/with/claude'],
	['Claude Code onboarding', '/with/claude-code'],
	['Codex setup', '/with/codex'],
	['set up Kody in Codex after using ChatGPT', '/with/codex'],
	['After using ChatGPT, set up Kody in Claude Code', '/with/claude-code'],
	['Grok CLI setup', '/onboarding/step-1/grok-cli'],
	['Grok.com setup', '/with/grok'],
	['How do I get started using Cursor?', '/with/cursor'],
	['Set up Claude Desktop as my assistant', '/with/claude'],
])(
	'meta search points "%s" to official connection guidance',
	async (query, hostPath) => {
		const result = await searchCapability.handler(
			{ query },
			createContext({ userId: 'user-1', username: 'user' }),
		)
		expect(result.guidance).toContain(
			'https://kody.codes/docs/connect-your-agent.md',
		)
		if (hostPath) {
			expect(result.guidance).toContain(`https://kody.codes${hostPath}.`)
		} else {
			expect(result.guidance).not.toContain('/with/')
		}
	},
)

test.each([
	'connect Slack to Kody',
	'connect Kody to Slack',
	'employee onboarding',
	'Slack setup',
	'How do I get started with Slack?',
	'Kody secret setup link',
	'How do I add a remote MCP server to Kody?',
	'Connect an app to Kody',
	'Add an app to Kody from ChatGPT',
	'Connect the ChatGPT MCP server to Kody',
	'Add a tool to Kody',
	'Slack setup in Codex',
	'Set up Notion in Kody',
	'Set up a Kody package in Codex',
	'set up cursor pagination',
	'Set up a remote MCP server in Kody',
	'Connect Kody to my MCP server',
	'Connect Kody to a remote MCP server',
	'Set up Kody with a remote MCP server',
	'Set up a job in Kody',
	'Set up a webhook in Kody',
	'Set up email in Kody',
])('meta search does not treat "%s" as host onboarding', async (query) => {
	const result = await searchCapability.handler(
		{ query },
		createContext({ userId: 'user-1', username: 'user' }),
	)
	expect(result.guidance ?? '').not.toContain('/docs/connect-your-agent.md')
})

test('meta search wires exact package identity, hidden gating, and natural-language discovery', async () => {
	mockModule.getSavedPackageById
		.mockResolvedValueOnce(createSavedPackage())
		.mockResolvedValueOnce(createSavedPackage(true))
		.mockResolvedValueOnce(createSavedPackage(true))
	mockModule.resolveSavedPackageRef.mockResolvedValueOnce(createSavedPackage())
	const context = createContext({
		userId: ownerIdFromStored('user-1'),
		username: 'user',
	})

	const byAccountUrl = await searchCapability.handler(
		{
			query: `https://heykody.dev/account/packages/${packageId}`,
			conversationId: 'meta-account-url',
		},
		context,
	)
	expect(byAccountUrl.matches).toMatchObject([
		{ type: 'package', packageId, hidden: false },
	])

	const byHostedUrl = await searchCapability.handler(
		{
			query: '/@user/packages/daily-notes',
			conversationId: 'meta-hosted-url',
		},
		context,
	)
	expect(byHostedUrl.matches).toMatchObject([
		{ type: 'package', packageId, kodyId: 'daily-notes' },
	])

	const hidden = await searchCapability.handler(
		{ query: packageId, conversationId: 'meta-hidden' },
		context,
	)
	expect(hidden.matches).toEqual([])
	expect(hidden.telemetry?.jevRerank).toBeUndefined()
	expect(hidden.phaseTimings?.jevRerankMs).toBeUndefined()
	const included = await searchCapability.handler(
		{
			query: packageId,
			includeHiddenPackages: true,
			conversationId: 'meta-hidden-included',
		},
		context,
	)
	expect(included.matches).toMatchObject([
		{ type: 'package', packageId, hidden: true },
	])

	const naturalLanguage = await searchCapability.handler(
		{ query: 'search docs', conversationId: 'meta-natural-language' },
		context,
	)
	expect(naturalLanguage.matches).toMatchObject([
		{ type: 'capability', entityRef: 'capability:search_docs' },
		{ type: 'guide', entityRef: 'guide:search_and_execute' },
	])
	expect(naturalLanguage.telemetry?.jevRerank).toMatchObject({
		enabled: true,
		outcome: 'skipped-plan',
	})
	expect(naturalLanguage.phaseTimings?.jevRerankMs).toEqual(expect.any(Number))

	await expect(
		searchCapability.handler(
			{ query: packageId, conversationId: 'meta-unauthenticated' },
			createContext(null),
		),
	).rejects.toThrow(/Authenticated MCP user is required/)

	expect(mockModule.getSavedPackageById).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({
			userId: ownerIdFromStored('user-1'),
			packageId,
		}),
	)
	expect(mockModule.resolveSavedPackageRef).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({
			userId: ownerIdFromStored('user-1'),
			ref: 'daily-notes',
			match: 'slug',
		}),
	)
	expect(mockModule.getCapabilityRegistryForContext).toHaveBeenCalledTimes(1)

	mockUserPlan.plan = 'standard'
	try {
		const jevEnabled = await searchCapability.handler(
			{ query: 'search docs', conversationId: 'meta-jev-timing' },
			context,
		)
		const jevEntry = jevEnabled.serverTiming?.find(
			(entry) => entry.name === 'jevRerank',
		)
		expect(jevEntry).toEqual({
			name: 'jevRerank',
			durationMs: expect.any(Number),
		})
		expect(jevEnabled.telemetry?.jevRerank?.enabled).toBe(true)
		expect([
			'skipped-offline',
			'skipped-small-pool',
			'skipped-no-ai',
			'applied',
			'fallback-error',
		]).toContain(jevEnabled.telemetry?.jevRerank?.outcome)
		expect(jevEntry?.durationMs).toBe(jevEnabled.phaseTimings?.jevRerankMs)
		const timingNames = jevEnabled.serverTiming?.map((entry) => entry.name)
		expect(timingNames).toEqual(
			expect.arrayContaining([
				'rateLimit',
				'usernameLookup',
				'identityResolution',
				'rowAndRegistryLoad',
				'loadAndRank',
				'unaccounted',
			]),
		)
	} finally {
		mockUserPlan.plan = 'free'
	}
})

test('meta domain browsing and empty discovery skip memory lookup', async () => {
	const context = createContext({
		userId: ownerIdFromStored('user-1'),
		username: 'user',
	})
	const browse = await searchCapability.handler({ domain: 'meta' }, context)
	expect(browse.matches).toMatchObject([
		{ type: 'capability', entityRef: 'capability:search_docs', domain: 'meta' },
	])

	const empty = await searchCapability.handler(
		{ conversationId: 'meta-empty-index' },
		context,
	)
	expect(empty.matches).toEqual([
		expect.objectContaining({
			type: 'domain',
			id: 'meta',
			capabilityCount: 1,
		}),
	])
	expect(mockModule.loadRelevantMemoriesForTool).not.toHaveBeenCalled()
})
