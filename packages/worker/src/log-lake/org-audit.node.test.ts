import { beforeEach, expect, test, vi } from 'vitest'
import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import { redactOrgAuditActorIdsForDeletedUser } from '#worker/orgs/org-audit.ts'
import {
	createAuditTestDb,
	createTestOrgAuditWriter,
} from '#worker/test-support/create-audit-db.ts'
import { logAutomaticOrgAuditEvent } from './org-audit.ts'
import { logLakeRecordProblem, type LogLakeRecord } from './record.ts'

const person = 'person-7f3c1d2e9a40'
const username = 'example-person'

beforeEach(() => resetIsolateState())

function setup(mode?: string, send?: () => Promise<void>) {
	const db = createAuditTestDb()
	const sent: Array<LogLakeRecord> = []
	const attempts = vi.fn(async (records: Array<LogLakeRecord>) => {
		await send?.()
		sent.push(...records)
	})
	const env = { LOG_LAKE_STREAM: { send: attempts }, LOG_LAKE_AUDIT_MODE: mode }
	return {
		db,
		env,
		sent,
		attempts,
		// The org is the person's own, with the same id, as older ones have.
		log: (overrides: Record<string, unknown> = {}) =>
			logAutomaticOrgAuditEvent(env, {
				db,
				orgId: person,
				action: 'credential.resolve',
				result: 'success',
				actorUserId: person,
				actorUsername: username,
				credentialKind: 'oauth',
				credentialId: `grant:${person}:1`,
				resourceType: 'secret',
				resourceId: 'secret-1',
				ipHash: 'hashed-address',
				details: { use: 'fetch', viewer: person },
				...overrides,
			}),
		rows: async () =>
			(
				await db
					.prepare(`SELECT * FROM org_audit_events`)
					.all<Record<string, unknown>>()
			).results,
		links: async () =>
			(
				await db
					.prepare(`SELECT * FROM log_subject_links`)
					.all<{ subject_id: string; log_id: string | null }>()
			).results,
	}
}

test.each([undefined, 'off', 'everything'])(
	'mode %s writes AUDIT_DB only',
	async (mode) => {
		const { log, rows, links, attempts } = setup(mode)
		await log()
		expect(await rows()).toHaveLength(1)
		expect(await links()).toEqual([])
		expect(attempts).not.toHaveBeenCalled()
	},
)

test('a mode without a stream writes AUDIT_DB only', async () => {
	const { db, rows } = setup()
	await logAutomaticOrgAuditEvent(
		{ LOG_LAKE_AUDIT_MODE: 'primary' },
		{ db, orgId: person, action: 'mcp.call', result: 'success' },
	)
	expect(await rows()).toHaveLength(1)
})

test('mirror stores the same event in both, and the lake copy names no one', async () => {
	const { log, rows, links, sent } = setup('mirror')
	await log()
	const [row] = await rows()
	const [link] = await links()
	expect(sent).toEqual([
		{
			event_id: row!['id'],
			occurred_at: row!['created_at'],
			schema_version: 1,
			kind: 'org_audit',
			action: 'credential.resolve',
			result: 'success',
			org_log_id: link!.log_id,
			actor_log_id: link!.log_id,
			credential_kind: 'oauth',
			credential_id: `grant:${link!.log_id}:1`,
			resource_type: 'secret',
			resource_id: 'secret-1',
			details: JSON.stringify({ use: 'fetch', viewer: link!.log_id }),
		},
	])
	const stored = JSON.stringify(sent)
	expect(stored).not.toContain(person)
	expect(stored).not.toContain(username)
	expect(stored).not.toContain('hashed-address')
})

test('mirror keeps the AUDIT_DB row when the lake is down', async () => {
	const { log, rows, attempts } = setup('mirror', async () => {
		throw new Error('stream unavailable')
	})
	await log()
	expect(await rows()).toHaveLength(1)
	expect(attempts).toHaveBeenCalledTimes(3)
})

test('primary writes the lake only, and AUDIT_DB when the lake refuses', async () => {
	const healthy = setup('primary')
	await healthy.log()
	expect(healthy.sent).toHaveLength(1)
	expect(await healthy.rows()).toEqual([])

	const down = setup('primary', async () => {
		throw new Error('stream unavailable')
	})
	await down.log({ id: 'event-1' })
	expect(await down.rows()).toMatchObject([
		{ id: 'event-1', actor_user_id: person },
	])
})

test('a retry after a lost answer reuses the event id', async () => {
	let calls = 0
	const { log, attempts, rows } = setup('primary', async () => {
		calls += 1
		if (calls === 1) throw new Error('answer lost')
	})
	await log()
	expect(attempts).toHaveBeenCalledTimes(2)
	expect(attempts.mock.calls[0]![0][0]!.event_id).toBe(
		attempts.mock.calls[1]![0][0]!.event_id,
	)
	expect(await rows()).toEqual([])
})

test('a record the pipeline would silently drop goes to AUDIT_DB instead', async () => {
	const { log, rows, attempts } = setup('primary')
	await log({ createdAt: 'yesterday' })
	await log({ details: { text: 'x'.repeat(300_000) } })
	expect(attempts).not.toHaveBeenCalled()
	expect(await rows()).toHaveLength(2)
})

test('concurrent first events share one log id', async () => {
	const { log, links, sent } = setup('primary')
	await Promise.all([log(), log(), log()])
	expect(await links()).toHaveLength(1)
	expect(new Set(sent.map((record) => record.actor_log_id)).size).toBe(1)
})

test('deleting an account removes the link, and a late event cannot restore it', async () => {
	const { db, log, links, sent } = setup('primary')
	await log()
	const { appDb } = createTestOrgAuditWriter({ db })
	await redactOrgAuditActorIdsForDeletedUser({
		env: { APP_DB: appDb, AUDIT_DB: db } as Env,
		userId: person,
	})
	const marker = [
		{
			subject_id: expect.stringMatching(/^deleted:[0-9a-f]{64}$/),
			log_id: null,
		},
	]
	expect(await links()).toMatchObject(marker)
	// A late event in another isolate, which has nothing cached.
	resetIsolateState()
	await log()
	expect(await links()).toMatchObject(marker)
	expect(sent[1]!.actor_log_id).toBe('log_deleted')
	expect(JSON.stringify(sent[1])).not.toContain(person)
})

test('record checks match the stream schema', () => {
	const valid: LogLakeRecord = {
		event_id: 'event-1',
		occurred_at: '2026-12-30T00:00:00.000Z',
		schema_version: 1,
		kind: 'org_audit',
		action: 'mcp.call',
		result: 'success',
	}
	const problem = (change: Record<string, unknown>) =>
		logLakeRecordProblem({ ...valid, ...change } as LogLakeRecord)
	expect(problem({})).toBeNull()
	expect(problem({ event_id: '' })).toBe('missing:event_id')
	expect(problem({ action: undefined })).toBe('missing:action')
	expect(problem({ schema_version: 1.5 })).toBe('invalid:schema_version')
	expect(problem({ details: { a: 1 } })).toBe('invalid:details')
	expect(problem({ occurred_at: '2026-12-30' })).toBe('invalid:occurred_at')
	expect(problem({ actor_user_id: 'someone' })).toBe('unknown:actor_user_id')
})
