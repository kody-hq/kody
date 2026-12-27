import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { createMcpCallerContext } from '#mcp/context.ts'

vi.unmock('#worker/audit-log.ts')
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { applyAllMigrations as applyRepositoryMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { adminPlatformHostedMcpListCapability as list } from './admin-platform-hosted-mcp-list.ts'
import { adminPlatformHostedMcpSaveCapability as save } from './admin-platform-hosted-mcp-save.ts'
import {
	getPublishedHostedMcpPreset,
	hostedMcpSaveSchema,
	listPublishedHostedMcpPresets,
	resolveHostedMcpSelection,
} from '#worker/integrations/hosted-mcp-catalog.ts'
import { integrationPlatformAppListCapability as catalog } from '../integrations/integration-platform-app-list.ts'
import { resolveHostedMcpSetup } from '#universal/hosted-mcp-presets.ts'

const databases: Array<DatabaseSync> = []
afterEach(() => {
	for (const db of databases.splice(0)) db.close()
})

const migrationsDirectory = new URL('../../../../migrations/', import.meta.url)
const auditMigrationsDirectory = new URL(
	'../../../../audit-migrations/',
	import.meta.url,
)

function createHarness() {
	const sqlite = new DatabaseSync(':memory:')
	applyRepositoryMigrations(sqlite, migrationsDirectory)
	const auditSqlite = new DatabaseSync(':memory:')
	applyRepositoryMigrations(auditSqlite, auditMigrationsDirectory)
	databases.push(sqlite, auditSqlite)
	const env = {
		APP_DB: createD1FromSqlite(sqlite),
		AUDIT_DB: createD1FromSqlite(auditSqlite),
	} as unknown as Env
	const ctx = {
		env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://example.com',
			user: {
				userId: personIdFromStored('admin-user-1'),
				email: 'admin@example.com',
				displayName: 'Admin',
				roles: ['admin'],
			},
		}),
	} as CapabilityContext
	return { env, ctx, sqlite, auditSqlite }
}

const draft = {
	name: 'checklists',
	label: 'Checklists',
	url: 'https://checklists.example.com/mcp',
	description:
		'The grant includes writing and deleting items. Choose your workspace.',
	visibility: 'draft',
} as const

test('migration preserves all ten existing exact setup links and permission notices', async () => {
	const { env } = createHarness()
	const presets = await listPublishedHostedMcpPresets(env.APP_DB)
	expect(presets.map(({ name }) => name).sort()).toEqual([
		'atlassian',
		'clickup',
		'datadog',
		'digitalocean',
		'miro',
		'mondaycom',
		'rescuetime',
		'tally',
		'trello',
		'wix',
	])
	for (const preset of presets) {
		expect(preset.description.length).toBeGreaterThan(10)
		expect(preset).not.toHaveProperty('visibility')
		const saved = await getPublishedHostedMcpPreset(env.APP_DB, preset.name)
		expect(resolveHostedMcpSetup(preset, saved, [])?.preset).toEqual(preset)
		expect(
			resolveHostedMcpSetup({ ...preset, name: 'other' }, saved, []),
		).toBeUndefined()
		expect(
			resolveHostedMcpSetup(
				{ ...preset, url: preset.url + '?other' },
				saved,
				[],
			),
		).toBeUndefined()
		expect(
			resolveHostedMcpSetup(
				{ ...preset, url: new URL('/other', preset.url).href },
				saved,
				[],
			),
		).toBeUndefined()
	}
})

