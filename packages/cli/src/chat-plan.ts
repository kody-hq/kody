import { basename } from 'node:path'
import { redactKodyCredentials } from '@kody-internal/shared/api-token-format.ts'
import {
	chatCommands,
	chatFlagOptions,
	chatUsage,
	type ChatAction,
} from './chat-options.js'
import type { ChatRead, ChatStreamRead } from './chat-stream.js'
import { redact } from './redact.js'

type ChatOperation =
	| 'chatList'
	| 'chatCreate'
	| 'chatJoin'
	| 'chatInvite'
	| 'chatSend'
	| 'chatReact'
	| 'chatAnswer'
	| 'chatControl'
	| 'chatStream'
	| 'chatSubscribe'
	| 'chatSeen'

export type ChatPlan =
	| { operation: ChatOperation; params: Record<string, unknown> }
	| { operation: 'chatRead'; params: ChatRead }
	| { operation: 'chatStreamRead'; params: ChatStreamRead }
	| {
			operation: 'tail'
			roomId: string
			after?: number
			limit?: number
			once: boolean
			notifications: boolean
	  }
	| { operation: 'upload'; roomId: string; path: string; mediaType?: string }
	| { operation: 'download'; roomId: string; attachmentId: string; out: string }

const commonFlags = ['account', 'api-url', 'mcp-url', 'org', 'token', 'json']

function checkFlags(action: ChatAction, values: Record<string, unknown>) {
	const allowed = new Set<string>([
		...commonFlags,
		...chatCommands[action].flags,
	])
	for (const [name, value] of Object.entries(values)) {
		if (!allowed.has(name)) {
			throw new Error(
				`--${name} is not used with \`kody chat ${action}\`.\nUsage: ${chatUsage(action)}`,
			)
		}
		const option = chatFlagOptions[name as keyof typeof chatFlagOptions]
		if (name === 'json' || option?.type === 'boolean') {
			if (value !== true) throw new Error(`--${name} takes no value.`)
		} else {
			for (const entry of Array.isArray(value) ? value : [value]) {
				if (typeof entry !== 'string' || !entry.trim())
					throw new Error(`--${name} needs a value.`)
				if (!commonFlags.includes(name)) checkForCredentials(entry)
			}
		}
	}
}

export function redactChatText(value: string) {
	// The CLI's general assignment redactor stops at whitespace. Mask the
	// value following a Bearer or Basic scheme as well.
	return redact(
		redactKodyCredentials(value).replace(
			/(authorization["']?\s*[:=]\s*["']?(?:Bearer|Basic))\s+[^\s"',}]+/gi,
			'$1 [redacted]',
		),
	)
}

function checkForCredentials(value: string) {
	if (redactChatText(value) !== value)
		throw new Error('Remove credentials before sharing content in chat.')
}

function integer(
	value: unknown,
	label: string,
	min = 1,
	max = Number.MAX_SAFE_INTEGER,
) {
	const n = Number(value)
	if (
		typeof value !== 'string' ||
		!/^\d+$/.test(value) ||
		!Number.isSafeInteger(n) ||
		n < min ||
		n > max
	) {
		throw new Error(`${label} must be an integer from ${min} to ${max}.`)
	}
	return n
}

function uuid(value: string, label: string) {
	if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value)) {
		throw new Error(`${label} must be a UUID.`)
	}
	return value
}

function username(value: string) {
	const name = value.trim().replace(/^@/, '')
	if (!/^[a-zA-Z\d_-]{1,64}$/.test(name))
		throw new Error('Pass a Kody username.')
	return name
}

async function readMessage(stdin: NodeJS.ReadableStream) {
	const chunks: Array<Buffer> = []
	let bytes = 0
	for await (const chunk of stdin) {
		const data = Buffer.from(chunk)
		bytes += data.byteLength
		// A 16,000-character message can have multiple UTF-8 bytes per character.
		if (bytes > 4 * 16_000)
			throw new Error(
				'Chat text exceeds 16,000 characters. Use `kody chat upload` for files.',
			)
		chunks.push(data)
	}
	return Buffer.concat(chunks).toString('utf8').trim()
}

