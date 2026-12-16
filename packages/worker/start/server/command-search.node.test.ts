import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { ensureCommunityFlowSchema } from '#worker/community/community-flow-test-schema.ts'
import { insertCommunityListing } from '#worker/community/repo.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
const state = vi.hoisted(() => ({
	repositories: vi.fn(),
	credentials: vi.fn(),
	jobs: vi.fn(),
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
vi.mock('./org-management.ts', () => ({
	loadOrgRepositories: state.repositories,
}))
vi.mock('./credentials.ts', () => ({ loadCredentialsPage: state.credentials }))
vi.mock('./account-collections.ts', () => ({ loadJobsPage: state.jobs }))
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
	expect(state.repositories).toHaveBeenLastCalledWith({
		data: { slug: 'team', query: '', includeSignifierCounts: false },
	})
	expect(results.map((item) => item.title)).toEqual(['Visible'])
	expect(results[0]?.href).toBe('/@team/visible')
})
test('credential search returns metadata only and propagates permission failures', async () => {
	state.credentials.mockResolvedValue({
		payload: {
			credentials: [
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
			],
		},
	})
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
test('job actions require confirmation and carry explicit scope, never an executable payload', async () => {
	state.jobs.mockResolvedValue({
		payload: {
			jobs: [
				{
					id: 'job-1',
					name: 'Backup',
					packageName: 'Archive',
					packageId: 'package-1',
					scheduleSummary: 'Daily',
					killSwitchEnabled: false,
				},
			],
		},
	})
	const results = await searchCommands({
		data: { orgSlug: 'team', kind: 'job', query: 'run backup' },
	})
	expect(results).toHaveLength(1)
	expect(results[0]).toMatchObject({
		title: 'Run Backup now',
		jobAction: { id: 'job-1', orgSlug: 'team', operation: 'run' },
	})
	expect(results[0]?.confirm).toContain('saved parameters')
	expect(results[0]).not.toHaveProperty('run')
})

test('job filters apply before the result cap and expired jobs cannot run', async () => {
	state.jobs.mockResolvedValue({
		payload: {
			jobs: Array.from({ length: 25 }, (_, i) => ({
				id: `job-${i}`,
				name: `Zebra ${i}`,
				packageId: 'package',
				scheduleSummary: 'Daily',
				killSwitchEnabled: false,
				expired: i === 0,
			})),
		},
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
	expect(actions.some((command) => command.id === 'run-job:team:job-0')).toBe(
		false,
	)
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
		payload: {
			jobs: Array.from({ length: 25 }, (_, i) => ({
				id: `job-${i}`,
				name: `Zebra ${i}`,
				packageId: 'package',
				scheduleSummary: 'Daily',
				killSwitchEnabled: false,
				expired: false,
			})),
		},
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
