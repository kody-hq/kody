import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { toSlimStructuredMatches } from './search-format-slim.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { buildCapabilityRegistry } from '#mcp/capabilities/build-capability-registry.ts'
import { getStaticRegistry } from '#mcp/capabilities/registry.ts'
import type { Capability } from '#mcp/capabilities/types.ts'
import {
	CAPABILITY_EMBEDDING_DIMENSIONS,
	deterministicEmbedding,
} from '#worker/vectorize/embedding.ts'
import { filterCapabilityRegistryForCaller } from '#mcp/capabilities/access-control.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import type { JoinedIntegration } from '#worker/integrations/types.ts'
import type * as PackageRegistrySource from '#worker/package-registry/source.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import {
	buildSavedPackageSearchRows,
	loadOptionalSearchRows,
	searchUnified,
	settleWithBudget,
	type OptionalSearchRowsResult,
	type PackageSearchRow,
} from './search.ts'

const now = '2026-04-20T00:00:00.000Z'

function createJoinedIntegration(input: {
	userId?: string
	name: string
	description?: string
	appSlug?: string
	provider?: string
	clientId?: string
	tokenUrl?: string
	apiBaseUrl?: string
	authorizeUrl?: string | null
	scopes?: Array<string>
	requiredHosts?: Array<string>
}): JoinedIntegration {
	const userId = input.userId ?? 'user-1'
	const appSlug = input.appSlug ?? input.name
	return {
		lane: 'user',
		app: {
			userId,
			slug: appSlug,
			provider: input.provider ?? appSlug,
			label: null,
			clientId: input.clientId ?? `${input.name}-client-id`,
			hasClientSecret: true,
			tokenUrl: input.tokenUrl ?? 'https://oauth2.googleapis.com/token',
			authorizeUrl:
				input.authorizeUrl === undefined
					? 'https://accounts.google.com/o/oauth2/v2/auth'
					: input.authorizeUrl,
			deviceAuthorizationUrl: null,
			apiBaseUrl: input.apiBaseUrl ?? 'https://www.googleapis.com',
			flow: 'confidential',
			usePkce: null,
			tokenExchangeStyle: null,
			scopeSeparator: null,
			extraAuthorizeParams: {},
			createdAt: now,
			updatedAt: now,
		},
		connection: {
			userId,
			credentialId: 'cred-integration',
			name: input.name,
			appSlug,
			platformAppSlug: null,
			accountLabel: null,
			description: input.description ?? `${input.name} integration`,
			scopes: input.scopes ?? [],
			requiredHosts: input.requiredHosts ?? [],
			usageMode: 'any',
			allowedPackageIds: [],
			connectedAt: null,
			tokenRefreshedAt: null,
			createdAt: now,
			updatedAt: now,
		},
	}
}

function cap(
	name: string,
	domain: string,
	description: string,
	overrides: Partial<Capability> = {},
): Capability {
	return {
		name,
		domain,
		description,
		keywords: [] as Array<string>,
		readOnly: true,
		idempotent: true,
		destructive: false,
		orgPermission: 'none',
		contextRuns: 'deny',
		requiresLivePerson: 'never',
		source: 'builtin',
		inputSchema: { type: 'object' as const, properties: {} },
		inputTypeDefinition: '',
		handler: async () => null,
		...overrides,
	}
}

function registryOf(name: string, capabilities: Array<Capability>) {
	return buildCapabilityRegistry([
		{ name, description: `${name} capabilities`, capabilities },
	])
}

const emptyOptionalSearchRows = {
	packageRows: [],
	userSecretRows: [],
	userIntegrationRows: [],
} satisfies Pick<
	OptionalSearchRowsResult,
	'packageRows' | 'userSecretRows' | 'userIntegrationRows'
>

const rows = (overrides: Partial<OptionalSearchRowsResult>) => ({
	...emptyOptionalSearchRows,
	...overrides,
})

