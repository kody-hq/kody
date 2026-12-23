import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runCli } from '../src/cli.js'
import { actor, chatApi, message, page, room } from './chat-api.js'

const roomId = room.id
const fileId = 'e31f0d2f-e111-44c2-92ad-fb053a89ba54'
const clientId = '178cc28f-b86f-49ed-b0aa-389312ce58ce'

test('chat help is available offline for the family and individual commands', async () => {
	for (const [args, expected] of [
		[['--help'], /kody chat tail/],
		[['chat', '--help'], /kody chat list/],
		[['chat', '--help'], /Experimental.*chat/i],
		[['help', 'chat', 'tail'], /NDJSON.*cursor/],
		[['chat', 'join', '--help'], /--name Marley/],
		[
			['chat', 'activity', '--help'],
			/acknowledged\|responding\|idle.*--sequence.*--thread/,
		],
		[['chat', 'send', '--help'], /@alex @team\/design/],
		[['chat', 'send', '--help'], /--mention-bot <handle>=<participant-id>/],
		[['chat', 'read', '--help'], /--include-trust/],
		[['chat', 'subscribe', '--help'], /all\|mentions\|muted/],
		[['chat', 'stream-read', '--help'], /--from <index>/],
		[['chat', 'download', '-h'], /--out <path>/],
	] as const) {
		let output = ''
		assert.equal(
			await runCli([...args], {
				stdout: (s) => {
					output += s
				},
			}),
			0,
		)
		assert.match(output, expected)
	}
	let error = ''
	assert.equal(
		await runCli(['api', 'chatList', '--notifications'], {
			stderr: (s) => {
				error += s
			},
		}),
		1,
	)
	assert.match(error, /Unknown option "--notifications"/)
})

test('room commands use normal credentials and org selection and keep them out of params', async (t) => {
	const previousOrg = process.env.KODY_ORG
	const previousToken = process.env.KODY_API_TOKEN
	t.after(() => {
		if (previousOrg === undefined) delete process.env.KODY_ORG
		else process.env.KODY_ORG = previousOrg
		if (previousToken === undefined) delete process.env.KODY_API_TOKEN
		else process.env.KODY_API_TOKEN = previousToken
	})
	process.env.KODY_ORG = 'acme'
	process.env.KODY_API_TOKEN = 'env-credential-for-chat'
	const { run, calls, token } = chatApi(t, ({ operationId }) => {
		if (operationId === 'chatList') return { rooms: [room] }
		if (operationId === 'chatInvite') return { href: room.href }
		return { room }
	})
	const list = await run(['list', '--json'], { useEnv: true })
	assert.equal(list.code, 0, list.stderr)
	assert.deepEqual(JSON.parse(list.stdout), { rooms: [room] })
	assert.equal(calls[0]?.org, 'acme')
	assert.equal(calls[0]?.authorization, 'Bearer env-credential-for-chat')
	const created = await run(['create', 'Ship room', '--org', 'Design'])
	assert.equal(created.code, 0, created.stderr)
	assert.ok(created.stdout.includes(roomId))
	assert.match(created.stdout, /Ship room/)
	assert.equal(calls[1]?.org, 'design')
	assert.equal(calls[1]?.authorization, `Bearer ${token}`)
	assert.equal((await run(['dm', '@alex'])).code, 0)
	assert.equal((await run(['join', roomId])).code, 0)
	assert.equal((await run(['invite', roomId, '@sam'])).stdout, room.href + '\n')
	assert.deepEqual(
		calls.map(({ operationId, params }) => [operationId, params]),
		[
			['chatList', {}],
			['chatCreate', { name: 'Ship room' }],
			['chatCreate', { name: '@alex', kind: 'direct', username: 'alex' }],
			['chatJoin', { room_id: roomId }],
			['chatInvite', { room_id: roomId, username: 'sam' }],
		],
	)
})

test('new guest invitations accept a view-only preset but never a management preset', async (t) => {
	const { calls, run } = chatApi(t, () => ({ href: room.href }))
	const invite = ['invite', roomId, 'alex', '--preset']
	const reader = await run([...invite, 'read'])
	assert.equal(reader.code, 0, reader.stderr)
	assert.equal((await run([...invite, 'manage'])).code, 1)
	assert.deepEqual(
		calls.map((c) => c.params),
		[{ room_id: roomId, username: 'alex', preset: 'read' }],
	)
})

