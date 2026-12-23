import { chatMentions } from '@kody-internal/shared/chat-mentions.ts'
import { chatTranscriptType } from '#universal/chat-protocol.ts'
import type {
	ChatAction,
	ChatActivity,
	ChatCue,
	ChatEvent,
	ChatMessage,
} from '#universal/kody-chat.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import type { ChatPublisher, ChatViewer } from './access.ts'
import type { ChatHistory } from './history.ts'
import type { ChatMembers } from './participants.ts'
import {
	sameBotMentions,
	sameVoiceTargets,
	voiceMentions,
} from './voice-mentions.ts'
import { transitionRoom } from './state.ts'
import type { ChatMediaStore } from './media.ts'

export type RoomCommand = Exclude<ChatAction, { type: 'upload' }>
type Action<K extends RoomCommand['type']> = Extract<RoomCommand, { type: K }>
type ControlEvent = Extract<ChatEvent, { type: 'control' }>
/** Server-resolved identities. Never accepted as part of the wire action. */
export type Recipients = {
	mentions?: Array<string>
	questionTo?: string
	invitee?: string
}

let segmenter: Intl.Segmenter | undefined
function isSingleEmoji(emoji: string) {
	if (!/[\p{Extended_Pictographic}\p{Emoji_Presentation}\u20E3]/u.test(emoji))
		return false
	segmenter ??= new Intl.Segmenter('en', { granularity: 'grapheme' })
	return [...segmenter.segment(emoji)].length === 1
}

/** Synchronous by design. The caller wraps a command in a single SQLite transaction. */
export class ChatCommands {
	rosterChanged = false
	readonly history: ChatHistory
	readonly members: ChatMembers
	private readonly media: Pick<ChatMediaStore, 'claim'>
	constructor(
		history: ChatHistory,
		members: ChatMembers,
		media: Pick<ChatMediaStore, 'claim'>,
	) {
		this.history = history
		this.members = members
		this.media = media
	}

	private base(viewer: ChatPublisher) {
		return {
			sequence: this.history.head + 1,
			at: new Date().toISOString(),
			actor: this.members.actor(viewer.actor),
			trust: 'untrusted' as const,
		}
	}

	private control(
		viewer: ChatPublisher,
		action: ControlEvent['action'],
		participantId: string | null = null,
		username: string | null = null,
		targets: Array<string> = [],
	) {
		return this.history.append(
			viewer,
			{
				...this.base(viewer),
				type: 'control',
				action,
				participantId,
				username,
				paused: this.members.state === 'paused',
			},
			undefined,
			targets,
		)
	}

	releaseOrphans(
		publisher: Extract<ChatPublisher, { userId: null }>,
		ids: Array<number>,
	) {
		for (const target of this.members.releaseOrphans(ids)) {
			this.control(publisher, target === null ? 'resume' : 'allow', target)
		}
	}

	join(viewer: ChatViewer, name?: string) {
		// Every publisher is identifiable and stoppable. A profile without
		// presence rights never emits a separate arrival or a heartbeat.
		const change = this.members.join(viewer, name)
		this.rosterChanged = !!change
		if (change === 'joined' && viewer.room.actions.includes('presence'))
			this.control(viewer, 'join', viewer.actor.id)
	}

