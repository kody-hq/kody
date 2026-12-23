import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { ChatActor } from '#universal/kody-chat.ts'

/** Use the same room-local identity for interactive calls and subscription delivery.
 * A package is distinct from its profile. Token rotation preserves a profile ID. */
export async function roomActorId(input: {
	orgId: OwnerId
	roomId: string
	userId: string
	source: ChatActor['source']
	id: string | null
	profileId?: string | null
}) {
	const { orgId, roomId, userId, source, id, profileId } = input
	const identity =
		source === 'website'
			? 'human'
			: source === 'package'
				? ['package', id, ...(profileId ? [profileId] : [])]
				: profileId
					? ['profile', profileId]
					: [source, id]
	// Scope the ID to the workspace and room without exposing the input IDs.
	return (
		await sha256Hex(JSON.stringify([orgId, roomId, userId, identity]))
	).slice(0, 32)
}
