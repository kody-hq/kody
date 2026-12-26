import { expect, test } from 'vitest'
import {
	assertRehearsalWorkerName,
	formatD1SnapshotMarkdown,
	parseD1RehearsalSnapshot,
	previewBranchSlugMaxLength,
	resolveRehearsalWorkerName,
	restoreD1RehearsalSnapshot,
	takeD1RehearsalSnapshot,
} from './d1-rehearsal.ts'

type FakeDatabase = {
	uuid: string
	bookmark: string
	tables: Record<string, number>
}

function fakeD1Api(databases: Record<string, FakeDatabase>) {
	const requests: Array<string> = []
	const querySql: Array<string> = []
	const restores: Array<{ uuid: string; bookmark: string }> = []
	const ok = (result: unknown) => Response.json({ success: true, result })
	const byUuid = (uuid: string) =>
		Object.values(databases).find((database) => database.uuid === uuid)
	const fetcher: typeof fetch = async (input, init) => {
		const url = new URL(String(input))
		const method = init?.method ?? 'GET'
		const path = url.pathname.replace(/^.*\/d1\/database/, '')
		requests.push(`${method} ${path}${url.search}`)
		if (path === '' && method === 'GET') {
			const name = url.searchParams.get('name') ?? ''
			const database = databases[name]
			return ok(database ? [{ name, uuid: database.uuid }] : [])
		}
		const [, uuid = '', ...rest] = path.split('/')
		const database = byUuid(uuid)
		if (!database) throw new Error(`unknown database ${uuid}`)
		const action = rest.join('/')
		if (action === 'time_travel/bookmark') {
			return ok({ bookmark: database.bookmark })
		}
		if (action === 'time_travel/restore' && method === 'POST') {
			const bookmark = url.searchParams.get('bookmark') ?? ''
			restores.push({ uuid, bookmark })
			return ok({
				bookmark,
				previous_bookmark: database.bookmark,
				message: 'ok',
			})
		}
		if (action === 'query' && method === 'POST') {
			const sql = String(JSON.parse(String(init?.body)).sql)
			querySql.push(sql)
			if (sql.startsWith('SELECT name FROM sqlite_master')) {
				return ok([
					{
						results: Object.keys(database.tables).map((name) => ({ name })),
					},
				])
			}
			const counted = [...sql.matchAll(/SELECT '([^']+)' AS table_name/g)].map(
				(match) => match[1] ?? '',
			)
			// Production D1 sets SQLITE_LIMIT_COMPOUND_SELECT to 5. Keep this
			// literal so raising the production batch size fails this suite.
			if (counted.length > 5) {
				return Response.json(
					{
						success: false,
						errors: [
							{
								message: 'too many terms in compound SELECT: SQLITE_ERROR',
							},
						],
					},
					{ status: 400 },
				)
			}
			return ok([
				{
					results: counted.map((table) => ({
						table_name: table,
						row_count: database.tables[table],
					})),
				},
			])
		}
		throw new Error(`unexpected ${method} ${url.pathname}`)
	}
	return { fetcher, requests, querySql, restores }
}

const client = (fetcher: typeof fetch) => ({
	accountId: 'acct',
	apiToken: 'token',
	fetcher,
	sleep: async () => {},
})

const worker = 'kody-branch-teams-rehearsal'

function fixtureDatabases() {
	return {
		[`${worker}-db`]: {
			uuid: 'app-uuid',
			bookmark: 'app-b1',
			tables: { users: 5, saved_packages: 7, d1_migrations: 83 },
		},
		[`${worker}-audit-db`]: {
			uuid: 'audit-uuid',
			bookmark: 'audit-b1',
			tables: { audit_events: 12 },
		},
		[`${worker}-jobs-db`]: {
			uuid: 'jobs-uuid',
			bookmark: 'jobs-b1',
			tables: { jobs: 3 },
		},
	}
}

test('rehearsals refuse PR previews, production, and non-preview names', () => {
	for (const name of [
		'kody',
		'kody-pr-12',
		'kody-platform',
		'kody-branch-',
		'x',
	]) {
		expect(() => assertRehearsalWorkerName(name)).toThrow(
			'rehearsals run only on branch previews',
		)
	}
})

test('resolveRehearsalWorkerName prefixes the preview.yml slug', () => {
	expect(resolveRehearsalWorkerName('cig-0110')).toBe('kody-branch-cig-0110')
	expect(resolveRehearsalWorkerName('kody-branch-cig-0110')).toBe(
		'kody-branch-cig-0110',
	)
	expect(resolveRehearsalWorkerName('  Teams-Rehearsal  ')).toBe(
		'kody-branch-teams-rehearsal',
	)
	expect(resolveRehearsalWorkerName('x')).toBe('kody-branch-x')
	expect(resolveRehearsalWorkerName('kody')).toBe('kody-branch-kody')
	const longSlug = `${'abcdefghijklmnopqrstuvwxyz'}1234567890`
	expect(longSlug.length).toBeGreaterThan(previewBranchSlugMaxLength)
	expect(resolveRehearsalWorkerName(longSlug)).toBe(
		`kody-branch-${longSlug.slice(0, previewBranchSlugMaxLength)}`,
	)
	expect(resolveRehearsalWorkerName(`kody-branch-${longSlug}`)).toBe(
		`kody-branch-${longSlug}`,
	)
	for (const name of ['kody-pr-12', 'kody-branch-', 'CIG_0110', '']) {
		expect(() => resolveRehearsalWorkerName(name)).toThrow(
			'rehearsals run only on branch previews',
		)
	}
})