	apply(viewer: ChatViewer, command: RoomCommand, recipients: Recipients = {}) {
		this.members.check(viewer)
		const { inbox } = this.history
		switch (command.type) {
			case 'activity':
				return this.activity(viewer, command)
			case 'subscribe':
				return inbox.subscribe(viewer, command.mode, this.history.head)
			case 'seen':
				return inbox.markSeen(viewer, command.sequence, this.history.head)
			case 'join':
				if (
					!viewer.room.actions.includes('presence') &&
					!(
						viewer.actor.kind === 'agent' &&
						this.members.check(viewer)?.state === 'away'
					)
				)
					throw new McpCallerError('Joining a room requires chat:presence.')
				this.join(viewer, command.name)
				return { room: viewer.room }
			case 'create':
				if (!this.history.head) {
					this.members.join(viewer)
					this.control(viewer, 'create', viewer.actor.id)
				}
				return { room: viewer.room }
			case 'delete':
				transitionRoom(this.members.state, 'delete')
				this.history.sql.exec(
					'UPDATE room SET deleted=1,deleted_by=?',
					viewer.userId,
				)
				return { event: this.control(viewer, 'delete') }
			case 'invite': {
				if (!viewer.room.canManage || !recipients.invitee)
					throw new McpCallerError('Room manager access is required.')
				this.control(viewer, 'invite', null, command.username, [
					recipients.invitee,
				])
				return { href: viewer.room.href }
			}
			case 'control': {
				const { action, participant_id: id } = command
				switch (action) {
					case 'pause':
					case 'resume':
						this.members.pause(viewer, action === 'pause')
						if (action === 'pause') this.interrupt()
						break
					case 'leave':
						this.members.leave(viewer)
						this.interrupt(viewer.actor.id)
						inbox.subscribe(viewer, 'muted', this.history.head)
						break
					case 'trust':
					case 'untrust':
						return this.members.trust(viewer, id ?? '', action === 'trust')
					case 'stop':
					case 'allow':
						this.members.changeBot(viewer, id ?? '', action === 'stop')
						if (action === 'stop') this.interrupt(id)
						break
				}
				return { event: this.control(viewer, action, id ?? null) }
			}
			default:
				this.members.check(viewer, true)
				// Record the authenticated publisher for owner controls, but never
				// announce a synthetic arrival for a historical import.
				if (command.type === 'stream' && command.archive)
					this.members.join(viewer)
				else this.join(viewer)
				switch (command.type) {
					case 'send':
						return { event: this.send(viewer, command, recipients) }
					case 'answer':
						return { event: this.answer(viewer, command) }
					case 'edit':
						return { event: this.edit(viewer, command) }
					case 'react':
						return { event: this.react(viewer, command) }
					case 'stream':
						return { event: this.stream(viewer, command) }
				}
		}
	}

	private activity(viewer: ChatViewer, command: Action<'activity'>) {
		const { state, thread_id: threadId, sequence } = command
		const { actor } = viewer
		if (this.members.check(viewer, true)?.state !== 'joined')
			throw new McpCallerError('Join this room before sharing activity.')
		if (state === 'idle') {
			if (sequence)
				throw new McpCallerError('Omit sequence when clearing activity.')
			this.members.clearActivity(actor.id, threadId)
			return { activity: null }
		}
		if ((state === 'typing') !== (actor.kind === 'human'))
			throw new McpCallerError(
				'Typing is for people. Agents can acknowledge a message or signal a reply.',
			)
		if (
			(state === 'acknowledged' && !sequence) ||
			(state === 'typing' && sequence)
		)
			throw new McpCallerError(
				'Acknowledge a message by sequence. Omit sequence when typing.',
			)
		if (threadId) this.history.root(threadId)
		if (sequence) {
			const target = this.history.event(sequence)
			// A spoken mention points to one caption part. Only its recipient
			// can acknowledge that part, inside its original meeting thread.
			if (target.type === 'media') {
				if (
					!threadId ||
					target.threadId !== threadId ||
					!viewer.room.actions.includes('read_stream') ||
					!target.botMentions?.some((bot) => bot.participant_id === actor.id)
				)
					throw new McpCallerError(
						'Choose a message or a spoken mention addressed to you in this thread.',
					)
			} else if (
				target.type !== 'message' ||
				(target.threadId !== threadId && target.sequence !== threadId)
			)
				throw new McpCallerError(
					'Choose a message in this conversation or thread.',
				)
		}
		const now = Date.now()
		const ttl = { typing: 6_000, acknowledged: 30_000, responding: 60_000 }[
			state
		]
		const activity: ChatActivity = {
			state,
			threadId,
			sequence,
			expiresAt: new Date(now + ttl).toISOString(),
		}
		const changed = this.members.activity(actor.id, activity, now)
		// Only explicit agent intent is subscribable. Human typing, idle, and
		// repeated heartbeats never turn into notifications or room events.
		if (changed && state !== 'typing')
			this.history.outbox.activity(viewer, now, threadId)
		return { activity }
	}

