import { suggestHandle } from '@kody-internal/shared/handle-rules.ts'
import type { ChatActor } from '#universal/kody-chat.ts'

/** Only the room can set roomName. It lives alongside the roster entry, never
 * in credentials, profile names, trust records or event routing keys. */
export type RosterActor = ChatActor & { roomName?: string }

export function displayActor(stored: RosterActor): ChatActor {
	const { roomName, ...actor } = stored
	if (actor.kind !== 'agent' || actor.source === 'system') return actor
	const short = actor.profile?.match(/^chat-([a-z0-9]+(?:-[a-z0-9]+)*)$/i)?.[1]
	if (roomName) actor.name = roomName
	else if (short) actor.name = short[0]!.toUpperCase() + short.slice(1)
	return actor
}

/** Handles are suggestions, never addresses by themselves. The sender must
 * also supply the exact room actor ID. Reserve account handles first. */
export function botHandles(
	roster: Array<{ actor: ChatActor; joined: boolean }>,
) {
	const reserved = new Set(
		roster
			.filter((p) => p.joined || p.actor.kind === 'human')
			.map(({ actor }) => actor.username.toLowerCase()),
	)
	const handles = new Map<string, string>()
	for (const { actor, joined } of roster) {
		if (!joined || actor.kind !== 'agent' || actor.source === 'system') continue
		const base = suggestHandle(actor.name) ?? 'bot-' + actor.id.slice(0, 8)
		let handle = base
		for (let i = 0; reserved.has(handle); i++) {
			const suffix = i ? String(i + 1) : actor.id.slice(0, 8)
			handle =
				base.slice(0, 31 - suffix.length).replace(/-$/, '') + '-' + suffix
		}
		reserved.add(handle)
		handles.set(actor.id, handle)
	}
	return handles
}
