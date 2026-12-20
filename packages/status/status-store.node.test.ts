import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { statusIncidentWindowPath } from '@kody-internal/shared/status-incident-window.ts'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { StatusStore, type StatusWorkerEnv } from './status-store.ts'
import { parseManualIncidentAction } from './manual-incidents.ts'
import worker from './worker.ts'

function createStore(
	overrides?: Partial<StatusWorkerEnv>,
	db = new DatabaseSync(':memory:'),
) {
	const ctx = {
		storage: {
			sql: {
				exec(query: string, ...bindings: Array<SQLInputValue>) {
					const rows = db.prepare(query).all(...bindings)
					return { toArray: () => rows }
				},
			},
			transactionSync<T>(fn: () => T): T {
				db.exec('BEGIN')
				try {
					const result = fn()
					db.exec('COMMIT')
					return result
				} catch (error) {
					db.exec('ROLLBACK')
					throw error
				}
			},
		},
		blockConcurrencyWhile(fn: () => Promise<void>) {
			return fn()
		},
		waitUntil() {},
	}
	const env = {
		PRIMARY_ORIGIN: 'https://kody.codes',
		PACKAGE_APP_ORIGIN: 'https://kody.run',
		STATUS_PAGE_URL: 'https://status.kody.build',
		ALERT_EMAIL_TO: 'ops@example.com',
		ALERT_EMAIL_FROM: 'status@example.com',
		...overrides,
	} as StatusWorkerEnv
	const store = new StatusStore(ctx as unknown as DurableObjectState, env)
	return { db, env, store }
}

const now = Date.parse('2026-10-12T15:00:00.000Z')

test('manual and probe incidents are independent, and manual lifecycle affects public status', async () => {
	const { db, store } = createStore()
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response(null, { status: 503 })),
	)
	const payload = {
		action: 'create',
		confirmPublic: true,
		title: 'Delayed requests',
		bodyMarkdown: 'Some **requests** are delayed.',
		impact: 'degraded',
		components: ['app'],
	}
	const create = parseManualIncidentAction(payload)!
	const result = await store.changeManualIncident(create)
	expect(result).toMatchObject({
		ok: true,
		incidents: [{ id: 1, resolvedAt: null }],
	})
	const open = await store.getSnapshot()
	expect(open.overallStatus).toBe('down')
	expect(open.openIncidents).toEqual([])
	expect(open.manualIncidents).toHaveLength(1)
	const probeId = insertIncident(db, 'app', new Date(now).toISOString(), null)
	await store.changeManualIncident(
		parseManualIncidentAction({
			action: 'update',
			confirmPublic: true,
			id: 1,
			note: 'We are monitoring recovery.',
		})!,
	)
	await store.changeManualIncident(
		parseManualIncidentAction({
			action: 'resolve',
			confirmPublic: true,
			id: 1,
			note: 'Recovered.',
		})!,
	)
	const resolved = await store.getSnapshot()
	expect(resolved.openIncidents).toMatchObject([
		{ id: probeId, resolvedAt: null },
	])
	expect(resolved.manualIncidents).toMatchObject([
		{
			id: 1,
			resolvedAt: expect.any(String),
			updates: [
				{ action: 'create' },
				{ action: 'update' },
				{ action: 'resolve' },
			],
		},
	])
	expect(
		db.prepare('SELECT DISTINCT id FROM ops_pages ORDER BY id').all(),
	).toEqual([{ id: 'manual:1:create' }, { id: 'manual:1:resolve' }])
})

test('the authenticated incident window endpoint distinguishes manual and probe IDs', async () => {
	const { db, env, store } = createStore()
	const startedAt = new Date(now).toISOString()
	const resolvedAt = new Date(now + 60_000).toISOString()
	const probeId = insertIncident(db, 'app', startedAt, resolvedAt)
	db.prepare(
		'INSERT INTO manual_incidents (id, started_at, content) VALUES (?, ?, ?)',
	).run(
		probeId,
		now,
		JSON.stringify({
			startedAt,
			resolvedAt: null,
			components: ['mcp', 'app_db'],
			title: 'Fixture incident',
			bodyMarkdown: 'No body in response.',
			updates: [],
		}),
	)
	const secret = 'test-incident-secret'
	const statusEnv = {
		...env,
		ASSETS: { fetch: vi.fn() },
		STATUS_INCIDENT_EVENT_SECRET: secret,
		STATUS_STORE: {
			idFromName: () => ({}),
			get: () => store,
		} as unknown as StatusWorkerEnv['STATUS_STORE'],
	}
	for (const [kind, components, end] of [
		['manual', ['mcp', 'app_db'], null],
		['probe', ['app'], resolvedAt],
	] as const) {
		const request = new Request(
			new URL(
				statusIncidentWindowPath({ kind, id: probeId }),
				env.STATUS_PAGE_URL,
			),
			{
				headers: { Authorization: `Bearer ${secret}` },
			},
		) as Parameters<typeof worker.fetch>[0]
		const response = await worker.fetch(request, statusEnv)
		expect(response.status).toBe(200)
		expect(response.headers.get('Cache-Control')).toBe('no-store')
		expect(await response.json()).toEqual({
			incident: { kind, id: probeId, startedAt, resolvedAt: end, components },
		})
	}
	const missing = new Request(
		new URL(
			statusIncidentWindowPath({ kind: 'manual', id: probeId + 1 }),
			env.STATUS_PAGE_URL,
		),
		{
			headers: { Authorization: `Bearer ${secret}` },
		},
	) as Parameters<typeof worker.fetch>[0]
	expect((await worker.fetch(missing, statusEnv)).status).toBe(404)
})

