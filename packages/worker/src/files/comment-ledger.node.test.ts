import { expect, test } from 'vitest'
import { CommentLedger } from './comment-ledger.ts'
import type {
	CollaborationActor,
	CommentCommand,
} from '#universal/file-collaboration.ts'
function fixture() {
	let data = new Map<string, unknown>()
	let alarm: number | null = null
	const storage = {
		async getAlarm() {
			return alarm
		},
		async setAlarm(at: number) {
			alarm = at
		},
		async delete(key: string | Array<string>) {
			if (Array.isArray(key)) return key.filter((k) => data.delete(k)).length
			return data.delete(key)
		},
		async get(key: string) {
			return structuredClone(data.get(key))
		},
		async put(key: string | Record<string, unknown>, value?: unknown) {
			if (typeof key === 'string') data.set(key, structuredClone(value))
			else
				for (const [k, v] of Object.entries(key))
					data.set(k, structuredClone(v))
		},
		async list(options: {
			prefix: string
			limit?: number
			startAfter?: string
			reverse?: boolean
		}) {
			return new Map(
				[...data]
					.filter(
						([key]) =>
							key.startsWith(options.prefix) &&
							(!options.startAfter || key > options.startAfter),
					)
					.sort(([a], [b]) =>
						options.reverse ? b.localeCompare(a) : a.localeCompare(b),
					)
					.slice(0, options.limit),
			)
		},
		async transaction<T>(
			run: (tx: ConstructorParameters<typeof CommentLedger>[0]) => Promise<T>,
		) {
			const before = structuredClone(data)
			const beforeAlarm = alarm
			try {
				return await run(
					storage as unknown as ConstructorParameters<typeof CommentLedger>[0],
				)
			} catch (e) {
				data = before
				alarm = beforeAlarm
				throw e
			}
		},
	}
	const ledger = new CommentLedger(
		storage as unknown as ConstructorParameters<typeof CommentLedger>[0],
	)
	const actor: CollaborationActor = {
		id: 'alice',
		personId: 'alice',
		name: 'Alice',
		kind: 'person',
		profileId: null,
		runId: null,
	}
	const fileId = crypto.randomUUID(),
		revisionId = crypto.randomUUID(),
		threadId = crypto.randomUUID(),
		commentId = crypto.randomUUID()
	const access = { read: true, write: false, comment: true, manage: false }
	const run = (command: CommentCommand, who = actor, permissions = access) =>
		ledger.command({
			command,
			actor: who,
			access: permissions,
			fileId,
			revisionId,
			sequence: 0,
		})
	const create: CommentCommand = {
		kind: 'create',
		operationId: crypto.randomUUID(),
		threadId,
		commentId,
		anchor: { kind: 'file' },
		body: 'Please review',
	}
	return { ledger, storage, actor, run, create, threadId, commentId, access }
}
test('comment retries are idempotent and cannot reuse an operation id with another body', async () => {
	const f = fixture()
	await f.run(f.create)
	expect(await f.run(f.create)).toMatchObject({ replayed: true })
	expect((await f.ledger.list()).comments).toHaveLength(1)
	await expect(f.run({ ...f.create, body: 'Different' })).rejects.toThrow(
		'already used',
	)
})
test('comment-only access supports replies and resolution, while read-only access cannot mutate', async () => {
	const f = fixture()
	await f.run(f.create)
	await f.run({
		kind: 'reply',
		operationId: crypto.randomUUID(),
		threadId: f.threadId,
		commentId: crypto.randomUUID(),
		body: 'Reviewed',
	})
	await f.run({
		kind: 'resolve',
		operationId: crypto.randomUUID(),
		threadId: f.threadId,
		expectedVersion: 0,
		resolved: true,
	})
	expect((await f.ledger.list()).threads[0]?.resolvedBy?.id).toBe('alice')
	await expect(
		f.run({ ...f.create, operationId: crypto.randomUUID() }, f.actor, {
			...f.access,
			comment: false,
		}),
	).rejects.toThrow('access')
})
test('agent identity is distinct from its operator and stale moderation cannot overwrite a newer change', async () => {
	const f = fixture()
	await f.run(f.create)
	const agent = { ...f.actor, id: 'agent', kind: 'agent' as const }
	await expect(
		f.run(
			{
				kind: 'edit',
				operationId: crypto.randomUUID(),
				commentId: f.commentId,
				expectedVersion: 0,
				body: 'Changed',
			},
			agent,
		),
	).rejects.toThrow('author')
	await f.run({
		kind: 'edit',
		operationId: crypto.randomUUID(),
		commentId: f.commentId,
		expectedVersion: 0,
		body: 'Changed',
	})
	await expect(
		f.run({
			kind: 'remove',
			operationId: crypto.randomUUID(),
			commentId: f.commentId,
			expectedVersion: 0,
		}),
	).rejects.toThrow('changed')
	expect((await f.ledger.list()).comments[0]?.body).toBe('Changed')
})

