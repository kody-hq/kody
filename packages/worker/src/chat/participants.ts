import type { ChatActor, ChatParticipant } from '#universal/kody-chat.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import type { ChatViewer } from './access.ts'
import {
	transitionParticipant,
	transitionRoom,
	type ParticipantState,
	type RoomState,
} from './state.ts'

type Member = {
	id: string
	user_id: string
	actor: string
	state: ParticipantState
	online_until: number
}
const roomHold = 'room'
const leaseMs = 45_000

export class ChatMembers {
	readonly sql: SqlStorage
	constructor(sql: SqlStorage) {
		this.sql = sql
	}

	get state(): RoomState {
		if (this.sql.exec('SELECT 1 FROM room WHERE deleted=1').toArray().length)
			return 'deleted'
		return this.held(roomHold) ? 'paused' : 'open'
	}

	private held(subject: string) {
		return (
			this.sql
				.exec('SELECT 1 FROM holds WHERE subject=? LIMIT 1', subject)
				.toArray().length > 0
		)
	}

	private mayRelease(viewer: ChatViewer, subject: string) {
		return (
			this.sql
				.exec(
					'SELECT 1 FROM holds WHERE subject=? AND person=? AND (actor=? OR ?=1)',
					subject,
					viewer.userId,
					viewer.actor.id,
					Number(viewer.actor.kind === 'human'),
				)
				.toArray().length > 0
		)
	}

	canResume(viewer: ChatViewer) {
		return this.mayRelease(viewer, roomHold)
	}

	private hold(viewer: ChatViewer, subject: string, active: boolean) {
		if (active) {
			this.sql.exec(
				`INSERT INTO holds(subject,person,actor) VALUES(?,?,?)
				ON CONFLICT(subject,person) DO UPDATE SET actor=excluded.actor WHERE ?=1`,
				subject,
				viewer.userId,
				viewer.actor.id,
				Number(viewer.actor.kind === 'human'),
			)
		} else {
			if (!this.mayRelease(viewer, subject))
				throw new McpCallerError(
					'Only the person who placed this hold can lift it.',
				)
			this.sql.exec(
				'DELETE FROM holds WHERE subject=? AND person=?',
				subject,
				viewer.userId,
			)
		}
	}

	pause(viewer: ChatViewer, active: boolean) {
		if (
			!viewer.room.canWrite ||
			(viewer.actor.kind !== 'human' && !viewer.room.canManage)
		)
			throw new McpCallerError(
				'An owner or room manager can pause communication.',
			)
		const state = this.state
		if (!active || state !== 'paused')
			transitionRoom(state, active ? 'pause' : 'resume')
		this.hold(viewer, roomHold, active)
	}

	private get(id: string) {
		return this.sql
			.exec<Member>('SELECT * FROM participants WHERE id=?', id)
			.toArray()[0]
	}

	check(viewer: ChatViewer, write = false) {
		const state = this.state
		if (state === 'deleted')
			throw new McpCallerError('This room has been deleted.')
		const member = this.get(viewer.actor.id)
		if (member?.state === 'stopped')
			throw new McpCallerError(
				'This bot has been stopped. Ask its owner or the room manager to allow it again.',
			)
		if (write) {
			if (!viewer.room.canWrite)
				throw new McpCallerError('You have read-only access to this room.')
			if (member?.state === 'away')
				throw new McpCallerError(
					'Join this room before sending another message.',
				)
			transitionRoom(state, 'publish')
		}
		return member
	}

	join(viewer: ChatViewer) {
		const current = this.check(viewer)
		if (current?.state === 'joined') return false
		if (
			!current &&
			this.sql.exec<{ n: number }>('SELECT count(*) n FROM participants').one()
				.n >= 512
		)
			throw new McpCallerError('This room has reached 512 participants.')
		const state = transitionParticipant(current?.state ?? 'away', 'join')
		this.sql.exec(
			`INSERT INTO participants (id,user_id,actor,state) VALUES(?,?,?,?)
			ON CONFLICT(id) DO UPDATE SET state=excluded.state,actor=excluded.actor`,
			viewer.actor.id,
			viewer.userId,
			JSON.stringify(viewer.actor),
			state,
		)
		return true
	}

	leave(viewer: ChatViewer) {
		const next = transitionParticipant(
			this.get(viewer.actor.id)?.state ?? 'away',
			'leave',
		)
		this.sql.exec(
			'UPDATE participants SET state=?,online_until=0 WHERE id=?',
			next,
			viewer.actor.id,
		)
	}

