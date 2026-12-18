import type * as authorization from '#worker/authorization/authorize.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { ensureCommunityFlowSchema } from '#worker/community/community-flow-test-schema.ts'
import { insertCommunityListing } from '#worker/community/repo.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
const state = vi.hoisted(() => ({
	repositories: vi.fn(),
	credentials: vi.fn(),
	jobs: vi.fn(),
	workflows: vi.fn(),
	memories: vi.fn(),
	scope: vi.fn(async () => ({
		bindings: {},
		binding: { org: { slug: 'team' } },
		user: {
			request: { org: { id: 'bound' } },
			mcpUser: { personalOrgId: 'personal' },
		},
	})),
	labels: vi.fn(async () => new Map([['package', { name: 'Archive' }]])),
	listScope: vi.fn<
		() => Promise<
			| { kind: 'all'; excluded?: Set<string> }
			| { kind: 'granted'; ids: Set<string> }
		>
	>(async () => ({ kind: 'all' as const })),
	orgRead: vi.fn(),
	websiteRead: vi.fn(),
}))
vi.mock('@tanstack/react-start', () => ({
	createServerFn: () => {
		let parse = (value: unknown) => value
		const builder = {
			validator(schema: { parse: (value: unknown) => unknown }) {
				parse = schema.parse.bind(schema)
				return builder
			},
			handler(run: (input: { data: unknown }) => Promise<unknown>) {
				return (input: { data: unknown }) => run({ data: parse(input.data) })
			},
		}
		return builder
	},
}))
vi.mock('./collection-context.ts', () => ({
	loadScopedCollection: state.scope,
}))
vi.mock('#app/org-repositories-data.ts', () => ({
	loadOrgRepositoriesData: state.repositories,
}))
vi.mock('#worker/credentials/credential-list.ts', () => ({
	listCredentialsForViewer: state.credentials,
}))
vi.mock('#worker/jobs/jobs-data.ts', () => ({
	jobsData: () => ({ listJobSearchPage: state.jobs }),
}))
vi.mock('#app/account-jobs-data.ts', () => ({
	loadJobPackageLabels: state.labels,
}))
vi.mock('#worker/package-runtime/package-workflows.ts', () => ({
	listWorkflowRunPageForUser: state.workflows,
}))
vi.mock('./command-memories.ts', () => ({
	loadCommandMemories: state.memories,
}))
vi.mock('#worker/authorization/authorize.ts', async (importOriginal) => ({
	...(await importOriginal<typeof authorization>()),
	loadResourceListScope: state.listScope,
	authorizeOrgWide: state.orgRead,
}))
vi.mock('./mutation-context.ts', () => ({ withWebsiteRead: state.websiteRead }))
import { searchCommands, searchCommunityCommands } from './command-search.ts'

test('repository search preserves visibility decisions and the authenticated workspace', async () => {
	state.repositories.mockResolvedValue({
		profile: { username: 'team' },
		packages: [
			{
				name: 'Visible',
				kodyId: 'visible',
				description: 'A package',
				tags: [],
				canOpenDetail: true,
			},
			{
				name: 'Hidden',
				kodyId: 'hidden',
				description: '',
				tags: [],
				canOpenDetail: false,
			},
		],
	})
	const results = await searchCommands({
		data: { orgSlug: 'team', kind: 'repository', query: '' },
	})
	expect(state.scope).toHaveBeenLastCalledWith({
		orgSlug: 'team',
		section: 'repositories',
		returnTo: '/@team/-/repositories',
	})
	expect(state.repositories).toHaveBeenLastCalledWith(
		expect.objectContaining({
			binding: { org: { slug: 'team' } },
			query: '',
			includeSignifierCounts: false,
			unordered: true,
		}),
	)
	expect(results.map((item) => item.title)).toEqual(['Visible'])
	expect(results[0]?.href).toBe('/@team/visible')
})
test('credential search returns metadata only and propagates permission failures', async () => {
	state.credentials.mockResolvedValue([
		{
			id: 'key-1',
			name: 'API_KEY',
			kind: 'secret',
			provider: 'example',
			status: 'ok',
			value: 'never-return-this',
			hosts: ['private.example'],
			description: 'private description',
		},
	])
	const results = await searchCommands({
		data: { orgSlug: 'team', kind: 'credential', query: 'api' },
	})
	expect(results[0]?.title).toBe('API_KEY')
	expect(JSON.stringify(results)).not.toMatch(
		/never-return-this|private.example|private description/,
	)
	state.credentials.mockRejectedValueOnce(new Error('Organization unavailable'))
	await expect(
		searchCommands({
			data: { orgSlug: 'other', kind: 'credential', query: '' },
		}),
	).rejects.toThrow('Organization unavailable')
})
function searchJob(number: number, name = 'Zebra ' + number) {
	return {
		id: 'package-job:package:job-' + number,
		name,
		schedule: { type: 'cron', expression: '0 9 * * *' },
		timezone: 'UTC',
		killSwitchEnabled: false,
		expiresAt: null,
	}
}