test('manual incident editorial checks require confirmation and reject private copy', () => {
	const payload = {
		action: 'create',
		confirmPublic: true,
		title: 'Degraded requests',
		bodyMarkdown: 'Some requests are delayed.',
		impact: 'degraded',
	}
	expect(parseManualIncidentAction(payload)).not.toBeNull()
	for (const value of [
		'me@example.com',
		'@user',
		'@owner/pkg',
		'%40handle',
		'550e8400-e29b-41d4-a716-446655440000',
		'kody_at_example',
		'Authorization: Bearer test-secret',
	]) {
		expect(
			parseManualIncidentAction({ ...payload, bodyMarkdown: value }),
		).toBeNull()
	}
	expect(
		parseManualIncidentAction({ ...payload, confirmPublic: false }),
	).toBeNull()
})

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(now)
	vi.spyOn(console, 'info').mockImplementation(() => {})
	vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
	vi.useRealTimers()
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
})

function insertIncident(
	db: DatabaseSync,
	component: string,
	startedAt: string,
	resolvedAt: string | null,
) {
	const result = db
		.prepare(
			`INSERT INTO incidents (component, started_at, resolved_at, detail)
			VALUES (?, ?, ?, 'error')`,
		)
		.run(
			component,
			Date.parse(startedAt),
			resolvedAt === null ? null : Date.parse(resolvedAt),
		)
	return Number(result.lastInsertRowid)
}

function insertFailedSample(db: DatabaseSync, component: string, at: string) {
	db.prepare(
		`INSERT INTO samples (component, checked_at, ok, latency_ms, detail)
		VALUES (?, ?, 0, NULL, 'error')`,
	).run(component, Date.parse(at))
}

function dailyFailed(db: DatabaseSync, component: string, day: string) {
	return db
		.prepare(`SELECT failed FROM daily_stats WHERE component = ? AND day = ?`)
		.get(component, day)?.failed
}

test('exclude persists exact probe attribution without rewriting the incident, samples or daily rollups', async () => {
	const { db, store } = createStore()
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response(null, { status: 503 })),
	)
	const probeId = insertIncident(
		db,
		'package_execution',
		'2026-10-12T13:20:00.000Z',
		'2026-10-12T13:23:00.000Z',
	)
	for (const time of ['13:19', '13:20', '13:21'])
		insertFailedSample(db, 'package_execution', `2026-10-12T${time}:00.000Z`)
	db.prepare(
		`INSERT INTO samples (component, checked_at, ok) VALUES ('package_execution', ?, 1)`,
	).run(Date.parse('2026-10-12T13:22:00.000Z'))
	db.prepare(
		`INSERT INTO daily_stats (component, day, total, failed) VALUES ('package_execution', '2026-10-12', 100, 2)`,
	).run()
	const input = {
		action: 'exclude',
		confirmPublic: true,
		id: probeId,
		actor: 'site-admin-id',
		reason: 'probe false positive',
	}
	expect(parseManualIncidentAction({ ...input, reason: ' ' })).toBeNull()
	expect(parseManualIncidentAction({ ...input, reason: '@private' })).toBeNull()
	expect(parseManualIncidentAction({ ...input, actor: undefined })).toBeNull()
	expect(
		await store.changeManualIncident(parseManualIncidentAction(input)!),
	).toEqual({
		ok: true,
		incidents: [],
		excludedAttempts: [{ day: '2026-10-12', total: 3, failed: 2 }],
	})
	expect(
		await store.changeManualIncident(parseManualIncidentAction(input)!),
	).toEqual({ ok: false, error: 'conflict' })
	expect(await store.deleteIncident(probeId)).toEqual({
		ok: false,
		error: 'excluded',
	})
	expect(db.prepare('SELECT id FROM incidents').all()).toEqual([
		{ id: probeId },
	])
	expect(db.prepare('SELECT COUNT(*) AS count FROM samples').get()).toEqual({
		count: 4,
	})
	expect(dailyFailed(db, 'package_execution', '2026-10-12')).toBe(2)
	expect(
		db
			.prepare(
				'SELECT actor, excluded_at, reason FROM probe_incident_exclusions',
			)
			.get(),
	).toEqual({
		actor: 'site-admin-id',
		excluded_at: now,
		reason: 'probe false positive',
	})

	db.prepare('DELETE FROM samples').run()
	const snapshot = await store.getSnapshot()
	expect(snapshot.recentIncidents).toMatchObject([
		{ id: probeId, excludedReason: 'probe false positive' },
	])
	expect(
		snapshot.components.find(
			(component) => component.id === 'package_execution',
		),
	).toMatchObject({
		uptimePct: 100,
		days: [{ day: '2026-10-12', total: 98, failed: 0, incidentMinutes: 0 }],
	})

	vi.setSystemTime(Date.parse('2027-01-10T13:00:00.000Z'))
	const afterUptimeWindow = await store.getSnapshot()
	expect(afterUptimeWindow.recentIncidents).toMatchObject([
		{ id: probeId, excludedReason: 'probe false positive' },
	])
})

test('deleting a separate pruned incident preserves the excluded contribution', async () => {
	const { db, store } = createStore()
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response(null, { status: 503 })),
	)
	const excluded = insertIncident(
		db,
		'package_execution',
		'2026-10-12T11:00:00.000Z',
		'2026-10-12T11:01:00.000Z',
	)
	const deleted = insertIncident(
		db,
		'package_execution',
		'2026-10-12T12:00:00.000Z',
		'2026-10-12T12:03:00.000Z',
	)
	insertFailedSample(db, 'package_execution', '2026-10-12T11:00:00.000Z')
	db.prepare(
		`INSERT INTO daily_stats (component, day, total, failed) VALUES ('package_execution', '2026-10-12', 100, 2)`,
	).run()
	expect(
		await store.changeManualIncident({
			action: 'exclude',
			id: excluded,
			actor: 'site-admin-id',
			reason: 'probe false positive',
		}),
	).toMatchObject({ ok: true })
	db.prepare('DELETE FROM samples').run()
	vi.setSystemTime(Date.parse('2026-10-14T15:00:00.000Z'))
	expect(await store.deleteIncident(deleted)).toMatchObject({ ok: true })
	expect(dailyFailed(db, 'package_execution', '2026-10-12')).toBe(1)
	const snapshot = await store.getSnapshot()
	expect(
		snapshot.components.find(
			(component) => component.id === 'package_execution',
		),
	).toMatchObject({
		uptimePct: 100,
		days: [
			{ day: '2026-10-12', total: 99, failed: 0, incidentMinutes: 0 },
			expect.anything(),
			expect.anything(),
		],
	})
})