export async function parseChatCommand(
	input: { positionals: Array<string>; values: Record<string, unknown> },
	stdin: NodeJS.ReadableStream,
): Promise<ChatPlan> {
	const [raw, ...args] = input.positionals
	const { values } = input
	if (!raw || !Object.hasOwn(chatCommands, raw))
		throw new Error(
			'Usage: kody chat <command> [--org <slug>] [--json]. Run `kody chat --help` for commands.',
		)
	const action = raw as ChatAction
	checkFlags(action, values)
	const checkArgs = (min: number, max = min) => {
		if (
			args.length < min ||
			args.length > max ||
			args.some((arg) => !arg.trim())
		)
			throw new Error(`Usage: ${chatUsage(action)}`)
		for (const arg of args) checkForCredentials(arg)
	}
	const [first, second, third, fourth] = args
	const roomId = first?.trim()
	const room = { room_id: roomId }
	const limit =
		values.limit === undefined
			? undefined
			: integer(values.limit, '--limit', 1, 100)
	switch (action) {
		case 'list':
			checkArgs(0)
			return {
				operation: 'chatList',
				params: values.unread ? { include_unread: true } : {},
			}
		case 'create':
			checkArgs(1)
			return { operation: 'chatCreate', params: { name: first.trim() } }
		case 'dm': {
			checkArgs(1)
			const user = username(first)
			return {
				operation: 'chatCreate',
				params: { name: `@${user}`, kind: 'direct', username: user },
			}
		}
		case 'join':
			checkArgs(1)
			return { operation: 'chatJoin', params: room }
		case 'invite':
			checkArgs(2)
			return {
				operation: 'chatInvite',
				params: { ...room, username: username(second) },
			}
		case 'subscribe':
			checkArgs(2)
			if (!['all', 'mentions', 'muted'].includes(second))
				throw new Error(
					'Choose a notification mode of all, mentions, or muted.',
				)
			return { operation: 'chatSubscribe', params: { ...room, mode: second } }
		case 'seen':
			checkArgs(2)
			return {
				operation: 'chatSeen',
				params: { ...room, sequence: integer(second, 'sequence', 0) },
			}
		case 'read':
		case 'tail': {
			checkArgs(1)
			const after =
				values.after === undefined
					? undefined
					: integer(values.after, '--after', 0)
			if (action === 'tail')
				return {
					operation: 'tail',
					roomId,
					after,
					limit,
					once: values.once === true,
					notifications: values.notifications === true,
				}
			if (after !== undefined && values.before !== undefined)
				throw new Error('Use only one of --after and --before.')
			if (after === undefined && values['wait-ms'] !== undefined)
				throw new Error('--wait-ms requires --after.')
			return {
				operation: 'chatRead',
				params: {
					...room,
					...(values.notifications ? { notifications_only: true } : {}),
					...(after === undefined ? {} : { after }),
					...(limit === undefined ? {} : { limit }),
					...(values.before === undefined
						? {}
						: { before: integer(values.before, '--before') }),
					...(values['wait-ms'] === undefined
						? {}
						: { wait_ms: integer(values['wait-ms'], '--wait-ms', 0, 20_000) }),
				},
			}
		}
		case 'send': {
			checkArgs(1, 2)
			const text = second === '-' ? await readMessage(stdin) : second?.trim()
			const attachments = values.attachment as Array<string> | undefined
			const choices = (values.choice as Array<string> | undefined)?.map(
				(choice) => choice.trim(),
			)
			const to = values.to as string | undefined
			if (text) {
				checkForCredentials(text)
				if (text.length > 16_000)
					throw new Error(
						'Chat text exceeds 16,000 characters. Use `kody chat upload` for files.',
					)
			}
			if (!text && !attachments?.length)
				throw new Error('Pass message text, - for stdin, or --attachment <id>.')
			if (attachments && attachments.length > 8)
				throw new Error('Send at most eight attachments at once.')
			if (to || choices || values.approval) {
				if (
					!to ||
					!text ||
					!choices ||
					choices.length < 2 ||
					choices.length > 8 ||
					new Set(choices).size !== choices.length
				) {
					throw new Error(
						'A question needs text, --to <username>, and two to eight distinct --choice values.',
					)
				}
			}
			return {
				operation: 'chatSend',
				params: {
					...room,
					...(text ? { text } : {}),
					...(attachments ? { attachments } : {}),
					...(values['client-id']
						? { client_id: uuid(String(values['client-id']), '--client-id') }
						: {}),
					...(values['reply-to']
						? { reply_to: integer(values['reply-to'], '--reply-to') }
						: {}),
					...(to && choices
						? {
								question: {
									to: username(to),
									choices,
									...(values.approval ? { approval: true } : {}),
								},
							}
						: {}),
				},
			}
		}
		case 'react':
			checkArgs(3)
			return {
				operation: 'chatReact',
				params: {
					...room,
					sequence: integer(second, 'sequence'),
					emoji: third,
					active: !values.remove,
				},
			}
		case 'answer':
			checkArgs(3)
			return {
				operation: 'chatAnswer',
				params: {
					...room,
					sequence: integer(second, 'sequence'),
					choice: third,
				},
			}
		case 'pause':
		case 'resume':
		case 'leave':
			checkArgs(1)
			return { operation: 'chatControl', params: { ...room, action } }
		case 'stop':
		case 'allow':
			checkArgs(2)
			return {
				operation: 'chatControl',
				params: { ...room, action, participant_id: second },
			}
		case 'upload': {
			checkArgs(2)
			const mediaType = values['media-type'] as string | undefined
			if (mediaType && !/^[a-zA-Z0-9.+_-]+\/[a-zA-Z0-9.+_-]+$/.test(mediaType))
				throw new Error('Use --media-type type/subtype, such as image/png.')
			if (!basename(second) || second === '-')
				throw new Error('Pass a local file path to upload.')
			return { operation: 'upload', roomId, path: second, mediaType }
		}
		case 'download': {
			checkArgs(2)
			const out = values.out as string | undefined
			if (!out || out === '-')
				throw new Error(
					'Use --out <path> to save the attachment to a new file.',
				)
			return { operation: 'download', roomId, attachmentId: second, out }
		}
		case 'stream-read':
			checkArgs(2)
			return {
				operation: 'chatStreamRead',
				params: {
					...room,
					stream_id: uuid(second, 'stream ID'),
					...(values.from === undefined
						? {}
						: { from: integer(values.from, '--from', 0) }),
					...(limit === undefined ? {} : { limit }),
				},
			}
		case 'stream': {
			checkArgs(values.final ? 3 : 4, 4)
			const index = integer(third, 'index', 0)
			if (!fourth && index === 0)
				throw new Error('The first media segment needs an attachment ID.')
			return {
				operation: 'chatStream',
				params: {
					...room,
					stream_id: uuid(second, 'stream ID'),
					index,
					...(fourth ? { attachment_id: fourth } : {}),
					final: values.final === true,
				},
			}
		}
	}
}
