import { env } from 'cloudflare:test'
import { expect, test } from 'vitest'
import { fileBlobKey } from '#worker/files/object-keys.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { copyManagedFileRevisionObject } from './files-blob-copy.ts'

test('copies exact managed revision and collaboration bytes and safely replays', async () => {
	const from = ownerIdFromStored(crypto.randomUUID())
	const to = ownerIdFromStored(crypto.randomUUID())
	const fileId = crypto.randomUUID()
	const id = crypto.randomUUID()
	const bucket = env.FILE_BLOBS
	const content = new Uint8Array([0, 255, 128, 10])
	const state = new Uint8Array([255, 0, 133])
	const sourceKey = fileBlobKey(from, fileId, id)
	const targetKey = fileBlobKey(to, fileId, id)
	const revision = {
		id,
		bytes: content.byteLength,
		sha256: await sha256Hex(content),
		collaborationBytes: state.byteLength,
		collaborationSha256: await sha256Hex(state),
		author: 'Writer',
		createdAt: '2026-01-01T00:00:00.000Z',
	}
	await bucket.put(sourceKey, content)
	await bucket.put(`${sourceKey}/yjs`, state)
	const transferId = crypto.randomUUID()
	const input = { bucket, from, to, fileId, revision, transferId }
	const initial = await copyManagedFileRevisionObject({
		...input,
		object: 'content',
	})
	expect(
		await copyManagedFileRevisionObject({ ...input, object: 'content' }),
	).toEqual(initial)
	await copyManagedFileRevisionObject({ ...input, object: 'collaboration' })
	expect(
		new Uint8Array(await (await bucket.get(targetKey))!.arrayBuffer()),
	).toEqual(content)
	expect(
		new Uint8Array(await (await bucket.get(`${targetKey}/yjs`))!.arrayBuffer()),
	).toEqual(state)
	expect(await bucket.head(sourceKey)).not.toBeNull()
	const retry = { ...input, transferId: crypto.randomUUID() }
	for (const object of ['content', 'collaboration'] as const)
		await expect(
			copyManagedFileRevisionObject({ ...retry, object }),
		).rejects.toThrow('was not staged by this transfer attempt')
	expect((await bucket.head(targetKey))?.customMetadata?.filesTransferId).toBe(
		transferId,
	)
	const other = new Uint8Array([1, 2, 3, 4])
	await bucket.put(targetKey, other, {
		customMetadata: { filesTransferId: transferId },
	})
	await expect(
		copyManagedFileRevisionObject({ ...input, object: 'content' }),
	).rejects.toThrow('different digest')
	expect(
		new Uint8Array(await (await bucket.get(targetKey))!.arrayBuffer()),
	).toEqual(other)
})