test('mention notifications are durable and read receipts do not enqueue notifications', async () => {
	const f = fixture()
	await f.run({ ...f.create, kind: 'create', body: '@bob please review' })
	await f.ledger.deliverNotifications(async (name) =>
		name === 'bob' ? 'bob' : null,
	)
	expect(await f.ledger.notifications('alice')).toEqual([])
	const notifications = await f.ledger.notifications('bob')
	expect(notifications).toHaveLength(1)
	expect(notifications[0]?.read).toBe(false)
	await f.run(
		{
			kind: 'read',
			operationId: crypto.randomUUID(),
			threadId: f.threadId,
			sequence: 1,
		},
		{ ...f.actor, id: 'bob', personId: 'bob' },
	)
	expect((await f.ledger.notifications('bob'))[0]?.read).toBe(true)
	await f.ledger.deliverNotifications(async () => 'bob')
	expect(await f.ledger.notifications('bob')).toHaveLength(1)
})

test('comment outbox wakes an idle room and retries a failed mention exactly once', async () => {
	const f = fixture()
	expect(await f.storage.getAlarm()).toBeNull()
	await f.run({ ...f.create, operationId: 'a', body: '@bob review' })
	await f.run({
		kind: 'reply',
		operationId: 'b',
		commentId: crypto.randomUUID(),
		threadId: f.threadId,
		body: '@carol hello',
	})
	expect(await f.storage.getAlarm()).not.toBeNull()
	await expect(
		f.ledger.deliverNotifications(async () => {
			throw new Error('lookup unavailable')
		}),
	).rejects.toThrow('lookup unavailable')
	expect(await f.ledger.notifications('bob')).toEqual([])
	expect((await f.storage.list({ prefix: 'notification-outbox:' })).size).toBe(
		2,
	)
	expect(await f.ledger.deliverNotifications(async (name) => name)).toBe(true)
	expect(await f.ledger.notifications('carol')).toHaveLength(1)
	expect(await f.ledger.notifications('bob')).toEqual([])
	expect(await f.ledger.deliverNotifications(async (name) => name)).toBe(false)
	await f.ledger.deliverNotifications(async (name) => name)
	expect(await f.ledger.notifications('bob')).toHaveLength(1)
	expect(await f.ledger.notifications('carol')).toHaveLength(1)
})

test('legacy notification migration yields after one page and resumes after a restart', async () => {
	const f = fixture()
	for (let sequence = 1; sequence <= 205; sequence++) {
		const id = crypto.randomUUID()
		await f.storage.put(`notification:bob:${id}`, {
			id,
			sequence,
			actor: f.actor,
			threadId: f.threadId,
			createdAt: '2026-01-01T00:00:00.000Z',
			read: false,
		})
	}
	const remaining = async () =>
		(await f.storage.list({ prefix: 'notification:' })).size
	await f.ledger.notifications('bob')
	expect(await remaining()).toBe(105)
	expect(await f.storage.getAlarm()).not.toBeNull()
	const restarted = new CommentLedger(
		f.storage as unknown as ConstructorParameters<typeof CommentLedger>[0],
	)
	await restarted.deliverNotifications(async () => null)
	expect(await remaining()).toBe(5)
	await restarted.deliverNotifications(async () => null)
	expect(await remaining()).toBe(0)
	const page = await restarted.notifications('bob')
	expect(page).toHaveLength(100)
	expect(page[0]?.sequence).toBe(205)
	expect(page.at(-1)?.sequence).toBe(106)
})

test('the newest 100 notifications survive migration, independent of operation IDs', async () => {
	const f = fixture()
	const legacy = {
		threadId: f.threadId,
		actor: f.actor,
		createdAt: '2026-01-01T00:00:00.000Z',
		read: false,
	}
	for (let sequence = 1; sequence <= 101; sequence++) {
		const id = String(sequence).padStart(3, '0')
		await f.storage.put(`notification:bob:${id}`, { ...legacy, id, sequence })
	}
	await f.storage.put('notification:bob:agent:writer:agent-event', {
		...legacy,
		id: 'agent-event',
		sequence: 102,
	})
	await f.storage.put('sequence', 102)
	await f.storage.put(`comment-read:bob:${f.threadId}`, 100)
	await f.run({ ...f.create, body: '@bob review' })
	await f.ledger.deliverNotifications(async () => 'bob')
	const page = await f.ledger.notifications('bob')
	expect(page).toHaveLength(100)
	expect(page[0]).toMatchObject({
		id: f.create.operationId,
		sequence: 103,
		read: false,
	})
	expect(page[1]).toMatchObject({ sequence: 101, read: false })
	expect(page.at(-1)).toMatchObject({ sequence: 3, read: true })
	expect(await f.ledger.notifications('bob:agent:writer')).toMatchObject([
		{ id: 'agent-event' },
	])
	expect((await f.storage.list({ prefix: 'notification:' })).size).toBe(0)
	expect(await f.ledger.notifications('bob')).toEqual(page)
})

