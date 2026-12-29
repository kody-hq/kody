import {
	openFileShareValue,
	sealFileShareValue,
} from '#worker/secrets/crypto.ts'
import {
	env,
	runInDurableObject,
	runDurableObjectAlarm,
	applyD1Migrations,
	type D1Migration,
} from 'cloudflare:test'
import { beforeAll, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { silenceExpectedConsoleWarns } from '#worker/test-support/console-spies.ts'
import { isMcpCallerError } from '#worker/errors/caller-error.ts'
import { toApiError } from '#worker/open-api/errors.ts'
import { workspacePageMediaType } from '#universal/workspace-page.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { fileStoreRpc, fileStoreName } from './client.ts'
import { uploadPartBytes, type UploadSpec } from '#universal/file-uploads.ts'
import { sha256HexOfStream } from '#worker/dr/sha256.ts'
import { fileBlobKey } from './object-keys.ts'
import { FileCatalog } from './catalog.ts'
import type { EffectivePermissions } from '#worker/authorization/authorize.ts'
import { FileStore, type PendingObject } from './store.ts'
import { flushDurableObjectUsageWrites } from '#worker/usage/durable-object-usage.ts'

beforeAll(async () => {
	await applyD1Migrations(
		env.APP_DB,
		(env as Env & { TEST_MIGRATIONS: Array<D1Migration> }).TEST_MIGRATIONS,
	)
})

async function expectWriteError(
	input: Parameters<FileStore['write']>[0],
	message: string,
) {
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(input.ownerId)),
	)
	const result = await runInDurableObject(stub, async (instance: FileStore) => {
		try {
			await instance.write(input)
			return null
		} catch (error) {
			return error instanceof Error ? error.message : String(error)
		}
	})
	expect(result).toContain(message)
}

function workspace() {
	const ownerId = ownerIdFromStored(`org_${crypto.randomUUID()}`)
	const store = fileStoreRpc(env, ownerId)
	const input = {
		ownerId,
		fileId: crypto.randomUUID(),
		writeId: crypto.randomUUID(),
		baseRevisionId: null,
		content: 'Hello',
		actorId: 'alice',
		profileId: null,
		author: 'Alice',
		maxBytes: 100_000,
		create: { name: 'Notes.md', mediaType: 'text/markdown' as const },
	}
	return { ownerId, store, input }
}

test.each([
	{ kind: 'ASCII', content: 'x'.repeat(65_537) },
	{ kind: 'multibyte', content: 'é'.repeat(32_769) },
])(
	'oversized $kind text crosses the store RPC as a readable 400',
	async ({ content }) => {
		const { store, input } = workspace()
		const error = await store
			.write({ ...input, content })
			.catch((error: unknown) => error)

		expect(isMcpCallerError(error)).toBe(true)
		const apiError = toApiError(error)
		expect(apiError).toMatchObject({ status: 400, code: 'invalid_request' })
		expect(apiError.message).toBe(
			'Text files may contain at most 64 KiB. Split editable text across files, or create a new file with encoding set to base64 for up to 16 MiB of raw bytes.',
		)
	},
)

test('oversized pages are told to split the content without base64 advice', async () => {
	const { store, input } = workspace()
	const error = await store
		.write({
			...input,
			content: 'x'.repeat(65_537),
			create: { name: 'Page', mediaType: workspacePageMediaType },
		})
		.catch((error: unknown) => error)
	expect(error).toMatchObject({
		name: 'McpCallerError',
		message:
			'Text files may contain at most 64 KiB. Split the content across multiple files.',
	})
})

test('the store accepts empty and limit-sized text, and larger raw bytes as base64', async () => {
	const { store, input } = workspace()
	for (const [content, encoding] of [
		['', 'utf8'],
		['x'.repeat(65_536), 'utf8'],
		[btoa('x'.repeat(65_537)), 'base64'],
	] as const) {
		await expect(
			store.write({
				...input,
				fileId: crypto.randomUUID(),
				writeId: crypto.randomUUID(),
				content,
				maxBytes: 1_000_000,
				create: { ...input.create, encoding },
			}),
		).resolves.toMatchObject({ ok: true, file: { content } })
	}
})

test('the store reports invalid rename input as a caller error', async () => {
	const { ownerId, store, input } = workspace()
	await store.write(input)
	const error = await store
		.manage({
			ownerId,
			fileId: input.fileId,
			operationId: crypto.randomUUID(),
			expectedVersion: 0,
			action: 'rename',
			name: ' ',
			allowedIds: [input.fileId],
			writableParents: [],
			canCreate: true,
		})
		.catch((error: unknown) => error)
	expect(isMcpCallerError(error)).toBe(true)
	expect(toApiError(error)).toMatchObject({
		status: 400,
		code: 'invalid_request',
		message: 'File name must have between 1 and 200 characters.',
	})
})

test('immutable revisions survive retries and conflicting concurrent writes', async () => {
	const { store, input, ownerId } = workspace()
	const first = await store.write(input)
	expect(first.ok).toBe(true)
	const next = { ...input, create: undefined, baseRevisionId: input.writeId }
	const writes = await Promise.all([
		store.write({
			...next,
			writeId: crypto.randomUUID(),
			content: 'Alice edit',
		}),
		store.write({
			...next,
			writeId: crypto.randomUUID(),
			content: 'Agent edit',
		}),
	])
	expect(writes.filter((write) => write.ok)).toHaveLength(1)
	expect(writes.filter((write) => !write.ok)).toHaveLength(1)
	expect(await store.write(input)).toMatchObject({
		ok: true,
		file: { content: 'Hello', revisionId: input.writeId },
	})
	await expectWriteError({ ...input, actorId: 'bob' }, 'already in use')
	await expectWriteError(
		{ ...input, profileId: 'another-profile' },
		'already in use',
	)
	expect((await store.metadata(ownerId, input.fileId))?.revisions).toHaveLength(
		2,
	)
	await expectWriteError(
		{ ...input, content: 'Different' },
		'different content',
	)
})

test('the public link store RPC reports a missing file without rejecting', async () => {
	const { store, ownerId } = workspace()
	expect(await store.setPublicLink(ownerId, crypto.randomUUID(), null)).toEqual(
		{
			ok: false,
		},
	)
})

test('transfer inventory pages through private metadata and revision history without returning link secrets', async () => {
	const { store, ownerId, input } = workspace()
	await store.write(input)
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	await runInDurableObject(stub, async (_instance, state) => {
		for (let index = 1; index <= 66; index++) {
			const id = `item-${String(index).padStart(2, '0')}`
			const revisionId = `revision-${index}`
			state.storage.sql.exec(
				'INSERT INTO file_catalog (id,parent_id,name,trashed,data) VALUES (?,NULL,?,1,?)',
				id,
				id,
				JSON.stringify({
					id,
					name: id,
					mediaType: 'text/plain',
					revisionId,
					trashedAt: '2026-01-02T00:00:00.000Z',
					trashBatch: 'trash-batch',
					accessMode: 'restricted',
				}),
			)
			state.storage.sql.exec(
				'INSERT INTO file_history (file_id,id,created_at,bytes,data) VALUES (?,?,?,5,?)',
				id,
				revisionId,
				'2026-01-01',
				JSON.stringify({ id: revisionId, bytes: 5 }),
			)
		}
		await state.storage.put('public:item-01', {
			hash: 'hash',
			sealedToken: 'sealed-token',
		})
	})
	const first = await store.transferItemPage(ownerId, null)
	const second = await store.transferItemPage(ownerId, first.nextCursor)
	const last = await store.transferItemPage(ownerId, second.nextCursor)
	const items = [...first.items, ...second.items, ...last.items]
	expect([first.items.length, second.items.length, last.items.length]).toEqual([
		32, 32, 3,
	])
	expect(last.nextCursor).toBeNull()
	expect(new Set(items.map(({ id }) => id)).size).toBe(67)
	const item = items.find(({ id }) => id === 'item-01')
	expect(item).toMatchObject({
		publicLink: true,
		accessMode: 'restricted',
		trashedAt: expect.any(String),
	})
	expect(JSON.stringify(item)).not.toContain('sealed-token')

	const revisions = await store.transferRevisionPage(ownerId, null)
	const remaining = await store.transferRevisionPage(
		ownerId,
		revisions.nextCursor,
	)
	expect([revisions.revisions.length, remaining.revisions.length]).toEqual([
		64, 3,
	])
	expect(remaining.nextCursor).toBeNull()
	expect(
		new Set(
			[...revisions.revisions, ...remaining.revisions].map(
				({ revision }) => revision.id,
			),
		).size,
	).toBe(67)
})

