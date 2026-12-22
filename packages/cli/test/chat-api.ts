import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import type { TestContext } from 'node:test'
import { runCli } from '../src/cli.js'

export const room = {
	id: 'f70a349b-be94-47d0-b106-78e5bcab99cb',
	name: 'Ship room',
	kind: 'room',
	createdAt: '2026-12-20T15:30:00Z',
	href: '/chat/ship',
}
export const actor = {
	id: 'participant_1',
	kind: 'agent',
	username: 'alex',
	name: 'Design bot',
	profile: 'design',
	source: 'cli',
}
export function message(sequence: number, text = 'Ready') {
	return {
		sequence,
		type: 'message',
		actor,
		at: '2026-12-20T15:30:00Z',
		trust: 'untrusted',
		text,
		attachments: [],
		replyTo: null,
		question: null,
		reactions: [],
		answer: null,
	}
}

export function page(events: Array<unknown>, cursor: number, hasMore = false) {
	return {
		room,
		events,
		cursor,
		hasMore,
		paused: false,
		participants: [{ actor, online: true, stopped: false }],
	}
}

const operations = [
	'chatList',
	'chatCreate',
	'chatJoin',
	'chatInvite',
	'chatRead',
	'chatSend',
	'chatReact',
	'chatAnswer',
	'chatControl',
	'chatStream',
	'chatStreamRead',
	'chatUpload',
	'chatDownload',
	'chatSubscribe',
	'chatSeen',
	'chatActivity',
]

type Call = {
	operationId: string
	params: Record<string, unknown>
	org: string | null
	authorization: string | null
	signal: AbortSignal
}

/** Exercise CLI parsing, credentials, operation discovery, HTTP and output together. */
export function chatApi(
	t: TestContext,
	respond: (call: Call, count: number) => unknown,
) {
	const origin = `https://api-${randomUUID()}.test`
	const calls: Array<Call> = []
	const token = 'opaque-chat-test-credential'
	t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
		const authorization = new Headers(init.headers).get('authorization')
		if (url.origin !== origin) return new Response(null, { status: 400 })
		if (url.pathname === '/openapi.json') {
			if (authorization) return new Response(null, { status: 403 })
			return Response.json({
				paths: Object.fromEntries(
					operations.map((operationId) => [
						`/test/${operationId}`,
						{ post: { operationId } },
					]),
				),
			})
		}
		const call = {
			operationId: url.pathname.slice('/test/'.length),
			params: JSON.parse(String(init.body)) as Record<string, unknown>,
			org: url.searchParams.get('org'),
			authorization,
			signal: init.signal!,
		}
		calls.push(call)
		const answer = await respond(call, calls.length)
		return answer instanceof Response ? answer : Response.json(answer)
	})
	async function run(
		args: Array<string>,
		options: { stdin?: string; useEnv?: boolean } = {},
	) {
		let stdout = ''
		let stderr = ''
		const code = await runCli(
			[
				'chat',
				...args,
				'--api-url',
				origin,
				...(options.useEnv ? [] : ['--token', token]),
			],
			{
				stdin: Readable.from([options.stdin ?? '']),
				stdout: (text) => {
					stdout += text
				},
				stderr: (text) => {
					stderr += text
				},
			},
		)
		return { code, stdout, stderr }
	}
	return { run, calls, token }
}