test('deep discussions page every reply and send exact edits outside the first page', async () => {
	const f = fixture()
	await f.run(f.create)
	for (let i = 0; i < 105; i++)
		await f.run({
			kind: 'reply',
			operationId: crypto.randomUUID(),
			threadId: f.threadId,
			commentId: crypto.randomUUID(),
			body: `Reply ${i}`,
		})
	const initial = await f.ledger.list()
	expect(initial.comments).toHaveLength(50)
	let cursor = initial.commentCursors[f.threadId]
	const comments = [...initial.comments]
	while (cursor) {
		const page = await f.ledger.listComments(f.threadId, cursor)
		comments.push(...page.comments)
		cursor = page.nextCursor
	}
	expect(comments).toHaveLength(106)
	expect(new Set(comments.map((c) => c.id)).size).toBe(106)
	const last = comments.at(-1)!
	const command: CommentCommand = {
		kind: 'edit',
		operationId: crypto.randomUUID(),
		commentId: last.id,
		expectedVersion: 0,
		body: 'Revised deep reply',
	}
	expect((await f.run(command)).comment?.body).toBe('Revised deep reply')
	expect((await f.run(command)).comment?.body).toBe('Revised deep reply')
	await expect(
		f.ledger.listComments(f.threadId, 'comment-order:another-thread:'),
	).rejects.toThrow('cursor')
})

test('legacy discussions rebuild the chronological index across storage pages', async () => {
	const f = fixture()
	await f.run(f.create)
	await f.storage.delete('comment-index-version')
	for (const key of (await f.storage.list({ prefix: 'comment-order:' })).keys())
		await f.storage.delete(key)
	const reopened = new CommentLedger(
		f.storage as unknown as ConstructorParameters<typeof CommentLedger>[0],
	)
	expect((await reopened.listComments(f.threadId)).comments[0]?.id).toBe(
		f.commentId,
	)
})

test('suggestion acceptance shares its transaction with the document write', async () => {
	const f = fixture()
	const fileId = crypto.randomUUID()
	const revisionId = crypto.randomUUID()
	const blockId = crypto.randomUUID()
	const target = {
		kind: 'text' as const,
		blockId,
		start: '{}',
		end: '{}',
		quote: 'Friday',
		revisionId,
	}
	const input = {
		fileId,
		revisionId,
		actor: f.actor,
		access: f.access,
		sequence: 0,
	}
	await f.ledger.command({
		...input,
		command: {
			kind: 'suggest',
			operationId: crypto.randomUUID(),
			threadId: f.threadId,
			commentId: f.commentId,
			target,
			replacement: 'Monday',
			body: '',
		},
		resolveSuggestionAnchor: () => target,
	})
	const command = {
		kind: 'decide-suggestion' as const,
		operationId: crypto.randomUUID(),
		threadId: f.threadId,
		expectedVersion: 0,
		accept: true,
	}
	await expect(f.ledger.command({ ...input, command })).rejects.toThrow(
		'Write access',
	)
	const reviewer = { ...input, access: { ...input.access, write: true } }
	await expect(
		f.ledger.command({
			...reviewer,
			command,
			commitSuggestion: async (tx) => {
				await tx.put('room', 'Monday')
				throw new Error('Simulated write failure')
			},
		}),
	).rejects.toThrow('Simulated write failure')
	expect(await f.storage.get('room')).toBeUndefined()
	expect((await f.ledger.list()).threads[0]?.suggestion?.status).toBe('pending')
	const accepted = await f.ledger.command({
		...reviewer,
		command,
		commitSuggestion: (tx) => tx.put('room', 'Monday'),
	})
	expect(accepted.thread?.suggestion?.status).toBe('accepted')
	expect(await f.storage.get('room')).toBe('Monday')
	expect(await f.ledger.command({ ...reviewer, command })).toMatchObject({
		replayed: true,
	})

	const another = crypto.randomUUID()
	await f.ledger.command({
		...input,
		command: {
			kind: 'suggest',
			operationId: crypto.randomUUID(),
			threadId: another,
			commentId: crypto.randomUUID(),
			target,
			replacement: 'Tuesday',
			body: '',
		},
		resolveSuggestionAnchor: () => target,
	})
	const rejected = await f.ledger.command({
		...reviewer,
		command: {
			...command,
			threadId: another,
			operationId: crypto.randomUUID(),
			accept: false,
		},
		commitSuggestion: async () => {
			throw new Error('Reject must leave the document alone')
		},
	})
	expect(rejected.thread?.suggestion?.status).toBe('rejected')
	expect(await f.storage.get('room')).toBe('Monday')
})
