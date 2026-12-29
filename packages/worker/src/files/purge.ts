import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import type { FileCatalog } from './catalog.ts'
import type { StoredFile } from './store.ts'
import { fileRoomRpc } from './room-client.ts'

// A room records its activation in the catalog before saving any document.
// Check both activation indexes and any unfinished room deletions.
// Keep the recovery indexes until the account is fully purged.
export async function purgeRoomPage(
	env: Env,
	ownerId: OwnerId,
	storage: DurableObjectStorage,
	catalog: FileCatalog<StoredFile>,
) {
	const cursorKey = 'purge-rooms-after'
	const after = await storage.get<string | null>(cursorKey)
	if (after === null) return true
	const limit = 32
	const ids = new Set(catalog.roomIds(after ?? '', limit + 1))
	for (const prefix of ['room:', 'delete-room:']) {
		const page = await storage.list({
			prefix,
			startAfter: after ? prefix + after : undefined,
			limit: limit + 1,
		})
		for (const key of page.keys()) ids.add(key.slice(prefix.length))
	}
	const batch = Array.from(ids).sort().slice(0, limit)
	for (let i = 0; i < batch.length; i += 4)
		await Promise.all(
			batch.slice(i, i + 4).map((fileId) =>
				withDeadline(
					{
						label: 'file_room.purge',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => fileRoomRpc(env, ownerId, fileId).purge(ownerId, fileId),
				),
			),
		)
	const done = ids.size <= limit
	await storage.put(cursorKey, done ? null : batch.at(-1)!)
	return done
}
