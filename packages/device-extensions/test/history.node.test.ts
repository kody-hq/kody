import assert from 'node:assert/strict'
import { afterAll, beforeEach, test } from 'vitest'
import { fixture } from './fixture.ts'
import { appleTime } from '../src/catalog/imessage/filters.ts'
import * as read from '../src/catalog/imessage/read.ts'
const f = fixture()
const { db, add, device } = f
const latest = (input: unknown = {}) => read.latest(device, input)
const search = (input: unknown = {}) => read.search(device, input)
const messages = (input: unknown = {}) => read.messages(device, input)
const context = (input: unknown = {}) => read.context(device, input)
const conversations = (input: unknown = {}) => read.conversations(device, input)
const status = (input: unknown = {}) => read.status(device, input)
const t = 780000000000000000n
const person = 'Jamie Reed'
beforeEach(() => {
	f.override('')
	db.exec(
		'DELETE FROM message; DELETE FROM chat_message_join; DELETE FROM message_attachment_join;',
	)
})
afterAll(() => f.close())

test('contact lookups require a single selector and never prompt by default', async () => {
	const contacts = (input: unknown) => read.contacts(device, input)
	await assert.rejects(contacts({}), /exactly one/)
	await assert.rejects(
		contacts({ query: person, handle: '+15555550123' }),
		/exactly one/,
	)
	await assert.rejects(contacts({ handle: 'Jamie' }), /phone number/)
	await assert.rejects(contacts({ query: person, requestAccess: 1 }), /boolean/)
	const match = await contacts({ handle: '+15555550123' })
	assert.equal(match.contacts[0]?.name, person)
	assert.equal(match.ambiguous, false)
	f.override(`function contactsAccess(){return {authorization:'not-determined',readable:false,issue:'Approval needed'};}
	function fetchContacts(){throw Error('Unexpected prompt');}`)
	await assert.rejects(contacts({ query: person }), /CONTACTS_ACCESS_REQUIRED/)
	await assert.rejects(
		contacts({ query: person, requestAccess: true }),
		/Unexpected prompt/,
	)
})

test("latest resolves a contact's phone and email together and reads the latest incoming text", async () => {
	add(1, 'first', t)
	const answer = add(3, 'meet at eight', t + 10n, 3)
	add(1, 'history that arrived late', t - 100n)
	add(1, 'outgoing', t + 20n, 0, { outgoing: true })
	add(1, 'tapback', t + 30n, 1, { reaction: 2001 })
	add(2, 'group', t + 35n)
	add(4, 'one remaining group member', t + 40n)
	add(3, 'removed', t + 50n, 3, { retracted: true })
	const page = await latest({ person })
	assert.deepEqual(page.resolution, {
		status: 'resolved',
		name: person,
		addressCount: 2,
	})
	assert.deepEqual(
		page.messages.map((m) => m.id),
		[answer],
	)
	assert.equal(page.messages[0]?.senderName, person)
	assert.equal(page.messages[0]?.service, 'RCS')
	assert.equal(page.messages[0]?.kind, 'direct')
	assert.equal(page.hasMore, true)
	assert.equal(
		(await latest({ person, fromMe: true })).messages[0]?.text,
		'outgoing',
	)
	assert.equal(
		(await latest({ person, includeReactions: true })).messages[0]?.isReaction,
		true,
	)
	assert.equal(
		(await latest({ person, service: 'iMessage' })).messages[0]?.text,
		'first',
	)
})
test('latest cursors accept explicit defaults while keeping the original filters', async () => {
	add(1, 'first', t)
	add(1, 'second', t + 1n)
	const query = { chatId: 1, hasAttachments: false }
	const defaults = { fromMe: false, includeReactions: false }
	const { nextCursor: cursor } = await latest(query)
	assert.ok(cursor)
	assert.equal((await latest({ ...query, ...defaults })).nextCursor, cursor)
	for (const options of [
		{ fromMe: false },
		{ includeReactions: false },
		defaults,
	]) {
		const page = await latest({ ...query, ...options, cursor })
		assert.equal(page.messages[0]?.text, 'first')
	}
	await assert.rejects(
		latest({ ...query, fromMe: true, cursor }),
		/cursor does not match/,
	)
})