test('snapshot records a bookmark and sorted per-table row counts for app, audit, and jobs D1', async () => {
	const api = fakeD1Api(fixtureDatabases())
	const snapshot = await takeD1RehearsalSnapshot(
		client(api.fetcher),
		worker,
		() => new Date('2026-10-08T00:00:00Z'),
	)
	expect(snapshot).toEqual({
		version: 1,
		workerName: worker,
		takenAt: '2026-10-08T00:00:00.000Z',
		databases: [
			{
				role: 'app',
				name: `${worker}-db`,
				uuid: 'app-uuid',
				bookmark: 'app-b1',
				tables: [
					{ table: 'd1_migrations', rows: 83 },
					{ table: 'saved_packages', rows: 7 },
					{ table: 'users', rows: 5 },
				],
			},
			{
				role: 'audit',
				name: `${worker}-audit-db`,
				uuid: 'audit-uuid',
				bookmark: 'audit-b1',
				tables: [{ table: 'audit_events', rows: 12 }],
			},
			{
				role: 'jobs',
				name: `${worker}-jobs-db`,
				uuid: 'jobs-uuid',
				bookmark: 'jobs-b1',
				tables: [{ table: 'jobs', rows: 3 }],
			},
		],
	})
	expect(parseD1RehearsalSnapshot(JSON.stringify(snapshot))).toEqual(snapshot)
	const [first] = snapshot.databases
	expect(() =>
		parseD1RehearsalSnapshot(
			JSON.stringify({
				...snapshot,
				databases: [{ ...first, tables: undefined }],
			}),
		),
	).toThrow('malformed database entry')
	expect(() =>
		parseD1RehearsalSnapshot(
			JSON.stringify({ ...snapshot, databases: [first, first] }),
		),
	).toThrow('duplicate database roles')
	const markdown = formatD1SnapshotMarkdown(snapshot)
	expect(markdown).toContain(`| \`${worker}-jobs-db\` | jobs | \`jobs-b1\` |`)
	expect(markdown).toContain('app: 3 tables, 95 rows')
})

test('restore replays each recorded bookmark and refuses a foreign or recreated database', async () => {
	const databases = fixtureDatabases()
	const api = fakeD1Api(databases)
	const snapshot = await takeD1RehearsalSnapshot(client(api.fetcher), worker)

	const results = await restoreD1RehearsalSnapshot(
		client(api.fetcher),
		worker,
		snapshot,
	)
	expect(api.restores).toEqual([
		{ uuid: 'app-uuid', bookmark: 'app-b1' },
		{ uuid: 'audit-uuid', bookmark: 'audit-b1' },
		{ uuid: 'jobs-uuid', bookmark: 'jobs-b1' },
	])
	expect(results.map((result) => result.restoredTo)).toEqual([
		'app-b1',
		'audit-b1',
		'jobs-b1',
	])

	await expect(
		restoreD1RehearsalSnapshot(
			client(api.fetcher),
			'kody-branch-other',
			snapshot,
		),
	).rejects.toThrow(`Snapshot belongs to ${worker}, not kody-branch-other.`)

	databases[`${worker}-jobs-db`].uuid = 'jobs-uuid-new'
	api.restores.length = 0
	await expect(
		restoreD1RehearsalSnapshot(client(api.fetcher), worker, snapshot),
	).rejects.toThrow('was recreated since the snapshot')
	expect(api.restores).toEqual([])
})

test('snapshot fails loudly when a preview database is missing', async () => {
	const databases: Record<string, FakeDatabase> = fixtureDatabases()
	delete databases[`${worker}-jobs-db`]
	const api = fakeD1Api(databases)
	await expect(
		takeD1RehearsalSnapshot(client(api.fetcher), worker),
	).rejects.toThrow(`D1 database ${worker}-jobs-db (jobs) does not exist`)
})

test('table counts batch UNION ALL so D1 never sees more than five compound SELECT terms', async () => {
	const tables = Object.fromEntries(
		Array.from({ length: 12 }, (_, index) => [
			`table_${String(index).padStart(2, '0')}`,
			index + 1,
		]),
	)
	const api = fakeD1Api({
		[`${worker}-db`]: { uuid: 'app-uuid', bookmark: 'app-b1', tables },
		[`${worker}-audit-db`]: {
			uuid: 'audit-uuid',
			bookmark: 'audit-b1',
			tables: { audit_events: 1 },
		},
		[`${worker}-jobs-db`]: {
			uuid: 'jobs-uuid',
			bookmark: 'jobs-b1',
			tables: { jobs: 1 },
		},
	})
	await takeD1RehearsalSnapshot(client(api.fetcher), worker)
	for (const sql of api.querySql.filter((query) =>
		query.includes('AS table_name'),
	)) {
		expect(sql.split(' UNION ALL ').length).toBeLessThanOrEqual(5)
	}
})
