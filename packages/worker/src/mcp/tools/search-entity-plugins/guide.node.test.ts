import { expect, test } from 'vitest'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { executeCapability } from '#mcp/capabilities/meta/execute.ts'
import { getStaticRegistry } from '#mcp/capabilities/registry.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { hostedExecuteTransportBudgetMs } from '#mcp/execute-transport-budget.ts'
import { defaultExecutorTimeoutMs } from '#mcp/executor-budgets.ts'
import { importGuideCatalog } from '#worker/guide-catalog-modules.ts'

import { guideSearchBodyBudget } from '../guide-search-budget.ts'
import { maxChars } from '../search-constants.ts'
import { searchUnified } from '../search-core.ts'
import { buildSearchableEntityDescriptors } from '../search-descriptors.ts'
import { formatEntityDetailMarkdown } from '../search-format-detail.ts'
import { formatSearchMarkdown } from '../search-format-list.ts'
import { toSlimStructuredMatches } from '../search-format-slim.ts'
import { guideSearchEntityPlugin } from './guide.ts'

const emptyOptionalRows = {
	packageRows: [],
	userSecretRows: [],
	userIntegrationRows: [],
}

const registry = { capabilitySpecs: {} } as never

function buildGuideCandidates(domain?: string) {
	return guideSearchEntityPlugin.buildCandidates!({
		env: {} as Env,
		query: 'package authoring',
		limit: 15,
		offline: true,
		registry,
		optionalRows: emptyOptionalRows,
		queryEmbedding: [],
		...(domain ? { domain } : {}),
	})
}

function rankGuides(query: string, includeAdminGuides?: boolean) {
	return searchUnified({
		env: {} as Env,
		query,
		limit: 10,
		registry,
		optionalRows: emptyOptionalRows,
		...(includeAdminGuides ? { includeAdminGuides } : {}),
	})
}

const { guides } = await importGuideCatalog()

function guideDetail(id: string, section?: string) {
	const guide = guides.find((entry) => entry.id === id)
	expect(guide).toBeDefined()
	return formatEntityDetailMarkdown({
		type: 'guide',
		id: guide!.id,
		title: guide!.title,
		description: guide!.summary,
		body: guide!.body,
		slug: guide!.slug,
		category: guide!.category,
		provider: guide!.provider,
		lastVerified: guide!.lastVerified,
		...(section ? { section } : {}),
	})
}

test('guide descriptors and candidates hide unadvertised and admin guides and respect domain scope', async () => {
	const descriptorIds = (includeAdminGuides?: boolean) =>
		guideSearchEntityPlugin.buildDescriptors!({
			registry,
			optionalRows: emptyOptionalRows,
			...(includeAdminGuides ? { includeAdminGuides } : {}),
		}).map((descriptor) => descriptor.id)
	const hiddenIds = ['admin_events']
	expect(descriptorIds().filter((id) => hiddenIds.includes(id))).toEqual([])
	expect(descriptorIds(true)).toContain('admin_events')

	const authoringCandidates = await buildGuideCandidates()
	const authoringIds = authoringCandidates.map((candidate) => candidate.id)
	expect(authoringIds).toContain('package_authoring')
	expect(authoringIds.filter((id) => hiddenIds.includes(id))).toEqual([])
	expect(await buildGuideCandidates('email')).toEqual([])
	expect(
		(await buildGuideCandidates(capabilityDomainNames.coding)).map(
			(candidate) => candidate.id,
		),
	).toContain('package_authoring')
	expect(
		buildSearchableEntityDescriptors({
			registry,
			optionalRows: emptyOptionalRows,
			domain: 'email',
		}).filter((descriptor) => descriptor.type === 'guide'),
	).toEqual([])

	const authoringMatch = authoringCandidates.find(
		(candidate) => candidate.id === 'package_authoring',
	)!.match
	expect(
		toSlimStructuredMatches({
			baseUrl: 'https://kody.codes',
			matches: [authoringMatch],
		}),
	).toEqual([
		expect.objectContaining({
			type: 'guide',
			id: 'package_authoring',
			entityRef: 'guide:package_authoring',
			usage: 'search({ entity: "guide:package_authoring" })',
		}),
	])
	expect(formatSearchMarkdown({ matches: [authoringMatch] })).toContain(
		'guide:package_authoring',
	)
})

