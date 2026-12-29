import { beforeEach, expect, test, vi } from 'vitest'
import {
	meterNamedWrites,
	meterSessionWrites,
	withWriteAttribution,
} from './write-scope.ts'

const record = vi.hoisted(() => vi.fn())
beforeEach(() => {
	record.mockClear()
})
vi.mock('./durable-object-rows.ts', () => ({
	recordDurableObjectRowsWritten: record,
}))

const env = { USAGE_EVENTS: {}, SENTRY_ENVIRONMENT: 'production' } as Env
function state(name: string) {
	return {
		id: { name },
		storage: {
			kv: { put() {} },
			sql: { exec: () => ({ rowsWritten: 5 }) },
		},
	} as unknown as DurableObjectState
}

test.each([
	['RunLog', 'org'],
	['UserMeter', 'org'],
	['Mailbox', 'org'],
	['RepoSessionIndex', 'org'],
	['McpClientHub', 'org'],
	['ChatRoom', 'org:chat:room:v1'],
	['FileStore', 'org:files:v1'],
	['FileRoom', 'org:file:item:v1'],
	['StorageRunner', '["org","bucket"]'],
	['PackageRealtimeSession', '["org","package"]'],
] as const)('%s charges the named owner', (doClass, name) => {
	meterNamedWrites(state(name), env, doClass).storage.sql.exec(
		'UPDATE t SET n=0',
	)
	expect(record).toHaveBeenCalledWith(
		expect.objectContaining({ doClass, userId: 'org', rowsWritten: 5 }),
	)
})

test('unknown owners, previews and objects without Analytics Engine are untouched', () => {
	const ctx = state('org')
	expect(
		meterNamedWrites(ctx, { ...env, SENTRY_ENVIRONMENT: 'preview' }, 'RunLog'),
	).toBe(ctx)
	expect(meterNamedWrites(ctx, {} as Env, 'RunLog')).toBe(ctx)
	for (const name of ['', 'bad', '["org","preview:id:db"]']) {
		const invalid = state(name)
		expect(meterNamedWrites(invalid, env, 'StorageRunner')).toBe(invalid)
	}
})

test.each(['ExecutionContextSessionV1', 'RepoSession', 'MCP'] as const)(
	'%s waits for a verified owner',
	(doClass) => {
		const scope = meterSessionWrites(state('opaque'), env, doClass)
		scope.ctx.storage.kv.put('key', 1)
		expect(record).not.toHaveBeenCalled()
		scope.bind('owner', 'person')
		expect(record).toHaveBeenCalledWith(
			expect.objectContaining({
				doClass,
				userId: 'owner',
				actorUserId: 'person',
				rowsWritten: 1,
			}),
		)
	},
)

test('shared chat cleanup keeps the room owner and drops the initiating viewer', async () => {
	const room = meterNamedWrites(state('team:chat:room:v1'), env, 'ChatRoom')
	await withWriteAttribution({ actorUserId: 'viewer' }, async () => {
		await withWriteAttribution({}, async () => {
			await Promise.resolve()
			room.storage.kv.put('shared', 1)
		})
		room.storage.kv.put('direct', 1)
	})
	expect(
		record.mock.calls.map(([event]) => [event.userId, event.actorUserId]),
	).toEqual([
		['team', undefined],
		['team', 'viewer'],
	])
})

test('concurrent writes keep distinct actors without changing the context owner', async () => {
	const scope = meterSessionWrites(
		state('opaque'),
		env,
		'ExecutionContextSessionV1',
	)
	scope.bind('owner')
	await Promise.all(
		['one', 'two'].map((actorUserId) =>
			withWriteAttribution({ actorUserId }, async () => {
				await Promise.resolve()
				scope.ctx.storage.kv.put('key', 1)
			}),
		),
	)
	expect(
		record.mock.calls.map(([event]) => [event.userId, event.actorUserId]),
	).toEqual([
		['owner', 'one'],
		['owner', 'two'],
	])
})