function search(
	input: Partial<Parameters<typeof searchUnified>[0]> & { query: string },
) {
	return searchUnified({
		env: {} as Env,
		limit: 5,
		userId: ownerIdFromStored('user-1'),
		registry: buildCapabilityRegistry([]),
		optionalRows: emptyOptionalSearchRows,
		...input,
	})
}

function deterministicAiRun(
	onTexts: (texts: Array<string>) => void = () => {},
) {
	return async (...args: Array<unknown>) => {
		const input = args[1] as { text?: unknown }
		const texts = Array.isArray(input.text)
			? input.text.map(String)
			: [String(input.text ?? '')]
		onTexts(texts)
		return {
			data: texts.map((text) => deterministicEmbedding(text)),
			shape: [texts.length, CAPABILITY_EMBEDDING_DIMENSIONS],
		}
	}
}

function packageRecord(
	id: string,
	userId: string,
	overrides: Partial<PackageSearchRow['record']> = {},
): PackageSearchRow['record'] {
	return {
		id,
		userId: ownerIdFromStored(userId),
		name: id,
		kodyId: id,
		description: '',
		tags: [],
		searchText: null,
		sourceId: `source-${id}`,
		hasApp: false,
		hasSkills: false,
		hidden: false,
		isPrivate: false,
		isInternetVisible: false,
		lockedAt: null,
		createdAt: now,
		updatedAt: now,
		...overrides,
	}
}

function leanPackageRow(
	id: string,
	userId: string,
	overrides: Partial<PackageSearchRow['record']> = {},
): PackageSearchRow {
	const record = packageRecord(id, userId, {
		kodyId: overrides.name ?? id,
		...overrides,
	})
	return {
		record,
		listingAhead: null,
		projection: {
			name: record.name,
			kodyId: record.kodyId,
			description: record.description,
			tags: record.tags,
			searchText: record.searchText,
			hasApp: record.hasApp,
			isPrivate: false,
			appEntry: null,
			exports: [],
			jobs: [],
			subscriptions: [],
			webhooks: [],
		},
		readmeSnippet: null,
	}
}

const leanPackage = (
	id: string,
	userId: string,
	name: string,
	description: string,
) => leanPackageRow(id, userId, { name, description })

const sourceMocks = vi.hoisted(() => ({
	loadPackageSourceBySourceId: vi.fn(),
}))

vi.mock('#worker/package-registry/source.ts', async () => {
	const actual = await vi.importActual<typeof PackageRegistrySource>(
		'#worker/package-registry/source.ts',
	)
	return {
		...actual,
		loadPackageSourceBySourceId: (...args: Array<unknown>) =>
			sourceMocks.loadPackageSourceBySourceId(...args),
		loadServingPackageSourceBySourceId: (...args: Array<unknown>) =>
			sourceMocks.loadPackageSourceBySourceId(...args),
		loadPackageSourceRowForUser: () =>
			Promise.resolve({
				published_commit: 'commit-1',
				manifest_path: 'package.json',
				source_root: '/',
			}),
	}
})

test('searchUnified ranks mixed search rows through one shared pipeline', async () => {
	const result = await search({
		query: 'alpha\nbeta\ngamma\ndelta\nepsilon',
		registry: registryOf('meta', [cap('alpha beta', 'meta', 'gamma helper')]),
		optionalRows: rows({
			packageRows: [
				leanPackageRow('pkg-1', 'user-1', {
					name: 'alpha',
					kodyId: 'beta',
					description: 'gamma',
					tags: ['delta'],
					searchText: 'epsilon',
				}),
			],
			userSecretRows: [
				{
					credentialId: 'cred-alpha-secret',
					name: 'alpha-secret',
					scope: 'user',
					description: 'beta gamma delta secret',
					packageId: null,
					updatedAt: now,
				},
			],
			userIntegrationRows: [
				createJoinedIntegration({
					name: 'github',
					description: 'alpha beta gamma integration',
					tokenUrl: 'https://delta.example/token',
					apiBaseUrl: 'https://epsilon.example/api',
					authorizeUrl: null,
					clientId: 'github-client-id',
					requiredHosts: ['epsilon.example'],
				}),
			],
		}),
	})

	expect(result.offline).toBe(true)
	expect(result.matches).toHaveLength(4)
	expect(result.matches).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ type: 'capability', name: 'alpha beta' }),
			expect.objectContaining({ type: 'package', packageId: 'pkg-1' }),
			expect.objectContaining({
				type: 'integration',
				integrationName: 'github',
				tokenUrl: 'https://delta.example/token',
				clientId: 'github-client-id',
			}),
			expect.objectContaining({ type: 'secret', name: 'alpha-secret' }),
		]),
	)
})