test('exclude rejects failures already accounted for after deleting an older incident', async () => {
	const { db, store } = createStore()
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response(null, { status: 503 })),
	)
	const component = 'package_execution'
	const deleted = insertIncident(
		db,
		component,
		'2026-10-11T13:00:00.000Z',
		'2026-10-12T10:00:00.000Z',
	)
	const first = insertIncident(
		db,
		component,
		'2026-10-12T11:00:00.000Z',
		'2026-10-12T11:02:00.000Z',
	)
	const later = insertIncident(
		db,
		component,
		'2026-10-12T12:00:00.000Z',
		'2026-10-12T12:02:00.000Z',
	)
	insertFailedSample(db, component, '2026-10-12T11:00:00.000Z')
	insertFailedSample(db, component, '2026-10-12T12:00:00.000Z')
	db.prepare(
		`INSERT INTO daily_stats (component, day, total, failed) VALUES (?, '2026-10-12', 700, 302)`,
	).run(component)
	const exclude = (id: number) =>
		store.changeManualIncident({
			action: 'exclude',
			id,
			actor: 'site-admin-id',
			reason: 'probe false positive',
		})
	expect(await exclude(first)).toMatchObject({ ok: true })
	expect(await store.deleteIncident(deleted)).toMatchObject({ ok: true })
	expect(dailyFailed(db, component, '2026-10-12')).toBe(1)
	expect(await exclude(later)).toEqual({
		ok: false,
		error: 'samples-unavailable',
	})
	expect(
		db.prepare('SELECT incident_id FROM probe_incident_exclusions').all(),
	).toEqual([{ incident_id: first }])
	const snapshot = await store.getSnapshot()
	expect(
		snapshot.components.find((entry) => entry.id === component),
	).toMatchObject({
		uptimePct: 100,
		days: [{ day: '2026-10-12', total: 699, failed: 0, incidentMinutes: 2 }],
	})
})

test('exclude refuses expired samples and does not estimate the correction', async () => {
	const { db, store } = createStore()
	const id = insertIncident(
		db,
		'package_execution',
		'2026-10-11T10:00:00.000Z',
		'2026-10-11T10:03:00.000Z',
	)
	expect(
		await store.changeManualIncident(
			parseManualIncidentAction({
				action: 'exclude',
				confirmPublic: true,
				id,
				actor: 'site-admin-id',
				reason: 'probe false positive',
			})!,
		),
	).toEqual({ ok: false, error: 'samples-unavailable' })
	expect(db.prepare('SELECT id FROM incidents').all()).toEqual([{ id }])
	expect(
		db.prepare('SELECT incident_id FROM probe_incident_exclusions').all(),
	).toEqual([])
})

test('attach preserves the manual body and adds precisely the declared minutes to an unsampled day', async () => {
	const { db, store } = createStore()
	vi.setSystemTime(Date.parse('2026-12-05T16:00:00.000Z'))
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response(null, { status: 503 })),
	)
	const bodyMarkdown = 'Published **retro** with a missing execute permission.'
	await store.changeManualIncident(
		parseManualIncidentAction({
			action: 'create',
			confirmPublic: true,
			title: 'Published retrospective',
			bodyMarkdown,
			impact: 'major_outage',
		})!,
	)
	const attach = parseManualIncidentAction({
		action: 'attach',
		confirmPublic: true,
		actor: 'site-admin-id',
		id: 1,
		component: 'package_execution',
		windows: [
			{
				startedAt: '2026-12-04T19:15:00.000Z',
				resolvedAt: '2026-12-04T21:12:00.000Z',
			},
			{
				startedAt: '2026-12-04T21:48:00.000Z',
				resolvedAt: '2026-12-04T21:57:00.000Z',
			},
		],
	})!
	expect(await store.changeManualIncident(attach)).toEqual({
		ok: false,
		error: 'conflict',
	})
	await store.changeManualIncident(
		parseManualIncidentAction({
			action: 'resolve',
			confirmPublic: true,
			id: 1,
		})!,
	)
	db.prepare(
		`INSERT INTO daily_stats (component, day, total, failed) VALUES ('package_execution', '2026-12-04', 50, 0)`,
	).run()
	expect(await store.changeManualIncident(attach)).toEqual({
		ok: false,
		error: 'conflict',
	})
	db.prepare('DELETE FROM daily_stats').run()
	db.prepare(
		`INSERT INTO daily_stats (component, day, total, failed) VALUES ('package_execution', '2026-12-05', 480, 0)`,
	).run()
	expect(await store.changeManualIncident(attach)).toMatchObject({
		ok: true,
		incidents: [{ id: 1, bodyMarkdown }],
	})

	const snapshot = await store.getSnapshot()
	expect(snapshot.manualIncidents).toEqual([])
	expect(snapshot.attachedIncidents).toMatchObject([
		{ component: 'package_execution', incident: { id: 1, bodyMarkdown } },
	])
	expect(
		snapshot.components.find(
			(component) => component.id === 'package_execution',
		),
	).toMatchObject({
		uptimePct: (480 / 606) * 100,
		days: [
			{
				day: '2026-12-04',
				total: 126,
				failed: 126,
				incidentMinutes: 126,
				declaredOutageMinutes: 126,
			},
			{ day: '2026-12-05', total: 480, failed: 0, incidentMinutes: 0 },
		],
	})
	expect(
		db
			.prepare('SELECT actor, incident_id FROM manual_incident_attachments')
			.get(),
	).toEqual({ actor: 'site-admin-id', incident_id: 1 })
	expect(db.prepare('SELECT id FROM manual_incidents').all()).toEqual([
		{ id: 1 },
	])
	expect(db.prepare('SELECT COUNT(*) AS count FROM samples').get()).toEqual({
		count: 0,
	})
	const updatedBody = 'An explicit public edit to the attached write-up.'
	expect(
		await store.changeManualIncident({
			action: 'update',
			id: 1,
			bodyMarkdown: updatedBody,
		}),
	).toMatchObject({
		ok: true,
		incidents: [{ id: 1, bodyMarkdown: updatedBody }],
	})
	expect(
		await store.changeManualIncident({ action: 'resolve', id: 1 }),
	).toEqual({ ok: false, error: 'resolved' })
	const updatedSnapshot = await store.getSnapshot()
	expect(updatedSnapshot.manualIncidents).toEqual([])
	expect(updatedSnapshot.attachedIncidents).toMatchObject([
		{
			component: 'package_execution',
			incident: { id: 1, bodyMarkdown: updatedBody },
		},
	])
	expect(await store.changeManualIncident({ action: 'list' })).toEqual({
		ok: true,
		incidents: updatedSnapshot.attachedIncidents?.map(
			({ incident, ...attachment }) => ({ ...incident, attachment }),
		),
	})

	// A probe incident can span an unsampled date even though new
	// attachments on sampled dates are refused.
	insertIncident(
		db,
		'package_execution',
		'2026-12-03T23:58:00.000Z',
		'2026-12-05T00:02:00.000Z',
	)
	const overlapping = await store.getSnapshot()
	expect(
		overlapping.components
			.find((component) => component.id === 'package_execution')
			?.days.find((day) => day.day === '2026-12-04'),
	).toEqual({
		day: '2026-12-04',
		total: 126,
		failed: 126,
		incidentMinutes: 1440,
		declaredOutageMinutes: 126,
	})
})