test('committed source cleanup releases only the moved file reservation', async () => {
	const { ownerId, store, input } = workspace()
	const retainedId = crypto.randomUUID()
	await env.APP_DB.batch([
		env.APP_DB.prepare(
			'INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)',
		).bind(ownerId, ownerId),
		env.APP_DB.prepare(
			'INSERT INTO file_storage_quota_overrides (org_id, included_bytes) VALUES (?, ?)',
		).bind(ownerId, input.maxBytes),
	])
	await store.write(input)
	await store.write({
		...input,
		fileId: retainedId,
		writeId: crypto.randomUUID(),
	})
	for (const [fileId, bytes] of [
		[input.fileId, 50],
		[retainedId, 20],
	] as const)
		await store.reserveCollaboration({
			ownerId,
			fileId,
			bytes,
			maxBytes: input.maxBytes,
		})
	await store.manage({
		ownerId,
		fileId: input.fileId,
		operationId: crypto.randomUUID(),
		expectedVersion: 0,
		action: 'trash',
		allowedIds: [input.fileId],
		writableParents: [],
		canCreate: true,
	})
	const fence = { id: crypto.randomUUID(), role: 'source' } as const
	await env.APP_DB.prepare(`INSERT INTO file_transfer_attempts (id, source_org_id, target_org_id, state, expires_at)
		VALUES (?, ?, ?, 'staging', unixepoch()+60)`)
		.bind(fence.id, ownerId, workspace().ownerId)
		.run()
	expect(await store.transferAcquireFence(ownerId, fence)).toBe(true)
	await store.transferPrepareItem(ownerId, fence, input.fileId)
	const before = await store.transferQuota(ownerId)
	await env.APP_DB.prepare(
		"UPDATE file_transfer_attempts SET state='committed' WHERE id=?",
	)
		.bind(fence.id)
		.run()
	for (let i = 0; i < 2; i++) {
		await store.transferReleaseFence(ownerId, fence)
		expect(await store.transferQuota(ownerId)).toEqual({
			...before,
			availableBytes: before.availableBytes + 50 + input.content.length,
		})
	}
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	await runInDurableObject(stub, async (_instance, { storage }) => {
		expect(await storage.get(`reservation:${input.fileId}`)).toBeUndefined()
		expect(
			await storage.get(`reservation-provider:${input.fileId}`),
		).toBeUndefined()
		expect(await storage.get(`reservation:${retainedId}`)).toBe(20)
		expect(await storage.get(`reservation-provider:${retainedId}`)).toBeNull()
	})
})

test('transfer staging keeps the destination catalog private and rejects stale source evidence', async () => {
	const source = workspace()
	const target = workspace()
	const fileId = source.input.fileId
	expect(await source.store.write(source.input)).toMatchObject({ ok: true })
	const token = 'f'.repeat(64)
	const hash = await sha256Hex(token)
	await source.store.setPublicLink(
		source.ownerId,
		fileId,
		hash,
		await sealFileShareValue(
			env,
			'public-link',
			`${source.ownerId}:${fileId}`,
			token,
		),
	)
	const page = await source.store.transferItemPage(source.ownerId, null)
	const expectedDigest = page.items[0]!.digest
	const transferId = crypto.randomUUID()
	const fence = { id: transferId, role: 'target' } as const
	await env.APP_DB.prepare(`INSERT INTO file_transfer_attempts (id, source_org_id, target_org_id, state, expires_at)
		VALUES (?, ?, ?, 'staging', unixepoch()+60)`)
		.bind(transferId, source.ownerId, target.ownerId)
		.run()
	expect(await target.store.transferAcquireFence(target.ownerId, fence)).toBe(
		true,
	)
	const staging = {
		ownerId: target.ownerId,
		source: source.ownerId,
		transferId,
		fileId,
		expectedDigest,
		detachFromParent: false,
	}
	const first = await target.store.transferStageItem(staging)
	expect(first).toEqual({ ok: true, fileId, digest: expectedDigest })
	expect(await target.store.transferStageItem(staging)).toEqual(first)
	const { revisions } = await source.store.transferRevisionPage(
		source.ownerId,
		null,
	)
	const revision = revisions[0]!.revision
	await target.store.transferPrepareItem(target.ownerId, fence, fileId)
	expect(
		await target.store.transferStageRevision({
			ownerId: target.ownerId,
			transferId,
			fileId,
			revision,
		}),
	).toMatchObject({ fileId, revisionId: revision.id })
	expect(await target.store.metadata(target.ownerId, fileId)).toBeNull()
	expect(
		await target.store.revision(target.ownerId, fileId, revision.id),
	).toBeNull()
	expect(
		await target.store.publicLinkMatches(target.ownerId, fileId, hash),
	).toBe(false)
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(target.ownerId)),
	)
	await runInDurableObject(stub, async (_instance, state) => {
		const stored = await state.storage.get<{
			publicLink: { sealedToken: string }
		}>(`transfer-item:${transferId}:${fileId}`)
		expect(
			await openFileShareValue(
				env,
				'public-link',
				`${target.ownerId}:${fileId}`,
				stored!.publicLink.sealedToken,
			),
		).toBe(token)
	})
	await source.store.setPublicLink(source.ownerId, fileId, null)
	expect(await target.store.transferStageItem(staging)).toEqual({
		ok: false,
		reason: 'The source file changed after review.',
	})
	await env.APP_DB.prepare(
		"UPDATE file_transfer_attempts SET state='aborted' WHERE id=?",
	)
		.bind(transferId)
		.run()
	const current = (await source.store.transferItemPage(source.ownerId, null))
		.items[0]!
	await runInDurableObject(stub, async (instance: FileStore) => {
		await expect(
			instance.transferStageItem({
				...staging,
				expectedDigest: current.digest,
			}),
		).rejects.toThrow('The Files transfer is not staging.')
	})
})

test('quota includes history and reads remain available when writes are disabled', async () => {
	const { store, input, ownerId } = workspace()
	await expectWriteError({ ...input, maxBytes: 0 }, 'storage limit')
	await store.write({ ...input, maxBytes: 5 })
	await expectWriteError(
		{
			...input,
			create: undefined,
			baseRevisionId: input.writeId,
			writeId: crypto.randomUUID(),
			maxBytes: 9,
		},
		'storage limit',
	)
	expect((await store.read(ownerId, input.fileId)).content).toBe('Hello')
	expect(await store.inventory(ownerId)).toHaveLength(1)
})

test('workspace isolation, export inventory, deletion and permanent file identities', async () => {
	const { store, input, ownerId } = workspace()
	await store.write(input)
	const other = workspace()
	expect((await other.store.catalogPage(other.ownerId, {})).files).toEqual([])
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	const mismatch = await runInDurableObject(
		stub,
		async (instance: FileStore) => {
			try {
				await instance.catalogPage(other.ownerId, {})
				return null
			} catch (error) {
				return String(error)
			}
		},
	)
	expect(mismatch).toContain('owner mismatch')
	const inventory = await store.inventory(ownerId)
	expect(await env.FILE_BLOBS.get(inventory[0]!)).not.toBeNull()
	expect((await store.exportMetadata(ownerId)).files).toHaveLength(1)
	expect(await store.remove(ownerId, input.fileId)).toBe(true)
	expect(await env.FILE_BLOBS.get(inventory[0]!)).toBeNull()
	await expectWriteError(input, 'deleted')
	expect((await store.catalogPage(ownerId, {})).files).toEqual([])
	await other.store.write(other.input)
	const otherInventory = await other.store.inventory(other.ownerId)
	await other.store.purge(other.ownerId)
	expect(await other.store.inventory(other.ownerId)).toEqual([])
	expect(await env.FILE_BLOBS.get(otherInventory[0]!)).toBeNull()
})

test('a late room reservation cannot consume quota after file removal', async () => {
	const { store, input, ownerId } = workspace()
	await store.write(input)
	await store.remove(ownerId, input.fileId)
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	await runInDurableObject(stub, async (instance: FileStore, { storage }) => {
		const { fileId, maxBytes } = input
		for (const external of [false, true]) {
			if (external) await storage.put('active-provider', 'external')
			await expect(
				instance.reserveCollaboration({ ownerId, fileId, bytes: 10, maxBytes }),
			).rejects.toThrow('File not found.')
			expect(await storage.get(`reservation:${fileId}`)).toBeUndefined()
			expect(
				await storage.get(`reservation-provider:${fileId}`),
			).toBeUndefined()
		}
	})
})

test.each(['remove', 'retry then remove', 'direct purge'])(
	'%s keeps cleanup work for an R2 PUT that lands after its timeout',
	async (action) => {
		const { input, ownerId } = workspace()
		const stub = env.FILE_STORE.get(
			env.FILE_STORE.idFromName(fileStoreName(ownerId)),
		)
		await runInDurableObject(stub, async (instance: FileStore, { storage }) => {
			const bucket = (instance as unknown as { env: Env }).env.FILE_BLOBS
			const key = fileBlobKey(ownerId, input.fileId, input.writeId)
			const marker = `delete-blob:${input.fileId}:0`
			const now = Date.now()
			const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
			const put = vi
				.spyOn(bucket, 'put')
				.mockRejectedValueOnce(new Error('PUT timed out'))
			try {
				await expect(instance.write(input)).rejects.toThrow('PUT timed out')
				if (action === 'retry then remove') {
					expect((await instance.write(input)).ok).toBe(true)
					expect(await storage.get(`pending:${input.writeId}`)).toBeUndefined()
				}
				if (action !== 'direct purge') {
					expect(await instance.remove(ownerId, input.fileId)).toBe(true)
					// Even a wake-up for another file must respect the grace period.
					await storage.deleteAlarm()
					await instance.alarm()
					expect(await storage.get(marker)).toBeDefined()
					expect(await storage.getAlarm()).not.toBeNull()
				}
				await expect(instance.purge(ownerId)).rejects.toThrow(
					'uploads may still be in progress',
				)
				// Completing the original request after an empty prefix listing
				// would otherwise leave the object behind forever.
				await bucket.put(key, input.content)
				clock.mockReturnValue(now + 120_001)
				if (action === 'direct purge') await instance.purge(ownerId)
				else await instance.alarm()
				expect(await bucket.head(key)).toBeNull()
				expect(await storage.get(marker)).toBeUndefined()
			} finally {
				put.mockRestore()
				clock.mockRestore()
			}
		})
	},
)