test.each([
	'secret prefill',
	'prefill secret form',
	'prefill secret link',
	'prefilled secret',
	'secret setup link',
])('searching %s ranks the secret setup guide first', async (query) => {
	const { matches } = await search({
		query,
		registry: await getStaticRegistry(),
		optionalRows: rows({
			packageRows: [
				leanPackage(
					'pkg-1',
					'user-1',
					'vault',
					'Deploy and configure an external secret provider.',
				),
			],
		}),
	})
	expect(matches[0]).toMatchObject({ type: 'guide', id: 'connect_secret' })
})

test('searching for a credential placement approval link ranks the capability first', async () => {
	const { matches } = await search({
		query: 'credential placement approval link',
		registry: await getStaticRegistry(),
	})
	expect(matches[0]).toMatchObject({
		type: 'capability',
		name: 'credentialPlacementApprovalLink',
	})
})

test('host onboarding guidance takes priority over a matching personal package', async () => {
	const result = await search({
		query: 'ChatGPT setup onboarding',
		limit: 1,
		optionalRows: rows({
			packageRows: [
				leanPackage(
					'chatgpt-setup-status',
					'user-1',
					'@user/chatgpt-setup-status',
					'ChatGPT setup onboarding status for a personal project.',
				),
			],
		}),
	})
	expect(result.matches[0]).toMatchObject({ type: 'package' })
	expect(result.guidance).toContain('/docs/connect-your-agent.md')
	expect(result.guidance).toContain('/with/chatgpt')
	expect(result.guidance).not.toContain('@user/chatgpt-setup-status')
})

test('searchUnified matches integrations by name, scope, and host, keeps shared-app connections distinct, and stays caller-scoped', async () => {
	const optionalRows = rows({
		userIntegrationRows: [
			createJoinedIntegration({
				name: 'google-calendar',
				appSlug: 'google',
				provider: 'google',
				description: 'Calendar connection',
				clientId: 'shared-google-client-id',
				scopes: ['https://www.googleapis.com/auth/calendar.readonly'],
				requiredHosts: ['www.googleapis.com'],
			}),
			createJoinedIntegration({
				name: 'spotify',
				description: 'Spotify music',
				tokenUrl: 'https://accounts.spotify.com/api/token',
				apiBaseUrl: 'https://api.spotify.com',
				authorizeUrl: 'https://accounts.spotify.com/authorize',
				scopes: ['user-read-playback-state'],
				requiredHosts: ['api.spotify.com'],
			}),
		],
	})
	expect(
		(await search({ query: 'google-calendar', optionalRows })).matches[0],
	).toMatchObject({
		type: 'integration',
		integrationName: 'google-calendar',
		clientId: 'shared-google-client-id',
	})
	expect(
		(await search({ query: 'calendar.readonly', optionalRows })).matches,
	).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				type: 'integration',
				integrationName: 'google-calendar',
			}),
		]),
	)
	expect(
		(await search({ query: 'api.spotify.com', optionalRows })).matches[0],
	).toMatchObject({
		type: 'integration',
		integrationName: 'spotify',
		requiredHosts: ['api.spotify.com'],
	})

	const connections = [
		'google',
		'google-calendar',
		'google-mail',
		'google-drive',
	] as const
	const shared = await search({
		query: 'google www.googleapis.com',
		limit: 10,
		optionalRows: rows({
			userIntegrationRows: connections.map((name) =>
				createJoinedIntegration({
					name,
					appSlug: 'google',
					provider: 'google',
					clientId: 'shared-google-client-id',
					description: `${name} connection`,
					scopes: [`scope-for-${name}`],
					requiredHosts: ['www.googleapis.com'],
				}),
			),
		}),
	})
	const sharedIntegrations = shared.matches.flatMap((match) =>
		match.type === 'integration'
			? [[match.integrationName, match.clientId]]
			: [],
	)
	expect(sharedIntegrations.sort()).toEqual(
		[...connections].sort().map((name) => [name, 'shared-google-client-id']),
	)

	// Loader rows are already user-scoped; an empty load for another user must
	// not surface the first user's integrations.
	const githubRows = rows({
		userIntegrationRows: [
			createJoinedIntegration({
				name: 'github',
				description: 'user-1 github',
				requiredHosts: ['api.github.com'],
			}),
		],
	})
	expect(
		(await search({ query: 'github', optionalRows: githubRows })).matches,
	).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				type: 'integration',
				integrationName: 'github',
			}),
		]),
	)
	expect(
		(
			await search({ query: 'github', userId: ownerIdFromStored('user-2') })
		).matches.filter((match) => match.type === 'integration'),
	).toEqual([])
})

