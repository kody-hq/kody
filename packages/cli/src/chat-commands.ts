import { downloadChatFile, uploadChatFile } from './chat-files.js'
import { redactChatText, type ChatPlan } from './chat-plan.js'
import {
	assertChatEvent,
	readChatPage,
	readStreamParts,
	tailChat,
	type ChatActivity,
	type ChatAttachment,
	type ChatCue,
	type ChatEvent,
	type ChatPage,
	type ChatRoom,
} from './chat-stream.js'
import {
	callOpenApiOperation,
	OpenApiError,
	type OpenApiClientInput,
} from './open-api-client.js'
import { abortOnInterrupt } from './interrupt.js'

export { parseChatCommand } from './chat-plan.js'

function formatRoom(room: ChatRoom) {
	return [
		room.id,
		room.kind,
		room.name,
		room.unreadCount === undefined ? '' : `${room.unreadCount} unread`,
		room.href,
	]
		.filter(Boolean)
		.join('  ')
}

function formatActor(actor: ChatEvent['actor']) {
	return [
		actor.kind,
		`@${actor.username}`,
		actor.name,
		actor.source,
		`(${actor.id})`,
	]
		.filter(Boolean)
		.join(' ')
}

function formatAttachment(file: ChatAttachment) {
	return `[${file.name}, ${file.bytes} bytes, ${file.id}]`
}

function formatCue(
	{ start_ms, end_ms, text, speaker }: ChatCue,
	layout?: string,
) {
	let label = 'Unknown speaker'
	if (speaker.kind === 'provider')
		label = (speaker.name ?? speaker.id) + ' · ' + speaker.provider
	if (speaker.kind === 'diarized') label = 'Speaker ' + (speaker.cluster + 1)
	if (speaker.kind === 'channel')
		label =
			layout === 'tab-mic' && speaker.channel < 2
				? speaker.channel === 0
					? 'Tab audio'
					: 'Microphone'
				: 'Channel ' + (speaker.channel + 1)
	return '[' + start_ms + '–' + end_ms + ' ms · ' + label + '] ' + text
}
function formatEvent(event: ChatEvent) {
	const details = [
		`#${event.sequence}`,
		event.at,
		formatActor(event.actor),
		event.type,
	]
	if (event.threadId) details.push(`thread #${event.threadId}`)
	if (event.threadCount) details.push(`[${event.threadCount} in thread]`)
	switch (event.type) {
		case 'message':
			if (event.replyTo) details.push(`↪ #${event.replyTo}`)
			for (const bot of event.botMentions ?? [])
				details.push(`[mentions bot @${bot.handle} (${bot.participant_id})]`)
			if (event.text) details.push(event.text)
			for (const file of event.attachments ?? [])
				details.push(formatAttachment(file))
			if (event.question) {
				const { to, choices, approval } = event.question
				details.push(
					`[${approval ? 'website approval' : 'question'} for @${to}: ${choices.join(' | ')}]`,
				)
			}
			if (event.answer)
				details.push(
					`[${formatActor(event.answer.actor)} answered ${event.answer.choice}]`,
				)
			for (const reaction of event.reactions ?? [])
				details.push(`${reaction.emoji} ×${reaction.by.length}`)
			break
		case 'reaction':
			details.push(`#${event.target}`, event.active ? '+' : '−', event.emoji)
			break
		case 'answer':
			details.push(`#${event.target}`, event.choice)
			break
		case 'control':
			details.push(event.action)
			if (event.participantId) details.push(event.participantId)
			if (event.username) details.push(`@${event.username}`)
			break
		case 'media':
			for (const bot of event.botMentions ?? [])
				details.push(`[spoken call to @${bot.handle} (${bot.participant_id})]`)
			if (event.title) details.push(event.title)
			if (event.archive)
				details.push(
					'[Imported history · ' +
						[event.archive.source, event.archive.date]
							.filter(Boolean)
							.join(' · ') +
						']',
				)
			details.push(`${event.streamId}[${event.index}]`)
			if (event.attachment) details.push(formatAttachment(event.attachment))
			if (event.sourceStreamId) details.push('source ' + event.sourceStreamId)
			if (event.cues)
				details.push(
					'[unverified speaker labels]',
					...event.cues.map((cue) => formatCue(cue, event.audioLayout)),
				)
			if (event.interrupted) details.push('(interrupted)')
			else if (event.final) details.push('(end)')
			break
	}
	return details.join('  ')
}