test('only a reviewed draft can be published, and hiding it removes both discovery paths', async () => {
	const { ctx, env, auditSqlite } = createHarness()
	const read = () => getPublishedHostedMcpPreset(env.APP_DB, draft.name)
	const catalog = () => listPublishedHostedMcpPresets(env.APP_DB)
	expect(
		[list, save].every(
			(c) => c.requiredRole === 'admin' && c.contextRuns === 'deny',
		),
	).toBe(true)
	expect(save.readOnly).toBe(false)
	expect(list.readOnly).toBe(true)
	const { entry } = await save.handler(draft, ctx)
	expect(entry).toEqual({ ...draft, revision: 1 })
	expect((await list.handler({}, ctx)).entries).toContainEqual(entry)
	expect(await read()).toBeNull()
	expect(await catalog()).toHaveLength(10)
	const publish = {
		...draft,
		expectedRevision: entry.revision,
		visibility: 'published' as const,
	}
	await expect(
		save.handler({ ...publish, label: 'CHECKLISTS' }, ctx),
	).rejects.toThrow(McpCallerError)
	await expect(
		save.handler({ ...publish, url: 'https://other.example.com/' }, ctx),
	).rejects.toThrow(McpCallerError)
	await expect(
		save.handler({ ...publish, description: 'Different terms.' }, ctx),
	).rejects.toThrow(McpCallerError)
	expect(await read()).toBeNull()
	const result = await save.handler(publish, ctx)
	expect(result.entry.revision).toBe(2)
	const published = await read()
	expect(published).toMatchObject({
		name: draft.name,
		revision: 2,
		description: draft.description,
	})
	expect(await catalog()).toContainEqual(published)
	await expect(
		save.handler({ ...draft, expectedRevision: 1 }, ctx),
	).rejects.toThrow(McpCallerError)
	expect(await read()).toEqual(published)
	const hidden = await save.handler({ ...draft, expectedRevision: 2 }, ctx)
	expect(hidden.entry).toEqual({ ...draft, revision: 3 })
	expect(await read()).toBeNull()
	expect(await catalog()).toHaveLength(10)
	const events = auditSqlite
		.prepare(
			"SELECT action, reason FROM audit_events WHERE result = 'success' ORDER BY id",
		)
		.all()
	expect(events.map((row) => row.action)).toEqual([
		save.name,
		list.name,
		save.name,
		save.name,
	])
	expect(events[2]?.reason).toBe('hosted_mcp=checklists published revision=2')
})

test('upgrading the catalog preserves ordered requests, visibility and revision', () => {
	using db = new DatabaseSync(':memory:')
	applyRepositoryMigrations(db, migrationsDirectory, { before: '0535-' })
	db.prepare(
		"UPDATE platform_hosted_mcp SET revision=7,oauth_scopes='tools:read a:use Tools' WHERE name='trello'",
	).run()
	db.prepare(
		"UPDATE platform_hosted_mcp SET visibility='draft',revision=5 WHERE name='clickup'",
	).run()
	const read = () =>
		db
			.prepare(
				'SELECT name,label,url,description,visibility,revision,oauth_scopes FROM platform_hosted_mcp ORDER BY name',
			)
			.all()
	const expected = read()
	db.exec(
		readFileSync(
			new URL('0535-hosted-permission-choices.sql', migrationsDirectory),
			'utf8',
		),
	)
	expect(read()).toEqual(expected)
	expect(
		db
			.prepare(
				"SELECT scope_set FROM platform_hosted_mcp_choices WHERE name='trello'",
			)
			.get(),
	).toEqual({ scope_set: 'Tools a:use tools:read' })
	expect(
		db
			.prepare(
				"SELECT count(*) AS n FROM platform_hosted_mcp_choices WHERE scope_set=''",
			)
			.get(),
	).toEqual({ n: 9 })
})