test('job actions require confirmation and carry explicit scope, never an executable payload', async () => {
	state.jobs.mockResolvedValue({ jobs: [searchJob(1, 'Backup')], nextId: null })
	const results = await searchCommands({
		data: {
			orgSlug: 'team',
			kind: 'job',
			query: 'run backup',
			mode: 'actions',
		},
	})
	expect(results).toHaveLength(1)
	expect(results[0]).toMatchObject({
		title: 'Run Backup now',
		jobAction: {
			id: 'package-job:package:job-1',
			orgSlug: 'team',
			operation: 'run',
		},
	})
	expect(results[0]?.confirm).toContain('saved parameters')
	expect(results[0]).not.toHaveProperty('run')
})

test('job filters apply before the result cap and expired jobs cannot run', async () => {
	state.jobs.mockResolvedValue({
		jobs: Array.from({ length: 25 }, (_, i) => ({
			...searchJob(i),
			expiresAt: i === 0 ? '2000-01-01T00:00:00.000Z' : null,
		})),
		nextId: null,
	})
	const resources = await searchCommands({
		data: { orgSlug: 'team', kind: 'job', query: '', mode: 'resources' },
	})
	expect(resources).toHaveLength(25)
	expect(resources.every((command) => command.kind === 'job')).toBe(true)
	const actions = await searchCommands({
		data: { orgSlug: 'team', kind: 'job', query: 'run Zebra', mode: 'actions' },
	})
	expect(actions).toHaveLength(24)
	expect(
		actions.some(
			(command) => command.id === 'run-job:team:package-job:package:job-0',
		),
	).toBe(false)
})

test('server ranking treats an already parsed resource query as literal text', async () => {
	state.repositories.mockResolvedValue({
		profile: { username: 'team' },
		packages: [
			{
				name: 'job: backup',
				kodyId: 'backup',
				description: '',
				tags: [],
				canOpenDetail: true,
			},
		],
	})
	const results = await searchCommands({
		data: {
			orgSlug: 'team',
			kind: 'repository',
			query: 'job: backup',
			mode: 'resources',
		},
	})
	expect(results.map((command) => command.title)).toEqual(['job: backup'])
})

test('all-mode job actions leave room for job destinations', async () => {
	state.jobs.mockResolvedValue({
		jobs: Array.from({ length: 25 }, (_, i) => searchJob(i)),
		nextId: null,
	})
	const results = await searchCommands({
		data: { orgSlug: 'team', kind: 'job', query: '', mode: 'all' },
	})
	expect(results).toHaveLength(40)
	expect(results.filter((command) => command.kind === 'job')).toHaveLength(20)
	expect(results.filter((command) => command.kind === 'action')).toHaveLength(
		20,
	)
})