test('searchUnified hides admin capabilities from non-admins in offline search', async () => {
	const registry = buildCapabilityRegistry([
		{
			name: 'admin',
			description: 'Admin capabilities',
			capabilities: [
				defineDomainCapability('admin', {
					name: 'adminUserList',
					orgPermission: 'none',
					contextRuns: 'deny',
					description: 'List admin user account metadata and roles',
					keywords: ['admin', 'users', 'roles', 'accounts'],
					readOnly: true,
					idempotent: true,
					requiredRole: 'admin',
					inputSchema: { type: 'object', properties: {} },
					handler: async () => null,
				}),
			],
		},
		{
			name: 'meta',
			description: 'Meta capabilities',
			capabilities: [
				defineDomainCapability('meta', {
					name: 'publicDocsSearch',
					orgPermission: 'none',
					contextRuns: 'deny',
					description: 'Search public docs',
					keywords: ['public', 'docs', 'search'],
					readOnly: true,
					idempotent: true,
					inputSchema: { type: 'object', properties: {} },
					handler: async () => null,
				}),
			],
		},
	])
	const findsAdminCapability = async (roles: Array<string>) => {
		const result = await search({
			env: { SENTRY_ENVIRONMENT: 'test' } as unknown as Env,
			query: 'admin users roles',
			userId: undefined,
			registry: filterCapabilityRegistryForCaller(
				registry,
				createMcpCallerContext({
					source: { kind: 'mcp-oauth' },
					baseUrl: 'https://example.com',
					user: {
						userId: personIdFromStored(`${roles[0]}-1`),
						email: `${roles[0]}@example.com`,
						displayName: roles[0]!,
						roles,
					},
				}),
			),
		})
		return result.matches.some(
			(match) => match.type === 'capability' && match.name === 'adminUserList',
		)
	}
	expect(await findsAdminCapability(['user'])).toBe(false)
	expect(await findsAdminCapability(['admin'])).toBe(true)
})

