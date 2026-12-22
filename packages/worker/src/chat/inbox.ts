import type { ChatEvent, ChatNotificationMode } from '#universal/kody-chat.ts'
import type { ChatViewer } from './access.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'

type Preference = { mode: ChatNotificationMode; seen: number; since: number }

export class ChatInbox {
	private readonly sql: SqlStorage
	constructor(sql: SqlStorage) {
		this.sql = sql
	}

	preference(viewer: ChatViewer): Preference {
		if (!viewer.room.actions.includes('subscribe'))
			return { mode: 'muted', seen: 0, since: 0 }
		return (
			this.sql
				.exec<Preference>(
					'SELECT mode,seen,since FROM subscriptions WHERE actor=?',
					viewer.actor.id,
				)
				.toArray()[0] ?? { mode: 'mentions', seen: 0, since: 0 }
		)
	}

	subscribe(viewer: ChatViewer, mode: ChatNotificationMode, cursor: number) {
		this.sql.exec(
			`INSERT INTO subscriptions(actor,person,human,mode,since) VALUES(?,?,?,?,?)
			ON CONFLICT(actor) DO UPDATE SET mode=excluded.mode,since=excluded.since
			WHERE subscriptions.mode<>excluded.mode`,
			viewer.actor.id,
			viewer.userId,
			Number(viewer.actor.kind === 'human'),
			mode,
			cursor,
		)
		return { notificationMode: mode }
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
		const { mode, since } = preference
		if (mode === 'muted') return { sql: '0', args: [] }
		const targeted = 'sequence IN (SELECT sequence FROM alerts WHERE person=?)'
		return {
			sql: `author<>? AND sequence>? AND (${targeted} ${mode === 'all' ? "OR kind='message'" : ''})`,
			args: [viewer.actor.id, since, viewer.userId],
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