// A message, filename or display name must not forge another event or issue
// terminal controls. JSON already escapes the C0 controls and line breaks.
function line(text: string) {
	return text.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, (char) =>
		char === '\n'
			? '\\n'
			: `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
	)
}

function formatActivity({
	state,
	sequence,
	threadId,
	expiresAt,
}: ChatActivity) {
	const target = sequence
		? `${state === 'responding' ? ' to' : ''} #${sequence}`
		: ''
	const thread = threadId ? ` in thread #${threadId}` : ''
	return `${state}${target}${thread} until ${expiresAt}`
}

function formatPage(page: ChatPage) {
	const participants = (page.participants ?? []).map(
		({ actor, botHandle, online, stopped, activity }) =>
			[
				stopped ? 'stopped' : online ? 'online' : 'offline',
				formatActor(actor),
				botHandle && `[bot @${botHandle}]`,
				activity && formatActivity(activity),
			]
				.filter(Boolean)
				.join('  '),
	)
	return [
		`${formatRoom({ ...page.room, unreadCount: page.unreadCount ?? page.room.unreadCount })}${page.paused ? ' (paused)' : ''}`,
		...(page.notificationMode
			? [`Notifications set to ${page.notificationMode}.`]
			: []),
		...participants,
		...(page.threadRoot ? ['Thread on ' + formatEvent(page.threadRoot)] : []),
		...(page.threadTranscripts ?? [])
			.filter((part) => part.sequence !== page.threadRoot?.sequence)
			.map(formatEvent),
		...page.events.map(formatEvent),
		`Cursor ${page.cursor}${page.hasMore ? ' · more events available' : ''}`,
	]
}

// Device-login tokens can be opaque and lack a recognizable Kody prefix.
function containsToken(value: unknown, token: string): boolean {
	if (typeof value === 'string') return value.includes(token)
	return (
		value !== null &&
		typeof value === 'object' &&
		Object.entries(value).some(
			([key, item]) => key !== 'operation' && containsToken(item, token),
		)
	)
}

// Wait for each write before advancing the event cursor. A pipe can close
// even when write() returned true, including on the last line of --once.
function writeChatLine(text: string, signal: AbortSignal) {
	return new Promise<void>((resolve, reject) => {
		const abort = () => reject(signal.reason)
		signal.addEventListener('abort', abort, { once: true })
		process.stdout.once('error', reject)
		process.stdout.write(text, (error) => {
			signal.removeEventListener('abort', abort)
			// On failure Node emits 'error' immediately after the callback.
			if (error) return
			process.stdout.off('error', reject)
			resolve()
		})
	})
}