test('optional search rows load packages and secrets without partial fallbacks', async () => {
	const loaders = (
		overrides: Partial<Parameters<typeof loadOptionalSearchRows>[0]> = {},
	) =>
		loadOptionalSearchRows({
			userId: ownerIdFromStored('user-123'),
			loadPackages: async () => [],
			loadUserSecrets: async () => [],
			loadUserIntegrations: async () => [],
			...overrides,
		})
	const unavailable = (name: string) => async () => {
		throw new Error(name)
	}

	await expect(
		loaders({ loadPackages: unavailable('packages unavailable') }),
	).rejects.toThrow('packages unavailable')
	await expect(
		loaders({ loadUserSecrets: unavailable('secrets unavailable') }),
	).rejects.toThrow('secrets unavailable')

	const roku = leanPackageRow('package-123', 'user-123', {
		name: '@kody/roku-remote',
		kodyId: 'roku-remote',
		hasApp: true,
		hasSkills: false,
	})
	const savedPackage = await loaders({ loadPackages: async () => [roku] })
	expect(savedPackage).toEqual({
		...emptyOptionalSearchRows,
		packageRows: [roku],
		warnings: [],
	})

	expect(
		await loaders({
			userId: null,
			loadPackages: unavailable('should not run'),
			loadUserSecrets: unavailable('should not run'),
			loadUserIntegrations: unavailable('should not run'),
		}),
	).toEqual({ ...emptyOptionalSearchRows, warnings: [] })
})

test('buildSavedPackageSearchRows defers source loading and hydrates only top matches', async () => {
	const readmeBody =
		'Package-first trace and debug workflow for failed processor service storage automation.'
	const manifest = parseAuthoredPackageJson({
		content: JSON.stringify({
			name: '@kody/trace-package',
			exports: {
				'./trace-processor': {
					import: './src/trace-processor.ts',
					types: './src/trace-processor.d.ts',
				},
			},
			kody: { id: 'trace-package', description: 'Trace package' },
		}),
		manifestPath: 'package.json',
	})
	sourceMocks.loadPackageSourceBySourceId.mockResolvedValueOnce({
		source: { id: 'source-trace' },
		manifest,
		files: {
			'package.json': '{}',
			'README.md': `# Trace package\n\n${readmeBody}`,
			'src/trace-processor.d.ts':
				'/**\n * Trace failed processor service storage writes.\n */\nexport declare function traceProcessorFailure(messageId: string): Promise<void>\n',
		},
	})
	const buildRows = (record: PackageSearchRow['record']) =>
		buildSavedPackageSearchRows({
			env: {} as Env,
			baseUrl: 'http://localhost',
			userId: ownerIdFromStored('user-123'),
			records: [record],
		})
	const searchRows = (packageRows: Array<PackageSearchRow>, query: string) =>
		search({
			query,
			limit: 3,
			userId: ownerIdFromStored('user-123'),
			optionalRows: rows({ packageRows }),
		})

	const built = await buildRows(
		packageRecord('trace-pkg', 'user-123', {
			name: '@kody/trace-package',
			kodyId: 'trace-package',
			description: 'Trace package',
			tags: ['trace'],
			sourceId: 'source-trace',
		}),
	)
	expect(built.warnings).toEqual([])
	expect(sourceMocks.loadPackageSourceBySourceId).not.toHaveBeenCalled()
	expect(built.rows[0]).toMatchObject({
		readmeSnippet: null,
		projection: expect.objectContaining({
			kodyId: 'trace-package',
			exports: [],
		}),
	})

	const result = await searchRows(built.rows, 'trace package')
	const packageMatch = result.matches.find((match) => match.type === 'package')
	expect(packageMatch).toMatchObject({
		type: 'package',
		kodyId: 'trace-package',
		readmeSnippet: {
			path: 'README.md',
			snippet: expect.stringContaining(readmeBody),
			truncated: false,
		},
	})
	expect(packageMatch?.actionMatches).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				subpath: './trace-processor',
				functions: [expect.objectContaining({ name: 'traceProcessorFailure' })],
			}),
		]),
	)
	expect(sourceMocks.loadPackageSourceBySourceId).toHaveBeenCalledTimes(1)

	consoleWarn.mockImplementation(() => {})
	sourceMocks.loadPackageSourceBySourceId.mockRejectedValueOnce(
		new Error('missing-source'),
	)
	const failedHydration = await buildRows(
		packageRecord('package-123', 'user-123', {
			name: '@kody/observed',
			kodyId: 'observed',
			description: 'Observed package',
			tags: ['observed'],
			searchText: 'search text',
			sourceId: 'missing-source',
			hasApp: true,
			hasSkills: false,
		}),
	)
	const degraded = await searchRows(failedHydration.rows, 'observed package')
	expect(degraded.matches).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				type: 'package',
				kodyId: 'observed',
				readmeSnippet: null,
			}),
		]),
	)
	expect(consoleWarn).toHaveBeenCalledWith(
		expect.stringContaining('package-123'),
	)
})