test('searchUnified ranks advertised guides for doc queries and keeps them out of task and identity queries', async () => {
	const cases: Array<{
		query: string
		top?: string
		includes?: Array<string>
		excludes?: Array<string>
		includeAdminGuides?: boolean
	}> = [
		{ query: 'package authoring', top: 'package_authoring' },
		{ query: 'package apps', top: 'package_apps' },
		{
			query: 'package authoring lifecycle',
			includes: ['package_authoring', 'package_lifecycle'],
		},
		{ query: 'revoke api key', top: 'api_tokens' },
		{ query: 'revoke api token', top: 'api_tokens' },
		{ query: 'list api tokens', top: 'api_tokens' },
		{ query: 'google guide', includes: ['provider_google'] },
		{ query: 'how kody works', includes: ['how_kody_works'] },
		{
			query: 'packages integrations mcp',
			includes: ['packages_integrations_mcp'],
		},
		{ query: 'google-calendar', excludes: ['provider_google'] },
		{ query: 'what is kody', excludes: ['first_win'] },
		{ query: 'admin events', excludes: ['admin_events'] },
		{
			query: 'admin events',
			includeAdminGuides: true,
			includes: ['admin_events'],
		},
	]
	for (const {
		query,
		top,
		includes = [],
		excludes = [],
		includeAdminGuides,
	} of cases) {
		const { matches } = await rankGuides(query, includeAdminGuides)
		const guideIds = matches.flatMap((match) =>
			match.type === 'guide' ? [match.id] : [],
		)
		expect({
			query,
			top: top ? matches[0] : undefined,
			missing: includes.filter((id) => !guideIds.includes(id)),
			leaked: guideIds.filter((id) => excludes.includes(id)),
		}).toEqual({
			query,
			top: top
				? expect.objectContaining({ type: 'guide', id: top })
				: undefined,
			missing: [],
			leaked: [],
		})
	}

	const taskQuery = await rankGuides('send an email to kent')
	expect(taskQuery.matches.filter((match) => match.type === 'guide')).toEqual(
		[],
	)
})

test('guide entity detail returns full bodies, a TOC for oversized guides, and focused sections', () => {
	const authoring = guides.find((guide) => guide.id === 'package_authoring')!
	const authoringBudget = guideSearchBodyBudget({
		id: authoring.id,
		description: authoring.summary,
		category: authoring.category,
		slug: authoring.slug,
		provider: authoring.provider,
		lastVerified: authoring.lastVerified,
		maxChars,
	})
	// Keep room for a short clarifying paragraph in this START HERE guide.
	const authoringMinimumHeadroom = 256
	const authoringHeadroom = authoringBudget - authoring.body.length
	expect(
		authoringHeadroom,
		`package_authoring full-body headroom is ${authoringHeadroom} characters (budget ${authoringBudget}, minimum ${authoringMinimumHeadroom}). Tighten the summary, move detail to a linked guide, or open a heading with \`guide:package_authoring#{slug}\` instead of growing the full body.`,
	).toBeGreaterThanOrEqual(authoringMinimumHeadroom)
	const detail = guideDetail('package_authoring')
	expect(detail.markdown).toContain(authoring.body.slice(0, 40))
	expect(detail.structured).toMatchObject({
		kind: 'entity',
		type: 'guide',
		entityRef: 'guide:package_authoring',
		body: authoring.body,
		bodyMode: 'full',
		section: null,
	})

	const subscriptionsDetail = guideDetail('package_subscriptions')
	expect(subscriptionsDetail.structured).toMatchObject({
		type: 'guide',
		bodyMode: 'toc',
		section: null,
	})
	expect(subscriptionsDetail.markdown).toContain('## Contents')
	expect(subscriptionsDetail.markdown).toContain(
		'guide:package_subscriptions#repo.pushed',
	)
	expect(subscriptionsDetail.markdown).not.toContain('type RepoPushedEvent')

	const sectionCases = [
		{
			id: 'package_subscriptions',
			section: 'repo.pushed',
			contains: 'type RepoPushedEvent',
			omits: 'type FleetEntitlementCrossedEvent',
		},
		{
			id: 'package_apps',
			section: 'asset-urls',
			contains: 'packageContext.appBasePath',
			omits: 'Module.wasmBinary',
		},
		{
			id: 'package_apps',
			section: 'realtime-hooks-and-topics',
			contains: "{ type: 'subscribe', topic: 'records' }",
			omits: 'Caps on public sockets',
		},
	]
	for (const { id, section, contains, omits } of sectionCases) {
		const sectionDetail = guideDetail(id, section)
		expect(sectionDetail.structured).toMatchObject({
			type: 'guide',
			bodyMode: 'section',
			entityRef: `guide:${id}#${section}`,
			section: { slug: section },
		})
		expect(sectionDetail.markdown).toContain(contains)
		expect(sectionDetail.markdown).not.toContain(omits)
	}
})

