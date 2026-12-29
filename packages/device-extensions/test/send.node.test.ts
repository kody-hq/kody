import assert from 'node:assert/strict'
import { afterAll, beforeEach, test, vi, afterEach } from 'vitest'
import { fixture } from './fixture.ts'
import {
	draft,
	validateDraft as validate,
} from '../src/catalog/imessage/review.ts'
import {
	send as deliver,
	receipt as readReceipt,
} from '../src/catalog/imessage/send.ts'
import type {
	MessageDraft,
	SendReceipt,
} from '../src/catalog/imessage/types.ts'
import type {
	DeviceCommand,
	DeviceExtensionHost,
	CommandResult,
} from '../src/contract.ts'
const f = fixture()
const calls: Array<DeviceCommand> = []
let fail: 'start' | 'end' | 'none' = 'none'
let host: (spec: DeviceCommand) => CommandResult | Promise<CommandResult> =
	f.host
const device: DeviceExtensionHost = {
	...f.device,
	command: async (spec) => {
		calls.push(spec)
		return host(spec)
	},
	claim: async (id) => {
		if (fail === 'start') throw new Error('Storage unavailable')
		return f.device.claim(id)
	},
	finish: async (id, state) => {
		if (fail === 'end') throw new Error('Storage unavailable')
		return f.device.finish(id, state)
	},
}
const prepare = (input: unknown) => draft(device, input)
const send = (input: unknown) => deliver(device, input)
const receipt = (input: unknown) => readReceipt(device, input)
const validateDraft = (input: unknown) => validate(device, input)
afterEach(() => {
	vi.useRealTimers()
})
beforeEach(() => {
	f.override('')
	calls.length = 0
	fail = 'none'
	host = f.host
	f.receipts.clear()
	f.db.exec(
		'DELETE FROM message; DELETE FROM chat_message_join; DELETE FROM chat_handle_join;' +
			'INSERT INTO chat_handle_join VALUES (1,1),(2,1),(2,2),(3,3),(4,1),(5,4);',
	)
})
afterAll(() => {
	f.close()
})

const text = 'Private "fixture" 💬\nPlease keep this spacing.  '
const target = { recipient: '+15555550123' }
const direct = () => prepare({ target, text })
const confirm = async (draft: MessageDraft) =>
	(await send({ draft, confirmSend: true })) as SendReceipt
const t = 780000000000000000n
function accepted(sql: string) {
	// Writes only to the fixture database. The real AppleScript and
	// AppKit source strings are physically absent from the JXA test program.
	return (
		"function automate(p) {var r=task('/usr/bin/sqlite3',[database()]," +
		JSON.stringify(sql) +
		");if(r.code)throw Error('Fixture insert failed');return {code:0,stdout:'submitted',stderr:''};}"
	)
}
function row(
	chat = 1,
	body = text,
	opts: { out?: number; handle?: number } = {},
) {
	return (
		"INSERT INTO message(guid,text,date,is_from_me,handle_id) VALUES ('" +
		crypto.randomUUID() +
		"','" +
		body.replaceAll("'", "''") +
		"',780000000000000010," +
		(opts.out ?? 1) +
		',' +
		(opts.handle ?? 0) +
		');' +
		'INSERT INTO chat_message_join VALUES (' +
		chat +
		',(SELECT MAX(ROWID) FROM message));'
	)
}

test('new-recipient drafts and previews never run a host command or claim a send', async () => {
	fail = 'start'
	const draft = await direct()
	assert.equal(draft.text, text)
	assert.equal(draft.thread, null)
	assert.notEqual(draft.draftId, (await direct()).draftId)
	assert.ok(Date.parse(draft.expiresAt) - Date.now() > 29 * 60 * 1000)
	assert.deepEqual(await send({ draft }), { draft, dryRun: true, sent: false })
	await assert.rejects(confirm({ ...draft, reviewOnMac: true }), /changed/)
	await assert.rejects(
		confirm({ ...draft, draftId: crypto.randomUUID() }),
		/changed/,
	)
	await assert.rejects(
		confirm({ ...draft, target: { recipient: '+15555550124' } }),
		/changed/,
	)
	await assert.rejects(
		confirm({ ...draft, expiresAt: new Date().toISOString() }),
		/changed/,
	)
	await assert.rejects(prepare({ target, text: '\udfff' }), /Unicode/)
	await assert.rejects(prepare({ target, text, reviewOnMac: 1 }), /boolean/)
	await assert.rejects(
		prepare({ target, text, service: 'SMS' }),
		/existing chatId/,
	)
	await assert.rejects(
		prepare({ target, text, service: 'RCS' }),
		/existing chatId/,
	)
	assert.equal(calls.length, 0)
})