	/** The receipt is immutable and scoped to the authenticated sender. Check
	 * before looking up mutable usernames and again inside the transaction. */
	sent(viewer: ChatViewer, command: Action<'send'>) {
		if (!command.client_id) return
		const prior = this.history.receipt(
			viewer.actor,
			`message:${command.client_id}`,
		)
		if (!prior) return
		const question = command.question
		if (
			prior.type !== 'message' ||
			prior.text !== (command.text ?? '') ||
			prior.replyTo !== (command.reply_to ?? null) ||
			prior.threadId !== command.thread_id ||
			!sameBotMentions(prior.botMentions, command.bot_mentions) ||
			prior.question?.to !== question?.to ||
			prior.question?.participant_id !== question?.participant_id ||
			prior.question?.approval !== question?.approval ||
			JSON.stringify(prior.question?.choices) !==
				JSON.stringify(question?.choices) ||
			JSON.stringify(prior.attachments.map((a) => a.id)) !==
				JSON.stringify(command.attachments ?? [])
		)
			throw new McpCallerError(
				'That client_id was used for a different message.',
			)
		return prior
	}

	private send(
		viewer: ChatViewer,
		command: Action<'send'>,
		recipients: Recipients,
	) {
		const {
			text = '',
			attachments = [],
			reply_to: replyTo = null,
			thread_id: threadId,
			question = null,
			client_id: clientId = null,
		} = command
		const prior = this.sent(viewer, command)
		if (prior) return prior
		if (!text && !attachments.length)
			throw new McpCallerError('Write a message or attach a file.')
		if (command.bot_mentions)
			this.members.verifyBots(text, command.bot_mentions)
		if (
			question &&
			(!text ||
				!recipients.questionTo ||
				new Set(question.choices).size !== question.choices.length)
		)
			throw new McpCallerError(
				'Include a question, an addressee and distinct choices.',
			)
		const receipt = clientId ? `message:${clientId}` : undefined
		if (question?.participant_id)
			this.members.verifyRecipient(
				question.participant_id,
				recipients.questionTo!,
			)
		if (replyTo && this.history.message(replyTo).threadId !== threadId)
			throw new McpCallerError(
				'Quote a message from the same conversation or thread.',
			)
		const base = this.base(viewer)
		const event: ChatMessage = {
			...base,
			...(threadId && {
				threadId,
				threadPosition: this.history.addReply(threadId, base.sequence),
			}),
			type: 'message',
			text,
			...(command.bot_mentions && { botMentions: command.bot_mentions }),
			replyTo,
			question,
			answer: null,
			attachments: this.media.claim(viewer.actor.id, attachments),
			reactions: [],
			clientId,
		}
		if (question)
			this.history.sql.exec(
				'INSERT INTO questions(target,person) VALUES(?,?)',
				event.sequence,
				recipients.questionTo!,
			)
		return this.history.append(viewer, event, receipt, recipients.mentions)
	}

	private answer(viewer: ChatViewer, command: Action<'answer'>) {
		const { sequence: target, choice } = command
		const { question, threadId } = this.history.message(target)
		const row = this.history.sql
			.exec<{ person: string; answer: number | null }>(
				'SELECT person,answer FROM questions WHERE target=?',
				target,
			)
			.toArray()[0]
		if (
			!question ||
			!row ||
			row.person !== viewer.userId ||
			!question.choices.includes(choice)
		)
			throw new McpCallerError(
				'The recipient must select one of the offered choices.',
			)
		if (question.approval && viewer.actor.kind !== 'human')
			throw new McpCallerError(
				'Only the addressed person can approve in the Kody website.',
			)
		const permission = question.approval ? 'approve' : 'answer'
		if (!viewer.room.actions.includes(permission))
			throw new McpCallerError(
				`This question requires chat:${permission} in this room.`,
			)
		if (row.answer !== null) {
			const prior = this.history.event(row.answer)
			if (
				prior.type === 'answer' &&
				prior.actor.id === viewer.actor.id &&
				prior.choice === choice
			)
				return prior
			throw new McpCallerError('This question already has an answer.')
		}
		const event = this.history.append(viewer, {
			...this.base(viewer),
			type: 'answer',
			...(threadId && { threadId }),
			target,
			choice,
		})
		this.history.sql.exec(
			'UPDATE questions SET answer=? WHERE target=?',
			event.sequence,
			target,
		)
		return event
	}