test('an older Worker can read unchanged listings but cannot undo a withdrawal', async () => {
	const { sqlite, ctx, env } = createHarness()
	const previous = () =>
		sqlite
			.prepare(
				"SELECT name FROM platform_hosted_mcp WHERE visibility='published' ORDER BY name",
			)
			.all()
	const before = previous()
	const entry = await getPublishedHostedMcpPreset(env.APP_DB, 'trello')
	if (!entry) throw new Error('Expected the original Trello listing.')
	const { revision, ...details } = entry
	const replacement = { ...details, allowedTools: ['list_cards'] }
	const change = {
		...replacement,
		expectedRevision: revision,
		visibility: 'draft' as const,
	}
	const oldEdit = sqlite.prepare(
		"UPDATE OR IGNORE platform_hosted_mcp SET visibility='draft', revision=revision+1 WHERE name='trello' AND revision=? RETURNING name",
	)
	expect(oldEdit.get(revision)).toBeUndefined()
	expect(previous()).toEqual(before)
	// The old listing and its replacement change in one SQLite transaction.
	sqlite.exec('BEGIN')
	await save.handler(change, ctx)
	expect(previous()).toHaveLength(before.length - 1)
	sqlite.exec('ROLLBACK')
	expect(previous()).toEqual(before)
	expect(await getPublishedHostedMcpPreset(env.APP_DB, 'trello')).toEqual(entry)

	const updated = await save.handler(change, ctx)
	await save.handler(
		{
			...replacement,
			visibility: 'published',
			expectedRevision: updated.entry.revision,
		},
		ctx,
	)
	expect(
		sqlite
			.prepare(
				"UPDATE platform_hosted_mcp SET visibility='published', revision=revision+1 WHERE name='trello' AND revision=? RETURNING name",
			)
			.get(revision),
	).toBeUndefined()
	expect(previous()).toEqual(before.filter((row) => row.name !== 'trello'))
	expect(await getPublishedHostedMcpPreset(env.APP_DB, 'trello')).toMatchObject(
		replacement,
	)
})

test.each([{ oauthScopes: undefined }, { oauthScopes: ['tasks:read'] }])(
	'a previous directory reader cannot offer a tool-limited server or replace its policy (%j)',
	async ({ oauthScopes }) => {
		const { sqlite, ctx, env } = createHarness()
		const next = { ...draft, oauthScopes, allowedTools: ['list_tasks'] }
		await save.handler(next, ctx)
		const previousListing = () =>
			sqlite
				.prepare('SELECT name FROM platform_hosted_mcp WHERE name=?')
				.get(next.name)
		expect(previousListing()).toBeUndefined()
		await save.handler(
			{ ...next, visibility: 'published', expectedRevision: 1 },
			ctx,
		)
		expect(previousListing()).toBeUndefined()
		expect(
			sqlite
				.prepare(
					"SELECT count(*) AS n FROM platform_hosted_mcp WHERE visibility='published'",
				)
				.get(),
		).toEqual({ n: 10 })
		expect(
			sqlite
				.prepare(
					'INSERT OR IGNORE INTO platform_hosted_mcp (name, label, url, description) VALUES (?, ?, ?, ?) RETURNING name',
				)
				.get(next.name, next.label, next.url, next.description),
		).toBeUndefined()
		expect(previousListing()).toBeUndefined()
		expect(
			await getPublishedHostedMcpPreset(env.APP_DB, next.name),
		).toMatchObject({ revision: 2, allowedTools: next.allowedTools })
	},
)