test('expired drafts stop before any claim or command', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	const draft = await direct()
	vi.advanceTimersByTime(30 * 60 * 1000)
	await assert.rejects(confirm(draft), /expired/)
	assert.equal(calls.length, 0)
	assert.equal((await receipt({ draftId: draft.draftId })).status, 'not-found')
})

test('chat drafts bind exact participants, service and last message without passing the body to the lookup', async () => {
	const id = f.add(2, 'group question', t)
	const d = await prepare({
		target: { chatId: 2, expectedLastMessageId: id },
		text,
	})
	assert.equal(calls.length, 1)
	assert.ok(!calls[0]?.stdin.includes('Private'))
	assert.deepEqual(d.thread?.participants, [
		'+15555550123',
		'another@example.invalid',
	])
	assert.equal(d.thread?.kind, 'group')
	assert.equal(d.thread?.lastMessageId, id)
	assert.deepEqual(await send({ draft: d, confirmSend: false }), {
		dryRun: true,
		sent: false,
		draft: d,
	})
	await assert.rejects(
		confirm({
			...d,
			thread: {
				...d.thread!,
				participants: ['other@x.invalid', 'new@x.invalid'],
			},
		}),
		/changed/,
	)
	assert.equal(calls.length, 1)
	for (const [chatId, service] of [
		[3, 'RCS'],
		[5, 'SMS'],
	] as const) {
		const reply = await prepare({ target: { chatId }, service, text })
		assert.deepEqual(await validateDraft(reply), reply)
		await assert.rejects(
			validateDraft({ ...reply, service: 'iMessage' }),
			/changed/,
		)
		await assert.rejects(prepare({ target: { chatId }, text }), /service/)
	}
	await assert.rejects(prepare({ target: { chatId: 4 }, text }), /participants/)
	await assert.rejects(
		prepare({ target: { chatId: 1, expectedLastMessageId: id }, text }),
		/changed/,
	)
	await assert.rejects(prepare({ target: { chatId: 99 }, text }), /service/)
})

test('a reply is blocked if the conversation changes or a participant leaves', async () => {
	f.add(2, 'question', t)
	const old = await prepare({ target: { chatId: 2 }, text })
	f.add(2, 'answered', t + 1n, 2)
	const result = await confirm(old)
	assert.equal(result.status, 'blocked')
	assert.match((result as { issue: string }).issue, /changed/)
	const current = await prepare({ target: { chatId: 2 }, text })
	f.db.exec(
		'UPDATE chat_handle_join SET handle_id=4 WHERE chat_id=2 AND handle_id=2',
	)
	const changed = await confirm(current)
	assert.equal(changed.status, 'blocked')
	assert.match((changed as { issue: string }).issue, /changed/)
})

test('optional review cancellation and automation denial stop before automation', async () => {
	f.override('function reviewOnMac(){return false;}')
	const d = await prepare({ target, text, reviewOnMac: true })
	assert.equal((await confirm(d)).status, 'cancelled')
	assert.equal((await confirm(d)).duplicate, true)
	assert.equal(calls.length, 1)
	assert.equal((await receipt({ draftId: d.draftId })).status, 'cancelled')
	f.override("function automationStatus(){return 'denied';}")
	const denied = await confirm(await direct())
	assert.equal(denied.status, 'blocked')
	assert.match((denied as { issue: string }).issue, /Automation/)
})

test('the thread is rechecked after a Mac approval', async () => {
	const d = await prepare({ target: { chatId: 1 }, text, reviewOnMac: true })
	f.override(
		"function reviewOnMac(){task('/usr/bin/sqlite3',[database()]," +
			JSON.stringify(row(1, 'changed', { out: 0, handle: 1 })) +
			');return true;}',
	)
	const result = await confirm(d)
	assert.equal(result.status, 'blocked')
	assert.match((result as { issue: string }).issue, /changed/)
})