	private edit(viewer: ChatViewer, command: Action<'edit'>) {
		const { sequence: target, thread_id: threadId, text, revision } = command
		const message = this.history.message(target)
		if (
			viewer.actor.kind !== 'human' ||
			message.actor.kind !== 'human' ||
			viewer.actor.id !== message.actor.id
		)
			throw new McpCallerError('You can only edit your own messages.')
		if (message.deleted && text === null && message.revision)
			return this.history.event(message.revision)
		if (
			message.deleted ||
			message.question ||
			message.threadId !== threadId ||
			(text !== null && !text.trim())
		)
			throw new McpCallerError('This message cannot be edited here.')
		if ((message.revision ?? 0) !== revision) {
			if (message.text === text && message.revision)
				return this.history.event(message.revision)
			throw new McpCallerError(
				'This message changed elsewhere. Cancel and reopen the edit to see the latest text.',
			)
		}
		if (text === null) {
			this.history.redact(message)
			return this.history.append(viewer, {
				...this.base(viewer),
				type: 'edit',
				target,
				text: '',
				deleted: true,
				threadId,
			})
		}
		const handles = new Set(
			Array.from(chatMentions(text), (token) =>
				token.team ? null : token.handle,
			),
		)
		const pins = message.botMentions?.filter(({ handle }) =>
			handles.has(handle),
		)
		return this.history.append(viewer, {
			...this.base(viewer),
			type: 'edit',
			target,
			text,
			threadId,
			...(pins?.length && { botMentions: pins }),
		})
	}

	private react(viewer: ChatViewer, command: Action<'react'>) {
		const { emoji, active, sequence: target } = command
		if (!isSingleEmoji(emoji))
			throw new McpCallerError('Choose a single emoji.')
		const { threadId, deleted } = this.history.message(target)
		if (deleted) throw new McpCallerError('This message was deleted.')
		const { sql } = this.history
		const params = [target, viewer.actor.id, emoji]
		const prior = sql
			.exec<{ sequence: number; active: number }>(
				'SELECT sequence,active FROM reactions WHERE target=? AND actor=? AND emoji=?',
				...params,
			)
			.toArray()[0]
		if (prior?.active === Number(active))
			return this.history.event(prior.sequence)
		if (
			active &&
			sql
				.exec<{ n: number }>(
					'SELECT count(*) n FROM reactions WHERE target=? AND active=1',
					target,
				)
				.one().n >= 512
		)
			throw new McpCallerError('This message has reached its reaction limit.')
		const event = this.history.append(viewer, {
			...this.base(viewer),
			type: 'reaction',
			...(threadId && { threadId }),
			target,
			emoji,
			active,
		})
		sql.exec(
			`INSERT INTO reactions(target,actor,emoji,active,sequence) VALUES(?,?,?,?,?)
			ON CONFLICT(target,actor,emoji) DO UPDATE SET active=excluded.active,sequence=excluded.sequence`,
			...params,
			Number(active),
			event.sequence,
		)
		return event
	}

	/** Interrupted recordings get a terminal event so humans can play the
	 * published prefix and tails never wait forever for a final part. */
	interrupt(actor?: string, through = Number.MAX_SAFE_INTEGER) {
		const rows = this.history.sql
			.exec<{ id: string; last_index: number; broadcaster: string }>(
				`SELECT id,last_index,broadcaster FROM streams WHERE ended=0 AND expires<=? AND (? IS NULL OR actor=?)`,
				through,
				actor ?? null,
				actor ?? null,
			)
			.toArray()
		for (const row of rows) {
			const viewer = JSON.parse(row.broadcaster) as ChatViewer
			this.stream(
				viewer,
				{
					type: 'stream',
					room_id: viewer.room.id,
					stream_id: row.id,
					index: row.last_index + 1,
					final: true,
				},
				true,
			)
		}
	}

