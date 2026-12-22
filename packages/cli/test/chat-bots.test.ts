import assert from 'node:assert/strict'
import { test } from 'node:test'
import { actor, chatApi, message, page, room } from './chat-api.js'

const marleyId = '0123456789abcdef0123456789abcdef'
const buildId = 'fedcba9876543210fedcba9876543210'

test('an agent can name itself on join, rename itself and rejoin without overwriting its name', async (t) => {
	const { run, calls } = chatApi(t, () => ({ room }))
	const rename = "李 O’Neil's e\u0301quipe_2.0-a"
	for (const args of [['--name', 'Marley'], ['--name', `  ${rename}  `], []]) {
		const result = await run(['join', room.id, ...args, '--json'])
		assert.equal(result.code, 0, result.stderr)
		assert.deepEqual(JSON.parse(result.stdout), { room })
	}
	assert.deepEqual(
		calls.map(({ operationId, params }) => [operationId, params]),
		[
			['chatJoin', { room_id: room.id, name: 'Marley' }],
			['chatJoin', { room_id: room.id, name: rename }],
			['chatJoin', { room_id: room.id }],
		],
	)
})

test('join validates the trimmed room name before calling the API', async (t) => {
	const { run, calls } = chatApi(t, () => ({ room }))
	const join = ['join', room.id, '--name']
	for (const name of [
		' ',
		'_bot',
		'\u0301bot',
		'@alex',
		'a\nb',
		'a\tb',
		'a🤖',
		'a'.repeat(41),
	]) {
		const result = await run([...join, name])
		assert.equal(result.code, 1, name)
		assert.match(result.stderr, /--name/)
	}
	assert.equal((await run(['read', room.id, '--name', 'Sam'])).code, 1)
	assert.equal(calls.length, 0)
	for (const name of ['7', '界'.repeat(40)]) {
		const result = await run([...join, ` ${name} `])
		assert.equal(result.code, 0, result.stderr)
		assert.equal(calls.at(-1)?.params.name, name)
	}
})

test('read distinguishes a bot handle from its owner and send binds only the requested bots', async (t) => {
	const text = '@alex, (@Marley) and @build-9. Please check @team/design.'
	const botMentions = [
		{ handle: 'marley', participant_id: marleyId },
		{ handle: 'build-9', participant_id: buildId },
	]
	const event = { ...message(17, text), botMentions }
	const snapshot = {
		...page([event], 17),
		participants: [
			{
				actor: { ...actor, id: marleyId, name: 'Marley' },
				botHandle: 'marley',
				online: true,
				stopped: false,
			},
		],
	}
	const { run, calls } = chatApi(t, ({ operationId }) =>
		operationId === 'chatRead'
			? { ...snapshot, trustedActorIds: ['private-id'] }
			: { event },
	)
	const read = await run(['read', room.id])
	assert.equal(read.code, 0, read.stderr)
	assert.match(
		read.stdout,
		/online.*agent @alex Marley.*0123456789abcdef.*bot @marley/,
	)
	assert.match(
		read.stdout,
		/#17.*participant_1.*mentions bot @marley.*0123456789abcdef/,
	)
	assert.doesNotMatch(read.stdout, /private-id/)
	const json = await run(['read', room.id, '--json'])
	assert.deepEqual(JSON.parse(json.stdout), snapshot)
	const sent = await run(
		[
			'send',
			room.id,
			'-',
			'--mention-bot',
			`marley=${marleyId}`,
			`--mention-bot=build-9=${buildId}`,
			'--thread',
			'12',
			'--json',
		],
		{ stdin: text + '\n' },
	)
	assert.equal(sent.code, 0, sent.stderr)
	assert.deepEqual(JSON.parse(sent.stdout), { event })
	assert.equal(calls[2]?.operationId, 'chatSend')
	assert.deepEqual(calls[2]?.params, {
		room_id: room.id,
		thread_id: 12,
		text,
		bot_mentions: botMentions,
	})
	const tail = await run(['tail', room.id, '--once', '--json'])
	assert.deepEqual(JSON.parse(tail.stdout), {
		roomId: room.id,
		cursor: 17,
		event,
	})
})

test('bot mentions require canonical handles, room actor IDs and whole mentions in the text', async (t) => {
	const { run, calls, token } = chatApi(t, () => ({}))
	const send = ['send', room.id]
	const bot = ['--mention-bot', `marley=${marleyId}`]
	for (const entry of [
		'marley',
		`@marley=${marleyId}`,
		`Marley=${marleyId}`,
		`ab=${marleyId}`,
		`${'a'.repeat(33)}=${marleyId}`,
		`bad--bot=${marleyId}`,
		`bad_bot=${marleyId}`,
		`marley=${marleyId.slice(1)}`,
		`marley=${marleyId.toUpperCase()}`,
		`marley=${marleyId}=`,
		`marley=${room.id}`,
	]) {
		const result = await run([...send, '@marley', '--mention-bot', entry])
		assert.equal(result.code, 1, entry)
		assert.match(result.stderr, /--mention-bot.*actor.id/)
	}
	for (const text of [
		'Marley',
		'hi@marley',
		'@marley-bot',
		'@team/marley',
		'[@marley](https://example.test)',
		'https://example.test/@marley',
	]) {
		const result = await run([...send, text, ...bot])
		assert.equal(result.code, 1, text)
		assert.match(result.stderr, /@handle.*message text/)
	}
	assert.equal((await run([...send, '--attachment', 'file', ...bot])).code, 1)
	assert.equal((await run(['join', room.id, ...bot])).code, 1)
	for (const extra of [
		`marley=${buildId}`,
		`build-9=${marleyId}`,
		`${token}=${buildId}`,
	]) {
		const result = await run([
			...send,
			'@marley @build-9',
			...bot,
			'--mention-bot',
			extra,
			'--json',
		])
		assert.equal(result.code, 1)
		assert.match(result.stderr, /--mention-bot #2/)
		assert.ok(!(result.stdout + result.stderr).includes(token))
	}
	assert.deepEqual(calls, [])
})

test('a message can bind up to eight bots without turning plain text into bindings', async (t) => {
	const { run, calls } = chatApi(t, () => ({ event: message(12) }))
	const handles = [
		'abc',
		'x'.repeat(32),
		'bot-3',
		'bot-4',
		'bot-5',
		'bot-6',
		'bot-7',
		'bot-8',
		'bot-9',
	]
	const flags = handles.flatMap((handle, index) => [
		'--mention-bot',
		`${handle}=${String(index).repeat(32)}`,
	])
	const text = handles.map((handle) => `@${handle}`).join(', ')
	const send = ['send', room.id, text]
	const refused = await run([...send, ...flags])
	assert.equal(refused.code, 1)
	assert.match(refused.stderr, /--mention-bot.*8/)
	assert.equal(calls.length, 0)
	const sent = await run([...send, ...flags.slice(0, -2)])
	assert.equal(sent.code, 0, sent.stderr)
	const mentions = calls[0]?.params.bot_mentions
	assert.ok(Array.isArray(mentions))
	assert.equal(mentions.length, 8)
	assert.equal((await run(send)).code, 0)
	assert.deepEqual(calls[1]?.params, { room_id: room.id, text })
})
