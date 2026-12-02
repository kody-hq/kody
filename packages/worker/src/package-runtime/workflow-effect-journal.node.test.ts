import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	bindWorkflowEffectRun,
	countWorkflowStepEffects,
	isWorkflowEffectRequest,
	journaledWorkflowEffectFetch,
	markWorkflowEffectUnreplayable,
	pruneExpiredWorkflowEffects,
	readWorkflowEffectScopeForRun,
	workflowEffectBodyMaxBytes,
	WorkflowEffectReplayError,
	type WorkflowEffectScope,
} from './workflow-effect-journal.ts'

const userId = 'user-effects' as OwnerId

function createDb() {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(
		readFileSync(
			new URL(
				'../../migrations/0325-workflow-effect-journal.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	return createD1FromSqlite(sqlite)
}

function scope(attempt: number): WorkflowEffectScope {
	return { userId, workflowId: 'wf-1', step: 'run step', attempt }
}

function post(body = '{"text":"hello"}') {
	return new Request('https://chat.example.test/messages', {
		method: 'POST',
		body,
	})
}

function upstream(response: () => Response) {
	const calls: Array<Request> = []
	return {
		calls,
		perform: async (request: Request) => {
			calls.push(request)
			return response()
		},
	}
}

test('a retried step replays a recorded write instead of sending it again', async () => {
	const db = createDb()
	const service = upstream(
		() =>
			new Response('{"id":"msg-1"}', {
				status: 201,
				headers: { 'content-type': 'application/json' },
			}),
	)
	const first = await journaledWorkflowEffectFetch({
		db,
		scope: scope(1),
		request: post(),
		perform: service.perform,
	})
	expect(first.status).toBe(201)
	expect(await first.text()).toBe('{"id":"msg-1"}')
	expect(first.headers.get('kody-effect-replayed')).toBeNull()

	const replayed = await journaledWorkflowEffectFetch({
		db,
		scope: scope(2),
		request: post(),
		perform: service.perform,
	})
	expect(service.calls).toHaveLength(1)
	expect(replayed.status).toBe(201)
	expect(replayed.headers.get('content-type')).toBe('application/json')
	expect(replayed.headers.get('kody-effect-replayed')).toBe('recorded')
	expect(await replayed.json()).toEqual({ id: 'msg-1' })
	expect(
		await countWorkflowStepEffects({
			db,
			userId,
			workflowId: 'wf-1',
			step: 'run step',
		}),
	).toBe(1)
})

test('writes are keyed by call ordinal within the step', async () => {
	const db = createDb()
	let next = 0
	const service = upstream(() => new Response(`reply-${++next}`))
	const request = (path: string) =>
		new Request(`https://chat.example.test/${path}`, { method: 'POST' })
	for (const attempt of [1, 2]) {
		const replies = []
		for (const path of ['a', 'b']) {
			const response = await journaledWorkflowEffectFetch({
				db,
				scope: scope(attempt),
				request: request(path),
				perform: service.perform,
			})
			replies.push(await response.text())
		}
		expect(replies).toEqual(['reply-1', 'reply-2'])
	}
	expect(service.calls.map((call) => new URL(call.url).pathname)).toEqual([
		'/a',
		'/b',
	])
})

test('a retry that sends a different write at the same position is refused', async () => {
	const db = createDb()
	const service = upstream(() => new Response('ok'))
	await journaledWorkflowEffectFetch({
		db,
		scope: scope(1),
		request: post(),
		perform: service.perform,
	})
	await expect(
		journaledWorkflowEffectFetch({
			db,
			scope: scope(2),
			request: new Request('https://other.example.test/messages', {
				method: 'POST',
			}),
			perform: service.perform,
		}),
	).rejects.toBeInstanceOf(WorkflowEffectReplayError)
	expect(service.calls).toHaveLength(1)
})

test('a write whose outcome was never recorded is not sent again', async () => {
	const db = createDb()
	const service = upstream(() => new Response('ok'))
	await journaledWorkflowEffectFetch({
		db,
		scope: scope(1),
		request: post(),
		perform: service.perform,
	})
	await db.prepare(`UPDATE workflow_effect_journal SET state = 'pending'`).run()
	await expect(
		journaledWorkflowEffectFetch({
			db,
			scope: scope(2),
			request: post(),
			perform: service.perform,
		}),
	).rejects.toThrow(/may have gone through/)
	expect(service.calls).toHaveLength(1)
})

test('a write that never reached the service, or got 429 or 5xx, is sent again', async () => {
	const db = createDb()
	let calls = 0
	const perform = async () => {
		calls += 1
		if (calls === 1) throw new Error('connection reset')
		if (calls === 2) return new Response('busy', { status: 503 })
		return new Response('done', { status: 200 })
	}
	await expect(
		journaledWorkflowEffectFetch({
			db,
			scope: scope(1),
			request: post(),
			perform,
		}),
	).rejects.toThrow('connection reset')
	const busy = await journaledWorkflowEffectFetch({
		db,
		scope: scope(2),
		request: post(),
		perform,
	})
	expect(busy.status).toBe(503)
	expect(
		await countWorkflowStepEffects({
			db,
			userId,
			workflowId: 'wf-1',
			step: 'run step',
		}),
	).toBe(0)
	const done = await journaledWorkflowEffectFetch({
		db,
		scope: scope(3),
		request: post(),
		perform,
	})
	expect(await done.text()).toBe('done')
	expect(calls).toBe(3)
})

test('a response bound to one attempt is not journaled', async () => {
	const db = createDb()
	const { calls, perform } = upstream(() =>
		markWorkflowEffectUnreplayable(
			new Response('{"access_token":"sealed"}', { status: 200 }),
		),
	)
	await journaledWorkflowEffectFetch({
		db,
		scope: scope(1),
		request: post(),
		perform,
	})
	await journaledWorkflowEffectFetch({
		db,
		scope: scope(2),
		request: post(),
		perform,
	})
	expect(calls).toHaveLength(2)
	expect(
		await countWorkflowStepEffects({
			db,
			userId,
			workflowId: 'wf-1',
			step: 'run step',
		}),
	).toBe(0)
})

test('a large or streaming response passes through and replays without its body', async () => {
	const db = createDb()
	const big = 'x'.repeat(workflowEffectBodyMaxBytes + 10)
	const service = upstream(
		() =>
			new Response(
				new ReadableStream({
					start(controller) {
						const bytes = new TextEncoder().encode(big)
						for (let offset = 0; offset < bytes.length; offset += 65536) {
							controller.enqueue(bytes.slice(offset, offset + 65536))
						}
						controller.close()
					},
				}),
				{ status: 200, headers: { 'x-upstream': 'yes' } },
			),
	)
	const first = await journaledWorkflowEffectFetch({
		db,
		scope: scope(1),
		request: post(),
		perform: service.perform,
	})
	expect((await first.text()).length).toBe(big.length)
	const replayed = await journaledWorkflowEffectFetch({
		db,
		scope: scope(2),
		request: post(),
		perform: service.perform,
	})
	expect(service.calls).toHaveLength(1)
	expect(replayed.status).toBe(200)
	expect(replayed.headers.get('x-upstream')).toBe('yes')
	expect(replayed.headers.get('kody-effect-replayed')).toBe('body-omitted')
	expect(await replayed.text()).toBe('')
})

test('effects are classified by method with an explicit kody-effect marker', () => {
	const request = (method: string, marker?: string) =>
		new Request('https://api.example.test/', {
			method,
			headers: marker ? { 'kody-effect': marker } : {},
		})
	expect(isWorkflowEffectRequest(request('GET'))).toBe(false)
	expect(isWorkflowEffectRequest(request('HEAD'))).toBe(false)
	expect(isWorkflowEffectRequest(request('POST'))).toBe(true)
	expect(isWorkflowEffectRequest(request('DELETE'))).toBe(true)
	expect(isWorkflowEffectRequest(request('POST', 'none'))).toBe(false)
	expect(isWorkflowEffectRequest(request('GET', 'write'))).toBe(true)
})

test('the marker header is not sent upstream', async () => {
	const db = createDb()
	const service = upstream(() => new Response('ok'))
	await journaledWorkflowEffectFetch({
		db,
		scope: scope(1),
		request: new Request('https://api.example.test/', {
			headers: { 'kody-effect': 'write' },
		}),
		perform: service.perform,
	})
	expect(service.calls[0]?.headers.has('kody-effect')).toBe(false)
})

test('an execution-context run journals under the step attempt that routed it', async () => {
	const db = createDb()
	await bindWorkflowEffectRun({ db, scope: scope(2), runId: 'run-ctx' })
	expect(
		await readWorkflowEffectScopeForRun({ db, userId, runId: 'run-ctx' }),
	).toEqual(scope(2))
	expect(
		await readWorkflowEffectScopeForRun({
			db,
			userId: 'someone-else' as OwnerId,
			runId: 'run-ctx',
		}),
	).toBeNull()
	const service = upstream(() => new Response('ok'))
	await journaledWorkflowEffectFetch({
		db,
		scope: scope(2),
		request: post(),
		perform: service.perform,
	})
	const row = await db
		.prepare('SELECT ordinal, attempt FROM workflow_effect_journal')
		.first<{ ordinal: number; attempt: number }>()
	expect(row).toEqual({ ordinal: 0, attempt: 2 })
})

test('scheduled retention deletes expired journal rows', async () => {
	const db = createDb()
	const service = upstream(() => new Response('ok'))
	await journaledWorkflowEffectFetch({
		db,
		scope: scope(1),
		request: post(),
		perform: service.perform,
		now: () => new Date('2026-01-01T00:00:00.000Z'),
	})
	const prune = (
		table: 'workflow_effect_journal' | 'workflow_effect_attempts',
		now: string,
	) =>
		pruneExpiredWorkflowEffects({
			db,
			table,
			now: new Date(now),
			batchSize: 100,
		})
	expect(
		await prune('workflow_effect_journal', '2026-01-07T00:00:00.000Z'),
	).toBe(0)
	expect(
		await prune('workflow_effect_journal', '2026-01-08T00:00:00.000Z'),
	).toBe(1)
	expect(
		await prune('workflow_effect_attempts', '2026-01-08T00:00:00.000Z'),
	).toBe(1)
})