	/** Polling renews a short lease. Browser presence instead follows open sockets. */
	renew(viewer: ChatViewer, now: number) {
		const member = this.get(viewer.actor.id)
		if (!member || member.state !== 'joined') return false
		if (member.online_until < now + leaseMs - 5_000)
			this.sql.exec(
				'UPDATE participants SET online_until=? WHERE id=?',
				now + leaseMs,
				viewer.actor.id,
			)
		return member.online_until <= now
	}

	expire(now: number) {
		return this.sql
			.exec<{ id: string }>(
				`UPDATE participants SET online_until=0
			WHERE online_until>0 AND online_until<=? RETURNING id`,
				now,
			)
			.toArray()
	}

	isLeased(actorId: string) {
		return (this.get(actorId)?.online_until ?? 0) > Date.now()
	}

	nextExpiry() {
		return this.sql
			.exec<{ at: number | null }>(
				'SELECT min(online_until) at FROM participants WHERE online_until>0',
			)
			.one().at
	}

	private controls(viewer: ChatViewer, member: Member) {
		return (
			((viewer.actor.kind === 'human' && viewer.userId === member.user_id) ||
				(viewer.room.canManage && viewer.actor.id !== member.id)) &&
			(JSON.parse(member.actor) as ChatActor).kind === 'agent'
		)
	}

	changeBot(viewer: ChatViewer, id: string, stop: boolean) {
		const member = this.get(id)
		if (!member || !this.controls(viewer, member))
			throw new McpCallerError(
				'Only the bot owner or room manager can control this participant.',
			)
		this.hold(viewer, id, stop)
		if ((stop && member.state === 'stopped') || (!stop && this.held(id))) return
		const next = transitionParticipant(member.state, stop ? 'stop' : 'allow')
		// Allow restores future notifications. Do not wake the bot for notices
		// queued before this release, including presence (a separate clock).
		if (!stop) {
			this.sql.exec(
				`INSERT OR REPLACE INTO notice_cutoffs(actor, sequence, presence_ms)
				 VALUES(?,(SELECT coalesce(max(sequence),0) FROM events),?)`,
				id,
				Date.now(),
			)
		}
		this.sql.exec(
			'UPDATE participants SET state=?,online_until=0 WHERE id=?',
			next,
			id,
		)
	}

	noticeRecipients(ids: Array<string>, cursor: number, presence: boolean) {
		// A package need not have posted in order to subscribe. Unknown actors
		// have no stop or cutoff, and still pass through the live grant check.
		const blocked = new Set(
			this.sql
				.exec<{ id: string }>(
					`SELECT p.id FROM participants p
				 LEFT JOIN notice_cutoffs c ON c.actor=p.id
				 WHERE p.id IN (SELECT value FROM json_each(?))
				 AND (p.state='stopped' OR ? <= ${presence ? 'c.presence_ms' : 'c.sequence'})`,
					JSON.stringify(ids),
					cursor,
				)
				.toArray()
				.map((row) => row.id),
		)
		return ids.filter((id) => !blocked.has(id))
	}

	trust(viewer: ChatViewer, id: string, trusted: boolean) {
		if (
			viewer.actor.kind !== 'human' ||
			id === viewer.actor.id ||
			!this.get(id)
		)
			throw new McpCallerError(
				'Choose another participant in the Kody website to set your trust preference.',
			)
		this.sql.exec(
			trusted
				? 'INSERT OR IGNORE INTO trust(person,subject) VALUES(?,?)'
				: 'DELETE FROM trust WHERE person=? AND subject=?',
			viewer.userId,
			id,
		)
		return { trustedActorIds: this.trusted(viewer) }
	}

	trusted(viewer: ChatViewer) {
		return this.sql
			.exec<{ subject: string }>(
				'SELECT subject FROM trust WHERE person=? ORDER BY subject',
				viewer.userId,
			)
			.toArray()
			.map((row) => row.subject)
	}

	list(
		viewer: ChatViewer,
		connected: ReadonlySet<string>,
		now: number,
	): Array<ChatParticipant> {
		const members = this.sql.exec<Member>(
			`SELECT * FROM participants WHERE state<>'away' ORDER BY rowid`,
		)
		const stoppedByMe = new Set(
			this.sql
				.exec<{ subject: string }>(
					'SELECT subject FROM holds WHERE person=? AND (actor=? OR ?=1)',
					viewer.userId,
					viewer.actor.id,
					Number(viewer.actor.kind === 'human'),
				)
				.toArray()
				.map((row) => row.subject),
		)
		return members.toArray().map((member) => ({
			actor: JSON.parse(member.actor) as ChatActor,
			stopped: member.state === 'stopped',
			online:
				member.state === 'joined' &&
				(member.online_until > now || connected.has(member.id)),
			canControl:
				this.controls(viewer, member) &&
				(member.state !== 'stopped' || stoppedByMe.has(member.id)),
		}))
	}
}