test('a catalog rollback leaves the file, its bytes and unfinished uploads intact', async () => {
	const { store, input, ownerId } = workspace()
	await store.write(input)
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	const writeId = crypto.randomUUID()
	const key = fileBlobKey(ownerId, input.fileId, writeId)
	await env.FILE_BLOBS.put(key, 'pending')
	await runInDurableObject(stub, async (instance: FileStore, { storage }) => {
		const pending = {
			fileId: input.fileId,
			writeId,
			key,
			bytes: 7,
			sha256: 'pending',
		}
		await storage.put(`pending:${writeId}`, pending)
		const catalog = (
			instance as unknown as { catalog(): { remove(id: string): void } }
		).catalog()
		const remove = catalog.remove.bind(catalog)
		const intercept = vi
			.spyOn(catalog, 'remove')
			.mockImplementationOnce((id) => {
				remove(id)
				throw new Error('interrupted catalog transaction')
			})
		try {
			await expect(instance.remove(ownerId, input.fileId)).rejects.toThrow(
				'interrupted catalog transaction',
			)
		} finally {
			intercept.mockRestore()
		}
		expect(await storage.get(`pending:${writeId}`)).toEqual(pending)
		expect(await storage.get(`deleted:${input.fileId}`)).toBeUndefined()
		expect((await storage.list({ prefix: 'delete-blob:' })).size).toBe(0)
	})
	expect((await store.read(ownerId, input.fileId)).content).toBe('Hello')
	expect(await (await env.FILE_BLOBS.get(key))?.text()).toBe('pending')
})

test('partial R2 deletion follows the tombstone and is retried on an idle store', async () => {
	silenceExpectedConsoleWarns(['file-store-blob-cleanup-failed'])
	const { store, input, ownerId } = workspace()
	await store.write(input)
	await store.write({
		...input,
		create: undefined,
		baseRevisionId: input.writeId,
		writeId: crypto.randomUUID(),
		content: 'new revision',
	})
	const keys = await store.inventory(ownerId)
	expect(keys).toHaveLength(2)
	const sibling = crypto.randomUUID()
	await store.write({
		...input,
		fileId: sibling,
		writeId: crypto.randomUUID(),
		create: { ...input.create, name: 'Other.md' },
	})
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	await runInDurableObject(stub, async (instance: FileStore, { storage }) => {
		await storage.deleteAlarm()
		const bucket = (instance as unknown as { env: Env }).env.FILE_BLOBS
		const original = bucket.delete.bind(bucket)
		const observed: Array<unknown> = []
		const intercept = vi
			.spyOn(bucket, 'delete')
			.mockImplementationOnce(async (objects) => {
				observed.push({
					objects,
					deleted: await storage.get(`deleted:${input.fileId}`),
					alarm: await storage.getAlarm(),
					history: storage.sql
						.exec('SELECT id FROM file_history WHERE file_id=?', input.fileId)
						.toArray(),
				})
				await original(keys[0]!)
				throw new Error('interrupted after deleting one revision')
			})
		try {
			expect(await instance.remove(ownerId, input.fileId)).toBe(true)
		} finally {
			intercept.mockRestore()
		}
		expect(observed).toEqual([
			{ objects: keys, deleted: true, alarm: expect.any(Number), history: [] },
		])
		expect((await storage.list({ prefix: 'delete-blob:' })).size).toBe(1)
	})
	expect(await store.metadata(ownerId, input.fileId)).toBeNull()
	expect(await env.FILE_BLOBS.head(keys[0]!)).toBeNull()
	expect(await env.FILE_BLOBS.head(keys[1]!)).not.toBeNull()
	await expectWriteError(input, 'deleted')
	expect(await store.transferCollisionIds(ownerId, [input.fileId])).toEqual([
		input.fileId,
	])
	expect(await runDurableObjectAlarm(stub)).toBe(true)
	expect(await env.FILE_BLOBS.head(keys[1]!)).toBeNull()
	expect((await store.read(ownerId, sibling)).content).toBe('Hello')
	await runInDurableObject(stub, async (_instance, { storage }) => {
		expect((await storage.list({ prefix: 'delete-blob:' })).size).toBe(0)
	})
})

test('purge resumes room pages and provider deletes without reopening empty rooms', async () => {
	const { store, input, ownerId } = workspace()
	await store.write(input)
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	await runInDurableObject(stub, async (instance: FileStore, { storage }) => {
		const ids = Array.from({ length: 70 }, () => crypto.randomUUID()).sort()
		await storage.put(
			Object.fromEntries(
				ids.map((id, i) => [(i % 2 ? 'room:' : 'delete-room:') + id, true]),
			),
		)
		await storage.put('room:' + ids[0], true)
		for (let i = 0; i < 7; i++) {
			const id = 'history-' + i
			const revision = {
				id,
				storageId: 'remote',
				bytes: 10,
				createdAt: '2026-01-01',
				sha256: 'hash',
				author: 'Alice',
			}
			storage.sql.exec(
				'INSERT INTO file_history (file_id,id,created_at,bytes,data) VALUES (?,?,?,?,?)',
				input.fileId,
				id,
				revision.createdAt,
				revision.bytes,
				JSON.stringify(revision),
			)
		}
		const rooms: Array<string> = []
		const namespace = (instance as unknown as { env: Env }).env
			.FILE_ROOM as DurableObjectNamespace
		const intercept = vi.spyOn(namespace, 'get').mockReturnValue({
			async purge(_owner: string, id: string) {
				rooms.push(id)
			},
		} as unknown as DurableObjectStub)
		const removed: Array<string> = []
		let fail = true
		const providers = instance as unknown as {
			objects(
				owner: string,
				id: string,
			): Promise<{ delete(key: string): Promise<void> }>
		}
		const remote = vi.spyOn(providers, 'objects').mockResolvedValue({
			async delete(key) {
				if (fail && key.endsWith('history-5'))
					throw new Error('provider offline')
				removed.push(key)
			},
		})
		try {
			await expect(instance.purge(ownerId, true)).resolves.toEqual({
				purged: false,
			})
			expect(rooms).toEqual(ids.slice(0, 32))
			await expect(instance.purge(ownerId, true)).resolves.toEqual({
				purged: false,
			})
			expect(rooms).toEqual(ids.slice(0, 64))
			await expect(instance.purge(ownerId, true)).resolves.toEqual({
				purged: false,
			})
			expect(rooms).toEqual(ids)
			expect(removed).toHaveLength(4)
			await expect(instance.purge(ownerId, true)).rejects.toThrow(
				'provider offline',
			)
			expect(removed).toHaveLength(5)
			fail = false
			await expect(instance.purge(ownerId, true)).resolves.toEqual({
				purged: true,
			})
			expect(rooms).toEqual(ids)
			expect(removed).toHaveLength(7)
			expect(new Set(removed).size).toBe(7)
			expect(await storage.get('owner')).toBeUndefined()
		} finally {
			intercept.mockRestore()
			remote.mockRestore()
		}
	})
})

test('purge retains a legacy external upload until its delayed checkpoint can be deleted', async () => {
	const { store, input, ownerId } = workspace()
	await store.write(input)
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	await runInDurableObject(stub, async (instance: FileStore, { storage }) => {
		const writeId = crypto.randomUUID()
		const key = fileBlobKey(ownerId, input.fileId, writeId)
		await storage.put(`pending:${writeId}`, {
			fileId: input.fileId,
			writeId,
			key,
			bytes: 7,
			sha256: 'pending',
			storageId: 'slow',
			checkpointBytes: 2,
		})
		const now = Date.now()
		const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
		const remove = vi.fn(async (_keys: string | Array<string>) => {})
		const providers = instance as unknown as {
			objects(owner: string, id: string): Promise<{ delete: typeof remove }>
		}
		const intercept = vi
			.spyOn(providers, 'objects')
			.mockResolvedValue({ delete: remove })
		try {
			await instance.remove(ownerId, input.fileId)
			clock.mockReturnValue(now + 119_999)
			await instance.alarm()
			await expect(instance.purge(ownerId)).rejects.toThrow(
				'uploads may still be in progress',
			)
			expect(remove).not.toHaveBeenCalled()
			expect(await storage.get(`external-deleted:${key}`)).toBeUndefined()
			clock.mockReturnValue(now + 120_001)
			await instance.purge(ownerId)
			expect(remove).toHaveBeenCalledExactlyOnceWith([key, key + '/yjs'])
		} finally {
			intercept.mockRestore()
			clock.mockRestore()
		}
	})
})