test('admin events search offers a topic map with working section links', () => {
	const detail = guideDetail('admin_events')
	expect(detail.structured).toMatchObject({ bodyMode: 'toc' })
	expect(detail.markdown).toContain('guide:admin_events#find-a-topic')

	const map = guideDetail('admin_events', 'find-a-topic')
	expect(map.structured).toMatchObject({ bodyMode: 'section' })
	const topicLinks = [
		...map.markdown.matchAll(/\/docs\/admin-events#([\w.-]+)\)/g),
	]
	expect(topicLinks.map(([, slug]) => slug)).toContain(
		'd1.replica_reads.alert-admins',
	)
	for (const [, slug] of topicLinks) {
		expect(guideDetail('admin_events', slug).structured).toMatchObject({
			bodyMode: 'section',
		})
	}
})

test('guide entity detail focuses line anchors and rejects lines past the end', () => {
	const body = Array.from(
		{ length: 200 },
		(_, index) => `line ${String(index + 1)}`,
	).join('\n')
	const detail = {
		type: 'guide' as const,
		id: 'demo',
		title: 'Demo',
		description: 'Demo guide.',
		body,
		slug: 'demo',
		category: 'platform' as const,
		provider: null,
		lastVerified: null,
	}
	const line = formatEntityDetailMarkdown({ ...detail, section: 'L165' })
	expect(line.structured).toMatchObject({
		type: 'guide',
		bodyMode: 'lines',
		entityRef: 'guide:demo#L165',
		section: null,
	})
	expect(line.markdown).toContain('165|line 165')
	expect(line.markdown).not.toContain('144|line 144')

	expect(() =>
		formatEntityDetailMarkdown({ ...detail, section: 'L999' }),
	).toThrow(McpCallerError)
})

test.each(['executor credential', 'publisher and executor credential'])(
	'searching %s finds the credentials guide',
	async (query) => {
		const result = await rankGuides(query)
		expect(
			result.matches.some(
				(match) => match.type === 'guide' && match.id === 'credentials',
			),
		).toBe(true)
	},
)

test('API token queries rank guide:api_tokens above similarly named capabilities', async () => {
	const fullRegistry = await getStaticRegistry()
	for (const query of [
		'revoke api key',
		'revoke an api token',
		'list api tokens',
		'delete api key',
	]) {
		const { matches } = await searchUnified({
			env: {} as Env,
			query,
			limit: 5,
			registry: fullRegistry,
			optionalRows: emptyOptionalRows,
		})
		expect({ query, top: matches[0] }).toEqual({
			query,
			top: expect.objectContaining({ type: 'guide', id: 'api_tokens' }),
		})
	}
})

test('queries where the user must supply a secret rank guide:connect_secret first', async () => {
	const fullRegistry = await getStaticRegistry()
	for (const query of [
		'user needs to enter an API key',
		'ask the user to enter an api key',
		'ask user for token',
		'save a secret',
		'connect secret',
		'secret setup url',
		'ask the user to enter an API key secret',
		'/connect/secret-set link parameters name hosts description for user to enter an API key',
		'/connect/secret-set expiresAt',
		'/connect/secret-set expiry',
	]) {
		const { matches } = await searchUnified({
			env: {} as Env,
			query,
			limit: 5,
			registry: fullRegistry,
			optionalRows: emptyOptionalRows,
		})
		expect({ query, top: matches[0] }).toEqual({
			query,
			top: expect.objectContaining({ type: 'guide', id: 'connect_secret' }),
		})
	}
})

test('a title match outranks another guide whose summary matches', async () => {
	const fullRegistry = await getStaticRegistry()
	const { matches } = await searchUnified({
		env: {} as Env,
		query: 'connect your agent to Kody',
		limit: 5,
		registry: fullRegistry,
		optionalRows: emptyOptionalRows,
	})
	expect(matches[0]).toEqual(
		expect.objectContaining({ type: 'guide', id: 'connect_your_agent' }),
	)
})

test('questions about teams and package permissions surface the organizations guide', async () => {
	const { matches } = await searchUnified({
		env: {} as Env,
		query: 'How do organizations, teams, and package permissions work?',
		limit: 8,
		registry: await getStaticRegistry(),
		optionalRows: emptyOptionalRows,
	})
	expect(matches.slice(0, 5)).toContainEqual(
		expect.objectContaining({ type: 'guide', id: 'organizations' }),
	)
})

test('heading, body, and "<topic> guide" time-limit queries surface guide:execution_contexts without regressing title guide queries', async () => {
	const fullRegistry = await getStaticRegistry()

	const exactHeading = await searchUnified({
		env: {} as Env,
		query: 'time limits on a machine',
		limit: 5,
		registry: fullRegistry,
		optionalRows: emptyOptionalRows,
	})
	expect(exactHeading.matches[0]).toEqual(
		expect.objectContaining({ type: 'guide', id: 'execution_contexts' }),
	)

	const topicGuide = await searchUnified({
		env: {} as Env,
		query: 'execute time limit guide',
		limit: 5,
		registry: fullRegistry,
		optionalRows: emptyOptionalRows,
	})
	expect(topicGuide.matches.slice(0, 3)).toContainEqual(
		expect.objectContaining({ type: 'guide', id: 'execution_contexts' }),
	)

	const bodyQuestion = await searchUnified({
		env: {} as Env,
		query:
			'how long can a hosted execute run before it times out or returns inProgress',
		limit: 5,
		registry: fullRegistry,
		optionalRows: emptyOptionalRows,
	})
	expect(bodyQuestion.matches.slice(0, 3)).toContainEqual(
		expect.objectContaining({ type: 'guide', id: 'execution_contexts' }),
	)

	const reportFriction = await searchUnified({
		env: {} as Env,
		query: 'report friction guide',
		limit: 5,
		registry: fullRegistry,
		optionalRows: emptyOptionalRows,
	})
	expect(reportFriction.matches[0]).toEqual(
		expect.objectContaining({ type: 'guide', id: 'platform_friction' }),
	)

	for (const query of [
		'time limits on a machine',
		'execute time limit guide',
		'how long can a hosted execute run before it times out or returns inProgress',
	]) {
		const candidates = await guideSearchEntityPlugin.buildCandidates!({
			env: {} as Env,
			query,
			limit: 15,
			offline: true,
			registry: fullRegistry,
			optionalRows: emptyOptionalRows,
			queryEmbedding: [],
		})
		const match = candidates.find((c) => c.id === 'execution_contexts')
		expect(match?.rerankSummary).toContain('Time limits on a machine')
		expect(match?.rerankSummary).toMatch(/90 s|time budget|execute/i)
	}
})

test('execute capability description states the configured run budget and points to time-limit docs', () => {
	const expectedRunSeconds = Math.round(defaultExecutorTimeoutMs / 1000)
	const expectedTransportSeconds = Math.round(
		hostedExecuteTransportBudgetMs / 1000,
	)
	expect(executeCapability.description).toContain(`${expectedRunSeconds}s`)
	expect(executeCapability.description).toContain(
		`${expectedTransportSeconds}s`,
	)
	expect(executeCapability.description).toContain('inProgress')
	expect(executeCapability.description).toContain(
		'guide:execution_contexts#time-limits-on-a-machine',
	)
	expect(executeCapability.description).toContain(
		'docs/use/execute.md#time-limits',
	)
})
