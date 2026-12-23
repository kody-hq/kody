import type { ChatEvent, ChatNotificationMode } from '#universal/kody-chat.ts'
import type { ChatViewer } from './access.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'

type Preference = {
	mode: ChatNotificationMode
	seen: number
	since: number
	allSince: number
}

// Existing room subscriptions used a single cutoff for both kinds of alert.
const preferences = `SELECT s.mode,s.seen,s.since,coalesce(a.since,s.since) AS allSince
	FROM subscriptions s LEFT JOIN all_messages_since a ON a.actor=s.actor`

export class ChatInbox {
	private readonly sql: SqlStorage
	constructor(sql: SqlStorage) {
		this.sql = sql
	}

	preference(viewer: ChatViewer): Preference {
		if (!viewer.room.actions.includes('subscribe'))
			return { mode: 'muted', seen: 0, since: 0, allSince: 0 }
		return (
			this.sql
				.exec<Preference>(preferences + ' WHERE s.actor=?', viewer.actor.id)
				.toArray()[0] ?? { mode: 'mentions', seen: 0, since: 0, allSince: 0 }
		)
	}

	subscribe(viewer: ChatViewer, mode: ChatNotificationMode, cursor: number) {
		const previous = this.preference(viewer)
		// Switching between Mentions and All keeps the targeted feed intact.
		// Only unmuting starts that feed over. Seen is independent of both.
		const since =
			mode === 'muted' || previous.mode === 'muted' ? cursor : previous.since
		this.sql.exec(
			`INSERT INTO subscriptions(actor,person,human,mode,since) VALUES(?,?,?,?,?)
			ON CONFLICT(actor) DO UPDATE SET mode=excluded.mode,since=excluded.since
			WHERE subscriptions.mode<>excluded.mode`,
			viewer.actor.id,
			viewer.userId,
			Number(viewer.actor.kind === 'human'),
			mode,
			since,
		)
		if (mode === 'all' && previous.mode !== 'all') {
			this.sql.exec(
				'INSERT OR REPLACE INTO all_messages_since(actor,since) VALUES (?,?)',
				viewer.actor.id,
				cursor,
			)
		}
		return { notificationMode: mode, cursor, unreadCount: this.unread(viewer) }
	}

	/** Recheck room preferences at push delivery. Targeted alerts are on by
	 * default; all-message alerts require an explicit subscription. */
	acceptsPush(person: string, sequence: number, broadcast: boolean) {
		const current = this.sql
			.exec<Preference>(preferences + ' WHERE s.human=1 AND s.person=?', person)
			.toArray()[0]
		if (!current) return !broadcast
		if (
			current.mode === 'muted' ||
			sequence <= Math.max(current.seen, current.since)
		)
			return false
		return !broadcast || (current.mode === 'all' && sequence > current.allSince)
	}

	markSeen(viewer: ChatViewer, sequence: number, head: number) {
		if (sequence > head)
			throw new McpCallerError(
				'The seen cursor is beyond the end of this room.',
			)
		this.sql.exec(
			`INSERT INTO subscriptions(actor,person,human,mode,seen) VALUES(?,?,?,'mentions',?)
			ON CONFLICT(actor) DO UPDATE SET seen=max(seen,excluded.seen)`,
			viewer.actor.id,
			viewer.userId,
			Number(viewer.actor.kind === 'human'),
			sequence,
		)
		return { unreadCount: this.unread(viewer) }
	}

	/** All messages is prospective. Reading history never changes a subscription or a seen cursor. */
	filter(viewer: ChatViewer, preference = this.preference(viewer)) {
		const { mode, since, allSince } = preference
		if (mode === 'muted') return { sql: '0', args: [] }
		// A person and one of their bots can both be named. Match the event once.
		const targeted = `sequence IN (
			SELECT sequence FROM alerts WHERE person=?
			UNION ALL SELECT sequence FROM actor_alerts WHERE actor=?
		)`
		return {
			sql: `author<>? AND sequence>? AND json_extract(event,'$.deleted') IS NULL ${viewer.room.actions.includes('read_stream') ? '' : "AND kind<>'media'"} AND (${targeted} ${mode === 'all' ? "OR (kind='message' AND sequence>?)" : ''})`,
			args: [
				viewer.actor.id,
				since,
				viewer.userId,
				viewer.actor.id,
				...(mode === 'all' ? [allSince] : []),
			],
		}
	}

	unread(viewer: ChatViewer) {
		const preference = this.preference(viewer)
		if (preference.mode === 'muted') return 0
		const filter = this.filter(viewer, preference)
		return this.sql
			.exec<{ n: number }>(
				`SELECT count(*) n FROM (SELECT 1 FROM events WHERE sequence>? AND ${filter.sql} LIMIT 1000)`,
				preference.seen,
				...filter.args,
			)
			.one().n
	}

	/** Package subscriptions, personal browser alerts, and passive room reads are independent. */
	address(viewer: ChatViewer, event: ChatEvent, people: Array<string>) {
		const targets = new Set(people)
		if (
			event.type === 'message' ||
			(event.type === 'control' && event.action === 'create')
		) {
			for (const id of viewer.directUserIds ?? [])
				if (id !== viewer.userId) targets.add(id)
		}
		for (const id of targets)
			this.sql.exec(
				'INSERT OR IGNORE INTO alerts(person,sequence) VALUES(?,?)',
				id,
				event.sequence,
			)
		const broadcast = new Set<string>()
		if (event.type === 'message' || event.type === 'media') {
			// Bot mentions never add a person to the browser audience.
			for (const bot of event.botMentions ?? [])
				this.sql.exec(
					'INSERT OR IGNORE INTO actor_alerts(actor,sequence) VALUES(?,?)',
					bot.participant_id,
					event.sequence,
				)
		}
		if (event.type === 'message') {
			for (const row of this.sql.exec<{ person: string }>(
				`SELECT person FROM subscriptions WHERE human=1 AND mode='all'`,
			)) {
				if (!targets.has(row.person)) broadcast.add(row.person)
			}
		}
		for (const row of this.sql.exec<{ person: string }>(
			`SELECT person FROM subscriptions WHERE human=1 AND mode='muted'`,
		))
			targets.delete(row.person)
		if (viewer.actor.kind === 'human') {
			targets.delete(viewer.userId)
			broadcast.delete(viewer.userId)
		}
		return { targeted: [...targets], all: [...broadcast] }
	}
}