test('the incident window uses attached outage spans rather than the write-up timestamps', async () => {
	const { db, store } = createStore()
	const publishedAt = new Date(now).toISOString()
	db.prepare(
		'INSERT INTO manual_incidents (id, started_at, resolved_at, content) VALUES (?, ?, ?, ?)',
	).run(
		1,
		now,
		now,
		JSON.stringify({
			startedAt: publishedAt,
			resolvedAt: publishedAt,
			components: ['app'],
		}),
	)
	const startedAt = '2026-10-11T09:00:00.000Z'
	const resolvedAt = '2026-10-11T12:30:00.000Z'
	const attach = parseManualIncidentAction({
		action: 'attach',
		confirmPublic: true,
		id: 1,
		actor: 'site-admin-id',
		component: 'jobs',
		windows: [
			{ startedAt: '2026-10-11T12:00:00.000Z', resolvedAt },
			{ startedAt, resolvedAt: '2026-10-11T09:15:00.000Z' },
		],
	})!
	expect(await store.changeManualIncident(attach)).toMatchObject({ ok: true })
	expect(await store.getIncidentWindow({ kind: 'manual', id: 1 })).toEqual({
		kind: 'manual',
		id: 1,
		startedAt,
		resolvedAt,
		components: ['app', 'jobs'],
	})
})

test('deleteIncident removes a resolved incident and clears its day', async () => {
	const { db, store } = createStore()
	const deletedId = insertIncident(
		db,
		'app_db',
		'2026-10-12T13:21:14.333Z',
		'2026-10-12T13:22:11.371Z',
	)
	insertFailedSample(db, 'app_db', '2026-10-12T13:20:14.000Z')
	insertFailedSample(db, 'app_db', '2026-10-12T13:21:14.333Z')
	db.prepare(
		`INSERT INTO daily_stats (component, day, total, failed)
		VALUES ('app_db', '2026-10-12', 1020, 1), ('kv', '2026-10-12', 1020, 3)`,
	).run()
	const kvId = insertIncident(
		db,
		'kv',
		'2026-10-12T10:00:00.000Z',
		'2026-10-12T10:03:00.000Z',
	)

	const result = await store.deleteIncident(deletedId)

	expect(result).toMatchObject({
		ok: true,
		incident: {
			id: deletedId,
			component: 'app_db',
			resolvedAt: '2026-10-12T13:22:11.371Z',
		},
	})
	expect(db.prepare(`SELECT id FROM incidents ORDER BY id`).all()).toEqual([
		{ id: kvId },
	])
	expect(dailyFailed(db, 'app_db', '2026-10-12')).toBe(0)
	expect(dailyFailed(db, 'kv', '2026-10-12')).toBe(3)
	expect(await store.deleteIncident(deletedId)).toEqual({
		ok: false,
		error: 'not-found',
	})
})

test('deleteIncident keeps another incident failures on a shared day', async () => {
	const { db, store } = createStore()
	insertIncident(
		db,
		'app_db',
		'2026-10-12T09:00:00.000Z',
		'2026-10-12T09:04:00.000Z',
	)
	const deletedId = insertIncident(
		db,
		'app_db',
		'2026-10-12T13:21:00.000Z',
		'2026-10-12T13:23:00.000Z',
	)
	insertFailedSample(db, 'app_db', '2026-10-12T13:21:00.000Z')
	insertFailedSample(db, 'app_db', '2026-10-12T13:22:00.000Z')
	insertFailedSample(db, 'app_db', '2026-10-12T13:23:00.000Z')
	db.prepare(
		`INSERT INTO daily_stats (component, day, total, failed)
		VALUES ('app_db', '2026-10-12', 1020, 6)`,
	).run()

	expect((await store.deleteIncident(deletedId)).ok).toBe(true)
	expect(dailyFailed(db, 'app_db', '2026-10-12')).toBe(4)
})