test('detached external history and unfinished checkpoints survive retries and reach account purge', async () => {
	silenceExpectedConsoleWarns(['file-store-blob-cleanup-failed'])
	const { store, input, ownerId } = workspace()
	await store.write(input)
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	await runInDurableObject(stub, async (instance: FileStore, { storage }) => {
		const writeId = '00000000-0000-4000-8000-000000000000'
		const key = fileBlobKey(ownerId, input.fileId, writeId)
		await storage.put(`pending:${writeId}`, {
			fileId: input.fileId,
			writeId,
			key,
			bytes: 7,
			sha256: 'pending',
			storageId: 'pending-provider',
			checkpointBytes: 2,
			settlesAt: 0,
		})
		const revisions = new Set<string>()
		for (let i = 0; i < 16; i++) {
			const id = `revision-${i}`
			storage.sql.exec(
				'INSERT INTO file_history (file_id,id,created_at,bytes,data) VALUES (?,?,?,5,?)',
				input.fileId,
				id,
				'2026-01-01',
				JSON.stringify({ id, bytes: 5, storageId: 'history-provider' }),
			)
			revisions.add(fileBlobKey(ownerId, input.fileId, id))
		}
		let unavailable = true
		const remove = vi.fn(async (id: string, keys: string | Array<string>) => {
			if (id === 'pending-provider' && unavailable)
				throw new Error('provider offline')
			if (id === 'history-provider' && typeof keys === 'string')
				revisions.delete(keys)
		})
		const providers = instance as unknown as {
			objects(
				owner: string,
				id: string,
			): Promise<{ delete(keys: string | Array<string>): Promise<void> }>
		}
		const intercept = vi
			.spyOn(providers, 'objects')
			.mockImplementation(async (_owner, id) => ({
				delete: (keys) => remove(id, keys),
			}))
		try {
			expect(await instance.remove(ownerId, input.fileId)).toBe(true)
			expect(await storage.get(`pending:${writeId}`)).toBeUndefined()
			expect(await instance.inventory(ownerId)).toEqual([])
			// One page per attempt. Advance past the failed checkpoint to
			// finish the last page without re-contacting its offline provider.
			await instance.alarm()
			expect(revisions.size).toBeGreaterThan(0)
			remove.mockClear()
			await instance.alarm()
			expect(revisions.size).toBe(0)
			expect(remove).not.toHaveBeenCalledWith(
				'pending-provider',
				expect.anything(),
			)
			expect((await storage.list({ prefix: 'delete-blob:' })).size).toBe(1)
			await expect(instance.purge(ownerId)).rejects.toThrow('provider offline')
			expect((await storage.list({ prefix: 'delete-blob:' })).size).toBe(1)
			unavailable = false
			await instance.purge(ownerId)
			expect(remove).toHaveBeenLastCalledWith('pending-provider', [
				key,
				key + '/yjs',
			])
			expect((await storage.list({ prefix: 'delete-blob:' })).size).toBe(0)
		} finally {
			intercept.mockRestore()
		}
	})
})

test('a full final page of failed provider deletes backs off without delaying another alarm', async () => {
	silenceExpectedConsoleWarns(['file-store-blob-cleanup-failed'])
	const { store, input, ownerId } = workspace()
	await store.catalogPage(ownerId, {})
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	await runInDurableObject(stub, async (instance: FileStore, { storage }) => {
		const { fileId } = input
		await storage.put(`deleted:${fileId}`, true)
		for (let i = 0; i < 8; i++) {
			const key = fileBlobKey(ownerId, fileId, crypto.randomUUID())
			await storage.put(`delete-blob:${fileId}:${key}`, {
				fileId,
				external: { key, storageId: 'offline', checkpoint: false },
			})
		}
		const now = Date.now()
		const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
		const providers = instance as unknown as {
			objects(owner: string, id: string): Promise<{ delete(): Promise<void> }>
		}
		const intercept = vi
			.spyOn(providers, 'objects')
			.mockRejectedValue(new Error('offline'))
		try {
			await storage.deleteAlarm()
			await instance.alarm()
			expect(intercept).toHaveBeenCalledTimes(8)
			expect(await storage.getAlarm()).toBe(now + 60_000)
			expect(await storage.get('delete-blob-cursor')).toBeUndefined()
			await storage.setAlarm(now + 1000)
			await instance.alarm()
			expect(intercept).toHaveBeenCalledTimes(8)
			expect(await storage.getAlarm()).toBe(now + 1000)
			await storage.deleteAlarm()
			clock.mockReturnValue(now + 60_001)
			intercept.mockResolvedValue({ async delete() {} })
			await instance.alarm()
			expect(intercept).toHaveBeenCalledTimes(16)
			expect((await storage.list({ prefix: 'delete-blob:' })).size).toBe(0)
		} finally {
			intercept.mockRestore()
			clock.mockRestore()
		}
	})
})

test('a stalled provider cannot block a short deletion page or lose its marker to purge', async () => {
	const { store, input, ownerId } = workspace()
	await store.inventory(ownerId)
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	await runInDurableObject(stub, async (instance: FileStore, { storage }) => {
		const fileId = input.fileId
		const first = fileBlobKey(ownerId, fileId, 'a')
		const second = fileBlobKey(ownerId, fileId, 'b')
		const prefix = `delete-blob:${fileId}:`
		await storage.deleteAlarm()
		await storage.put({
			[`deleted:${fileId}`]: true,
			'provider:slow': { id: 'slow' },
			[prefix + first]: {
				fileId,
				external: { key: first, storageId: 'slow', checkpoint: false },
			},
			[prefix + second]: {
				fileId,
				external: { key: second, storageId: 'fast', checkpoint: false },
			},
		})
		const started = Promise.withResolvers<void>()
		const progressed = Promise.withResolvers<void>()
		const release = Promise.withResolvers<void>()
		const providers = instance as unknown as {
			objects(owner: string, id: string): Promise<{ delete(): Promise<void> }>
		}
		const intercept = vi
			.spyOn(providers, 'objects')
			.mockImplementation(async (_owner, id) => ({
				async delete() {
					if (id === 'slow') {
						started.resolve()
						await release.promise
					} else progressed.resolve()
				},
			}))
		const cleaning = instance.alarm()
		try {
			await Promise.all([started.promise, progressed.promise])
			expect(await storage.getAlarm()).not.toBeNull()
			// The catalog remains responsive while the first DELETE is pending.
			await expect(instance.purge(ownerId)).rejects.toThrow('still in progress')
			expect(await storage.get(prefix + first)).toBeDefined()
			expect(await storage.get('provider:slow')).toEqual({ id: 'slow' })
			await instance.alarm()
			expect(intercept).toHaveBeenCalledTimes(2)
			expect(await storage.get(prefix + second)).toBeUndefined()
		} finally {
			release.resolve()
			await cleaning
			intercept.mockRestore()
		}
		expect(await storage.get(prefix + first)).toBeUndefined()
		expect(await instance.purge(ownerId)).toEqual({ purged: true })
		expect(await storage.get('provider:slow')).toBeUndefined()
	})
})

test('a stale delete marker cannot erase a hidden transfer item', async () => {
	const { store, input, ownerId } = workspace()
	await store.write(input)
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	await runInDurableObject(stub, async (_instance, { storage }) => {
		storage.sql.exec(
			'INSERT INTO file_transfer_visibility (file_id,attempt_id,hidden) VALUES (?,?,1)',
			input.fileId,
			'incoming',
		)
		await storage.put({
			[`deleted:${input.fileId}`]: true,
			[`delete-blob:${input.fileId}:0`]: { fileId: input.fileId },
		})
		await storage.setAlarm(Date.now() + 60_000)
	})
	expect(await store.metadata(ownerId, input.fileId)).toBeNull()
	expect(await runDurableObjectAlarm(stub)).toBe(true)
	expect(
		await env.FILE_BLOBS.head(
			fileBlobKey(ownerId, input.fileId, input.writeId),
		),
	).not.toBeNull()
})

test('a room purge has a durable wake-up before the first RPC and retries on an idle store', async () => {
	const { store, input, ownerId } = workspace()
	await store.write(input)
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	const marker = `delete-room:${input.fileId}`
	await runInDurableObject(stub, async (instance: FileStore, { storage }) => {
		await storage.deleteAlarm()
		const namespace = (instance as unknown as { env: Env }).env
			.FILE_ROOM as DurableObjectNamespace
		let alarmAtPurge: number | null = null
		const intercept = vi.spyOn(namespace, 'get').mockReturnValueOnce({
			async purge() {
				alarmAtPurge = await storage.getAlarm()
				throw new Error('interrupted room purge')
			},
		} as unknown as DurableObjectStub)
		try {
			expect(await instance.remove(ownerId, input.fileId)).toBe(true)
			expect(alarmAtPurge).not.toBeNull()
			expect(await storage.get(marker)).toBe(true)
		} finally {
			intercept.mockRestore()
		}
	})
	expect(await runDurableObjectAlarm(stub)).toBe(true)
	await runInDurableObject(stub, async (_instance, { storage }) => {
		expect(await storage.get(marker)).toBeUndefined()
	})
})

function encodeRoomEdit(content: string, clientId: number) {
	const doc = new Y.Doc()
	try {
		// Replaying an agent write on a recovered room uses a new client ID.
		doc.clientID = clientId
		doc.getText('content').insert(0, content)
		return Y.encodeStateAsUpdate(doc)
	} finally {
		doc.destroy()
	}
}