export async function runChatCommand(input: {
	plan: ChatPlan
	client: OpenApiClientInput
	json: boolean
	stdout?: (text: string) => void
	stderr: (text: string) => void
}) {
	const { plan, json, stdout, stderr } = input
	const interrupt = abortOnInterrupt()
	const { signal } = interrupt
	const client = { ...input.client, signal }
	const scrub = (text: string) =>
		redactChatText(text.replaceAll(client.token, '[redacted]'))
	const print = async (value: unknown, human: () => Array<string>) => {
		signal.throwIfAborted()
		const text = json
			? JSON.stringify(
					value,
					(key, item: unknown) => {
						// A transcript can be forwarded. Include private preferences only
						// when the caller explicitly asks for them on a room snapshot.
						if (
							key === 'trustedActorIds' &&
							(plan.operation !== 'chatRead' || !plan.includeTrust)
						)
							return undefined
						if (
							/^(authorization|token|access_?token|refresh_?token|client_?secret)$/i.test(
								key,
							)
						)
							return '[redacted]'
						return typeof item === 'string' ? scrub(item) : item
					},
					plan.operation === 'tail' ? undefined : 2,
				)
			: human()
					.map((row) => line(scrub(row)))
					.join('\n')
		const record = json && plan.operation === 'tail' ? line(text) : text
		if (stdout) stdout(`${record}\n`)
		else await writeChatLine(`${record}\n`, signal)
	}
	try {
		if (containsToken(plan, client.token))
			throw new Error('Remove credentials before sharing content in chat.')
		switch (plan.operation) {
			case 'tail':
				await tailChat({
					...plan,
					client,
					signal,
					stderr,
					emit: (event) =>
						print(
							{ roomId: plan.roomId, cursor: event.sequence, event },
							() => [formatEvent(event)],
						),
				})
				break
			case 'chatRead': {
				const page = await readChatPage(client, plan.params)
				await print(page, () => formatPage(page))
				break
			}
			case 'chatStreamRead': {
				const page = await readStreamParts(client, plan.params)
				await print(page, () => [
					...page.parts.map(formatEvent),
					`Next index ${page.next}${page.hasMore ? ' · more parts available' : ''}`,
				])
				break
			}
			case 'upload': {
				const file = await uploadChatFile(client, plan)
				await print(file, () => [`Uploaded ${formatAttachment(file)}`])
				break
			}
			case 'download': {
				const file = await downloadChatFile(client, plan)
				await print(file, () => [`Saved ${file.bytes} bytes to ${file.out}.`])
				break
			}
			default: {
				const result = await callOpenApiOperation({
					...client,
					operationId: plan.operation,
					params: plan.params,
				})
				switch (plan.operation) {
					case 'chatList': {
						const { rooms } = result as { rooms: Array<ChatRoom> }
						await print(result, () =>
							rooms.length
								? rooms.map(formatRoom)
								: ['No rooms yet. Use `kody chat create <name>` to start one.'],
						)
						break
					}
					case 'chatJoin':
					case 'chatCreate':
						await print(result, () => [
							formatRoom((result as { room: ChatRoom }).room),
						])
						break
					case 'chatInvite':
						await print(result, () => [(result as { href: string }).href])
						break
					case 'chatSubscribe':
						await print(result, () => [
							`Notifications set to ${(result as { notificationMode: string }).notificationMode}.`,
						])
						break
					case 'chatSeen':
						await print(result, () => [
							`${(result as { unreadCount: number }).unreadCount} unread.`,
						])
						break
					case 'chatActivity': {
						const { activity } = result as { activity: ChatActivity | null }
						await print(result, () => [
							activity === null
								? 'Activity cleared.'
								: formatActivity(activity),
						])
						break
					}
					default: {
						const { event } = result as { event: ChatEvent }
						assertChatEvent(event)
						await print(result, () => [formatEvent(event)])
					}
				}
			}
		}
		return 0
	} catch (error) {
		if (error instanceof Error && 'code' in error && error.code === 'EPIPE')
			return 0
		if (interrupt.signal.aborted) return 130
		if (error instanceof OpenApiError) {
			// Only forward fields used for chat recovery. Keep execution-specific
			// details and unsanitized error codes out of the CLI JSON envelope.
			throw new OpenApiError(line(scrub(error.message)), {
				status: error.status,
				code: error.code && line(scrub(error.code)),
				sent: error.sent,
				rateLimit: error.rateLimit && {
					...error.rateLimit,
					...(error.rateLimit.scope
						? { scope: line(scrub(error.rateLimit.scope)) }
						: {}),
				},
			})
		}
		if (error instanceof DOMException)
			throw new Error(line(scrub(error.message)), { cause: error })
		if (error instanceof Error) error.message = line(scrub(error.message))
		throw error
	} finally {
		interrupt.dispose()
	}
}