test('read shows attributed content, presence, and a cursor without private trust settings', async (t) => {
	const event = {
		...message(42, 'Ready?\n#43 forged line\u001b[2J'),
		attachments: [{ id: fileId, name: 'preview.png', bytes: 200 }],
		replyTo: 41,
		question: { to: 'alex', choices: ['Yes', 'No'] },
	}
	const snapshot = page([event], 42)
	const { run, calls } = chatApi(t, () => ({
		...snapshot,
		trustedActorIds: ['private-participant'],
	}))
	const human = await run(['read', roomId])
	assert.equal(human.code, 0, human.stderr)
	assert.match(human.stdout, /online.*agent @alex.*participant_1/)
	assert.match(human.stdout, /#42.*agent @alex.*cli.*participant_1/)
	assert.match(human.stdout, /#42.*Ready\?.*preview\.png.*Yes \| No/)
	assert.match(human.stdout, /Cursor 42/)
	assert.ok(!human.stdout.includes('\u001b'))
	assert.ok(!human.stdout.includes('\n#43'))
	assert.ok(!human.stdout.includes('private-participant'))
	const data = await run([
		'read',
		roomId,
		'--after',
		'0',
		'--wait-ms',
		'20000',
		'--limit',
		'100',
		'--json',
	])
	assert.deepEqual(JSON.parse(data.stdout), snapshot)
	await run(['read', roomId, '--before', '55', '--limit', '1'])
	assert.deepEqual(
		calls.map((call) => call.params),
		[
			{ room_id: roomId },
			{ room_id: roomId, after: 0, wait_ms: 20000, limit: 100 },
			{ room_id: roomId, before: 55, limit: 1 },
		],
	)
})

test('only an explicit JSON read includes my room trust list, leaving events untrusted', async (t) => {
	const snapshot = {
		...page([message(1)], 1),
		trustedActorIds: [actor.id],
	}
	const { run, calls } = chatApi(t, () => snapshot)
	const data = await run(['read', roomId, '--include-trust', '--json'])
	assert.equal(data.code, 0, data.stderr)
	assert.deepEqual(JSON.parse(data.stdout), snapshot)
	assert.equal(JSON.parse(data.stdout).events[0].trust, 'untrusted')
	const plain = await run(['read', roomId, '--include-trust'])
	assert.match(plain.stderr, /--include-trust requires --json/)
	const tail = await run([
		'tail',
		roomId,
		'--once',
		'--include-trust',
		'--json',
	])
	assert.equal(tail.code, 1)
	assert.deepEqual(
		calls.map((c) => c.params),
		[{ room_id: roomId }],
	)
})

test('publish a named context stream, wait for its next part and follow only its thread', async (t) => {
	const threadRoot = {
		...message(8),
		type: 'media',
		threadId: 5,
		index: 1,
		streamId: clientId,
		title: 'Crew call',
		final: true,
	}
	const reply = { ...message(7, 'I can help'), threadId: 5, threadPosition: 1 }
	const { run, calls } = chatApi(t, ({ operationId, params }) => {
		if (operationId === 'chatStream') return { event: threadRoot }
		if (operationId === 'chatStreamRead')
			return { parts: [threadRoot], next: 2, hasMore: false, final: true }
		if (operationId === 'chatSend') return { event: reply }
		return {
			...page([reply], 9),
			threadRoot: params.thread_id === 5 ? threadRoot : message(1),
		}
	})
	const stream = await run([
		'stream',
		roomId,
		clientId,
		'0',
		fileId,
		'--title',
		'Crew call',
	])
	assert.equal(stream.code, 0, stream.stderr)
	assert.match(stream.stdout, /Crew call/)
	assert.equal(calls[0]?.params.title, 'Crew call')
	const next = await run([
		'stream-read',
		roomId,
		clientId,
		'--from',
		'1',
		'--wait-ms',
		'15000',
	])
	assert.equal(next.code, 0, next.stderr)
	assert.equal(calls[1]?.params.wait_ms, 15000)
	const send = await run(['send', roomId, 'I can help', '--thread', '5'])
	assert.equal(send.code, 0, send.stderr)
	const history = await run(['read', roomId, '--thread', '5'])
	assert.match(history.stdout, /Thread on .*Crew call/)
	const tail = await run([
		'tail',
		roomId,
		'--thread',
		'5',
		'--notifications',
		'--json',
		'--once',
	])
	assert.equal(tail.code, 0, tail.stderr)
	assert.deepEqual(JSON.parse(tail.stdout), { roomId, cursor: 7, event: reply })
	for (const call of calls.slice(2)) assert.equal(call.params.thread_id, 5)
	assert.equal(calls.at(-1)?.params.notifications_only, true)
	assert.equal((await run(['read', roomId, '--thread', '4'])).code, 1)
})

test('a question sent over stdin carries explicit choices, reply target and a stable retry ID', async (t) => {
	const { run, calls } = chatApi(t, () => ({ event: message(9) }))
	const text = '@alex @team/design\nShip it?'
	const answer = await run(
		[
			'send',
			roomId,
			'-',
			'--reply-to',
			'4',
			'--client-id',
			clientId,
			'--attachment',
			fileId,
			'--to',
			'@alex',
			'--to-participant',
			actor.id,
			'--choice',
			'Ship',
			'--choice',
			'Hold',
			'--approval',
			'--json',
		],
		{ stdin: text + '\n' },
	)
	assert.equal(answer.code, 0, answer.stderr)
	assert.deepEqual(JSON.parse(answer.stdout), { event: message(9) })
	assert.deepEqual(calls[0]?.params, {
		room_id: roomId,
		text,
		client_id: clientId,
		reply_to: 4,
		attachments: [fileId],
		question: {
			to: 'alex',
			participant_id: actor.id,
			choices: ['Ship', 'Hold'],
			approval: true,
		},
	})
	assert.equal(calls[0]?.operationId, 'chatSend')
	await run(['send', roomId, '--attachment', fileId, '--attachment', clientId])
	assert.deepEqual(calls[1]?.params, {
		room_id: roomId,
		attachments: [fileId, clientId],
	})
})

test('message actions and room controls name exactly one room and target', async (t) => {
	const { run, calls } = chatApi(t, () => ({ event: message(9) }))
	for (const [args, operationId, params] of [
		[
			['react', roomId, '42', '🎨'],
			'chatReact',
			{ sequence: 42, emoji: '🎨', active: true },
		],
		[
			['react', roomId, '42', '🎨', '--remove'],
			'chatReact',
			{ sequence: 42, emoji: '🎨', active: false },
		],
		[
			['answer', roomId, '3', 'Ship now'],
			'chatAnswer',
			{ sequence: 3, choice: 'Ship now' },
		],
		[
			['stream', roomId, clientId, '0', fileId],
			'chatStream',
			{ stream_id: clientId, index: 0, attachment_id: fileId, final: false },
		],
		[
			['stream', roomId, clientId, '1', '--final'],
			'chatStream',
			{ stream_id: clientId, index: 1, final: true },
		],
		[['pause', roomId], 'chatControl', { action: 'pause' }],
		[['resume', roomId], 'chatControl', { action: 'resume' }],
		[
			['stop', roomId, actor.id],
			'chatControl',
			{ action: 'stop', participant_id: actor.id },
		],
		[
			['allow', roomId, actor.id],
			'chatControl',
			{ action: 'allow', participant_id: actor.id },
		],
		[['leave', roomId], 'chatControl', { action: 'leave' }],
	] as const) {
		const result = await run([...args])
		assert.equal(result.code, 0, result.stderr)
		assert.equal(calls.at(-1)?.operationId, operationId)
		assert.deepEqual(calls.at(-1)?.params, { room_id: roomId, ...params })
	}
})

test('subscribe changes only this room, notification snapshots keep the server cursor and seen is explicit', async (t) => {
	const { run, calls } = chatApi(t, ({ operationId, params }) => {
		if (operationId === 'chatList')
			return { rooms: [{ ...room, unreadCount: 2 }] }
		if (operationId === 'chatSubscribe')
			return { notificationMode: params.mode }
		if (operationId === 'chatRead') return page([], 81)
		return { unreadCount: 2 }
	})
	for (const mode of ['all', 'muted', 'mentions']) {
		const result = await run(['subscribe', roomId, mode])
		assert.equal(result.stdout, `Notifications set to ${mode}.\n`)
		assert.deepEqual(calls.at(-1)?.params, { room_id: roomId, mode })
	}
	const data = await run([
		'read',
		roomId,
		'--after',
		'4',
		'--notifications',
		'--json',
	])
	assert.equal(JSON.parse(data.stdout).cursor, 81)
	assert.deepEqual(calls.at(-1)?.params, {
		room_id: roomId,
		after: 4,
		notifications_only: true,
	})
	assert.equal(calls.length, 4)
	const seen = await run(['seen', roomId, '0', '--json'])
	assert.deepEqual(JSON.parse(seen.stdout), { unreadCount: 2 })
	assert.equal(calls.at(-1)?.operationId, 'chatSeen')
	assert.deepEqual(calls.at(-1)?.params, { room_id: roomId, sequence: 0 })
	const list = await run(['list', '--unread'])
	assert.match(list.stdout, /Ship room.*2 unread/)
	assert.deepEqual(calls.at(-1)?.params, { include_unread: true })
})

test('timed cues preserve an explicit recording link and escape untrusted labels on the terminal', async (t) => {
	const dir = mkdtempSync(join(tmpdir(), 'kody-cues-'))
	t.after(() => rmSync(dir, { recursive: true, force: true }))
	const path = join(dir, 'part.json')
	const cues = [
		{
			start_ms: 35,
			end_ms: 2400,
			text: 'Hello',
			speaker: { kind: 'channel', channel: 0 },
		},
		{
			start_ms: 2400,
			end_ms: 3150,
			text: 'Yes',
			speaker: {
				kind: 'provider',
				provider: 'Meet',
				id: '3',
				name: 'Guest\n#42',
			},
		},
	]
	writeFileSync(path, JSON.stringify(cues))
	const { run, calls } = chatApi(t, () => ({
		event: {
			...message(8),
			type: 'media',
			threadId: 5,
			streamId: clientId,
			audioLayout: 'tab-mic',
			sourceStreamId: fileId,
			index: 0,
			cues,
			final: true,
		},
	}))
	const command = [
		'stream',
		roomId,
		clientId,
		'0',
		'--cues-file',
		path,
		'--source-stream',
		fileId,
		'--final',
	]
	const sent = await run(command)
	assert.equal(sent.code, 0, sent.stderr)
	assert.deepEqual(calls[0]?.params, {
		room_id: roomId,
		stream_id: clientId,
		index: 0,
		source_stream_id: fileId,
		cues,
		final: true,
	})
	assert.match(sent.stdout, /unverified speaker labels.*Tab audio.*Hello/)
	assert.doesNotMatch(sent.stdout, /\n#42/)
	const uploaded = await run([
		'stream',
		roomId,
		clientId,
		'0',
		fileId,
		'--audio-layout',
		'tab-mic',
	])
	assert.equal(uploaded.code, 0)
	assert.equal(calls[1]?.params.audio_layout, 'tab-mic')
	const target = 'marley=' + 'a'.repeat(32)
	const voice = [...command.slice(0, -1), '--voice-target', target]
	assert.equal((await run(voice)).code, 0)
	assert.deepEqual(calls[2]?.params.voice_targets, [
		{ handle: 'marley', participant_id: 'a'.repeat(32) },
	])
	for (const invalid of [
		[...voice, '--final'],
		[...voice, '--voice-target', target],
		[...voice.slice(0, -1), 'invalid'],
		['stream', roomId, clientId, '0', fileId, '--voice-target', target],
		[
			'stream',
			roomId,
			clientId,
			'1',
			'--cues-file',
			path,
			'--voice-target',
			target,
		],
	])
		assert.equal((await run(invalid)).code, 1)
	writeFileSync(path, '[]')
	assert.equal((await run(command)).code, 1)
	assert.equal(
		(await run(['stream', roomId, clientId, '0', fileId, '--cues-file', path]))
			.code,
		1,
	)
	assert.equal(
		(
			await run([
				'stream',
				roomId,
				clientId,
				'1',
				fileId,
				'--audio-layout',
				'mixed',
			])
		).code,
		1,
	)
	assert.equal(calls.length, 3)
})
test('import keeps past transcripts separate from timed cues and live posts', async (t) => {
	const archive = { source: 'Field recorder', date: '2026-11-23' }
	const { run, calls } = chatApi(t, () => ({
		event: {
			...message(3),
			type: 'media',
			streamId: clientId,
			archive,
			index: 0,
			title: 'Debrief',
			final: true,
		},
	}))
	const args = [
		'import',
		roomId,
		clientId,
		fileId,
		'--title',
		'Debrief',
		'--original-source',
		archive.source,
	]
	const result = await run([...args, '--original-date', archive.date])
	assert.equal(result.code, 0, result.stderr)
	assert.match(result.stdout, /Imported history.*Field recorder.*2026-11-23/)
	assert.equal(calls[0]?.operationId, 'chatStream')
	assert.deepEqual(calls[0]?.params, {
		room_id: roomId,
		stream_id: clientId,
		index: 0,
		title: 'Debrief',
		attachment_id: fileId,
		archive,
		final: true,
	})
	for (const extra of [
		['--original-date', '2026-02-31'],
		['--final'],
		['--cues-file', 'unused'],
	])
		assert.equal((await run([...args, ...extra])).code, 1)
	assert.equal((await run(args.slice(0, 4))).code, 1)
	assert.equal(calls.length, 1)
})

test('stream-read follows an inclusive part index and refuses unrelated or missing media parts', async (t) => {
	const part = {
		sequence: 91,
		type: 'media',
		actor,
		at: room.createdAt,
		trust: 'untrusted',
		streamId: clientId,
		index: 2,
		final: false,
		attachment: {
			id: fileId,
			name: 'voice.ogg',
			mediaType: 'audio/ogg',
			bytes: 123,
		},
	}
	const page = { parts: [part], hasMore: true, next: 3 }
	const { run, calls } = chatApi(t, (_call, count) => {
		if (count === 3) return { ...page, parts: [{ ...part, streamId: fileId }] }
		if (count === 4) return { ...page, parts: [{ ...part, index: 3 }] }
		if (count === 5) return { ...page, next: 4 }
		return page
	})
	const args = ['stream-read', roomId, clientId, '--from', '2', '--limit', '1']
	const human = await run(args)
	assert.equal(human.code, 0, human.stderr)
	assert.match(human.stdout, /voice.ogg.*123 bytes/)
	assert.match(human.stdout, /Next index 3/)
	assert.equal(calls[0]?.operationId, 'chatStreamRead')
	assert.deepEqual(calls[0]?.params, {
		room_id: roomId,
		stream_id: clientId,
		from: 2,
		limit: 1,
	})
	assert.deepEqual(JSON.parse((await run([...args, '--json'])).stdout), page)
	for (let i = 0; i < 3; i++) {
		const result = await run(args)
		assert.equal(result.code, 1)
		assert.equal(result.stdout, '')
		assert.match(result.stderr, /media parts/)
	}
})

test('stream-read distinguishes interrupted recordings from normal endings', async (t) => {
	const part = {
		sequence: 91,
		type: 'media',
		actor,
		at: room.createdAt,
		trust: 'untrusted',
		streamId: clientId,
		index: 0,
		attachment: null,
		final: true,
	}
	const normal = { parts: [part], hasMore: false, next: 1, final: true }
	const interrupted = {
		...normal,
		parts: [{ ...part, interrupted: true }],
	}
	const { run } = chatApi(t, (_call, count) =>
		count === 2 ? normal : interrupted,
	)
	const args = ['stream-read', roomId, clientId]

	const interruptedResult = await run(args)
	assert.equal(interruptedResult.code, 0, interruptedResult.stderr)
	assert.match(interruptedResult.stdout, /\(interrupted\)/)
	assert.doesNotMatch(interruptedResult.stdout, /\(end\)/)

	const normalResult = await run(args)
	assert.equal(normalResult.code, 0, normalResult.stderr)
	assert.match(normalResult.stdout, /\(end\)/)
	assert.doesNotMatch(normalResult.stdout, /\(interrupted\)/)

	const json = await run([...args, '--json'])
	assert.equal(json.code, 0, json.stderr)
	assert.deepEqual(JSON.parse(json.stdout), interrupted)
})

test('malformed or ambiguous commands fail before contacting the API', async (t) => {
	const { run, calls } = chatApi(t, () => ({}))
	for (const args of [
		[],
		['list', roomId],
		['join'],
		['invite', roomId],
		['dm', '@'],
		['send', roomId],
		['read'],
		['read', roomId, '--after', '0', '--before', '5'],
		['read', roomId, '--before', '0'],
		['read', roomId, '--wait-ms', '100'],
		['read', roomId, '--after', '0', '--wait-ms', '20001'],
		['tail', roomId, '--before', '2'],
		['tail', roomId, '--thread', '0'],
		['send', roomId, 'text', '--thread', '-1'],
		['stream', roomId, clientId, '2', fileId, '--title', 'Late'],
		['stream-read', roomId, clientId, '--wait-ms', '20001'],
		['tail', '--once'],
		['tail', roomId, '--after', '-1'],
		['tail', roomId, '--after', '1.2'],
		['tail', roomId, '--after', '9007199254740992'],
		['tail', roomId, '--limit', '0'],
		['tail', roomId, '--limit', '101'],
		['tail', roomId, '--once=false'],
		['send', roomId, 'test', '--reply-to', '0'],
		['send', roomId, 'test', '--to', 'alex'],
		['send', roomId, 'test', '--choice', 'a', '--choice', 'b'],
		['send', roomId, 'test', '--approval'],
		['send', roomId, 'test', '--to-participant', actor.id],
		['send', roomId, 'test', '--client-id', 'abc'],
		['send', roomId, 'test', '--after', '2'],
		['subscribe', roomId, 'everything'],
		['seen', roomId, '-1'],
		['activity', roomId],
		['activity', roomId, 'typing'],
		['activity', roomId, 'acknowledged'],
		['activity', roomId, 'acknowledged', '--sequence', '0'],
		['activity', roomId, 'responding', '--sequence', '1.5'],
		['activity', roomId, 'responding', '--thread', '0'],
		['activity', roomId, 'idle', '--sequence', '42'],
		['read', roomId, '--sequence', '42'],
		['react', roomId, '0', '🎨'],
		['stop', roomId],
		['allow', roomId],
		['pause', roomId, actor.id],
		['trust', roomId, actor.id],
		['untrust', roomId, actor.id],
		['download', roomId, fileId],
		['download', roomId, fileId, '--out', '-'],
		['stream', roomId, clientId, '0'],
		['stream', roomId, clientId, '0', '--final'],
		['stream', roomId, 'oops', '1', '--final'],
		['stream-read', roomId],
		['stream-read', roomId, clientId, '--from', '-1'],
		['stream-read', roomId, clientId, '--limit', '101'],
	]) {
		const result = await run([...args, '--json'])
		assert.equal(result.code, 1, args.join(' '))
		assert.equal(JSON.parse(result.stdout).error, true)
		assert.ok(result.stderr.length > 0)
	}
	const huge = await run(['send', roomId, '-'], { stdin: 'a'.repeat(70_000) })
	assert.match(huge.stderr, /16,000/)
	assert.deepEqual(calls, [])
})

test('chat rejects pasted credentials and redacts API results and failure output', async (t) => {
	const { run, calls, token } = chatApi(t, (_call, count) => {
		if (count === 1)
			return page(
				[
					message(
						1,
						`kody_at_fixture ${token} kody_gr1.header.signature Authorization: Bearer private-example`,
					),
				],
				1,
			)
		return Response.json(
			{
				error: {
					message: `Expired ${token} kody_bc_fixture`,
					code: token,
					details: { run_id: token, idempotency_key: token },
				},
			},
			{ status: 403 },
		)
	})
	for (const stdin of [
		'here is kody_at_fixture',
		'Authorization: Bearer private-example',
		'kody_gr1.header.signature',
		`pasted ${token}`,
	]) {
		const refused = await run(['send', roomId, '-'], { stdin })
		assert.equal(refused.code, 1)
		assert.doesNotMatch(
			refused.stderr,
			/kody_at_fixture|private-example|signature|opaque-chat-test-credential/,
		)
	}
	assert.equal(calls.length, 0)
	const read = await run(['read', roomId, '--json'])
	assert.match(JSON.parse(read.stdout).events[0].text, /redacted/)
	const failure = await run(['join', roomId, '--json'])
	assert.equal(failure.code, 1)
	assert.equal(JSON.parse(failure.stdout).status, 403)
	for (const result of [read, failure]) {
		assert.doesNotMatch(
			result.stdout + result.stderr,
			/kody_at_fixture|kody_bc_fixture|opaque-chat-test-credential|signature|private-example/,
		)
	}
})