test.each(['equal size', 'larger', 'legacy', 'identical'])(
	'a recovered checkpoint retries safely after an ambiguous PUT (%s)',
	async (variant) => {
		const { store, input, ownerId } = workspace()
		await store.write(input)
		const stub = env.FILE_STORE.get(
			env.FILE_STORE.idFromName(fileStoreName(ownerId)),
		)
		await runInDurableObject(stub, async (instance: FileStore, { storage }) => {
			const bucket = (instance as unknown as { env: Env }).env.FILE_BLOBS
			const writeId = crypto.randomUUID()
			const key = fileBlobKey(ownerId, input.fileId, writeId)
			const pending = `pending:${writeId}`
			const content = 'Hello!'
			const first = encodeRoomEdit(content, 1)
			const rebuilt =
				variant === 'identical'
					? first
					: encodeRoomEdit(content, variant === 'larger' ? 128 : 2)
			const update = {
				...input,
				create: undefined,
				content,
				writeId,
				baseRevisionId: input.writeId,
			}
			const retry = { ...update, collaborationState: rebuilt }
			if (variant === 'larger')
				await instance.reserveCollaboration({
					ownerId,
					fileId: input.fileId,
					bytes: content.length + first.byteLength,
					maxBytes: input.maxBytes,
				})
			const now = Date.now()
			const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
			const put = bucket.put.bind(bucket)
			const sent = vi
				.spyOn(bucket, 'put')
				.mockImplementationOnce(() => put(key, content, {}))
				.mockRejectedValueOnce(new Error('checkpoint PUT timed out'))
			try {
				await expect(
					instance.write({ ...update, collaborationState: first }),
				).rejects.toThrow('checkpoint PUT timed out')
				const original = await storage.get<{
					checkpointSha256?: string
					settlesAt?: number
				}>(pending)
				expect(original?.checkpointSha256).toBe(
					await sha256Hex(new Uint8Array(first)),
				)
				if (variant === 'legacy') {
					await storage.put(pending, {
						...original,
						checkpointSha256: undefined,
						settlesAt: undefined,
					})
				}
				if (variant !== 'identical') {
					if (variant === 'larger')
						expect(rebuilt.byteLength).toBeGreaterThan(first.byteLength)
					else expect(rebuilt.byteLength).toBe(first.byteLength)
					expect(rebuilt).not.toEqual(first)
					await expect(instance.write(retry)).rejects.toThrow(
						'checkpoint may still be uploading',
					)
					clock.mockReturnValue(now + 119_999)
					await expect(instance.write(retry)).rejects.toThrow(
						'checkpoint may still be uploading',
					)
					expect(sent).toHaveBeenCalledTimes(2)
					// The first request finishes late. A refused retry must neither
					// race it nor extend the waiting period indefinitely.
					await put(key + '/yjs', first)
					clock.mockReturnValue(now + 120_001)
				}
				const maxBytes =
					input.content.length + content.length + rebuilt.byteLength
				if (variant === 'larger')
					await expect(
						instance.write({ ...retry, maxBytes: maxBytes - 1 }),
					).rejects.toThrow('storage limit')
				expect((await instance.write({ ...retry, maxBytes })).ok).toBe(true)
				expect(await storage.get(pending)).toBeUndefined()
				if (variant === 'identical') await put(key + '/yjs', first)
				expect(
					await instance.readCollaborationCheckpoint(ownerId, input.fileId),
				).toEqual(rebuilt)
			} finally {
				sent.mockRestore()
				clock.mockRestore()
			}
		})
	},
)

test('cleanup waits from the last checkpoint PUT after provider resolution and verification', async () => {
	const { input, ownerId } = workspace()
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	await runInDurableObject(stub, async (instance: FileStore, { storage }) => {
		const bucket = (instance as unknown as { env: Env }).env.FILE_BLOBS
		const pending = `pending:${input.writeId}`
		const key = fileBlobKey(ownerId, input.fileId, input.writeId)
		const deadline = async () =>
			(await storage.get<{ settlesAt: number }>(pending))?.settlesAt
		const deadlines: Array<number | undefined> = []
		const checkpoint = encodeRoomEdit(input.content, 1)
		const now = Date.now()
		const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
		const providers = instance as unknown as {
			objects(owner: string, id?: string): Promise<R2Bucket>
		}
		const connection = vi
			.spyOn(providers, 'objects')
			.mockImplementationOnce(async () => {
				clock.mockReturnValue(now + 5000)
				return bucket
			})
		const put = bucket.put.bind(bucket)
		const writes = vi
			.spyOn(bucket, 'put')
			.mockImplementationOnce(async () => {
				deadlines.push(await deadline())
				clock.mockReturnValue(now + 10_000)
				return put(key, input.content, {})
			})
			.mockImplementationOnce(async () => {
				deadlines.push(await deadline())
				clock.mockReturnValue(now + 15_000)
				throw new Error('checkpoint PUT timed out')
			})
		try {
			await expect(
				instance.write({ ...input, collaborationState: checkpoint }),
			).rejects.toThrow('checkpoint PUT timed out')
			expect(deadlines).toEqual([now + 125_000, now + 130_000])
			expect(await deadline()).toBe(now + 135_000)
			await instance.remove(ownerId, input.fileId)
			clock.mockReturnValue(now + 134_999)
			await instance.alarm()
			await expect(instance.purge(ownerId)).rejects.toThrow(
				'uploads may still be in progress',
			)
			await put(key + '/yjs', checkpoint)
			clock.mockReturnValue(now + 135_001)
			await instance.alarm()
			expect(await bucket.head(key)).toBeNull()
			expect(await bucket.head(key + '/yjs')).toBeNull()
		} finally {
			writes.mockRestore()
			connection.mockRestore()
			clock.mockRestore()
		}
	})
})

test('an interrupted upload reserves capacity and retries only the same content', async () => {
	const { store, input, ownerId } = workspace()
	const hash = Array.from(
		new Uint8Array(
			await crypto.subtle.digest(
				'SHA-256',
				new TextEncoder().encode(input.content),
			),
		),
		(byte) => byte.toString(16).padStart(2, '0'),
	).join('')
	const key = `files:v1/${ownerId}/${input.fileId}/${input.writeId}`
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	await runInDurableObject(stub, async (_instance, state) => {
		await state.storage.put(`pending:${input.writeId}`, {
			key,
			bytes: 5,
			fileId: input.fileId,
			writeId: input.writeId,
			sha256: hash,
		})
	})
	await expectWriteError({ ...input, content: 'Other' }, 'another upload')
	await expectWriteError(
		{
			...input,
			fileId: crypto.randomUUID(),
			writeId: crypto.randomUUID(),
			maxBytes: 9,
		},
		'storage limit',
	)
	expect(await store.write({ ...input, maxBytes: 5 })).toMatchObject({
		ok: true,
		file: { content: 'Hello' },
	})
	expect(await store.inventory(ownerId)).toEqual([key])
	const pending = await runInDurableObject(
		stub,
		async (_instance, state) =>
			(await state.storage.list({ prefix: 'pending:' })).size,
	)
	expect(pending).toBe(0)
})

test('failed uploads cannot grow the pending catalog without a bound', async () => {
	const { input, ownerId } = workspace()
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	await runInDurableObject(stub, async (_instance, state) => {
		for (let index = 0; index < 64; index++) {
			await state.storage.put(`pending:failed-${index}`, {
				bytes: 0,
				fileId: input.fileId,
				writeId: `failed-${index}`,
				key: `failed-${index}`,
				sha256: 'unused',
			})
		}
	})
	await expectWriteError(input, 'Too many incomplete uploads')
})

test('binary revisions preserve raw bytes and charge their decoded size', async () => {
	const { store, input, ownerId } = workspace()
	const original = {
		...input,
		content: 'AP9/', // 00 ff 7f
		maxBytes: 6,
		create: {
			name: 'fixture.bin',
			mediaType: 'application/octet-stream',
			encoding: 'base64' as const,
		},
	}
	expect(await store.write(original)).toMatchObject({
		ok: true,
		file: { encoding: 'base64', content: 'AP9/', revisions: [{ bytes: 3 }] },
	})
	const replacement = {
		...original,
		create: undefined,
		writeId: crypto.randomUUID(),
		baseRevisionId: original.writeId,
		content: 'gP8A',
	}
	await expectWriteError({ ...replacement, content: '!!!!' }, 'valid base64')
	expect((await store.write(replacement)).ok).toBe(true)
	expect((await store.read(ownerId, input.fileId)).content).toBe('gP8A')
	expect((await store.read(ownerId, input.fileId, input.writeId)).content).toBe(
		'AP9/',
	)
	const [originalKey] = (await store.inventory(ownerId)).filter((key) =>
		key.endsWith(input.writeId),
	)
	expect(
		new Uint8Array(
			await (await env.FILE_BLOBS.get(originalKey!))!.arrayBuffer(),
		),
	).toEqual(new Uint8Array([0, 255, 127]))
})

test('directories nest without a depth restriction and cannot lose their children on deletion', async () => {
	const { store, input, ownerId } = workspace()
	let parentId: string | undefined
	const ids: Array<string> = []
	for (let depth = 0; depth < 12; depth++) {
		const fileId = crypto.randomUUID()
		ids.push(fileId)
		const result = await store.write({
			...input,
			fileId,
			writeId: crypto.randomUUID(),
			content: '',
			create: {
				name: `Folder ${depth}`,
				mediaType: 'application/vnd.kody.directory',
				parentId,
			},
		})
		expect(result).toMatchObject({
			ok: true,
			file: { id: fileId, ...(parentId ? { parentId } : {}) },
		})
		parentId = fileId
	}
	const root = ids[0]!
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	const error = await runInDurableObject(stub, async (instance: FileStore) => {
		try {
			await instance.remove(ownerId, root)
			return null
		} catch (error) {
			return (error as Error).message
		}
	})
	expect(error).toContain('Remove its contents first')
	expect((await store.catalogPage(ownerId, {})).files).toHaveLength(12)
	await expectWriteError(
		{
			...input,
			fileId: crypto.randomUUID(),
			content: 'not a document',
			create: {
				name: 'Invalid folder',
				mediaType: 'application/vnd.kody.directory',
			},
		},
		'Invalid directory',
	)
})