test('deleteIncident estimates failures from minutes once samples are pruned', async () => {
	const { db, store } = createStore()
	insertIncident(
		db,
		'app_db',
		'2026-10-10T09:00:00.000Z',
		'2026-10-10T09:04:00.000Z',
	)
	const deletedId = insertIncident(
		db,
		'app_db',
		'2026-10-10T13:21:00.000Z',
		'2026-10-10T13:23:00.000Z',
	)
	db.prepare(
		`INSERT INTO daily_stats (component, day, total, failed)
		VALUES ('app_db', '2026-10-10', 1440, 6)`,
	).run()

	expect((await store.deleteIncident(deletedId)).ok).toBe(true)
	expect(dailyFailed(db, 'app_db', '2026-10-10')).toBe(4)
})

test('deleteIncident refuses open and unknown incidents', async () => {
	const { db, store } = createStore()
	const openId = insertIncident(db, 'app_db', '2026-10-12T14:58:00.000Z', null)
	db.prepare(
		`INSERT INTO daily_stats (component, day, total, failed)
		VALUES ('app_db', '2026-10-12', 1020, 2)`,
	).run()

	expect(await store.deleteIncident(openId)).toEqual({
		ok: false,
		error: 'not-resolved',
	})
	expect(await store.deleteIncident(999)).toEqual({
		ok: false,
		error: 'not-found',
	})
	expect(db.prepare(`SELECT id FROM incidents`).all()).toEqual([{ id: openId }])
	expect(dailyFailed(db, 'app_db', '2026-10-12')).toBe(2)
})

test('origin HTTP 503 does not open storage incidents', async () => {
	const { db, store } = createStore()
	const fetchImpl = (async (input: RequestInfo | URL) => {
		const url = typeof input === 'string' ? input : input.toString()
		if (url.startsWith('https://kody.codes/health/components')) {
			return new Response(null, { status: 503 })
		}
		if (url.startsWith('https://kody.codes/health')) {
			return new Response(null, { status: 503 })
		}
		if (url.startsWith('https://kody.codes/mcp')) {
			return new Response(null, { status: 503 })
		}
		if (url.startsWith('https://kody.run/__runtime/health')) {
			return new Response(
				JSON.stringify({
					status: 'ok',
					commitSha: 'abc123def4567890abcdef1234567890abcdef12',
				}),
			)
		}
		if (url.startsWith('https://kody-jobs.internal/health/components')) {
			return new Response(
				JSON.stringify({
					ok: true,
					components: [{ id: 'jobs_db', ok: true, latencyMs: 1 }],
				}),
			)
		}
		if (url.startsWith('https://kody-jobs.internal/health')) {
			return new Response(
				JSON.stringify({
					ok: true,
					commit: 'abc123def4567890abcdef1234567890abcdef12',
				}),
			)
		}
		return new Response(null, { status: 503 })
	}) as typeof fetch
	vi.stubGlobal('fetch', fetchImpl)

	for (let tick = 0; tick < 3; tick += 1) {
		vi.setSystemTime(now + tick * 60_000)
		await store.runProbes()
	}

	expect(
		db.prepare(`SELECT component FROM incidents ORDER BY component`).all(),
	).toEqual([{ component: 'app' }, { component: 'mcp' }])
	expect(
		db
			.prepare(`SELECT COUNT(*) AS n FROM samples WHERE component = 'app_db'`)
			.get(),
	).toEqual({ n: 0 })
})

test('retries and older schedules leave incident counters unchanged after a restart', async () => {
	const { db, env, store } = createStore()
	const fetcher = vi.fn(async () => new Response(null, { status: 503 }))
	vi.stubGlobal('fetch', fetcher)
	async function deliver(target: StatusStore, scheduledTime: number) {
		const pending: Array<Promise<unknown>> = []
		await worker.scheduled(
			{ scheduledTime } as ScheduledController,
			{
				...env,
				ASSETS: { fetch: vi.fn() },
				STATUS_STORE: {
					idFromName: () => ({}),
					get: () => target,
				} as unknown as StatusWorkerEnv['STATUS_STORE'],
			},
			{
				waitUntil: (promise: Promise<unknown>) => pending.push(promise),
			} as unknown as ExecutionContext,
		)
		await Promise.all(pending)
	}
	await deliver(store, now - 60_000)
	const restarted = createStore(env, db).store
	const requests = fetcher.mock.calls.length
	vi.setSystemTime(now + 1_000)
	await deliver(restarted, now - 60_000)
	await deliver(restarted, now - 120_000)
	expect(fetcher).toHaveBeenCalledTimes(requests)
	await deliver(restarted, now)
	expect(
		db
			.prepare("SELECT total, failed FROM daily_stats WHERE component = 'app'")
			.get(),
	).toEqual({ total: 2, failed: 0 })
	expect(db.prepare('SELECT id FROM incidents').all()).toEqual([])
	vi.setSystemTime(now + 60_000)
	await deliver(restarted, now + 60_000)
	expect(dailyFailed(db, 'app', '2026-10-12')).toBe(1)
})

test('a failed tick rolls back the incident and can retry the same schedule', async () => {
	const { db, store } = createStore()
	vi.stubGlobal('fetch', async () => new Response(null, { status: 503 }))
	db.exec(`
		INSERT INTO component_state (component, status, consecutive_failures, consecutive_successes)
		VALUES ('app', 'operational', 2, 0);
		CREATE TRIGGER fail_second_sample BEFORE INSERT ON samples
		WHEN NEW.component = 'mcp' BEGIN SELECT RAISE(ABORT, 'sample failed'); END;
	`)
	await expect(store.runProbes(now)).rejects.toThrow('sample failed')
	expect(db.prepare('SELECT component FROM samples').all()).toEqual([])
	expect(db.prepare('SELECT component FROM incidents').all()).toEqual([])
	expect(db.prepare('SELECT id FROM ops_pages').all()).toEqual([])
	db.exec('DROP TRIGGER fail_second_sample')
	await store.runProbes(now)
	expect(db.prepare('SELECT component FROM incidents').all()).toEqual([
		{ component: 'app' },
	])
	expect(dailyFailed(db, 'app', '2026-10-12')).toBe(1)
})

