import type {
	ChatAction,
	ChatEvent,
	ChatMessage,
} from '#universal/kody-chat.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import type { ChatViewer } from './access.ts'
import type { ChatHistory } from './history.ts'
import type { ChatMembers } from './participants.ts'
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

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' })

/** Synchronous by design. The caller wraps a command in a single SQLite transaction. */
export class ChatCommands {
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

	private base(viewer: ChatViewer) {
		return {
			sequence: this.history.head + 1,
			at: new Date().toISOString(),
			actor: viewer.actor,
			trust: 'untrusted' as const,
		}
	}

	private control(
		viewer: ChatViewer,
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

	join(viewer: ChatViewer) {
		if (this.members.join(viewer)) this.control(viewer, 'join', viewer.actor.id)
	}

	apply(viewer: ChatViewer, command: RoomCommand, recipients: Recipients = {}) {
		this.members.check(viewer)
		const { inbox } = this.history
		switch (command.type) {
			case 'subscribe':
				return inbox.subscribe(viewer, command.mode, this.history.head)
			case 'seen':
				return inbox.markSeen(viewer, command.sequence, this.history.head)
			case 'join':
				this.join(viewer)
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
				this.join(viewer)
				switch (command.type) {
					case 'send':
						return { event: this.send(viewer, command, recipients) }
					case 'answer':
						return { event: this.answer(viewer, command) }
					case 'react':
						return { event: this.react(viewer, command) }
					case 'stream':
						return { event: this.stream(viewer, command) }
				}
		}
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
			question = null,
			client_id: clientId = null,
		} = command
		if (!text && !attachments.length)
			throw new McpCallerError('Write a message or attach a file.')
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
		const prior = receipt
			? this.history.receipt(viewer.actor, receipt)
			: undefined
		if (prior) {
			if (
				prior.type !== 'message' ||
				prior.text !== text ||
				prior.replyTo !== replyTo ||
				JSON.stringify(prior.question) !== JSON.stringify(question) ||
				JSON.stringify(prior.attachments.map((a) => a.id)) !==
					JSON.stringify(attachments)
			)
				throw new McpCallerError(
					'That client_id was used for a different message.',
				)
			return prior
		}
		if (replyTo) this.history.message(replyTo)
		const event: ChatMessage = {
			...this.base(viewer),
			type: 'message',
			text,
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
		const { question } = this.history.message(target)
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

	private react(viewer: ChatViewer, command: Action<'react'>) {
		const { emoji, active, sequence: target } = command
		if (
			!/[\p{Extended_Pictographic}\p{Emoji_Presentation}\u20E3]/u.test(emoji) ||
			[...segmenter.segment(emoji)].length !== 1
		)
			throw new McpCallerError('Choose a single emoji.')
		this.history.message(target)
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
		const { index, stream_id: streamId, attachment_id: id, final } = command
		const { sql } = this.history
		const receipt = `media:${streamId}:${index}`
		const prior = this.history.receipt(viewer.actor, receipt)
		if (prior) {
			if (
				prior.type !== 'media' ||
				prior.attachment?.id !== id ||
				prior.final !== final
			)
				throw new McpCallerError(
					'That part of this stream was already published with different content.',
				)
			return prior
		}
		const stream = sql
			.exec<{
				actor: string
				last_index: number
				media_type: string
				ended: number
			}>(
				'SELECT actor,last_index,media_type,ended FROM streams WHERE id=?',
				streamId,
			)
			.toArray()[0]
		if (
			(stream && (stream.actor !== viewer.actor.id || stream.ended)) ||
			index !== (stream ? stream.last_index + 1 : 0) ||
			(!id && (!stream || !final))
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
			throw new McpCallerError('This room already has 16 active broadcasts.')
		const attachment = id ? this.media.claim(viewer.actor.id, [id])[0]! : null
		const mediaType = attachment?.mediaType ?? stream?.media_type
		if (
			!mediaType ||
			!/^(audio|video)\//.test(mediaType) ||
			(stream && stream.media_type !== mediaType)
		)
			throw new McpCallerError(
				'All parts must use the same audio or video format.',
			)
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
		const event = this.history.append(
			viewer,
			{
				...this.base(viewer),
				type: 'media',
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
