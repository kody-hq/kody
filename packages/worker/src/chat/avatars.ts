import type { PersonId } from '@kody-internal/shared/owner-person-ids.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import type { ChatSnapshot } from '#universal/kody-chat.ts'
import { buildUserAvatarUrl } from '#worker/community/public-urls.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

/** Resolve the visible actors on a fresh website snapshot only. The ledger
 * retains the account behind a room ID even after a rename or a leave. */
export async function attachChatAvatars(
	db: D1Database,
	sql: SqlStorage,
	viewerId: PersonId,
	snapshot: ChatSnapshot,
) {
	// Self may still be the viewer's actor. Never put a viewer-specific URL
	// on a publisher, a stored event or a presence frame.
	snapshot.self = { ...snapshot.self }
	const actors = [snapshot.self, ...snapshot.participants.map((p) => p.actor)]
	for (const event of [
		...snapshot.events,
		...(snapshot.activeStreams ?? []),
		...(snapshot.threadRoot ? [snapshot.threadRoot] : []),
	]) {
		actors.push(event.actor)
		if (event.type === 'message' && event.answer)
			actors.push(event.answer.actor)
	}
	const humans = actors.filter((actor) => actor.kind === 'human')
	const ids = new Set(humans.map((actor) => actor.id))
	const people = new Map<string, string>()
	for (const row of sql.exec<{ id: string; user_id: string }>(
		'SELECT id,user_id FROM participants WHERE id IN (SELECT value FROM json_each(?))',
		JSON.stringify([...ids]),
	))
		people.set(row.id, row.user_id)
	// A passive reader may never have joined the room.
	people.set(snapshot.self.id, viewerId)

	// A room holds at most 512 participants. One indexed query covers the
	// entire page, including repeated messages and authors absent from the roster.
	const urls = new Map<string, string | null>()
	try {
		const profiles = db
			.prepare(
				`SELECT stable_user_id,username,avatar_key FROM users
				 WHERE stable_user_id IN (SELECT value FROM json_each(?))
				 AND deleted_at IS NULL AND suspended_at IS NULL AND deleting_at IS NULL
				 AND username <> '' AND avatar_key IS NOT NULL
				 AND (profile_visibility='public' OR stable_user_id=?)`,
			)
			.bind(JSON.stringify([...people.values()]), viewerId)
		const { results } = await withDeadline(
			{ label: 'chat.avatars', timeoutMs: 2_000 },
			() =>
				profiles.all<{
					stable_user_id: string
					username: string
					avatar_key: string
				}>(),
		)
		for (const row of results)
			urls.set(
				row.stable_user_id,
				buildUserAvatarUrl({
					username: row.username,
					avatarKey: row.avatar_key,
				}),
			)
	} catch (error) {
		// A slow or unavailable profile lookup should not block the conversation.
		reportHandledError('chat-avatars', error)
	}
	for (const actor of humans) {
		const person = people.get(actor.id)
		actor.avatarUrl = person ? (urls.get(person) ?? null) : null
	}
}
