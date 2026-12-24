import { chatMentions } from '@kody-internal/shared/chat-mentions.ts'
import {
	isCanonicalHandle,
	normalizeHandle,
} from '@kody-internal/shared/handle-rules.ts'
import {
	personIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import type {
	OrgRole,
	RequestContext,
	RequestOrg,
} from '@kody-internal/shared/request-context.ts'
import { withoutAccessCacheWrites } from '#worker/authorization/access-compile.ts'
import {
	checkPermission,
	computeEffectivePermissions,
} from '#worker/authorization/authorize.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import {
	deliverPushNotification,
	pushConfigured,
} from '#worker/push/deliver.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { andActiveOrgSql } from '#worker/soft-delete/live-sql.ts'
import { chatAudience } from './feature.ts'
import {
	canReadChatNotice,
	loadChatNoticeRoom,
	type ChatNoticeRoom,
} from './notice-audience.ts'

// One mention audience fits in one outbox batch. Reserve space for a question
// target and named people before expanding teams.
const maxPeople = 100

function mentionTargets(
	text: string,
	questionTo?: string,
	botHandles?: ReadonlySet<string>,
) {
	const usernames = new Set<string>()
	const teams = new Set<string>()
	const target = normalizeHandle(questionTo).replace(/^@/, '')
	if (isCanonicalHandle(target)) usernames.add(target)
	for (const { team, handle } of chatMentions(text)) {
		if (team) teams.add(handle)
		else if (!botHandles?.has(handle)) usernames.add(handle)
		if (usernames.size + teams.size >= maxPeople) break
	}
	return { usernames, teams }
}

async function mayUseTeams(env: Env, request: RequestContext) {
	if (!request.actor) return false
	const access = await computeEffectivePermissions({ env, request })
	return checkPermission(access, 'team:read').allowed
}

/** Suggest handles only. A room grant alone never opens the team directory. */
export async function chatTeamSlugs(
	env: Env,
	request: RequestContext,
): Promise<Array<string>> {
	return runOnD1Primary(async () => {
		if (!(await mayUseTeams(env, request))) return []
		const rows = await env.APP_DB.prepare(
			`SELECT t.slug FROM teams t JOIN orgs o ON o.id = t.org_id
			 WHERE t.org_id = ? AND t.deleted_at IS NULL AND o.deleting_at IS NULL
			 ${andActiveOrgSql('o')} ORDER BY t.slug LIMIT ?`,
		)
			.bind(request.org.id, maxPeople)
			.all<{ slug: string }>()
		return rows.results.map(({ slug }) => slug)
	})
}

type Person = { stable_user_id: string; username: string; role: OrgRole | null }

/** An outside collaborator can be named directly. Team mentions require both
 * a live team seat and live membership in the room's organization. */
async function people(
	db: D1Database,
	orgId: OwnerId,
	by: 'username' | 'team' | 'push',
	values: Array<string>,
	only?: Array<string>,
	connected: Array<string> = [],
) {
	if (!values.length || only?.length === 0) return []
	const match = {
		username: 'u.username IN (SELECT value FROM json_each(?))',
		team: `m.user_id IS NOT NULL AND u.stable_user_id IN (
			SELECT tm.user_id FROM teams t JOIN team_members tm ON tm.team_id = t.id
			WHERE t.org_id = ? AND t.slug IN (SELECT value FROM json_each(?))
			AND t.deleted_at IS NULL AND tm.deleted_at IS NULL
		)`,
		// Avoid a full permissions compile per person without an enabled device.
		// The push sender still checks the current preference and devices.
		push: `u.stable_user_id IN (
			SELECT value FROM json_each(?) WHERE value IN (SELECT value FROM json_each(?)) OR EXISTS (
				SELECT 1 FROM browser_push_subscriptions b
				WHERE b.user_id = value AND b.enabled = 1
			) OR EXISTS (
				SELECT 1 FROM app_push_devices d
				WHERE d.person_id = value AND d.enabled = 1
			)
		)`,
	}[by]
	const rows = await db
		.prepare(
			`SELECT u.stable_user_id, u.username, m.role
		 FROM users u LEFT JOIN org_memberships m
		 ON m.user_id = u.stable_user_id AND m.org_id = ? AND m.deleted_at IS NULL
		 WHERE u.deleted_at IS NULL AND u.deleting_at IS NULL AND u.suspended_at IS NULL
		   AND u.stable_user_id <> '' AND u.username <> '' AND ${match}
		   ${only ? 'AND u.stable_user_id IN (SELECT value FROM json_each(?))' : ''}
		 ORDER BY u.stable_user_id LIMIT ?`,
		)
		.bind(
			orgId,
			...(by === 'team' ? [orgId] : []),
			JSON.stringify(values),
			...(by === 'push' ? [JSON.stringify(connected)] : []),
			...(only ? [JSON.stringify(only)] : []),
			maxPeople,
		)
		.all<Person>()
	return rows.results
}