test('the best destination and actions can follow a full page, with grants applied before labels', async () => {
	const first = Array.from({ length: 100 }, (_, i) =>
		searchJob(i, 'Target prefix ' + i),
	)
	const target = searchJob(100, 'Target')
	const run = async () =>
		searchCommands({ data: { orgSlug: 'team', kind: 'job', query: 'Target' } })
	state.jobs.mockImplementation(({ afterId }: { afterId: string | null }) =>
		afterId === null
			? { jobs: first, nextId: first[99]!.id }
			: { jobs: [target], nextId: null },
	)
	expect((await run())[0]?.id).toBe('job:team:' + target.id)
	expect(state.jobs).toHaveBeenLastCalledWith({
		userId: 'bound',
		afterId: first[99]!.id,
	})
	const actions = await searchCommands({
		data: {
			orgSlug: 'team',
			kind: 'job',
			query: 'run Target',
			mode: 'actions',
		},
	})
	expect(actions.some((command) => command.jobAction?.id === target.id)).toBe(
		true,
	)
	state.labels.mockClear()
	state.listScope.mockResolvedValueOnce({
		kind: 'granted',
		ids: new Set([target.id]),
	})
	expect((await run()).map((command) => command.title).sort()).toEqual([
		'Pause Target',
		'Run Target now',
		'Target',
	])
	expect(state.labels).toHaveBeenCalledTimes(1)
	expect(state.labels).toHaveBeenCalledWith({}, 'bound', [target])
	state.listScope.mockResolvedValueOnce({
		kind: 'all',
		excluded: new Set([target.id]),
	})
	expect((await run()).some((command) => command.id.endsWith(target.id))).toBe(
		false,
	)
})

test('workflow search ranks later pages without live refresh and requires org-wide read before paging', async () => {
	const run = () =>
		searchCommands({
			data: { orgSlug: 'team', kind: 'workflow', query: 'Backup' },
		})
	state.workflows
		.mockResolvedValueOnce({
			workflows: Array.from({ length: 100 }, (_, i) => ({
				id: String(i),
				workflowName: 'Backup ' + i,
			})),
			nextCursor: 'next',
		})
		.mockResolvedValueOnce({
			workflows: [{ id: 'last', workflowName: 'Backup' }],
			nextCursor: null,
		})
	const hits = await run()
	expect(hits).toHaveLength(40)
	expect(hits[0]?.id).toBe('workflow:team:last')
	expect(state.workflows).toHaveBeenLastCalledWith({
		env: {},
		userId: 'bound',
		cursor: 'next',
		refreshStatus: false,
		limit: 100,
	})
	expect(state.orgRead).toHaveBeenCalledWith(
		{ env: {}, request: { org: { id: 'bound' } } },
		'job:read',
	)
	state.orgRead.mockRejectedValueOnce(new Error('Denied'))
	await expect(run()).rejects.toThrow('Denied')
	expect(state.workflows).toHaveBeenCalledTimes(2)
})

test('memory search always uses the requested text and scoped favorites', async () => {
	state.memories.mockResolvedValue([])
	for (const query of ['apples', 'pears']) {
		await searchCommands({
			data: {
				orgSlug: 'team',
				kind: 'memory',
				query,
				preferredIds: ['memory:team:one'],
			},
		})
		expect(state.memories).toHaveBeenLastCalledWith('team', query, ['one'])
	}
})

test('Community commands return only visible listings and no package source', async () => {
	using sqlite = new DatabaseSync(':memory:')
	const db = createD1FromSqlite(sqlite)
	await ensureCommunityFlowSchema(db)
	state.websiteRead.mockImplementationOnce((_options, read) =>
		read({ env: { APP_DB: db } }),
	)
	for (const visibility of [
		'public',
		'private',
		'hidden',
		'delisted',
		'unlisted',
	]) {
		const kodyId = `example-${visibility}`
		const name = `@publisher/${kodyId}`
		await db
			.prepare(
				`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, is_private, hidden)
			 VALUES (?, 'publisher-org', ?, ?, '', ?, ?, ?)`,
			)
			.bind(
				kodyId,
				name,
				kodyId,
				`source-${kodyId}`,
				Number(visibility === 'private'),
				Number(visibility === 'hidden'),
			)
			.run()
		if (visibility === 'unlisted') continue
		await insertCommunityListing(db, {
			id: `listing-${kodyId}`,
			owner_user_id: 'publisher-org',
			package_id: kodyId,
			source_id: `source-${kodyId}`,
			kody_id: kodyId,
			name,
			description: 'Example package',
			tags_json: '[]',
			category: 'other',
			search_text: null,
			readme_content: 'Example README content',
			license: 'MIT',
			pinned_commit: 'example-commit',
			status: visibility === 'delisted' ? 'delisted' : 'active',
		})
	}
	await expect(
		searchCommunityCommands({ data: { query: '@publisher/example' } }),
	).resolves.toEqual([
		{
			id: 'community:listing-example-public',
			title: '@publisher/example-public',
			subtitle: '@publisher',
			href: '/@publisher/example-public',
			kind: 'repository',
			icon: 'box',
		},
	])
})