function delayFirstResponse(path: string, laterBody: unknown) {
	const started = Promise.withResolvers<void>()
	const finish = Promise.withResolvers<Response>()
	const fetcher = vi.fn(async () => Response.json(laterBody))
	fetcher.mockImplementationOnce(() => {
		started.resolve()
		return finish.promise
	})
	vi.stubGlobal('fetch', async (input: RequestInfo | URL) =>
		String(input).endsWith(path)
			? fetcher()
			: new Response(null, { status: 503 }),
	)
	return { started: started.promise, finish: finish.resolve, fetcher }
}

test('overlapping ticks share one hourly execute and preserve newer organic evidence', async () => {
	const { db, store } = createStore({
		STATUS_INCIDENT_EVENT_SECRET: 'fixture-secret',
	})
	const synthetic = delayFirstResponse('/__maintenance/mcp-execute-health', {
		ok: true,
	})
	const old = store.runProbes(now - 60_000)
	await synthetic.started
	vi.setSystemTime(now + 1_000)
	await store.runProbes(now)
	vi.stubGlobal('fetch', async () =>
		Response.json({
			executeEvidence: { lastSuccessAt: new Date(now + 1_000).toISOString() },
		}),
	)
	await store.getSnapshot()
	synthetic.finish(Response.json({ ok: true }))
	await old
	expect(synthetic.fetcher).toHaveBeenCalledTimes(1)
	expect(
		db
			.prepare(
				"SELECT value FROM meta WHERE key = 'execute_health_last_success_at'",
			)
			.get(),
	).toEqual({ value: String(now + 1_000) })
	expect(
		db
			.prepare(
				"SELECT value FROM meta WHERE key = 'execute_health_last_synthetic_success_at'",
			)
			.get(),
	).toEqual({ value: String(now) })
})

test('a delayed provider response cannot replace a newer empty incident list', async () => {
	const { db, store } = createStore()
	const provider = delayFirstResponse('/incidents/unresolved.json', {
		incidents: [],
	})
	const old = store.runProbes(now - 60_000)
	await provider.started
	vi.setSystemTime(now + 1_000)
	await store.runProbes(now)
	provider.finish(
		Response.json({
			incidents: [{ id: 'old', name: 'Outage', components: [{ name: 'D1' }] }],
		}),
	)
	await old
	expect(
		db
			.prepare("SELECT value FROM meta WHERE key = 'provider_incidents_cache'")
			.get(),
	).toEqual({
		value: JSON.stringify({ fetchedAt: now + 1_000, incidents: [] }),
	})
})

function setupPackageCanary(evidence?: () => unknown, componentsStatus = 200) {
	const credential = 'fixture-credential'
	const { db, env, store } = createStore({
		STATUS_PACKAGE_EXECUTE_CANARY_TOKEN: 'fixture-token',
		STATUS_PACKAGE_CANARY_CREDENTIAL: credential,
		STATUS_PACKAGE_EXECUTE_API_ORIGIN: 'https://api.example.com',
	})
	const statusEnv = {
		...env,
		ASSETS: { fetch: vi.fn() },
		STATUS_STORE: {
			idFromName: () => ({}),
			get: () => store,
		} as unknown as StatusWorkerEnv['STATUS_STORE'],
	}
	const execute =
		vi.fn<
			(verify: (nonce?: string) => Promise<Response>) => Promise<Response>
		>()
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>(async (input, init) => {
			const url = new URL(String(input))
			switch (url.pathname) {
				case '/v1/execute': {
					const { params } = JSON.parse(String(init?.body))
					return execute((nonce = params.nonce) =>
						worker.fetch(
							new Request(params.verifierUrl, {
								method: 'POST',
								headers: {
									Authorization: `Bearer ${credential}`,
									'X-Canary-Nonce': nonce,
								},
							}) as Parameters<typeof worker.fetch>[0],
							statusEnv,
						),
					)
				}
				case '/health':
					return Response.json({ ok: true })
				case '/health/components':
					return Response.json(
						{
							ok: componentsStatus === 200,
							executeEvidence: evidence?.(),
							components: [
								...['app_db', 'kv', 'assets'].map((id) => ({ id, ok: true })),
								{ id: 'audit_db', ok: componentsStatus === 200 },
							],
						},
						{ status: componentsStatus },
					)
				case '/mcp':
					return new Response(null, {
						status: 401,
						headers: { 'WWW-Authenticate': 'Bearer' },
					})
				case '/__runtime/health':
					return Response.json({ status: 'ok' })
				default:
					return new Response(null, { status: 503 })
			}
		}),
	)
	return {
		db,
		execute,
		store,
		incidents: () =>
			db
				.prepare(
					"SELECT component FROM incidents WHERE component = 'package_execution'",
				)
				.all(),
		pages: () =>
			db
				.prepare(
					"SELECT DISTINCT id FROM ops_pages WHERE id LIKE 'probe:package_execution:%'",
				)
				.all(),
		samples: () =>
			db
				.prepare(
					"SELECT ok, detail, uptime_failed FROM samples WHERE component = 'package_execution' ORDER BY checked_at",
				)
				.all(),
		failed: () => dailyFailed(db, 'package_execution', '2026-10-12'),
	}
}