	private stream(
		viewer: ChatViewer,
		command: Action<'stream'>,
		interrupted = false,
	) {
		const {
			index,
			stream_id: streamId,
			attachment_id: id,
			final,
			title,
			audio_layout,
			source_stream_id,
			cues,
			voice_targets,
			archive,
		} = command
		if (voice_targets && (index !== 0 || !cues || final || archive))
			throw new McpCallerError(
				'Choose bots on the first live transcript part only.',
			)
		if (
			archive &&
			(index !== 0 ||
				!id ||
				!title ||
				!final ||
				cues ||
				source_stream_id ||
				audio_layout)
		)
			throw new McpCallerError(
				'Import a titled conversation with one completed text attachment, index 0 and final true.',
			)
		if (index && (source_stream_id || audio_layout))
			throw new McpCallerError(
				'Set the source recording or audio layout on part zero only.',
			)
		if ((cues && id) || (source_stream_id && !cues) || (audio_layout && !id))
			throw new McpCallerError(
				'Choose a file or transcript lines. A source recording belongs only on a transcript.',
			)
		if (
			cues?.some(
				(line, i) =>
					line.end_ms <= line.start_ms ||
					(i > 0 && line.start_ms < cues[i - 1]!.start_ms),
			)
		)
			throw new McpCallerError(
				'Use increasing transcript start times and a later end time per line.',
			)
		if (index && title)
			throw new McpCallerError('Set the stream title on part zero only.')
		const { sql } = this.history
		const receipt = `media:${streamId}:${index}`
		const requirePublisher = (mediaType: string | undefined) => {
			const action = archive
				? 'import'
				: mediaType === chatTranscriptType
					? 'transcribe'
					: 'stream'
			if (!interrupted && !viewer.room.actions.includes(action))
				throw new McpCallerError(
					`This stream requires chat:${action} in this room.`,
				)
		}
		const prior = this.history.receipt(viewer.actor, receipt)
		if (prior) {
			if (
				prior.type !== 'media' ||
				prior.attachment?.id !== id ||
				(!index &&
					(prior.title !== title ||
						prior.sourceStreamId !== source_stream_id ||
						(cues && !sameVoiceTargets(sql, streamId, voice_targets)) ||
						(!source_stream_id && prior.audioLayout !== audio_layout))) ||
				JSON.stringify(prior.archive) !== JSON.stringify(archive) ||
				JSON.stringify(prior.cues) !== JSON.stringify(cues) ||
				prior.final !== final
			)
				throw new McpCallerError(
					'That part of this stream was already published with different content.',
				)
			requirePublisher(prior.mediaType)
			return prior
		}
		const stream = sql
			.exec<{
				actor: string
				last_index: number
				media_type: string
				ended: number
				root: number
				title: string | null
				source: string | null
				layout: 'mixed' | 'tab-mic' | null
				last_cue: string | null
			}>(
				`SELECT s.actor,s.last_index,s.media_type,s.ended,
 coalesce(json_extract(e.event,'$.threadId'),p.sequence) AS root,
 json_extract(e.event,'$.title') AS title, json_extract(e.event,'$.sourceStreamId') AS source,
 json_extract(e.event,'$.audioLayout') AS layout,
 json_extract(last.event,'$.cues[#-1]') AS last_cue
 FROM streams s JOIN stream_parts p ON p.stream=s.id AND p.part=0
 JOIN events e ON e.sequence=p.sequence
 JOIN stream_parts tail ON tail.stream=s.id AND tail.part=s.last_index
 JOIN events last ON last.sequence=tail.sequence WHERE s.id=?`,
				streamId,
			)
			.toArray()[0]
		if (
			(stream && (stream.actor !== viewer.actor.id || stream.ended)) ||
			index !== (stream ? stream.last_index + 1 : 0) ||
			(!id && !cues && (!stream || !final))
		)
			throw new McpCallerError(
				'Append the next part of your open stream, starting at index 0.',
			)
		if (
			!stream &&
			!final &&
			sql
				.exec<{ n: number }>('SELECT count(*) n FROM streams WHERE ended=0')
				.one().n >= 16
		)
			throw new McpCallerError('This room already has 16 active streams.')
		const attachment = id ? this.media.claim(viewer.actor.id, [id])[0]! : null
		const mediaType = cues
			? chatTranscriptType
			: (attachment?.mediaType ?? stream?.media_type)
		requirePublisher(mediaType)
		if (
			archive &&
			(!attachment?.bytes ||
				!/^text\/(plain|markdown)$/i.test(attachment.mediaType))
		)
			throw new McpCallerError(
				'Import a nonempty UTF-8 text/plain or text/markdown transcript.',
			)
		if (attachment?.mediaType.toLowerCase() === chatTranscriptType)
			throw new McpCallerError('Use cues to publish a transcript.')
		if (audio_layout && !/^(audio|video)\//i.test(mediaType ?? ''))
			throw new McpCallerError('An audio layout requires audio or video.')
		const previous =
			cues && stream?.last_cue
				? (JSON.parse(stream.last_cue) as ChatCue)
				: undefined
		if (cues && previous && cues[0]!.start_ms < previous.start_ms)
			throw new McpCallerError('Continue the transcript in start time order.')
		if (!mediaType || (stream && stream.media_type !== mediaType))
			throw new McpCallerError(
				'Use the same media type for every part of a stream.',
			)
		const base = this.base(viewer)
		const streamTitle = title ?? stream?.title
		const sourceStreamId = source_stream_id ?? stream?.source
		let audioLayout = audio_layout ?? stream?.layout
		let root = stream?.root ?? base.sequence
		if (source_stream_id) {
			const source = sql
				.exec<{
					sequence: number
					media_type: string
					layout: 'tab-mic' | 'mixed' | null
				}>(
					`SELECT p.sequence,s.media_type,json_extract(e.event,'$.audioLayout') AS layout FROM streams s JOIN stream_parts p
 ON p.stream=s.id AND p.part=0 JOIN events e ON e.sequence=p.sequence WHERE s.id=?`,
					source_stream_id,
				)
				.toArray()[0]
			if (!source || !/^(audio|video)\//i.test(source.media_type))
				throw new McpCallerError(
					'Choose an audio or video stream in this room as the transcript source.',
				)
			root = source.sequence
			audioLayout = source.layout
		}
		sql.exec(
			`INSERT INTO streams(id,actor,last_index,media_type,ended,bytes,expires,broadcaster) VALUES(?,?,?,?,?,?,?,?)
			ON CONFLICT(id) DO UPDATE SET last_index=excluded.last_index,ended=excluded.ended,
			bytes=streams.bytes+excluded.bytes,expires=excluded.expires,broadcaster=excluded.broadcaster`,
			streamId,
			viewer.actor.id,
			index,
			mediaType,
			Number(final),
			attachment?.bytes ?? 0,
			final ? null : Date.now() + 90_000,
			final ? null : JSON.stringify(viewer),
		)
		const botMentions =
			cues &&
			voiceMentions({
				members: this.members,
				stream: streamId,
				cues,
				previous,
				targets: voice_targets,
				canMention: viewer.room.actions.includes('mention'),
				publisher: viewer.actor.id,
				source: sourceStreamId ?? undefined,
				now: Date.parse(base.at),
			})
		const event = this.history.append(
			viewer,
			{
				...base,
				type: 'media',
				...(botMentions && { botMentions }),
				threadId: root,
				...(audioLayout && { audioLayout }),
				...(sourceStreamId && { sourceStreamId }),
				...(cues && { cues }),
				...(archive && { archive }),
				...(streamTitle && { title: streamTitle }),
				mediaType,
				...(interrupted ? { interrupted: true } : {}),
				index,
				streamId,
				attachment,
				final,
			},
			receipt,
		)
		sql.exec(
			'INSERT INTO stream_parts(stream,part,sequence) VALUES(?,?,?)',
			streamId,
			index,
			event.sequence,
		)
		return event
	}
}
