import {
	withDeadline,
	outboundTimeoutMs,
} from '@kody-internal/shared/with-deadline.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	sealFileShareValue,
	openFileShareValue,
} from '#worker/secrets/crypto.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import type { FileStoreRpc } from './store.ts'

// The last row can be private. Bind the boundary to this directory and share,
// and keep the sort key so moving or deleting the row doesn't break a read.
export async function directoryBatch(
	env: Env,
	store: FileStoreRpc,
	ownerId: OwnerId,
	parentId: string | null,
	cursor?: string,
	share?: { rootId: string; token: string },
) {
	const context = JSON.stringify(['directory', ownerId, parentId, share])
	let after: { name: string; id: string } | undefined
	if (cursor) {
		try {
			after = JSON.parse(
				await openFileShareValue(env, 'file-list', context, cursor),
			)
		} catch (cause) {
			throw new McpCallerError(
				'Invalid folder page. Reopen the folder and try again.',
				{ cause },
			)
		}
	}
	const page = await withDeadline(
		{
			label: 'store.directory_page',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() => store.directoryPage(ownerId, parentId, after, false, !!share),
	)
	const last = page.nextCursor && page.files.at(-1)
	return {
		files: page.files,
		nextCursor: last
			? await sealFileShareValue(
					env,
					'file-list',
					context,
					JSON.stringify({ id: last.id, name: last.name }),
				)
			: null,
	}
}