test('rename and move preserve contents and ids, reject cycles and stale metadata', async () => {
	const { store, input, ownerId } = workspace()
	await store.write(input)
	const folderId = crypto.randomUUID()
	await store.write({
		...input,
		fileId: folderId,
		writeId: crypto.randomUUID(),
		content: '',
		create: { name: 'Assets', mediaType: 'application/vnd.kody.directory' },
	})
	const access = {
		ownerId,
		allowedIds: [input.fileId, folderId],
		writableParents: [folderId],
		canCreate: true,
	}
	const rename = {
		...access,
		fileId: input.fileId,
		action: 'rename' as const,
		name: 'Renamed.md',
		expectedVersion: 0,
		operationId: crypto.randomUUID(),
	}
	const first = await store.manage(rename)
	expect(first).toMatchObject({
		id: input.fileId,
		name: 'Renamed.md',
		metadataVersion: 1,
	})
	expect(await store.manage(rename)).toEqual(first)
	const moved = await store.manage({
		...access,
		fileId: input.fileId,
		action: 'move',
		parentId: folderId,
		expectedVersion: 1,
		operationId: crypto.randomUUID(),
	})
	expect(moved).toMatchObject({ parentId: folderId, metadataVersion: 2 })
	expect((await store.read(ownerId, input.fileId)).content).toBe('Hello')
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	const failure = await runInDurableObject(
		stub,
		async (instance: FileStore) => {
			try {
				await instance.manage({
					...access,
					fileId: folderId,
					action: 'move',
					parentId: folderId,
					expectedVersion: 0,
					operationId: crypto.randomUUID(),
				})
				return null
			} catch (error) {
				return (error as Error).message
			}
		},
	)
	expect(failure).toContain('itself or its descendants')
})

test('trash is atomic across a subtree and restore preserves prior independently trashed items', async () => {
	const { store, input, ownerId } = workspace()
	const folderId = input.fileId
	await store.write({
		...input,
		content: '',
		create: { name: 'Folder', mediaType: 'application/vnd.kody.directory' },
	})
	const childId = crypto.randomUUID()
	await store.write({
		...input,
		fileId: childId,
		writeId: crypto.randomUUID(),
		create: { name: 'Child.txt', mediaType: 'text/plain', parentId: folderId },
	})
	const base = {
		ownerId,
		fileId: folderId,
		expectedVersion: 0,
		action: 'trash' as const,
		operationId: crypto.randomUUID(),
		writableParents: [folderId],
		canCreate: true,
	}
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	const denied = await runInDurableObject(stub, async (instance: FileStore) => {
		try {
			await instance.manage({ ...base, allowedIds: [folderId] })
			return null
		} catch (error) {
			return (error as Error).message
		}
	})
	expect(denied).toContain('Nothing was changed')
	expect((await store.catalogPage(ownerId, {})).files).toHaveLength(2)
	const access = { ...base, allowedIds: [folderId, childId] }
	await store.manage(access)
	expect((await store.catalogPage(ownerId, {})).files).toHaveLength(0)
	expect(
		(await store.catalogPage(ownerId, { trash: 'include' })).files,
	).toHaveLength(2)
	await store.manage({
		...access,
		action: 'restore',
		expectedVersion: 1,
		operationId: crypto.randomUUID(),
	})
	expect((await store.catalogPage(ownerId, {})).files).toHaveLength(2)
	expect((await store.read(ownerId, childId)).content).toBe('Hello')
	await store.manage({
		...access,
		fileId: childId,
		action: 'trash',
		expectedVersion: 2,
		operationId: crypto.randomUUID(),
	})
	await store.manage({
		...access,
		expectedVersion: 2,
		operationId: crypto.randomUUID(),
	})
	await store.manage({
		...access,
		action: 'restore',
		expectedVersion: 3,
		operationId: crypto.randomUUID(),
	})
	expect(
		(await store.catalogPage(ownerId, {})).files.map((file) => file.id),
	).toEqual([folderId])
})

test('Trash checks restricted descendants before changing anything and restores only the selected branch', async () => {
	const { store, input, ownerId } = workspace()
	const root = input.fileId
	const child = crypto.randomUUID()
	const leaf = crypto.randomUUID()
	for (const [id, parentId] of [
		[root, undefined],
		[child, root],
	] as const) {
		await store.write({
			...input,
			fileId: id,
			writeId: crypto.randomUUID(),
			content: '',
			create: {
				name: 'Folder',
				mediaType: 'application/vnd.kody.directory',
				parentId,
			},
		})
	}
	await store.write({
		...input,
		fileId: leaf,
		writeId: crypto.randomUUID(),
		create: { ...input.create, parentId: child },
	})
	const change = {
		ownerId,
		fileId: root,
		allowedIds: [root],
		writableParents: [],
		canCreate: true,
		expectedVersion: 0,
		operationId: crypto.randomUUID(),
		action: 'trash' as const,
	}
	await store.manage({
		...change,
		fileId: child,
		action: 'access',
		accessMode: 'restricted',
		allowedIds: [child],
		operationId: crypto.randomUUID(),
	})
	const subtreeAccess: EffectivePermissions = {
		orgId: ownerId,
		permissions: new Set(['file:read', 'file:delete']),
		isOwner: false,
		credentialScopes: null,
		resourcePermissions: new Map(),
	}
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	await runInDurableObject(stub, async (instance: FileStore) => {
		await expect(instance.manage({ ...change, subtreeAccess })).rejects.toThrow(
			'Nothing was changed',
		)
	})
	expect((await store.catalogPage(ownerId, {})).files).toHaveLength(3)
	subtreeAccess.resourcePermissions = new Map([
		['file:' + child, new Set(['file:read', 'file:delete'])],
	])
	const trash = await store.manage({ ...change, subtreeAccess })
	expect(await store.manage({ ...change, subtreeAccess })).toEqual(trash)
	expect((await store.catalogPage(ownerId, {})).files).toHaveLength(0)
	const restored = await store.manage({
		...change,
		subtreeAccess,
		fileId: child,
		allowedIds: [child],
		action: 'restore',
		operationId: crypto.randomUUID(),
		expectedVersion: 2,
	})
	expect(restored.parentId).toBeUndefined()
	expect(restored.metadataVersion).toBe(3)
	expect(
		(await store.catalogPage(ownerId, {})).files.map((file) => file.id).sort(),
	).toEqual([child, leaf].sort())
	expect(await store.metadata(ownerId, leaf)).toMatchObject({
		parentId: child,
		metadataVersion: 2,
	})
})

test('repeated autosaves retain history beyond twenty revisions within the byte quota', async () => {
	const { store, input, ownerId } = workspace()
	await store.write(input)
	let baseRevisionId = input.writeId
	for (let i = 0; i < 25; i++) {
		const writeId = crypto.randomUUID()
		const result = await store.write({
			...input,
			create: undefined,
			baseRevisionId,
			writeId,
			content: `Edit ${i}`,
		})
		expect(result.ok).toBe(true)
		baseRevisionId = writeId
	}
	expect((await store.read(ownerId, input.fileId)).content).toBe('Edit 24')
	expect((await store.metadata(ownerId, input.fileId))?.revisions).toHaveLength(
		26,
	)
	expect(await store.write(input)).toMatchObject({
		ok: true,
		file: { content: 'Hello' },
	})
})

test('binary revisions larger than the text limit remain byte-exact and count toward quota', async () => {
	const { store, input, ownerId } = workspace()
	const content = btoa('z'.repeat(96 * 1024))
	const result = await store.write({
		...input,
		content,
		maxBytes: 200_000,
		create: { name: 'sample.wav', mediaType: 'audio/wav', encoding: 'base64' },
	})
	expect(result.ok).toBe(true)
	const file = await store.read(ownerId, input.fileId)
	expect(file.encoding).toBe('base64')
	expect(file.content).toBe(content)
	expect(file.revisions[0]!.bytes).toBe(96 * 1024)
})

test('the indexed catalog pages beyond the old pilot cap and keeps directory boundaries', async () => {
	const { store, input, ownerId } = workspace()
	for (let i = 0; i < 105; i++)
		await store.write({
			...input,
			fileId: crypto.randomUUID(),
			writeId: crypto.randomUUID(),
			content: '',
			create: {
				name: `File ${String(i).padStart(3, '0')}`,
				mediaType: 'text/plain',
			},
		})
	const first = await store.directoryPage(ownerId, null)
	expect(first.files).toHaveLength(100)
	const second = await store.directoryPage(ownerId, null, first.nextCursor!)
	expect(second.files).toHaveLength(5)
	expect(
		new Set([...first.files, ...second.files].map((file) => file.id)).size,
	).toBe(105)
	expect(second.nextCursor).toBeNull()
})