test('matching a person in a group checks the sender, not just membership', async () => {
	add(2, 'the number is 7', t)
	add(2, 'the number is 8', t + 100n, 2)
	add(2, 'the number is 9', t + 150n, 0)
	const result = await latest({
		person: '+15555550123',
		scope: 'group',
		query: 'number',
		limit: 5,
	})
	assert.deepEqual(
		result.messages.map((m) => m.text),
		['the number is 7'],
	)
	assert.equal((await latest({ person: '+15555550123' })).messages.length, 0)
	assert.equal(
		(await latest({ chatId: 2 })).messages[0]?.text,
		'the number is 9',
	)
})
test('group history finds a former sender without including other replies or changing membership', async () => {
	// Chat 4 still has Jamie, but no longer lists the other participant.
	const former = 'another@example.invalid'
	const earlier = add(4, 'note from a former member', t, 2)
	add(4, 'note from a current member', t + 1n)
	add(4, 'note from me', t + 2n, 0, { outgoing: true })
	add(4, 'note with no sender', t + 3n, 0)
	add(5, 'note with a mismatched sender in a direct chat', t + 4n, 2)
	const filters = { person: former, scope: 'group' }
	assert.equal((await latest(filters)).messages[0]?.id, earlier)
	assert.deepEqual(
		(await search({ ...filters, scope: 'all', query: 'note' })).messages.map(
			(m) => m.id,
		),
		[earlier],
	)
	assert.deepEqual(
		(await messages({ ...filters, chatId: 4 })).messages.map((m) => m.id),
		[earlier],
	)
	assert.deepEqual((await latest({ person: former })).messages, [])
	assert.deepEqual((await latest({ ...filters, fromMe: true })).messages, [])
	assert.deepEqual(
		(await conversations(filters)).conversations.map((c) => c.id),
		[2],
	)
})
test('no match, limited access, multiple contacts or a shared number never broaden a read', async () => {
	add(1, 'sensitive', t)
	for (const [patch, outcome] of [
		['fixtureContacts=[];', 'not-found'],
		[
			'fixtureContacts[0].phoneNumbers=[];fixtureContacts[0].emailAddresses=[];',
			'no-address',
		],
		["fixtureContacts.push({id:'2',name:'Jamie Park'});", 'ambiguous'],
		["function resolveHandle(){return [{id:'1'},{id:'2'}];}", 'ambiguous'],
		[
			"function contactsAccess(){return {readable:false,authorization:'denied'};}",
			'contacts-unavailable',
		],
	]) {
		f.override(
			patch + "\nfunction query(){throw Error('No database access expected');}",
		)
		const result = await search({ person, query: 'sensitive' })
		assert.equal(result.resolution?.status, outcome)
		assert.equal(result.scanned, 0)
		assert.equal(result.messages.length, 0)
		assert.equal(result.hasMore, false)
	}
	f.override(
		"function contactsAccess(){return {readable:false,authorization:'denied'};}",
	)
	const byNumber = await latest({ person: '+1 (555) 555-0123' })
	assert.equal(byNumber.messages[0]?.senderName, null)
	assert.equal(byNumber.messages[0]?.text, 'sensitive')
})
test('orders by nanoseconds and then ID, preserves a snapshot through ties and late sync', async () => {
	add(1, 'A', t)
	add(1, 'B', t + 1n)
	add(1, 'C', t + 1n)
	add(1, 'D', t - 1n)
	const page = await messages({ chatId: 1, limit: 1 })
	assert.equal(page.messages[0]?.text, 'C')
	assert.equal(page.order, 'newest-first')
	add(1, 'inserted during paging', t)
	const next = await messages({ chatId: 1, cursor: page.nextCursor! })
	assert.deepEqual(
		next.messages.map((m) => m.text),
		['B', 'A', 'D'],
	)
	assert.equal(next.hasMore, false)
	assert.equal(
		(await messages({ chatId: 1, beforeMessageId: page.nextBeforeMessageId! }))
			.messages[0]?.text,
		'B',
	)
	assert.equal(
		(await messages({ chatId: 1, order: 'stored' })).messages[0]?.text,
		'inserted during paging',
	)
})
test('conversation activity order, scope and unread filtering stay stable when a new message arrives', async () => {
	add(1, 'unread', t + 80n)
	add(2, 'unread', t + 70n, 2)
	add(5, 'sent', t + 60n, 0, { outgoing: true })
	add(3, 'read', t + 50n, 3, { read: true })
	const first = await conversations({ limit: 1 })
	assert.equal(first.conversations[0]?.id, 1)
	assert.equal(first.conversations[0]?.unreadCount, 1)
	assert.equal(first.conversations[0]?.contactName, person)
	assert.ok(first.conversations[0]?.lastMessageAt)
	add(5, 'late', t + 90n)
	const next = await conversations({ cursor: first.nextCursor! })
	assert.deepEqual(
		next.conversations.map((c) => c.id),
		[2, 5, 3, 4],
	)
	const unread = await conversations({ unreadOnly: true, scope: 'direct' })
	assert.deepEqual(
		unread.conversations.map((c) => c.id),
		[5, 1],
	)
	assert.deepEqual(
		(await conversations({ person })).conversations.map((c) => c.id),
		[1, 3],
	)
	assert.deepEqual(
		(
			await conversations({ person, scope: 'group', title: 'dinner' })
		).conversations.map((c) => c.id),
		[2],
	)
	assert.equal(
		(await conversations({ title: 'former' })).conversations[0]?.contactName,
		null,
	)
})
test('a bounded search continues past empty pages and surfaces late matches in a long text', async () => {
	add(1, 'x'.repeat(9000) + ' MAGIC inside a long message', t)
	add(1, 'skip', t + 10n)
	const first = await search({ person, scanLimit: 1, query: 'magic' })
	assert.equal(first.messages.length, 0)
	assert.ok(first.nextCursor)
	const page = await search({
		person,
		query: 'magic',
		cursor: first.nextCursor!,
		scanLimit: 1,
	})
	assert.equal(page.messages[0]?.text.length, 8000)
	assert.match(page.messages[0]?.matchSnippet ?? '', /MAGIC/)
	assert.equal(page.hasMore, false)
})
test('nearby context is chronological, bounded, and stays in the selected chat', async () => {
	add(1, 'a', t)
	add(1, 'b', t + 1n)
	const id = add(1, 'c', t + 2n)
	add(1, 'd', t + 2n)
	add(1, 'e', t + 3n)
	add(2, 'other', t + 2n)
	const page = await context({ chatId: 1, messageId: id, earlier: 1, later: 1 })
	assert.deepEqual(
		page.messages.map((m) => m.text),
		['b', 'c', 'd'],
	)
	assert.equal(page.hasEarlier, true)
	assert.equal(page.hasLater, true)
	assert.equal(
		(await context({ chatId: 1, messageId: id, earlier: 0, later: 0 })).messages
			.length,
		1,
	)
	await assert.rejects(
		context({ chatId: 2, messageId: id }),
		/MESSAGE_NOT_FOUND/,
	)
	db.prepare('UPDATE message SET date_retracted=1 WHERE ROWID=?').run(id)
	await assert.rejects(
		context({ chatId: 1, messageId: id }),
		/MESSAGE_NOT_FOUND/,
	)
})
test('date ranges support mixed seconds and nanoseconds, exclude the upper bound and reject invalid dates', async () => {
	const start = '2026-01-01T00:00:00Z'
	const ns = BigInt(appleTime(start, 'start'))
	add(1, 'second', Number(ns / 1000000000n))
	add(1, 'one nanosecond', ns + 1n)
	add(1, 'two nanoseconds', ns + 2n)
	add(1, 'undated', null)
	const r = await messages({
		chatId: 1,
		after: '2025-12-31T17:00:00-07:00',
		before: '2026-01-01T00:00:00.000000002Z',
	})
	assert.deepEqual(
		r.messages.map((m) => m.text),
		['one nanosecond', 'second'],
	)
	assert.equal(r.messages[0]?.createdAt, '2026-01-01T00:00:00.000Z')
	for (const value of [
		'2026-02-30T12:00Z',
		'2026-03-01T24:00Z',
		'2026-01-01T12:00:00',
		'not a date',
	])
		await assert.rejects(latest({ person, after: value }), /timezone/)
})
test('incoming unread and attachment filters combine without changing the database', async () => {
	add(1, 'read', t + 2n, 1, { read: true, attachment: true })
	add(1, 'plain', t + 1n)
	add(1, 'file', t, 1, { attachment: true })
	const before = db.prepare('SELECT total_changes() AS n').get()
	const opts = { chatId: 1, unreadOnly: true, hasAttachments: true }
	const a = await messages(opts)
	const b = await messages(opts)
	assert.equal(a.messages.length, 1)
	assert.equal(a.messages[0]?.text, 'file')
	assert.equal(a.messages[0]?.isRead, false)
	assert.deepEqual(a, b)
	assert.deepEqual(before, db.prepare('SELECT total_changes() AS n').get())
})
test('invalid filters cannot turn into a broader request', async () => {
	await assert.rejects(latest({}), /person or chatId/)
	await assert.rejects(latest({ person: 'nobody@' }), /phone number/)
	await assert.rejects(
		latest({ person, fromMe: true, unreadOnly: true }),
		/incoming/,
	)
	await assert.rejects(search({ query: 'x', cursor: 'bogus' }), /cursor/)
	await assert.rejects(
		conversations({ person, participant: 'name@example.invalid' }),
		/person or participant/,
	)
	await assert.rejects(
		messages({ chatId: 1, cursor: 'time:1:2:3', beforeMessageId: 1 }),
		/cursor/,
	)
	await assert.rejects(
		context({ chatId: 1, messageId: 1, earlier: -1 }),
		/earlier/,
	)
})
test('status separates Contacts, database and Automation and returns no message data', async () => {
	add(1, 'fixture only', t)
	const result = await status({})
	assert.equal(result.automation, 'not-determined')
	assert.equal(result.readable, true)
	assert.equal(result.runner, 'desktop')
	assert.equal(result.contacts.readable, true)
	assert.ok(!JSON.stringify(result).includes('fixture only'))
	f.override(
		"function runnerInfo(){return 'cli-service';} function task(){return {code:1,stderr:'Operation not permitted'};}",
	)
	const denied = await status({})
	assert.equal(denied.readable, false)
	assert.match(denied.issue!, /Node/)
})

