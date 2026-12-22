import type {
	ChatActivity,
	ChatActor,
	ChatBotMention,
	ChatParticipant,
} from '#universal/kody-chat.ts'
import { chatMentions } from '@kody-internal/shared/chat-mentions.ts'
import { botHandles, displayActor, type RosterActor } from './agent-names.ts'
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

	// Ordinary writes only need recovery when blocked.
	hasHolds(actor?: string) {
		return actor
			? this.held(roomHold) || this.held(actor)
			: this.sql.exec('SELECT 1 FROM holds LIMIT 1').toArray().length > 0
	}

	holdBatch(after: number) {
		return this.sql
			.exec<{ id: number; person: string }>(
				'SELECT rowid AS id,person FROM holds WHERE rowid>? ORDER BY rowid LIMIT 16',
				after,
			)
			.toArray()
	}

	releaseOrphans(ids: Array<number>) {
		const released = this.sql
			.exec<{ subject: string }>(
				'DELETE FROM holds WHERE rowid IN (SELECT value FROM json_each(?)) RETURNING subject',
				JSON.stringify(ids),
			)
			.toArray()
		const changes: Array<string | null> = []
		for (const subject of new Set(released.map((row) => row.subject))) {
			if (this.held(subject)) continue
			if (subject === roomHold) changes.push(null)
			else {
				this.transitionBot(subject, 'stopped', false)
				changes.push(subject)
			}
		}
		return changes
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
			active &&
			(!viewer.room.actions.includes('pause') ||
				(viewer.actor.kind !== 'human' &&
					!viewer.room.actions.includes('moderate')))
		)
			throw new McpCallerError(
				'An owner or room manager can pause communication.',
			)
		const state = this.state
		if (!active || state !== 'paused')
			transitionRoom(state, active ? 'pause' : 'resume')
		this.hold(viewer, roomHold, active)
		if (active) this.sql.exec('DELETE FROM activity')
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
			// A passive website socket never rejoins. Let the next authorized
			// human publication rejoin silently, including staged attachments.
			if (
				member?.state === 'away' &&
				(viewer.actor.kind !== 'human' ||
					viewer.room.actions.includes('presence'))
			)
				throw new McpCallerError(
					'Join this room before sending another message.',
				)
			transitionRoom(state, 'publish')
		}
		return member
	}

	private roomName(member: Member | undefined) {
		return member
			? (JSON.parse(member.actor) as RosterActor).roomName
			: undefined
	}

	actor(actor: ChatActor) {
		if (actor.kind !== 'agent' || actor.source === 'system') return actor
		return displayActor({
			...actor,
			roomName: this.roomName(this.get(actor.id)),
		})
	}

	join(viewer: ChatViewer, name?: string) {
		const current = this.check(viewer)
		if (
			name !== undefined &&
			(viewer.actor.kind !== 'agent' ||
				!viewer.room.actions.includes('presence'))
		)
			throw new McpCallerError(
				'Only an agent with chat:presence can choose a room name.',
			)
		const actor = JSON.stringify(
			viewer.actor.kind === 'human'
				? viewer.actor
				: {
						...viewer.actor,
						roomName: name ?? this.roomName(current),
					},
		)
		const joining = current?.state !== 'joined'
		if (!joining && current.actor === actor) return
		if (
			!current &&
			this.sql.exec<{ n: number }>('SELECT count(*) n FROM participants').one()
				.n >= 512
		)
			throw new McpCallerError('This room has reached 512 participants.')
		const state = joining
			? transitionParticipant(current?.state ?? 'away', 'join')
			: 'joined'
		this.sql.exec(
			`INSERT INTO participants (id,user_id,actor,state) VALUES(?,?,?,?)
			ON CONFLICT(id) DO UPDATE SET state=excluded.state,actor=excluded.actor`,
			viewer.actor.id,
			viewer.userId,
			actor,
			state,
		)
		// The current roster describes the account today. Event authors remain
		// the immutable snapshots recorded when each message was published.
		for (const row of this.sql
			.exec<{ id: string; actor: string }>(
				'SELECT id,actor FROM participants WHERE user_id=? AND id<>?',
				viewer.userId,
				viewer.actor.id,
			)
			.toArray()) {
			const peer = JSON.parse(row.actor) as ChatActor
			if (peer.username === viewer.actor.username) continue
			peer.username = viewer.actor.username
			peer.name =
				peer.kind === 'human'
					? peer.username
					: (peer.profile ?? `${peer.username}’s bot`)
			this.sql.exec(
				'UPDATE participants SET actor=? WHERE id=?',
				JSON.stringify(peer),
				row.id,
			)
		}
		return joining ? 'joined' : 'refreshed'
	}

	// The account directory resolves current handles. Roster names are
	// snapshots, so only a selection by stable participant ID adds a check.
	verifyRecipient(id: string, person: string) {
		if (this.get(id)?.user_id !== person)
			throw new McpCallerError(
				'That username no longer matches the selected participant. Refresh the room and choose the recipient again.',
			)
	}

	joinedBots() {
		return botHandles(
			this.sql
				.exec<{ actor: string; state: ParticipantState }>(
					'SELECT actor,state FROM participants ORDER BY rowid',
				)
				.toArray()
				.map((row) => ({
					actor: displayActor(JSON.parse(row.actor) as RosterActor),
					joined: row.state === 'joined',
				})),
		)
	}

	/** Resolve after checking receipts, in the message transaction. A rename,
	 * departure or colliding handle cannot redirect a queued draft. */
	verifyBots(text: string, bots: Array<ChatBotMention>) {
		const handles = this.joinedBots()
		const named = new Set<string>()
		for (const token of chatMentions(text))
			if (!token.team) named.add(token.handle)
		for (const { handle, participant_id } of bots) {
			if (!named.delete(handle) || handles.get(participant_id) !== handle)
				throw new McpCallerError(
					'That bot mention no longer matches a joined participant. Choose the bot again.',
				)
		}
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
		this.sql.exec('DELETE FROM activity WHERE actor=?', viewer.actor.id)
	}

	/** A lease is scoped to one composer. A late blur from a different thread
	 * must not clear the new one. No draft text or keystrokes are retained. */
	clearActivity(actorId: string, threadId?: number) {
		return (
			this.sql.exec(
				'DELETE FROM activity WHERE actor=? AND thread IS ?',
				actorId,
				threadId ?? null,
			).rowsWritten > 0
		)
	}

	activity(actorId: string, value: ChatActivity, now: number) {
		const previous = this.sql
			.exec<{ value: string }>(
				'SELECT value FROM activity WHERE actor=? AND expires>?',
				actorId,
				now,
			)
			.toArray()[0]
		const prior = previous
			? (JSON.parse(previous.value) as ChatActivity)
			: undefined
		this.sql.exec(
			'INSERT OR REPLACE INTO activity(actor,thread,expires,value) VALUES(?,?,?,?)',
			actorId,
			value.threadId ?? null,
			Date.parse(value.expiresAt),
			JSON.stringify(value),
		)
		return (
			prior?.state !== value.state ||
			prior.sequence !== value.sequence ||
			prior.threadId !== value.threadId
		)
	}

	expireActivity(now: number) {
		return (
			this.sql.exec('DELETE FROM activity WHERE expires<=?', now).rowsWritten >
			0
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
				`SELECT min(expires) at FROM (
					SELECT online_until expires FROM participants WHERE online_until>0
					UNION ALL SELECT expires FROM activity)`,
			)
			.one().at
	}

	private controls(viewer: ChatViewer, member: Member) {
		return (
			((viewer.actor.kind === 'human' && viewer.userId === member.user_id) ||
				(viewer.room.actions.includes('moderate') &&
					viewer.actor.id !== member.id)) &&
			(JSON.parse(member.actor) as ChatActor).kind === 'agent'
		)
	}

	changeBot(viewer: ChatViewer, id: string, stop: boolean) {
		const member = this.get(id)
		if (!member || (stop && !this.controls(viewer, member)))
			throw new McpCallerError(
				'Only the bot owner or room manager can control this participant.',
			)
		this.hold(viewer, id, stop)
		if ((stop && member.state === 'stopped') || (!stop && this.held(id))) return
		this.transitionBot(id, member.state, stop)
	}

	private transitionBot(id: string, state: ParticipantState, stop: boolean) {
		const next = transitionParticipant(state, stop ? 'stop' : 'allow')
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
		this.sql.exec('DELETE FROM activity WHERE actor=?', id)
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
		// Compute handles from the same complete roster for every viewer. A
		// person who left may still appear on a private Agent requests list.
		const members = this.sql.exec<
			Member & { activity: string | null; visible: number }
		>(
			`SELECT p.*, a.value AS activity, (p.state<>'away' OR EXISTS(
				SELECT 1 FROM trust t WHERE t.person=? AND t.subject=p.id
			 ) OR (json_extract(p.actor,'$.kind')='agent' AND (p.user_id=? OR ?=1))) AS visible
			 FROM participants p
			 LEFT JOIN activity a ON a.actor=p.id AND a.expires>? AND p.state='joined'
			 ORDER BY p.rowid`,
			viewer.userId,
			viewer.actor.kind === 'human' ? viewer.userId : null,
			Number(viewer.room.actions.includes('moderate')),
			now,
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
		const roster = members.toArray().map((member) => ({
			member,
			actor: displayActor(JSON.parse(member.actor) as RosterActor),
			joined: member.state === 'joined',
		}))
		const handles = botHandles(roster)
		return roster
			.filter(({ member }) => member.visible)
			.map(({ member, actor }) => ({
				actor,
				...(handles.has(member.id) && { botHandle: handles.get(member.id) }),
				...(member.activity && {
					activity: JSON.parse(member.activity) as ChatActivity,
				}),
				stopped: member.state === 'stopped',
				online:
					member.state === 'joined' &&
					(!!member.activity ||
						member.online_until > now ||
						connected.has(member.id)),
				canControl:
					member.state === 'stopped'
						? stoppedByMe.has(member.id)
						: this.controls(viewer, member),
			}))
	}
}