test('legacy revision arrays migrate without losing older history or quota accounting', async () => {
	const { store, input, ownerId } = workspace()
	const revisions = Array.from({ length: 125 }, (_, i) => ({
		id: crypto.randomUUID(),
		createdAt: new Date(1700000000000 + i).toISOString(),
		bytes: 5,
		sha256: 'legacy',
		author: 'Alice',
	}))
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	await runInDurableObject(stub, async (_instance, state) => {
		await state.storage.put(`file:${input.fileId}`, {
			id: input.fileId,
			name: 'Legacy.md',
			mediaType: 'text/markdown',
			revisionId: revisions.at(-1)!.id,
			revisions,
			createdAt: revisions[0]!.createdAt,
			updatedAt: revisions.at(-1)!.createdAt,
			createdBy: 'alice',
			createdProfileId: null,
		})
	})
	const metadata = await store.metadata(ownerId, input.fileId)
	expect(metadata?.revisions).toHaveLength(50)
	expect(metadata?.revisionCount).toBe(125)
	const history = [...metadata!.revisions]
	let cursor = metadata!.historyCursor
	while (cursor) {
		const page = await store.history(ownerId, input.fileId, cursor)
		history.push(...page.revisions)
		cursor = page.nextCursor
	}
	expect(new Set(history.map((revision) => revision.id)).size).toBe(125)
	expect(await store.revision(ownerId, input.fileId, revisions[0]!.id)).toEqual(
		revisions[0],
	)
	expect(
		(await store.exportMetadata(ownerId)).files[0]?.revisions,
	).toHaveLength(125)
	await expectWriteError(
		{
			...input,
			create: undefined,
			writeId: crypto.randomUUID(),
			baseRevisionId: revisions.at(-1)!.id,
			maxBytes: 625,
		},
		'included file storage limit',
	)
})

test('Page backlinks follow saved revisions and backfill only readable sources', async () => {
	const { ownerId, store, input } = workspace()
	const targetId = crypto.randomUUID()
	const path = 'https://kody.codes/@test/-/files'
	const first = {
		...input,
		create: { name: 'Source', mediaType: 'application/vnd.kody.page+json' },
		content: JSON.stringify({
			version: 1,
			blocks: [
				{
					id: crypto.randomUUID(),
					kind: 'paragraph',
					text: 'Target',
					marks: [
						{ from: 0, to: 6, style: 'link', href: path + '?file=' + targetId },
					],
				},
			],
		}),
	}
	expect((await store.write(first)).ok).toBe(true)
	expect(await store.pageBacklinks(ownerId, targetId, [path], [])).toEqual({
		sourceIds: [],
		nextCursor: null,
	})
	expect(
		await store.pageBacklinks(
			ownerId,
			targetId,
			['https://elsewhere.invalid/@test/-/files'],
			[input.fileId],
		),
	).toEqual({ sourceIds: [], nextCursor: null })
	expect(
		await store.pageBacklinks(ownerId, targetId, [path], [input.fileId]),
	).toEqual({ sourceIds: [input.fileId], nextCursor: null })

	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	await runInDurableObject(stub, async (_instance, state) => {
		state.storage.sql.exec(
			'DELETE FROM file_page_links WHERE source_id=?',
			input.fileId,
		)
		state.storage.sql.exec(
			'DELETE FROM file_page_link_heads WHERE id=?',
			input.fileId,
		)
	})
	expect(
		await store.pageBacklinks(ownerId, targetId, [path], [input.fileId]),
	).toEqual({ sourceIds: [input.fileId], nextCursor: null })
	expect(
		(
			await store.write({
				...first,
				create: undefined,
				baseRevisionId: first.writeId,
				writeId: crypto.randomUUID(),
				content: '{"version":1,"blocks":[]}',
			})
		).ok,
	).toBe(true)
	expect(
		await store.pageBacklinks(ownerId, targetId, [path], [input.fileId]),
	).toEqual({ sourceIds: [], nextCursor: null })
})

test('live storage quotas apply to new writes and preserve an admitted checkpoint', async () => {
	const { store, input, ownerId } = workspace()
	const other = workspace()
	await env.APP_DB.prepare(
		'INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)',
	)
		.bind(ownerId, ownerId)
		.run()
	await env.APP_DB.prepare(
		'INSERT INTO file_storage_default_quota (id, included_bytes) VALUES (1, 4)',
	).run()
	try {
		await expectWriteError(input, 'included file storage limit')
		await expectWriteError(other.input, 'included file storage limit')

		await env.APP_DB.prepare(
			'INSERT INTO file_storage_quota_overrides (org_id, included_bytes) VALUES (?, 20)',
		)
			.bind(ownerId)
			.run()
		expect(await store.write(input)).toMatchObject({ ok: true })
		await expectWriteError(other.input, 'included file storage limit')
		await store.reserveCollaboration({
			ownerId,
			fileId: input.fileId,
			bytes: 6,
			maxBytes: input.maxBytes,
		})

		await env.APP_DB.prepare(
			'DELETE FROM file_storage_quota_overrides WHERE org_id = ?',
		)
			.bind(ownerId)
			.run()
		expect(await store.storageUsage(ownerId)).toMatchObject({
			includedBytes: 4,
			usedBytes: 5,
		})
		expect(
			await store.write({
				...input,
				create: undefined,
				writeId: crypto.randomUUID(),
				baseRevisionId: input.writeId,
				content: 'Hello',
				collaborationState: new Uint8Array([1]),
			}),
		).toMatchObject({ ok: true })
		const stub = env.FILE_STORE.get(
			env.FILE_STORE.idFromName(fileStoreName(ownerId)),
		)
		await runInDurableObject(stub, async (_instance, { storage }) => {
			expect(await storage.get(`reservation:${input.fileId}`)).toBeUndefined()
			expect(
				await storage.get(`reservation-provider:${input.fileId}`),
			).toBeUndefined()
		})
		await expectWriteError(
			{
				...input,
				fileId: crypto.randomUUID(),
				writeId: crypto.randomUUID(),
			},
			'included file storage limit',
		)
	} finally {
		await env.APP_DB.prepare('DELETE FROM file_storage_default_quota').run()
		await env.APP_DB.prepare('DELETE FROM orgs WHERE id = ?')
			.bind(ownerId)
			.run()
	}
})

test('ancestors returns a nested file and its parent chain in one RPC', async () => {
	const ownerId = ownerIdFromStored('c'.repeat(64))
	const store = fileStoreRpc(env, ownerId)
	const rootId = crypto.randomUUID()
	const subId = crypto.randomUUID()
	const leafId = crypto.randomUUID()
	const baseWrite = {
		ownerId,
		baseRevisionId: null,
		maxBytes: 1024,
		actorId: ownerId,
		profileId: null,
		author: 'tester',
	}
	await store.write({
		...baseWrite,
		fileId: rootId,
		writeId: crypto.randomUUID(),
		content: '',
		create: {
			name: 'root',
			mediaType: 'application/vnd.kody.directory',
		},
	})
	await store.write({
		...baseWrite,
		fileId: subId,
		writeId: crypto.randomUUID(),
		content: '',
		create: {
			name: 'sub',
			mediaType: 'application/vnd.kody.directory',
			parentId: rootId,
		},
	})
	await store.write({
		...baseWrite,
		fileId: leafId,
		writeId: crypto.randomUUID(),
		content: 'hello',
		create: {
			name: 'data.json',
			mediaType: 'application/json',
			parentId: subId,
		},
	})
	const chain = await store.ancestors(ownerId, leafId)
	expect(chain.map((file) => file.id)).toEqual([leafId, subId, rootId])
	expect(await store.ancestors(ownerId, crypto.randomUUID())).toEqual([])
})

async function expectUploadFailure(
	ownerId: ReturnType<typeof ownerIdFromStored>,
	work: (instance: FileStore) => Promise<unknown>,
	message: string,
) {
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	const error = await runInDurableObject(stub, async (instance: FileStore) => {
		try {
			await work(instance)
			return null
		} catch (cause) {
			return String(cause)
		}
	})
	expect(error).toContain(message)
}

async function multipartFixture(size = uploadPartBytes + 10) {
	const { ownerId, store, input } = workspace()
	await env.APP_DB.batch([
		env.APP_DB.prepare(
			'INSERT INTO orgs (id,slug,created_at,updated_at) VALUES (?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)',
		).bind(ownerId, ownerId),
		env.APP_DB.prepare(
			'INSERT INTO file_storage_quota_overrides (org_id,included_bytes) VALUES (?,?)',
		).bind(ownerId, size),
	])
	const { actorId, profileId, fileId, writeId, author } = input
	const spec: UploadSpec = {
		fileId,
		writeId,
		bytes: size,
		target: { kind: 'create', name: 'Holiday.mp4', mediaType: 'video/mp4' },
	}
	const request = { ownerId, actorId, profileId, author, spec }
	const ref = { ownerId, actorId, profileId, fileId, writeId }
	async function send(part: number, bytes: number) {
		const session = await store.uploadPart(ref, part, bytes)
		const upload = env.FILE_BLOBS.resumeMultipartUpload(
			session.key,
			session.uploadId,
		)
		const receipt = await upload.uploadPart(
			part,
			new Uint8Array(bytes).fill(part),
		)
		await store.acknowledgePart(ref, session.uploadId, receipt)
	}
	return { store, request, ref, send, ownerId, spec }
}

test('an interrupted catalog upgrade resumes with only the uncommitted records', async () => {
	const { ownerId } = workspace()
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	await runInDurableObject(stub, async (_instance, { storage }) => {
		await new FileCatalog(storage).initialize()
		await storage.delete('catalog-sql-v1')
		const date = new Date().toISOString()
		await storage.put(
			Object.fromEntries(
				Array.from({ length: 71 }, (_, index) => {
					const id = 'older-' + String(index).padStart(3, '0')
					const revisionId = crypto.randomUUID()
					return [
						'file:' + id,
						{
							id,
							name: id + '.txt',
							mediaType: 'text/plain',
							createdAt: date,
							updatedAt: date,
							revisionId,
							revisions: [
								{
									id: revisionId,
									bytes: 13,
									sha256: 'a'.repeat(64),
									author: 'Owner',
									createdAt: date,
								},
							],
						},
					]
				}),
			),
		)
		storage.sql.exec(`CREATE TRIGGER stop_import BEFORE INSERT ON file_catalog
			WHEN NEW.id='older-040' BEGIN SELECT RAISE(ABORT,'interrupted import'); END`)
		const catalog = new FileCatalog(storage)
		await expect(catalog.initialize()).rejects.toThrow('interrupted import')
		expect(await storage.get('catalog-sql-v1')).toBeUndefined()
		expect((await storage.list({ prefix: 'file:' })).size).toBe(39)
		expect(catalog.usedBytes()).toBe(32 * 13)
		storage.sql.exec('DROP TRIGGER stop_import')
		await catalog.initialize()
		expect(await storage.get('catalog-sql-v1')).toBe(true)
		expect((await storage.list({ prefix: 'file:' })).size).toBe(0)
		expect(catalog.usedBytes()).toBe(71 * 13)
		expect(
			catalog.recent({ search: 'older-040' }).files.map((file) => file.id),
		).toEqual(['older-040'])
	})
})