test('continuations can change page size but cannot drop a person, change chats, switch exports or alter a query', async () => {
	add(1, 'meet tomorrow', t)
	add(1, 'meet today', t + 100n)
	const start = await search({ person, query: 'meet', limit: 1 })
	const cursor = start.nextCursor!
	f.override("function query(){throw Error('No database query expected');}")
	await assert.rejects(
		read.search(
			{ ...device, contextId: 'second-mac' },
			{ cursor, person, query: 'meet' },
		),
		/original filters/,
	)
	await assert.rejects(search({ cursor, query: 'meet' }), /original filters/)
	await assert.rejects(
		search({ cursor, person, query: 'different' }),
		/original filters/,
	)
	await assert.rejects(
		latest({ person, query: 'meet', cursor }),
		/original filters/,
	)
	await assert.rejects(
		search({ cursor, person, query: 'meet', chatId: 2 }),
		/original filters/,
	)
	f.override('')
	const next = await search({
		cursor,
		person,
		query: 'meet',
		limit: 10,
		scanLimit: 10,
	})
	assert.deepEqual(
		next.messages.map((m) => m.text),
		['meet tomorrow'],
	)
})

test('the last speaker excludes reactions, service events and retracted messages', async () => {
	db.exec(
		'ALTER TABLE message ADD COLUMN item_type INTEGER DEFAULT 0; ALTER TABLE message ADD COLUMN is_system_message INTEGER DEFAULT 0;',
	)
	db.exec(
		'INSERT INTO message(guid,text,date,handle_id,is_from_me,is_read,associated_message_type,date_retracted,item_type,is_system_message) VALUES ' +
			"('a','other',100,1,0,1,0,0,0,0),('b','tap',120,1,1,0,2001,0,0,0),('c','me',150,1,1,1,0,0,0,0)," +
			"('d','group name',160,1,0,0,0,0,1,0),('e','system',170,1,0,0,0,0,0,1),('f','unsent',180,1,0,0,0,1,0,0);" +
			'INSERT INTO chat_message_join VALUES (1,1),(1,2),(2,3),(2,4),(2,5),(2,6)',
	)
	const incoming = await conversations({ lastFromMe: false })
	assert.deepEqual(
		incoming.conversations.map((c) => [c.id, c.lastMessageId, c.lastFromMe]),
		[[1, 1, false]],
	)
	const outgoing = await conversations({ lastFromMe: true })
	assert.deepEqual(
		outgoing.conversations.map((c) => [c.id, c.lastMessageId, c.unreadCount]),
		[[2, 3, 0]],
	)
	assert.deepEqual(
		(await messages({ chatId: 2 })).messages.map((m) => m.text),
		['me'],
	)
	await assert.rejects(conversations({ lastFromMe: 0 }), /boolean/)
})