test('settleWithBudget uses an absolute launch deadline and degrades safely', async () => {
	await expect(
		settleWithBudget(Promise.resolve('ready'), 25),
	).resolves.toMatchObject({
		ok: true,
		value: 'ready',
		timedOut: false,
		failed: false,
	})
	await expect(
		settleWithBudget(Promise.reject(new Error('memory down')), 100),
	).resolves.toMatchObject({ ok: false, timedOut: false, failed: true })

	vi.useFakeTimers()
	try {
		const settlement = settleWithBudget(new Promise<string>(() => {}), 40)
		await vi.advanceTimersByTimeAsync(40)
		await expect(settlement).resolves.toMatchObject({
			ok: false,
			timedOut: true,
		})

		const overdue = settleWithBudget(
			new Promise(() => {}),
			1_000,
			performance.now() - 2_000,
		)
		await vi.advanceTimersByTimeAsync(0)
		await expect(overdue).resolves.toMatchObject({ ok: false, timedOut: true })
	} finally {
		vi.useRealTimers()
	}
})

test('searchUnified shares query embedding, fail-closes package isolation, and degrades to lexical ranking on Vectorize misses or errors', async () => {
	consoleWarn.mockImplementation(() => {})
	let aiRunCount = 0
	let inFlightQueries = 0
	let maxInFlightQueries = 0
	let packageQueryCount = 0
	let packageVectorFails = false
	const capturedFilters: Array<Record<string, unknown> | undefined> = []
	const aiRun = deterministicAiRun(() => {
		aiRunCount += 1
	})
	const env = {
		SENTRY_ENVIRONMENT: 'production',
		AI: { run: aiRun },
		CAPABILITY_VECTOR_INDEX: {
			async query(
				_values: Array<number>,
				options: { filter?: Record<string, unknown> },
			) {
				capturedFilters.push(options.filter)
				inFlightQueries += 1
				maxInFlightQueries = Math.max(maxInFlightQueries, inFlightQueries)
				await new Promise((resolve) => setTimeout(resolve, 15))
				inFlightQueries -= 1
				const kind = (options.filter as { kind?: { $eq?: string } } | undefined)
					?.kind?.$eq
				if (kind === 'package') {
					packageQueryCount += 1
					if (packageVectorFails) throw new Error('vectorize unavailable')
					return { matches: [{ id: 'package_pkg-weak', score: 0.99 }] }
				}
				return { matches: [{ id: 'inbox_summarize', score: 0.93 }] }
			},
		},
	} as unknown as Env
	const weakRow = leanPackage(
		'pkg-weak',
		'user-1',
		'noise-helper',
		'barely related helper',
	)
	const query = 'summarize inbox threads for triage'

	const overlapped = await search({
		env,
		query,
		registry: registryOf('meta', [
			cap('inbox_summarize', 'meta', 'summarize inbox threads', {
				keywords: ['inbox', 'summarize'],
			}),
		]),
		optionalRows: rows({
			packageRows: [
				weakRow,
				leanPackage(
					'pkg-lexical',
					'user-1',
					'inbox-triage',
					'summarize inbox threads for triage',
				),
			],
		}),
	})
	expect(aiRunCount).toBe(1)
	expect(maxInFlightQueries).toBeGreaterThanOrEqual(2)
	expect(packageQueryCount).toBe(1)
	expect(capturedFilters).toContainEqual(
		expect.objectContaining({
			kind: { $eq: 'package' },
			userId: { $eq: 'user-1' },
		}),
	)
	expect(overlapped.matches[0]).toMatchObject({
		type: 'package',
		packageId: 'pkg-lexical',
	})

	// Without a caller userId (online or offline), packages fail closed.
	for (const searchEnv of [env, {} as Env]) {
		packageQueryCount = 0
		const noUser = await search({
			env: searchEnv,
			query,
			userId: undefined,
			optionalRows: rows({ packageRows: [weakRow] }),
		})
		expect(packageQueryCount).toBe(0)
		expect(noUser.matches.filter((match) => match.type === 'package')).toEqual(
			[],
		)
	}

	// A foreign row fails the whole package lane closed before Vectorize.
	packageQueryCount = 0
	const mismatched = await search({
		env,
		query,
		optionalRows: rows({
			packageRows: [
				weakRow,
				leanPackage(
					'pkg-foreign',
					'user-2',
					'foreign',
					'summarize inbox threads',
				),
			],
		}),
	})
	expect(packageQueryCount).toBe(0)
	expect(
		mismatched.matches.filter((match) => match.type === 'package'),
	).toEqual([])

	packageQueryCount = 0
	packageVectorFails = true
	consoleWarn.mockClear()
	const degraded = await search({
		env,
		query: 'summarize inbox threads',
		optionalRows: rows({
			packageRows: [
				leanPackage(
					'pkg-inbox',
					'user-1',
					'inbox-summarizer',
					'summarize inbox threads',
				),
			],
		}),
	})
	expect(degraded.offline).toBe(false)
	expect(packageQueryCount).toBe(1)
	expect(
		degraded.matches.some(
			(match) => match.type === 'package' && match.packageId === 'pkg-inbox',
		),
	).toBe(true)
	expect(consoleWarn).toHaveBeenCalledWith(
		expect.stringContaining('vectorize unavailable'),
	)
})

