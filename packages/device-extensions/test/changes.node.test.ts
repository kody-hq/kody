import assert from 'node:assert/strict'
import { afterAll, beforeEach, test } from 'vitest'
import { fixture } from './fixture.ts'
import { changes as readChanges } from '../src/catalog/imessage/changes.ts'
const f = fixture()
const changes = (input: unknown = {}) => readChanges(f.device, input)
const stamp = () => BigInt(Date.now() - 978307200000 + 1000) * 1000000n
beforeEach(() => {
	f.db.exec('DELETE FROM message; DELETE FROM chat_message_join;')
	f.override(
		"function contactsAccess(){throw Error('No contact resolution expected');} function readRows(){throw Error('No bodies expected');}",
	)
})
afterAll(() => f.close())

test('the first check skips history, later pages include only new incoming IDs and time', async () => {
	f.add(1, 'pre-existing', stamp())
	const start = await changes()
	assert.deepEqual(start.entries, [])
	f.add(1, 'outgoing', stamp(), 0, { outgoing: true })
	f.add(1, 'backfill', 640000000000000000n)
	f.add(1, 'removed', stamp(), 1, { retracted: true })
	f.add(1, 'reaction', stamp(), 1, { reaction: 3003 })
	const a = f.add(2, 'private', stamp())
	f.db.prepare('INSERT INTO chat_message_join VALUES (4,?)').run(a)
	const b = f.add(3, null, stamp(), 3, { attachment: true })
	const first = await changes({ cursor: start.nextCursor, limit: 1 })
	assert.equal(first.hasMore, true)
	assert.equal(first.entries[0]?.messageId, a)
	assert.equal(first.entries[0]?.chatId, 2)
	assert.deepEqual(Object.keys(first.entries[0] ?? {}).sort(), [
		'chatId',
		'createdAt',
		'messageId',
	])
	assert.ok(!JSON.stringify(first).includes('private'))
	assert.equal(first.dispatched, 0)
	const second = await changes({ cursor: first.nextCursor })
	assert.deepEqual(
		second.entries.map((e) => e.messageId),
		[b],
	)
	assert.equal(second.hasMore, false)
	assert.deepEqual((await changes({ cursor: second.nextCursor })).entries, [])
})
test('a changed library, a damaged cursor and invalid options cannot publish events', async () => {
	await assert.rejects(changes({ emit: true }), /cursor/)
	await assert.rejects(changes({ cursor: 'oops' }), /cursor/)
	await assert.rejects(changes({ limit: 51 }), /limit/)
	await assert.rejects(changes({ emit: 1 }), /boolean/)
	const { nextCursor: cursor } = await changes({})
	f.add(1, 'sensitive', stamp())
	await assert.rejects(
		readChanges({ ...f.device, contextId: 'second-mac' }, { cursor }),
		/library/,
	)
	const edited = cursor.replace(/:[a-f0-9]{64}$/, ':' + '0'.repeat(64))
	await assert.rejects(changes({ cursor: edited }), /library/)
	f.override("function libraryIdentity(){return 'other';}")
	await assert.rejects(changes({ cursor }), /library/)
})