test('an older tick waiting for canary verification cannot overwrite a newer outcome', async () => {
	const canary = setupPackageCanary()
	const fetchProbe = globalThis.fetch
	const app = vi.fn(async () =>
		Response.json({ ok: false, commitSha: 'b'.repeat(40) }),
	)
	app.mockResolvedValueOnce(
		Response.json({ ok: true, commitSha: 'a'.repeat(40) }),
	)
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>(async (input, init) =>
			String(input) === 'https://kody.codes/health'
				? app()
				: fetchProbe(input, init),
		),
	)
	const started = Promise.withResolvers<void>()
	const resume = Promise.withResolvers<void>()
	const verified: Array<number> = []
	canary.execute.mockImplementation(async (verify) => {
		if (canary.execute.mock.calls.length === 1) {
			started.resolve()
			await resume.promise
		}
		verified.push((await verify()).status)
		throw new DOMException('fixture timeout', 'TimeoutError')
	})
	const older = canary.store.runProbes(now - 60_000)
	await started.promise
	const duplicate = canary.store.runProbes(now - 60_000)
	vi.setSystemTime(now + 1_000)
	await canary.store.runProbes(now)
	resume.resolve()
	await Promise.all([older, duplicate])
	expect(verified).toEqual([200, 200])
	expect(canary.samples()).toHaveLength(1)
	expect(
		canary.db.prepare('SELECT nonce FROM package_canary_attempts').all(),
	).toEqual([])
	expect(
		canary.db
			.prepare("SELECT value FROM meta WHERE key = 'production_commit_sha'")
			.get(),
	).toEqual({ value: 'b'.repeat(40) })
	expect(
		canary.db
			.prepare(
				"SELECT consecutive_failures FROM component_state WHERE component = 'app'",
			)
			.get(),
	).toEqual({ consecutive_failures: 1 })
})

async function runThroughCallbackWindow(
	store: StatusStore,
	callback?: { at: number; response: Promise<Response> },
) {
	const scheduled = Promise.withResolvers<void>()
	const setTimer = globalThis.setTimeout
	const timer = vi
		.spyOn(globalThis, 'setTimeout')
		.mockImplementation((fn, ms, ...args) => {
			if (ms === 32_000) scheduled.resolve()
			return setTimer(fn, ms, ...args)
		})
	try {
		const run = store.runProbes()
		await Promise.race([scheduled.promise, run])
		if (callback) {
			await vi.advanceTimersByTimeAsync(callback.at)
			expect((await callback.response).status).toBe(200)
		}
		await vi.advanceTimersByTimeAsync(32_000 - (callback?.at ?? 0))
		await run
	} finally {
		timer.mockRestore()
	}
}

test('verified executions survive repeated probe timeouts and cancellation without public downtime', async () => {
	vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
	vi.setSystemTime(now)
	const canary = setupPackageCanary()
	const callbackAt = 14_000
	const lateCallback = Promise.withResolvers<Response>()
	canary.execute
		.mockImplementationOnce(async (verify) => {
			setTimeout(() => lateCallback.resolve(verify()), callbackAt)
			throw new DOMException('fixture cancellation', 'AbortError')
		})
		.mockImplementation(async (verify) => {
			expect((await verify()).status).toBe(200)
			throw new DOMException('fixture timeout', 'TimeoutError')
		})
	await runThroughCallbackWindow(canary.store, {
		at: callbackAt,
		response: lateCallback.promise,
	})
	expect(
		canary.db
			.prepare(
				"SELECT consecutive_failures, consecutive_successes FROM component_state WHERE component = 'package_execution'",
			)
			.get(),
	).toEqual({ consecutive_failures: 0, consecutive_successes: 1 })
	for (let tick = 1; tick <= 3; tick++) {
		vi.setSystemTime(now + tick * 60_000)
		await canary.store.runProbes()
	}
	expect(canary.incidents()).toEqual([])
	expect(canary.pages()).toEqual([])
	expect(canary.failed()).toBe(0)
	expect(canary.samples()).toEqual([
		{
			ok: 0,
			detail: 'Package execution probe was canceled.',
			uptime_failed: 0,
		},
		...Array.from({ length: 3 }, () => ({
			ok: 0,
			detail: 'Package execution probe timed out.',
			uptime_failed: 0,
		})),
	])
})

test.each(['rejected execution', 'transport outage'])(
	'%s opens an incident only after three corroborating checks',
	async (failure) => {
		vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
		const canary = setupPackageCanary()
		canary.execute.mockImplementation(async (verify) => {
			expect((await verify('a'.repeat(32))).status).toBe(200)
			if (failure === 'transport outage')
				throw new TypeError('fixture transport failure')
			return Response.json({ isError: true })
		})
		for (let tick = 0; tick < 3; tick++) {
			vi.setSystemTime(now + tick * 60_000)
			await runThroughCallbackWindow(canary.store)
			if (tick < 2) {
				expect(canary.incidents()).toEqual([])
				expect(canary.pages()).toEqual([])
				expect(canary.failed()).toBe(0)
			}
		}
		expect(canary.incidents()).toEqual([{ component: 'package_execution' }])
		expect(canary.pages()).toHaveLength(1)
		expect(canary.failed()).toBe(1)
	},
)

function d1CanaryFailure() {
	return Response.json({
		isError: true,
		structuredContent: {
			error: 'D1_ERROR: D1 DB is overloaded.',
			executionFailure: {
				started: true,
				safe_to_retry: false,
				kind: 'd1_transient',
			},
		},
	})
}