test('one endpoint supports independent listings and rejects duplicate permission sets, including on edit', async () => {
	const { ctx, env } = createHarness()
	const limited = {
		...draft,
		name: 'tasks-read',
		label: 'Read tasks',
		oauthScopes: ['tasks:read', 'account'],
	}
	const edit = {
		...draft,
		name: 'tasks-write',
		label: 'Edit tasks',
		oauthScopes: ['tasks:read', 'tasks:write'],
	}
	for (const entry of [draft, limited, edit]) {
		await save.handler(entry, ctx)
		await save.handler(
			{ ...entry, expectedRevision: 1, visibility: 'published' },
			ctx,
		)
	}
	for (const scopes of [
		undefined,
		limited.oauthScopes.toReversed(),
		edit.oauthScopes,
	]) {
		await expect(
			save.handler(
				{
					...draft,
					name: 'other',
					label: 'Another option',
					oauthScopes: scopes,
				},
				ctx,
			),
		).rejects.toThrow(McpCallerError)
	}
	await expect(
		save.handler(
			{
				...edit,
				expectedRevision: 2,
				oauthScopes: limited.oauthScopes.toReversed(),
			},
			ctx,
		),
	).rejects.toThrow(McpCallerError)
	const choices = await listPublishedHostedMcpPresets(env.APP_DB)
	expect(
		choices
			.filter((row) => row.url === draft.url)
			.map((row) => row.name)
			.sort(),
	).toEqual([draft.name, limited.name, edit.name])
	expect(
		await getPublishedHostedMcpPreset(env.APP_DB, limited.name),
	).toMatchObject({ oauthScopes: limited.oauthScopes, revision: 2 })
	await save.handler(
		{ ...edit, expectedRevision: 2, oauthScopes: ['tasks:write'] },
		ctx,
	)
	expect(await getPublishedHostedMcpPreset(env.APP_DB, edit.name)).toBeNull()
	expect(
		await getPublishedHostedMcpPreset(env.APP_DB, draft.name),
	).toMatchObject({ revision: 2 })
	expect(
		await getPublishedHostedMcpPreset(env.APP_DB, limited.name),
	).toMatchObject({ revision: 2 })
})

test('a stale editor or conflicting name, URL or label cannot overwrite another listing', async () => {
	const { ctx, env } = createHarness()
	await expect(
		save.handler({ ...draft, visibility: 'published' }, ctx),
	).rejects.toThrow('Save a draft')
	await save.handler(draft, ctx)
	for (const change of [
		{ name: 'wix' },
		{ url: 'https://mcp.wix.com/mcp' },
		{ label: 'WIX' },
	]) {
		await expect(
			save.handler({ ...draft, name: 'different', ...change }, ctx),
		).rejects.toThrow(McpCallerError)
	}
	const edits = await Promise.allSettled(
		['First edit', 'Other edit'].map((label) =>
			save.handler({ ...draft, label, expectedRevision: 1 }, ctx),
		),
	)
	expect(edits.filter((edit) => edit.status === 'fulfilled')).toHaveLength(1)
	expect(edits.filter((edit) => edit.status === 'rejected')).toHaveLength(1)
	const before = await getPublishedHostedMcpPreset(env.APP_DB, 'wix')
	expect(before).toMatchObject({ label: 'Wix', revision: 1 })
	await expect(
		save.handler(
			{ ...draft, url: 'https://mcp.wix.com/mcp', expectedRevision: 2 },
			ctx,
		),
	).rejects.toThrow(McpCallerError)
	expect(await getPublishedHostedMcpPreset(env.APP_DB, 'wix')).toEqual(before)
})

test.each([
	{ name: 'Needs Setup' },
	{ label: ' Misleading' },
	{ description: 'Two\nlines' },
	{ description: '' },
	{ token: 'forbidden' },
	{ url: 'http://127.0.0.1/mcp' },
	{ url: 'https://[::1]/mcp' },
	{ url: 'https://localtest.localhost/mcp' },
	{ url: 'https://example.local/mcp' },
	{ url: 'https://tools.example.invalid/mcp' },
	{ url: 'https://example.internal/mcp' },
	{ url: 'https://tools.home.arpa/mcp' },
	{ url: 'https://tools.arpa/mcp' },
	{ url: 'https://tools.lan/mcp' },
	{ url: 'https://tools.localdomain/mcp' },
	{ url: 'https://tools.test/mcp' },
	{ url: 'https://tools.example/mcp' },
	{ url: 'https://tools.onion/mcp' },
	{ url: 'https://tools.рф/mcp' },
	{ url: 'https://tools.xn--invalid-/mcp' },
	{ url: 'https://tools.example.com./mcp' },
	{ url: 'https://1.1.1.1/mcp' },
	{ url: 'https://example.c/mcp' },
	{ url: 'https://' + 'a'.repeat(64) + '.com/mcp' },
	{ url: 'https://' + ('a'.repeat(63) + '.').repeat(4) + 'com/mcp' },
	{ url: 'https://10.0.0.4/mcp' },
	{ url: 'https://mcp.example.com:8765/mcp' },
	{ url: 'https://mcp.example.com/mcp?key=example' },
	{ url: 'https://mcp.example.com/mcp#hint' },
	{ url: 'https://shared@mcp.example.com/mcp' },
	{ url: 'https://mcp.example.com/other/../mcp' },
])('disallows private, ambiguous or unreviewable input %j', (bad) => {
	expect(hostedMcpSaveSchema.safeParse({ ...draft, ...bad }).success).toBe(
		false,
	)
})