test('searchUnified scopes results, truncates domain listings and separates overviews from tasks', async () => {
	const registry = buildCapabilityRegistry([
		{
			name: 'email',
			description: 'Email primitives for the per-user inbox.',
			capabilities: [
				cap('emailSend', 'email', 'Send an email message', {
					keywords: ['email', 'send', 'mail'],
					inputTypeDefinition: 'type EmailSendInput = { to: string }',
				}),
				cap('emailMessageList', 'email', 'List stored email messages'),
			],
		},
		{
			name: 'jobs',
			description: 'Schedule durable work.',
			capabilities: [
				cap('jobUpdate', 'jobs', 'Update a job that can send email reminders'),
			],
		},
	])
	const capabilityNames = (matches: Array<{ type: string; name?: string }>) =>
		matches.map((match) =>
			match.type === 'capability' ? match.name : match.type,
		)

	const scoped = await search({
		query: 'send email message',
		limit: 10,
		registry,
		domain: 'email',
		optionalRows: rows({
			packageRows: [
				leanPackageRow('pkg-email', 'user-1', {
					name: 'email-digest',
					description: 'send email message digest package',
				}),
			],
		}),
	})
	expect(scoped.matches.length).toBeGreaterThan(0)
	for (const match of scoped.matches) {
		expect(match).toMatchObject({ type: 'capability', domain: 'email' })
	}
	expect(capabilityNames(scoped.matches)).toContain('emailSend')

	const browse = await search({
		query: '',
		limit: 100,
		registry,
		domain: 'email',
	})
	expect(capabilityNames(browse.matches)).toEqual([
		'emailSend',
		'emailMessageList',
	])
	expect(browse.matches[0]).toMatchObject({
		type: 'capability',
		domain: 'email',
		inputTypeDefinition: expect.stringContaining('to'),
	})
	expect(browse.guidance).toBeDefined()

	const truncated = await search({
		query: '',
		limit: 1,
		registry,
		domain: 'email',
	})
	expect(truncated.matches).toHaveLength(1)
	expect(truncated.guidance).toMatch(/truncated/i)

	const overview = await search({
		query: 'what can you do with email',
		limit: 15,
		registry,
	})
	expect(overview.matches).toEqual([
		expect.objectContaining({
			type: 'domain',
			name: 'email',
			capabilityCount: 2,
			sampleCapabilities: ['emailSend', 'emailMessageList'],
		}),
	])
	expect(overview.guidance).toBeDefined()
	expect(overview.telemetry.topResultTypes).toEqual(['domain'])

	const singular = await search({ query: 'job', registry })
	expect(singular.matches).toMatchObject([{ type: 'domain', name: 'jobs' }])
	const exploration = await search({
		query: 'what can kody do',
		registry: {
			...registry,
			capabilitySpecs: { emailSend: registry.capabilitySpecs['emailSend']! },
		},
	})
	expect(exploration.matches).toMatchObject([
		{ type: 'domain', name: 'email', capabilityCount: 1 },
	])

	const taskQuery = await search({
		query: 'send an email to kent',
		limit: 15,
		registry,
	})
	expect(taskQuery.matches.every((match) => match.type === 'capability')).toBe(
		true,
	)
	expect(capabilityNames(taskQuery.matches)).toContain('emailSend')
})

