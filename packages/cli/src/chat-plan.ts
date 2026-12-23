import { readFileSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import { redactKodyCredentials } from '@kody-internal/shared/api-token-format.ts'
import {
	chatAgentNamePattern,
	chatMentions,
	maxBotMentions,
} from '@kody-internal/shared/chat-mentions.ts'
import { isCanonicalHandle } from '@kody-internal/shared/handle-rules.ts'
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
	| 'chatActivity'

export type ChatPlan =
	| { operation: ChatOperation; params: Record<string, unknown> }
	| { operation: 'chatRead'; params: ChatRead; includeTrust: boolean }
	| { operation: 'chatStreamRead'; params: ChatStreamRead }
	| {
			operation: 'tail'
			threadId?: number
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

function transcriptLines(path: string) {
	const file = statSync(path)
	if (!file.isFile() || file.size > 65536)
		throw new Error('Use a transcript JSON file up to 64 KiB.')
	const contents = readFileSync(path, 'utf8')
	checkForCredentials(contents)
	let cues: unknown
	try {
		cues = JSON.parse(contents)
	} catch {
		throw new Error('Invalid JSON in --cues-file.')
	}
	if (
		!Array.isArray(cues) ||
		!cues.length ||
		cues.length > 8 ||
		cues.some(
			(cue) =>
				!cue ||
				typeof cue.text !== 'string' ||
				!cue.text.trim() ||
				!Number.isSafeInteger(cue.start_ms) ||
				!Number.isSafeInteger(cue.end_ms) ||
				cue.start_ms < 0 ||
				cue.start_ms >= cue.end_ms ||
				!cue.speaker?.kind,
		)
	)
		throw new Error(
			'Use 1–8 transcript lines with start_ms, end_ms, text and speaker.',
		)
	checkForCredentials(JSON.stringify(cues))
	return cues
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

function botMentions(entries: Array<string>, text?: string) {
	const spoken = text === undefined
	const flag = spoken ? '--voice-target' : '--mention-bot'
	if (entries.length > maxBotMentions)
		throw new Error(
			`Use ${flag} at most ${maxBotMentions} times per ${spoken ? 'transcript' : 'message'}.`,
		)
	const handles = new Set<string>()
	for (const { handle, team } of chatMentions(text ?? '')) {
		if (!team) handles.add(handle)
	}
	const participants = new Set<string>()
	return entries.map((entry, index) => {
		const match = /^([^=]+)=([a-f0-9]{32})$/.exec(entry)
		if (!match || !isCanonicalHandle(match[1]))
			throw new Error(
				`Use ${flag} <handle>=<participant-id> with the botHandle (3–32 lowercase characters, no @) and 32-digit lowercase hex actor.id from chat read --json.`,
			)
		const [, handle, participantId] = match
		if (spoken) {
			if (handles.has(handle) || participants.has(participantId))
				throw new Error('Specify each bot only once for --voice-target.')
			handles.add(handle)
		} else if (!handles.delete(handle) || participants.has(participantId))
			throw new Error(
				`Include a matching @handle in the message text for --mention-bot #${index + 1}. Specify each bot only once.`,
			)
		participants.add(participantId)
		return { handle, participant_id: participantId }
	})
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
	const threadId =
		values.thread === undefined ? undefined : integer(values.thread, '--thread')
	const room = { room_id: roomId, ...(threadId && { thread_id: threadId }) }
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
		case 'join': {
			checkArgs(1)
			const name = (values.name as string | undefined)?.trim()
			if (name && (name.length > 40 || !chatAgentNamePattern.test(name)))
				throw new Error(
					'Use --name with 1–40 characters starting with a letter or number. Spaces, apostrophes, hyphens, underscores and periods are allowed.',
				)
			return {
				operation: 'chatJoin',
				params: { ...room, ...(name && { name }) },
			}
		}
		case 'invite':
			checkArgs(2)
			if (
				values.preset !== undefined &&
				!['read', 'use', 'contribute'].includes(String(values.preset))
			)
				throw new Error('Choose --preset read, use, or contribute.')
			return {
				operation: 'chatInvite',
				params: {
					...room,
					username: username(second),
					...(values.preset !== undefined && { preset: values.preset }),
				},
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
		case 'activity': {
			checkArgs(2)
			if (!['acknowledged', 'responding', 'idle'].includes(second))
				throw new Error(
					'Choose acknowledged, responding, or idle. Typing is web-only.',
				)
			if (second === 'acknowledged' && values.sequence === undefined)
				throw new Error('acknowledged requires --sequence <n> for the message.')
			if (second === 'idle' && values.sequence !== undefined)
				throw new Error(
					'Omit --sequence for idle. Use --thread <n> to clear a thread.',
				)
			return {
				operation: 'chatActivity',
				params: {
					...room,
					state: second,
					...(values.sequence === undefined
						? {}
						: { sequence: integer(values.sequence, '--sequence') }),
				},
			}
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
					threadId,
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
			if (values['include-trust'] && !values.json)
				throw new Error('--include-trust requires --json.')
			return {
				operation: 'chatRead',
				includeTrust: values['include-trust'] === true,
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
			const mentions = values['mention-bot'] as Array<string> | undefined
			const choices = (values.choice as Array<string> | undefined)?.map(
				(choice) => choice.trim(),
			)
			const to = values.to as string | undefined
			const participantId = values['to-participant'] as string | undefined
			if (participantId && participantId.length > 128)
				throw new Error('Use the room participant’s actor.id from chat read.')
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
			if (to || choices || values.approval || participantId) {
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
					...(mentions
						? { bot_mentions: botMentions(mentions, text ?? '') }
						: {}),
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
									...(participantId && { participant_id: participantId }),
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
					...(values['wait-ms'] === undefined
						? {}
						: { wait_ms: integer(values['wait-ms'], '--wait-ms', 0, 20_000) }),
					...(values.from === undefined
						? {}
						: { from: integer(values.from, '--from', 0) }),
					...(limit === undefined ? {} : { limit }),
				},
			}
		case 'import': {
			checkArgs(3)
			const title = String(values.title ?? '').trim()
			const source = String(values['original-source'] ?? '').trim()
			const date =
				values['original-date'] === undefined
					? undefined
					: String(values['original-date'])
			if (!title || title.length > 120 || !source || source.length > 64)
				throw new Error(
					'Set --title (1–120 characters) and --original-source (1–64 characters).',
				)
			if (
				date !== undefined &&
				(!/^\d{4}-\d\d-\d\d$/.test(date) ||
					!Number.isFinite(Date.parse(date)) ||
					new Date(date).toISOString().slice(0, 10) !== date)
			)
				throw new Error(
					'Give a valid --original-date in YYYY-MM-DD format or omit it.',
				)
			return {
				operation: 'chatStream',
				params: {
					...room,
					stream_id: uuid(second, 'stream ID'),
					index: 0,
					final: true,
					title,
					archive: { source, ...(date && { date }) },
					attachment_id: uuid(third, 'attachment ID'),
				},
			}
		}
		case 'stream': {
			const file = values['cues-file']
			checkArgs(values.final || file ? 3 : 4, 4)
			const index = integer(third, 'index', 0)
			const title =
				values.title === undefined ? undefined : String(values.title).trim()
			if (title && (index || title.length > 120))
				throw new Error('Use --title on part zero with at most 120 characters.')
			const layout = values['audio-layout']
			const source = values['source-stream']
			const voice = values['voice-target'] as Array<string> | undefined
			if (voice && (index || !file || values.final))
				throw new Error(
					'Use --voice-target with --cues-file on live part zero without --final.',
				)
			if (
				layout &&
				(index !== 0 ||
					!fourth ||
					!['mixed', 'tab-mic'].includes(String(layout)))
			)
				throw new Error(
					'Use --audio-layout mixed or tab-mic with the first recording attachment.',
				)
			if (file && fourth)
				throw new Error('Use --cues-file or an attachment ID.')
			if (source && (index !== 0 || !file))
				throw new Error('Use --source-stream with --cues-file on part zero.')
			if (!fourth && !file && index === 0)
				throw new Error('The first media segment needs an attachment ID.')
			return {
				operation: 'chatStream',
				params: {
					...room,
					stream_id: uuid(second, 'stream ID'),
					index,
					...(title && { title }),
					...(fourth ? { attachment_id: fourth } : {}),
					...(Boolean(layout) && { audio_layout: layout }),
					...(Boolean(source) && {
						source_stream_id: uuid(String(source), 'source stream ID'),
					}),
					...(Boolean(file) && { cues: transcriptLines(String(file)) }),
					...(voice && { voice_targets: botMentions(voice) }),
					final: values.final === true,
				},
			}
		}
	}
}