async function readers(
	env: Env,
	org: RequestOrg,
	room: ChatNoticeRoom,
	candidates: Array<Person>,
	push = false,
) {
	const distinct = new Map(
		candidates.map((person) => [person.stable_user_id, person]),
	)
	const enabled = await chatAudience(env.APP_DB, org.id, [...distinct.keys()])
	// Evaluate each person's own access, never the sender's role, scopes or
	// profile. Don't populate the access cache for arbitrary names in a message.
	const ids = await withoutAccessCacheWrites(() =>
		mapWithConcurrency(
			[...distinct.values()].slice(0, maxPeople),
			6,
			async (person) => {
				if (!enabled.has(person.stable_user_id)) return null
				const userId = personIdFromStored(person.stable_user_id)
				const request = deriveRequestContext({
					user: { userId, username: person.username },
					source: { kind: 'session' },
					orgBinding: { org, role: person.role },
				})
				if (push) {
					const access = await computeEffectivePermissions({ env, request })
					if (!checkPermission(access, 'chat:subscribe', room.resource).allowed)
						return null
				}
				return (await canReadChatNotice(env, request, room)) ? userId : null
			},
		),
	)
	return ids.filter((id) => id !== null)
}

/** Internal recipient ids only. Resolving a mention never invites anyone. */
export async function resolveChatMentions(input: {
	env: Env
	request: RequestContext
	roomId: string
	text: string
	/** The DM pair from chatAccess may only narrow the live room audience. */
	directUserIds?: Array<string>
	/** The username in question.to, with or without the leading @. */
	questionTo?: string
	/** Pinned bots are addressed separately, never via a matching account name. */
	botHandles?: ReadonlySet<string>
}): Promise<Array<string>> {
	if (!input.questionTo && !input.text.includes('@')) return []
	const { env, request, roomId, directUserIds } = input
	const { usernames, teams } = mentionTargets(
		input.text,
		input.questionTo,
		input.botHandles,
	)
	if (!usernames.size && !teams.size) return []
	return runOnD1Primary(async () => {
		const db = env.APP_DB
		const orgId = request.org.id
		const room = await loadChatNoticeRoom({ db, orgId, roomId })
		if (!room || !(await canReadChatNotice(env, request, room))) return []
		const only = directUserIds
			? directUserIds.filter((id) => !room.userIds || room.userIds.includes(id))
			: room.userIds
		const [named, members] = await Promise.all([
			people(db, orgId, 'username', [...usernames], only),
			teams.size && (await mayUseTeams(env, request))
				? people(db, orgId, 'team', [...teams], only)
				: [],
		])
		return readers(env, request.org, room, [...named, ...members])
	})
}

const chatAlerts = {
	mention: {
		kind: 'chat_mention',
		body: 'There’s a new message for you.',
		action: 'reply',
	},
	question: {
		kind: 'chat_mention',
		body: 'There’s a question for you to answer.',
		action: 'answer',
	},
	approval: {
		kind: 'chat_mention',
		body: 'An approval request is ready for your review.',
		action: 'review',
	},
	message: {
		kind: 'chat_message',
		body: 'There’s a new message in a room you follow.',
		action: 'open',
	},
	invite: {
		kind: 'chat_invite',
		body: 'You’ve been invited to a conversation.',
		action: 'invite',
	},
} as const

/** The outbox supplies the room-level audience. Recheck live access before
 * the push sender applies account preferences and device choices. */
export async function deliverChatAlerts(
	input: {
		env: Env
		orgId: OwnerId
		orgSlug: string
		roomId: string
		sequence: number
		threadId?: number
		question?: { userId: string; approval: boolean }
		recipientUserIds: Array<string>
		reason: 'mention' | 'message' | 'invite'
	},
	stillSubscribed?: (person: string) => boolean,
): Promise<void> {
	const { env, orgId, orgSlug, roomId, recipientUserIds, reason } = input
	if (!recipientUserIds.length || !pushConfigured(env)) return
	await runOnD1Primary(async () => {
		const db = env.APP_DB
		const room = await loadChatNoticeRoom({ db, orgId, roomId })
		if (!room) return
		// A Mac can be the only device. Check live connections before paying
		// for full permission checks on everyone in a large conversation.
		const connected = await mapWithConcurrency(
			recipientUserIds.slice(0, maxPeople),
			8,
			async (id) => {
				try {
					return (await env.DESKTOP_ALERTS?.getByName(id).connected())
						? id
						: null
				} catch (error) {
					console.warn('desktop-alert-connection-check-failed', error)
					// A desktop outage must not block registered phones or browsers.
					return null
				}
			},
		)
		const candidates = await people(
			db,
			orgId,
			'push',
			recipientUserIds,
			room.userIds,
			connected.filter((id) => id !== null),
		)
		const ids = await readers(
			env,
			{ id: orgId, slug: orgSlug },
			room,
			candidates,
			true,
		)
		const { sequence, threadId, question } = input
		const params = new URLSearchParams({ room: roomId })
		if (reason !== 'invite')
			params.set(
				'focus',
				threadId
					? `thread-${threadId}-message-${sequence}`
					: `message-${sequence}`,
			)
		const url = `/@${encodeURIComponent(orgSlug)}/-/chat?${params}`
		await mapWithConcurrency(ids, 6, async (userId) => {
			if (stillSubscribed && !stillSubscribed(userId)) return
			const alert =
				reason === 'mention' && question?.userId === userId
					? chatAlerts[question.approval ? 'approval' : 'question']
					: chatAlerts[reason]
			await deliverPushNotification(env, {
				userId,
				title: 'Kody Chat',
				...alert,
				// A burst of routine posts replaces one notification per discussion.
				// Keep direct requests, invitations and approvals independently actionable.
				tagScope:
					reason === 'message'
						? [orgId, roomId, 'discussion', threadId ?? 0]
						: [orgId, roomId, sequence],
				threadId: roomId,
				url,
			})
		})
	})
}