test('upload and automation writes count for their workspace and the correct person', async () => {
	const { request, ref, ownerId } = await multipartFixture(1024)
	const stub = env.FILE_STORE.getByName(fileStoreName(ownerId))
	await runInDurableObject(stub, async (_, ctx) => {
		const events: Array<AnalyticsEngineDataPoint> = []
		const store = new FileStore(ctx, {
			...env,
			SENTRY_ENVIRONMENT: 'production',
			USAGE_EVENTS: {
				writeDataPoint(point) {
					if (point) events.push(point)
				},
			},
		})
		await store.beginUpload(request)
		await store.admitAutomation(ownerId, 'read', 'bob')
		await store.cancelUpload(ref)
		await flushDurableObjectUsageWrites()
		for (const actor of [request.actorId, 'bob']) {
			const event = events.find((entry) => entry.blobs?.includes(actor))
			expect(event?.blobs).toEqual(
				expect.arrayContaining([
					ownerId,
					'durable_object_rows_written',
					'FileStore',
					actor,
				]),
			)
			expect(event?.doubles?.[2]).toBeGreaterThan(0)
		}
	})
})

test('multipart reserves once, binds every part to its actor, and resumes after a lost response', async () => {
	const { store, request, ref, send, ownerId, spec } = await multipartFixture()
	expect(await store.beginUpload(request)).toEqual({
		state: 'upload',
		parts: [],
	})
	expect(await store.transferQuota(ownerId)).toMatchObject({
		availableBytes: 0,
	})
	expect(await store.metadata(ownerId, spec.fileId)).toBeNull()
	await expectUploadFailure(
		ownerId,
		(instance) =>
			instance.beginUpload({
				...request,
				spec: {
					...spec,
					fileId: crypto.randomUUID(),
					writeId: crypto.randomUUID(),
				},
			}),
		'storage limit',
	)
	await expectUploadFailure(
		ownerId,
		(instance) =>
			instance.uploadPart({ ...ref, actorId: 'mallory' }, 1, uploadPartBytes),
		'expired',
	)
	await expectUploadFailure(
		ownerId,
		(instance) => instance.uploadPart(ref, 2, 11),
		'Invalid upload part',
	)
	await expectUploadFailure(
		ownerId,
		(instance) => instance.uploadPart(ref, 0, 1),
		'Invalid upload part',
	)
	await send(1, uploadPartBytes)
	await expectUploadFailure(
		ownerId,
		(instance) => instance.completeUpload(request),
		'incomplete',
	)
	expect(await store.beginUpload(request)).toEqual({
		state: 'upload',
		parts: [1],
	})
	await send(2, 10)
	const result = await store.completeUpload(request)
	if (result.state !== 'verify') throw new Error('Missing completed upload')
	expect(await store.completeUpload(request)).toEqual(result)
	const object = await env.FILE_BLOBS.get(result.key)
	expect(object?.size).toBe(spec.bytes)
	const hash = await sha256HexOfStream(object!.body)
	await expectUploadFailure(
		ownerId,
		(instance) => instance.commitUpload(request, 'wrong-session', hash),
		'verification failed',
	)
	const file = await store.commitUpload(request, result.nonce, hash)
	expect(file.revisions).toMatchObject([
		{ id: ref.writeId, bytes: spec.bytes, sha256: hash },
	])
	expect(file).not.toHaveProperty('createdBy')
	expect(await store.commitUpload(request, result.nonce, hash)).toEqual(file)
	expect(await store.beginUpload(request)).toMatchObject({
		state: 'committed',
		file: { id: spec.fileId },
	})
	expect(await store.storageUsage(ownerId)).toMatchObject({
		usedBytes: spec.bytes,
	})
	expect(await store.transferPendingFileIds(ownerId)).toEqual([])
	await store.cancelUpload(ref)
	expect(await env.FILE_BLOBS.head(result.key)).toBeTruthy()
})

test('cancel and expiry release multipart reservations and uncommitted objects', async () => {
	const { store, request, ref, send, ownerId, spec } =
		await multipartFixture(27)
	await store.beginUpload(request)
	await send(1, 27)
	const result = await store.completeUpload(request)
	if (result.state !== 'verify') throw new Error('Missing completed upload')
	await store.cancelUpload({ ...ref, actorId: 'someone-else' })
	expect(await store.transferQuota(ownerId)).toMatchObject({
		availableBytes: 0,
	})
	await store.cancelUpload(ref)
	expect(await env.FILE_BLOBS.head(result.key)).toBeNull()
	expect(await store.transferQuota(ownerId)).toMatchObject({
		availableBytes: 27,
	})
	await store.beginUpload(request)
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	await runInDurableObject(stub, async (_instance, state) => {
		const key = 'pending:' + spec.writeId
		const item = await state.storage.get<PendingObject>(key)
		await state.storage.put(key, {
			...item,
			upload: { ...item!.upload, expiresAt: 1 },
		})
	})
	await runDurableObjectAlarm(stub)
	expect(await store.transferQuota(ownerId)).toMatchObject({
		availableBytes: 27,
	})
})

test('automatic cleanup is opt-in, gives 30 days, preserves current files, and prevents expired version reuse', async () => {
	const { store, ownerId, input } = workspace()
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	await store.write(input)
	const latest = crypto.randomUUID()
	await store.write({
		...input,
		create: undefined,
		writeId: latest,
		baseRevisionId: input.writeId,
		content: 'Latest',
	})
	expect((await store.storageStatus(ownerId)).automaticCleanup).toBe(false)
	const trashId = crypto.randomUUID()
	await store.write({ ...input, fileId: trashId, writeId: crypto.randomUUID() })
	const trash = await store.manage({
		ownerId,
		fileId: trashId,
		action: 'trash',
		operationId: crypto.randomUUID(),
		expectedVersion: 0,
		allowedIds: [trashId],
		writableParents: [],
		canCreate: true,
	})
	const old = Date.now() - 31 * 86400000
	const ageTrash = () =>
		runInDurableObject(stub, async (_instance, { storage }) => {
			storage.sql.exec(
				"UPDATE file_catalog SET data=json_set(data,'$.trashedAt',?) WHERE id=?",
				new Date(old).toISOString(),
				trashId,
			)
		})
	await ageTrash()
	await store.setAutomaticCleanup(ownerId, true)
	await runDurableObjectAlarm(stub)
	expect((await store.metadata(ownerId, trashId))?.id).toBe(trashId)
	expect((await store.storageUsage(ownerId)).usedBytes).toBe(16)
	await store.setAutomaticCleanup(ownerId, false)
	await runDurableObjectAlarm(stub)
	expect(
		await store.revision(ownerId, input.fileId, input.writeId),
	).toBeTruthy()
	await store.setAutomaticCleanup(ownerId, true)
	await runInDurableObject(stub, async (_instance, { storage }) => {
		storage.sql.exec('UPDATE file_retention SET enabled_at=?', old)
		storage.sql.exec('UPDATE file_version_expiry SET since=?', old)
	})
	await runDurableObjectAlarm(stub)
	expect(trash.trashedAt).toBeTruthy()
	expect(await store.metadata(ownerId, trashId)).toBeNull()
	expect((await store.read(ownerId, input.fileId)).content).toBe('Latest')
	expect((await store.storageUsage(ownerId)).usedBytes).toBe(6)
	expect(await store.revision(ownerId, input.fileId, input.writeId)).toBeNull()
	expect(
		await env.FILE_BLOBS.head(
			fileBlobKey(ownerId, input.fileId, input.writeId),
		),
	).toBeNull()
	await expectWriteError(
		{ ...input, create: undefined, baseRevisionId: latest },
		'expired',
	)
})

test('a stale Trash confirmation cannot delete a restored file', async () => {
	const { store, ownerId, input } = workspace()
	await store.write(input)
	const change = {
		ownerId,
		fileId: input.fileId,
		allowedIds: [input.fileId],
		writableParents: [],
		canCreate: true,
	}
	const trashed = await store.manage({
		...change,
		action: 'trash',
		operationId: crypto.randomUUID(),
		expectedVersion: 0,
	})
	await store.manage({
		...change,
		action: 'restore',
		operationId: crypto.randomUUID(),
		expectedVersion: trashed.metadataVersion!,
	})
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(ownerId)),
	)
	await runInDurableObject(stub, async (instance: FileStore) => {
		await expect(
			instance.remove(ownerId, input.fileId, trashed.metadataVersion),
		).rejects.toThrow('restored')
	})
	expect((await store.read(ownerId, input.fileId)).content).toBe(input.content)
})