test('unscoped search ranks a single MCP server and browsing its domain lists the tools', async () => {
	const domain = 'mcp:home'
	const instructions = 'Control the island router PIN and lights.'
	const tools = [
		'set_pin',
		...Array.from({ length: 29 }, (_, i) => `home_tool_${i}`),
	]
	const registry = buildCapabilityRegistry([
		{
			name: domain,
			description: instructions,
			capabilities: tools.map((toolName) =>
				cap(`${domain}:${toolName}`, domain, toolName.replaceAll('_', ' '), {
					source: 'mcp-server',
					mcpServer: {
						serverId: 'server-home',
						serverName: 'home',
						kodyName: 'home',
						mcpToolName: toolName,
						toolName,
					},
				}),
			),
		},
	])
	for (const query of ['home', 'set pin']) {
		const result = await search({ query, registry, limit: 15 })
		expect(result.matches.some((match) => match.type === 'capability')).toBe(
			false,
		)
		const servers = toSlimStructuredMatches({
			matches: result.matches,
			baseUrl: 'https://example.com',
		}).filter((match) => match.type === 'mcp-server')
		expect(servers).toMatchObject([
			{
				entityRef: 'mcp-server:home',
				domain,
				capabilityCount: tools.length,
				instructions,
			},
		])
		if (query === 'home') expect(result.guidance).toContain('mcp-server:home')
	}
	const listing = await search({ query: '', domain, registry, limit: 50 })
	expect(
		listing.matches.filter((match) => match.type === 'capability'),
	).toHaveLength(tools.length)
})

test('searchUnified drops package rows owned by another org', async () => {
	consoleWarn.mockImplementation(() => {})
	const withForeign = await search({
		query: 'github helpers',
		optionalRows: rows({
			packageRows: [
				leanPackageRow('foreign-pkg', 'someone-else', {
					name: '@someoneelse/github',
					kodyId: 'github',
					description: 'Official GitHub helpers',
				}),
			],
		}),
	})
	expect(withForeign.matches.some((match) => match.type === 'package')).toBe(
		false,
	)
	expect(consoleWarn).toHaveBeenCalledWith(
		expect.stringContaining('row userId mismatch'),
	)
})

test('searchUnified keeps team-org package rows when userId is the bound org', async () => {
	const teamOrgId = 'org-kody-platform'
	const withTeamPackages = await search({
		query: 'agent mail add-rule',
		userId: ownerIdFromStored(teamOrgId),
		optionalRows: rows({
			packageRows: [
				leanPackageRow('agent-mail-pkg', teamOrgId, {
					name: '@kody/agent-mail',
					kodyId: 'agent-mail',
					description: 'AgentMail inboxes for agents',
				}),
			],
		}),
	})
	expect(
		withTeamPackages.matches.some(
			(match) =>
				match.type === 'package' && match.packageId === 'agent-mail-pkg',
		),
	).toBe(true)
})