test.each([
	['absent', (): undefined => undefined],
	[
		'an unmarked legacy heartbeat',
		() => ({
			lastSuccessAt: new Date().toISOString(),
			lastPlatformFailureAt: null,
		}),
	],
	[
		'stale',
		() => ({
			lastSuccessAt: new Date(Date.now() - 180_000).toISOString(),
			lastSuccessIsLive: true,
			lastPlatformFailureAt: null,
		}),
	],
	[
		'from the future',
		() => ({
			lastSuccessAt: new Date(Date.now() + 1_000).toISOString(),
			lastSuccessIsLive: true,
			lastPlatformFailureAt: null,
		}),
	],
	[
		'with a newer platform failure',
		() => ({
			lastSuccessAt: new Date(Date.now() - 10_000).toISOString(),
			lastSuccessIsLive: true,
			lastPlatformFailureAt: new Date().toISOString(),
		}),
	],
	[
		'with a platform failure close enough to hide a newer coalesced failure',
		() => ({
			lastSuccessAt: new Date(Date.now() - 10_000).toISOString(),
			lastSuccessIsLive: true,
			lastPlatformFailureAt: new Date(Date.now() - 30_000).toISOString(),
		}),
	],
	[
		'without a platform failure reading',
		() => ({
			lastSuccessAt: new Date().toISOString(),
			lastSuccessIsLive: true,
		}),
	],
	[
		'unreadable',
		() => {
			throw new Error('evidence read failed')
		},
	],
] as const)(
	'canary failures still open and page when live evidence is %s',
	async (_case, evidence) => {
		vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
		const canary = setupPackageCanary(evidence)
		canary.execute.mockImplementation(async () => d1CanaryFailure())
		for (let tick = 0; tick < 3; tick++) {
			vi.setSystemTime(now + tick * 60_000)
			await runThroughCallbackWindow(canary.store)
		}
		expect(canary.incidents()).toEqual([{ component: 'package_execution' }])
		expect(canary.pages()).toHaveLength(1)
		expect(canary.failed()).toBe(1)
		expect(canary.samples()).toEqual([
			{
				ok: 0,
				detail: 'Package execution check failed: D1 DB is overloaded.',
				uptime_failed: 0,
			},
			{
				ok: 0,
				detail: 'Package execution check failed: D1 DB is overloaded.',
				uptime_failed: 0,
			},
			{
				ok: 0,
				detail: 'Package execution check failed: D1 DB is overloaded.',
				uptime_failed: 1,
			},
		])
	},
)

test('a parseable 503 health report can corroborate working execute', async () => {
	vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
	vi.setSystemTime(now)
	const canary = setupPackageCanary(
		() => ({
			lastSuccessAt: new Date(now).toISOString(),
			lastSuccessIsLive: true,
			lastPlatformFailureAt: null,
		}),
		503,
	)
	canary.execute.mockImplementation(async () => d1CanaryFailure())
	await runThroughCallbackWindow(canary.store)
	expect(canary.samples()).toEqual([
		{
			ok: 0,
			detail:
				'Package execution check failed: D1 DB is overloaded. Recent live execute success contradicted this check.',
			uptime_failed: 0,
		},
	])
})

test('live successes break a failure streak but never recover an open package incident', async () => {
	vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
	let live = false
	const canary = setupPackageCanary(() =>
		live
			? {
					lastSuccessAt: new Date(Date.now() - 5_000).toISOString(),
					lastSuccessIsLive: true,
					lastPlatformFailureAt: new Date(Date.now() - 50_000).toISOString(),
				}
			: undefined,
	)
	canary.execute.mockImplementation(async () => d1CanaryFailure())
	for (let tick = 0; tick < 8; tick++) {
		live = tick === 2 || tick === 3 || tick === 7
		vi.setSystemTime(now + tick * 60_000)
		await runThroughCallbackWindow(canary.store)
		if (tick < 6) {
			expect(canary.incidents()).toEqual([])
			expect(canary.pages()).toEqual([])
			expect(canary.failed()).toBe(0)
		}
	}
	const open = () =>
		canary.db
			.prepare(
				"SELECT resolved_at FROM incidents WHERE component = 'package_execution'",
			)
			.get()
	expect(open()).toEqual({ resolved_at: null })
	expect(canary.pages()).toHaveLength(1)
	expect(canary.failed()).toBe(1)
	for (const index of [2, 3, 7]) {
		expect(canary.samples()[index]).toEqual({
			ok: 0,
			detail:
				'Package execution check failed: D1 DB is overloaded. Recent live execute success contradicted this check.',
			uptime_failed: 0,
		})
	}
	canary.execute.mockImplementation(async (verify) =>
		Response.json({
			isError: false,
			structuredContent: { result: await (await verify()).text() },
		}),
	)
	vi.setSystemTime(now + 8 * 60_000)
	await canary.store.runProbes()
	expect(open()).toEqual({ resolved_at: null })
	vi.setSystemTime(now + 9 * 60_000)
	await canary.store.runProbes()
	expect(open()).toEqual({ resolved_at: now + 9 * 60_000 })
	expect(canary.failed()).toBe(1)
})

test('deleting a package incident after sample expiry removes its exact failures on a shared UTC day', async () => {
	vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
	const { db, execute, store } = setupPackageCanary()
	for (const start of ['2026-10-12T15:00:00Z', '2026-10-12T23:56:00Z']) {
		const startedAt = Date.parse(start)
		execute.mockImplementation(async () => Response.json({ isError: true }))
		for (let tick = 0; tick < 4; tick++) {
			vi.setSystemTime(startedAt + tick * 60_000)
			await runThroughCallbackWindow(store)
		}
		execute.mockImplementation(async (verify) => {
			await verify()
			throw new DOMException('fixture timeout', 'TimeoutError')
		})
		for (let tick = 4; tick < 6; tick++) {
			vi.setSystemTime(startedAt + tick * 60_000)
			await store.runProbes()
		}
	}
	const incidents = db
		.prepare(
			"SELECT id FROM incidents WHERE component = 'package_execution' ORDER BY started_at",
		)
		.all() as Array<{ id: number }>
	expect(incidents).toHaveLength(2)
	expect(dailyFailed(db, 'package_execution', '2026-10-12')).toBe(4)

	vi.setSystemTime(Date.parse('2026-10-14T02:00:00Z'))
	await store.runProbes()
	expect(
		db
			.prepare(
				"SELECT COUNT(*) AS n FROM samples WHERE component = 'package_execution'",
			)
			.get(),
	).toEqual({ n: 1 })

	expect((await store.deleteIncident(incidents[1]!.id)).ok).toBe(true)
	expect(dailyFailed(db, 'package_execution', '2026-10-12')).toBe(2)
})