test('tool choices share an endpoint but keep their limits independent of the provider grant', async () => {
	const { ctx, env, sqlite } = createHarness()
	const allowedTools = ['list_tasks', 'get_task']
	const entry = { ...draft, allowedTools }
	const created = await save.handler(entry, ctx)
	expect(created.entry.allowedTools).toEqual(['get_task', 'list_tasks'])
	const other = { ...draft, name: 'other', label: 'Other actions' }
	await expect(
		save.handler({ ...other, allowedTools: allowedTools.toReversed() }, ctx),
	).rejects.toThrow(McpCallerError)
	await save.handler({ ...other, allowedTools: ['create_task'] }, ctx)
	const publish = {
		...entry,
		expectedRevision: 1,
		visibility: 'published' as const,
	}
	for (const changed of [
		undefined,
		['list_tasks'],
		[...allowedTools, 'publish'],
	]) {
		await expect(
			save.handler({ ...publish, allowedTools: changed }, ctx),
		).rejects.toThrow(McpCallerError)
	}
	await save.handler(publish, ctx)
	const hosted = { name: draft.name, revision: 2 }
	const select = () => resolveHostedMcpSelection(env.APP_DB, { hosted })
	expect((await select()).allowedTools).toEqual(['get_task', 'list_tasks'])
	await expect(
		resolveHostedMcpSelection(env.APP_DB, {
			hosted,
			allowedTools: ['create_task'],
		}),
	).rejects.toThrow(McpCallerError)
	await expect(
		resolveHostedMcpSelection(env.APP_DB, { hosted, allowedTools }),
	).rejects.toThrow(McpCallerError)
	await save.handler(
		{ ...entry, expectedRevision: 2, allowedTools: ['list_tasks'] },
		ctx,
	)
	await expect(select()).rejects.toThrow(McpCallerError)
	await save.handler(
		{ ...publish, expectedRevision: 3, allowedTools: ['list_tasks'] },
		ctx,
	)
	expect(
		(await getPublishedHostedMcpPreset(env.APP_DB, draft.name))?.allowedTools,
	).toEqual(['list_tasks'])
	for (const malformed of ['*', 'z a', 'read read', 'tool  extra', 'name?']) {
		sqlite
			.prepare('UPDATE platform_hosted_mcp_choices SET tool_set=? WHERE name=?')
			.run(malformed, draft.name)
		expect(await getPublishedHostedMcpPreset(env.APP_DB, draft.name)).toBeNull()
		expect(await listPublishedHostedMcpPresets(env.APP_DB)).toHaveLength(10)
		expect((await list.handler({}, ctx)).invalidEntries).toEqual([
			{ name: draft.name, revision: 4 },
		])
	}
})