test('outgoing verification checks the exact new row, target, service and text with a zero sender handle', async () => {
	f.add(1, text, t, 0, { outgoing: true })
	f.override(
		accepted(
			row(2) + row(1, 'wrong') + row(1, text, { out: 0, handle: 1 }) + row(1),
		),
	)
	const draft = await direct()
	const r = await confirm(draft)
	assert.equal(r.status, 'recorded')
	assert.equal(r.duplicate, false)
	if (r.duplicate || r.status !== 'recorded')
		throw Error('Expected a new recorded receipt')
	assert.equal(r.saved, true)
	assert.equal(r.chatId, 1)
	assert.equal(r.messageId, 5)
	assert.equal(r.remoteDeliveryConfirmed, false)
	assert.equal(r.retrySafe, false)
	const stored = [...f.receipts.entries()]

	assert.ok(!JSON.stringify(stored).includes('Private'))
	assert.ok(!JSON.stringify(stored).includes(target.recipient))
	assert.ok(!JSON.stringify(stored).includes(draft.digest))
	assert.deepEqual(calls[0]?.args, ['-l', 'JavaScript', '-'])
	assert.ok(calls[0]?.stdin.includes('Private'))
	const duplicate = await confirm(draft)
	assert.equal(duplicate.duplicate, true)
	assert.equal(duplicate.status, 'recorded')
	assert.equal(calls.length, 1)
	for (const [chatId, service] of [
		[5, 'SMS'],
		[3, 'RCS'],
		[2, 'iMessage'],
	] as const) {
		const chat = await prepare({ target: { chatId }, service, text })
		f.override(accepted(row(chatId)))
		assert.equal((await confirm(chat)).status, 'recorded')
	}
})

test('multiple matches, a script error, an unreadable response and a timeout are uncertain and cannot auto-replay', async () => {
	for (const fn of [
		() => {
			f.override(accepted(row(1) + row(1)))
			return f.host
		},
		() => {
			f.override(
				"function automate(){return {code:1,stderr:'not authorized -1743'};}",
			)
			return f.host
		},
		() => () => ({ exitCode: 0, stdout: 'broken' }),
		() => () => ({ exitCode: 0, stdout: '{"ok":true,"result":{}}' }),
		() => () => ({ exitCode: null, stdout: '', timedOut: true }),
		() => () => {
			throw Error('connection lost')
		},
	]) {
		host = fn()
		const d = await direct()
		const count = calls.length
		assert.equal((await confirm(d)).status, 'uncertain')
		assert.equal((await confirm(d)).duplicate, true)
		assert.equal((await receipt({ draftId: d.draftId })).status, 'uncertain')
		assert.equal(calls.length, count + 1)
	}
})

test('concurrent confirmations reserve exactly one attempt and expose pending until it finishes', async () => {
	const d = await direct()
	const started = Promise.withResolvers<void>()
	const done = Promise.withResolvers<void>()
	host = async () => {
		started.resolve()
		await done.promise
		return { exitCode: 1, stdout: '' }
	}
	const first = confirm(d)
	await started.promise
	const rest = await Promise.all(Array.from({ length: 10 }, () => confirm(d)))
	assert.ok(
		rest.every((r) => r.status === 'pending' && r.duplicate && !r.retrySafe),
	)
	assert.equal(calls.length, 1)
	done.resolve()
	assert.equal((await first).status, 'uncertain')
})

test('storage failure before claiming fails closed, failure after execution leaves the claim intact', async () => {
	const d = await direct()
	fail = 'start'
	await assert.rejects(confirm(d), /reserve/)
	assert.equal(calls.length, 0)
	fail = 'end'
	f.override(accepted(row(1)))
	const result = await confirm(d)
	assert.equal(result.status, 'recorded')
	assert.equal((result as { saved: boolean }).saved, false)
	fail = 'none'
	assert.equal((await confirm(d)).status, 'pending')
	assert.equal(calls.length, 1)
	f.receipts.clear()
	assert.equal((await receipt({ draftId: d.draftId })).status, 'not-found')
	await assert.rejects(receipt({ draftId: 'not valid' }), /draftId/)
})

test('a draft that expires during the last database check never reaches automation', async () => {
	f.override(
		'function ceiling(){Date.now = function(){return 9999999999999}; return 0;}',
	)
	const result = await confirm(await direct())
	assert.equal(result.status, 'blocked')
	assert.match((result as { issue: string }).issue, /expired/)
})

test('a changed target, ambiguous account or expiry in Messages blocks delivery', async () => {
	for (const tag of ['changed', 'account-unavailable', 'expired']) {
		f.override(
			"function automate(){return {code:0,stdout:'" + tag + "',stderr:''};}",
		)
		const res = await confirm(await direct())
		assert.equal(res.status, 'blocked')
		assert.equal(res.retrySafe, false)
	}
})