test('tool filters require distinct, exact MCP names and limit the stored list size', () => {
	for (const allowedTools of [
		[],
		['*'],
		['task.*'],
		['name name'],
		['get_task', 'get_task'],
		['read\n'],
		['a'.repeat(129)],
		Array.from({ length: 81 }, (_, i) => String(i)),
		Array.from({ length: 40 }, (_, i) => 'x'.repeat(115) + i),
	]) {
		expect(
			hostedMcpSaveSchema.safeParse({ ...draft, allowedTools }).success,
		).toBe(false)
	}
	expect(
		hostedMcpSaveSchema.safeParse({
			...draft,
			allowedTools: ['list_1', 'List_1', 'project.task-create'],
		}).success,
	).toBe(true)
})

test('a publication must match the draft’s exact permission list, including order and omissions', async () => {
	const { ctx, env, sqlite } = createHarness()
	const oauthScopes = ['tasks:read', 'tasks:create']
	const result = await save.handler({ ...draft, oauthScopes }, ctx)
	expect((await list.handler({}, ctx)).entries).toContainEqual({
		...draft,
		oauthScopes,
		revision: 1,
	})
	const publish = {
		...draft,
		visibility: 'published' as const,
		expectedRevision: result.entry.revision,
	}
	for (const changed of [
		undefined,
		['tasks:read'],
		[...oauthScopes, 'tasks:publish'],
		oauthScopes.toReversed(),
	]) {
		await expect(
			save.handler({ ...publish, oauthScopes: changed }, ctx),
		).rejects.toThrow(McpCallerError)
	}
	expect(await getPublishedHostedMcpPreset(env.APP_DB, draft.name)).toBeNull()
	await save.handler({ ...publish, oauthScopes }, ctx)
	expect(
		await getPublishedHostedMcpPreset(env.APP_DB, draft.name),
	).toMatchObject({ oauthScopes, revision: 2 })
	for (const invalid of [
		'a-valid-but-unreviewed-scope',
		'read  write',
		'read read',
		'read*',
		new Uint8Array([1]),
	]) {
		sqlite
			.prepare(
				'UPDATE platform_hosted_mcp_choices SET oauth_scopes=? WHERE name=?',
			)
			.run(invalid, draft.name)
		expect(await getPublishedHostedMcpPreset(env.APP_DB, draft.name)).toBeNull()
		expect(await listPublishedHostedMcpPresets(env.APP_DB)).toHaveLength(10)
		expect((await list.handler({}, ctx)).invalidEntries).toEqual([
			{ name: draft.name, revision: 2 },
		])
	}
})

test('a public international address can be saved and published in canonical form', async () => {
	const { ctx, env } = createHarness()
	const url = 'https://tools.xn--p1ai/mcp'
	const { entry } = await save.handler({ ...draft, url }, ctx)
	await save.handler(
		{
			...draft,
			url,
			visibility: 'published',
			expectedRevision: entry.revision,
		},
		ctx,
	)
	expect(
		await getPublishedHostedMcpPreset(env.APP_DB, draft.name),
	).toMatchObject({ url })
})

test('reserved addresses stay hidden and admins can repair the exact stored revision', async () => {
	const { sqlite, ctx, env } = createHarness()
	const { entry } = await save.handler(draft, ctx)
	const url = 'https://tools.example.invalid/mcp'
	sqlite
		.prepare(
			"UPDATE platform_hosted_mcp_choices SET url = ? WHERE name = 'wix'",
		)
		.run(url)
	expect(await getPublishedHostedMcpPreset(env.APP_DB, 'wix')).toBeNull()
	expect(await listPublishedHostedMcpPresets(env.APP_DB)).toHaveLength(9)
	const directory = await list.handler({}, ctx)
	expect(directory.entries).toHaveLength(10)
	expect(directory.entries).toContainEqual(entry)
	expect(directory.invalidEntries).toEqual([{ name: 'wix', revision: 1 }])
	expect(JSON.stringify(directory)).not.toContain(url)
	const repair = {
		...draft,
		name: 'wix',
		label: 'Wix',
		url: 'https://mcp.wix.com/mcp',
	}
	await expect(
		save.handler({ ...repair, expectedRevision: 2 }, ctx),
	).rejects.toThrow(McpCallerError)
	const fixed = await save.handler({ ...repair, expectedRevision: 1 }, ctx)
	expect(fixed.entry).toEqual({ ...repair, revision: 2 })
	expect((await list.handler({}, ctx)).invalidEntries).toEqual([])
	expect(await getPublishedHostedMcpPreset(env.APP_DB, 'wix')).toBeNull()
})

test('a malformed draft cannot hide valid listings or return unsafe fields', async () => {
	const { sqlite, ctx } = createHarness()
	await save.handler(draft, ctx)
	sqlite
		.prepare(
			"UPDATE platform_hosted_mcp_choices SET url = 'https://localhost/', name = 'Not a valid name' WHERE name = ?",
		)
		.run(draft.name)
	const directory = await list.handler({}, ctx)
	expect(directory.entries).toHaveLength(10)
	expect(directory.invalidEntries).toEqual([{ name: null, revision: 1 }])
	expect(JSON.stringify(directory)).not.toContain('localhost')
})

test('an invalid stored address cannot be presented as trusted', async () => {
	const { sqlite, env } = createHarness()
	sqlite
		.prepare(
			"UPDATE platform_hosted_mcp_choices SET url = 'https://localhost/' WHERE name='wix'",
		)
		.run()
	expect(await getPublishedHostedMcpPreset(env.APP_DB, 'wix')).toBeNull()
	expect(await listPublishedHostedMcpPresets(env.APP_DB)).toHaveLength(9)
})

test('customer discovery exposes only published choices with the request workspace on the link', async () => {
	const { ctx, sqlite } = createHarness()
	sqlite.exec(
		"INSERT INTO orgs (id,slug,created_at,updated_at) VALUES ('team-org','workshop',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
	)
	const caller = (slug: string | null, role: 'owner' | 'member' = 'owner') => ({
		...ctx,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://kody.example',
			user: {
				userId: personIdFromStored('member'),
				username: 'personal',
				displayName: 'Workshop Member',
				email: 'member@example.org',
			},
			orgBinding: { org: { id: 'team-org', slug }, role },
		}),
	})
	const draftSettings = {
		...draft,
		oauthScopes: ['checklists:read'],
		allowedTools: ['list_items'],
	}
	await save.handler(draftSettings, ctx)
	await expect(
		catalog.handler({}, caller('workshop', 'member')),
	).rejects.toThrow(/integration:read/)
	const before = await catalog.handler({}, caller('workshop'))
	expect(before.hostedMcp.map((p) => p.name)).not.toContain('checklists')
	await save.handler(
		{ ...draftSettings, expectedRevision: 1, visibility: 'published' },
		ctx,
	)
	const result = await catalog.handler({}, caller('workshop'))
	expect(result.apps).toEqual(before.apps)
	const listing = result.hostedMcp.find((p) => p.name === 'checklists')
	expect(listing).toEqual({
		name: draft.name,
		label: draft.label,
		description: draft.description,
		url: draft.url,
		revision: 2,
		oauthScopes: ['checklists:read'],
		allowedTools: ['list_items'],
		connectHref:
			'/@workshop/-/mcp-servers/new?name=checklists&url=https%3A%2F%2Fchecklists.example.com%2Fmcp&listing=2',
	})
	expect(
		result.hostedMcp.every((p) =>
			p.connectHref?.startsWith('/@workshop/-/mcp-servers/new?'),
		),
	).toBe(true)
	expect(
		(await catalog.handler({}, caller(null))).hostedMcp.every(
			(p) => p.connectHref === null,
		),
	).toBe(true)
	sqlite
		.prepare('UPDATE platform_hosted_mcp_choices SET url=? WHERE name=?')
		.run('https://other.example.com/?key=private', 'checklists')
	const after = await catalog.handler({}, caller('workshop'))
	expect(after.hostedMcp).toEqual(before.hostedMcp)
})
