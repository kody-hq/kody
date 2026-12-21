import {
	applyD1Migrations,
	env,
	runDurableObjectAlarm,
	runInDurableObject,
	type D1Migration,
} from 'cloudflare:test'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import {
	encryptSecretValue,
	userSecretContext,
} from '#worker/secrets/crypto.ts'
import { silenceExpectedConsoleWarns } from '#worker/test-support/console-spies.ts'
import { fileStoreName, fileStoreRpc } from './client.ts'
import { fileBlobKey } from './object-keys.ts'
import type { FileStorageMigration } from './storage-migration.ts'
import type { FileStore } from './store.ts'

beforeAll(async () => {
	await applyD1Migrations(
		env.APP_DB,
		(env as Env & { TEST_MIGRATIONS: Array<D1Migration> }).TEST_MIGRATIONS,
	)
})

const stubs: Array<DurableObjectStub<FileStore>> = []

afterEach(async () => {
	while (stubs.length) {
		const stub = stubs.pop()!
		await runInDurableObject(stub, async (_instance, { storage }) => {
			await storage.deleteAlarm()
		})
	}
	vi.unstubAllGlobals()
})

async function fixture() {
	const person = personIdFromStored(`user_${crypto.randomUUID()}`)
	const owner = ownerIdFromStored(String(person))
	const username = `files-${crypto.randomUUID().slice(0, 8)}`
	await env.APP_DB.prepare(
		"INSERT INTO users (stable_user_id,username,email,password_hash,email_verified_at) VALUES (?,?,?,'test',CURRENT_TIMESTAMP)",
	)
		.bind(person, username, `${username}@example.com`)
		.run()
	await provisionPersonalOrg(env.APP_DB, { stableUserId: person, username })
	const store = fileStoreRpc(env, owner)
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(owner)),
	)
	stubs.push(stub)
	const endpoint = 'https://s3.amazonaws.com'
	const keySecret = 'fixture-storage-key'
	const bucketId = crypto.randomUUID()
	const credentialId = crypto.randomUUID()
	const encrypted = await encryptSecretValue(
		{ SECRET_STORE_KEY: keySecret },
		JSON.stringify({
			accessKeyId: 'fixture-access',
			secretAccessKey: 'fixture-secret',
		}),
		userSecretContext(owner),
	)
	await env.APP_DB.prepare(
		"INSERT INTO secret_buckets(id,user_id,scope,binding_key) VALUES(?,?,'user','')",
	)
		.bind(bucketId, owner)
		.run()
	await env.APP_DB.prepare(
		"INSERT INTO secret_entries(id,bucket_id,name,encrypted_value,allowed_hosts) VALUES(?,?,'file-storage',?,?)",
	)
		.bind(
			credentialId,
			bucketId,
			encrypted,
			JSON.stringify([new URL(endpoint).host]),
		)
		.run()
	await runInDurableObject(stub, async (instance: FileStore) => {
		;(instance as unknown as { env: Env }).env.SECRET_STORE_KEY = keySecret
		const migration = (
			instance as unknown as { migration(): FileStorageMigration }
		).migration()
		migration.startDelayMs = 60_000
		migration.stepDelayMs = 60_000
	})
	const config = {
		id: crypto.randomUUID(),
		endpoint,
		bucket: 'fixture-files',
		region: 'us-east-1',
		credentialName: 'file-storage',
		authorizedBy: person,
		credentialId,
	}
	const objects = new Map<string, ArrayBuffer>()
	const events: Array<string> = []
	const original = globalThis.fetch
	let corrupt: string | undefined
	let onPut: ((key: string) => Promise<void>) | undefined
	let onRead: ((key: string) => Promise<void>) | undefined
	vi.stubGlobal(
		'fetch',
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const request =
				input instanceof Request ? input : new Request(input, init)
			const url = new URL(request.url)
			if (url.origin !== endpoint) return original(input, init)
			const key = decodeURIComponent(
				url.pathname.slice(config.bucket.length + 2),
			)
			if (!key.includes('/connection-check/'))
				events.push(`${request.method} ${key}`)
			if (request.method === 'PUT') {
				objects.set(key, await request.arrayBuffer())
				await onPut?.(key)
				return new Response(null)
			}
			if (request.method === 'DELETE') {
				objects.delete(key)
				return new Response(null, { status: 204 })
			}
			const stored = objects.get(key)
			if (!stored) return new Response(null, { status: 404 })
			const bytes = stored.slice(0)
			if (key === corrupt) {
				const view = new Uint8Array(bytes)
				view[0] = view[0]! ^ 1
			}
			await onRead?.(key)
			return new Response(bytes, {
				headers: {
					'content-length': String(bytes.byteLength),
					etag: '"fixture"',
				},
			})
		},
	)
	const input = {
		ownerId: owner,
		fileId: crypto.randomUUID(),
		writeId: crypto.randomUUID(),
		baseRevisionId: null,
		content: 'Included contents',
		actorId: person,
		profileId: null,
		author: 'Fixture',
		maxBytes: 100_000,
		create: { name: 'Notes.md', mediaType: 'text/markdown' as const },
	}
	return {
		owner,
		store,
		stub,
		config,
		input,
		objects,
		events,
		key: fileBlobKey(owner, input.fileId, input.writeId),
		connect: () => store.configureStorage(owner, config),
		corrupt: (key?: string) => {
			corrupt = key
		},
		onPut: (callback: typeof onPut) => {
			onPut = callback
		},
		onRead: (callback: typeof onRead) => {
			onRead = callback
		},
		tick: () => runDurableObjectAlarm(stub),
	}
}

test('an existing connection can migrate historical content and checkpoints after read-back', async () => {
	silenceExpectedConsoleWarns([
		'file-store-migration-included-cleanup-alarm-failed',
	])
	const f = await fixture()
	const checkpoint = new Uint8Array([1, 2, 3])
	await f.store.write({ ...f.input, collaborationState: checkpoint })
	const historical = {
		...f.input,
		create: undefined,
		writeId: crypto.randomUUID(),
		baseRevisionId: f.input.writeId,
		content: 'Historical edit',
	}
	await f.store.write(historical)
	await f.connect()
	const combinedBytes =
		f.input.content.length + checkpoint.length + historical.content.length
	const included = { revisionCount: 2, bytes: combinedBytes }
	expect(await f.store.storageStatus(f.owner)).toMatchObject({
		includedStorage: included,
		migration: null,
	})
	expect(await f.store.storageUsage(f.owner)).toMatchObject({
		usedBytes: combinedBytes,
	})
	expect(await env.FILE_BLOBS.head(f.key)).not.toBeNull()
	expect(await f.store.startStorageMigration(f.owner)).toMatchObject({
		state: 'running',
		targetStorageId: f.config.id,
		totalRevisions: 2,
		totalBytes: combinedBytes,
	})
	const cleanupKeys = [f.key, `${f.key}/yjs`]
	await runInDurableObject(f.stub, async (instance: FileStore, { storage }) => {
		const bucket = (instance as unknown as { env: Env }).env.FILE_BLOBS
		const observations: Array<unknown> = []
		f.onRead(async (key) => {
			if (cleanupKeys.includes(key)) {
				observations.push({
					key,
					locator: await instance.objectProvider(f.owner, key),
					included: Boolean(await bucket.head(key)),
				})
			}
		})
		const intercept = vi
			.spyOn(bucket, 'delete')
			.mockImplementationOnce(async (keys) => {
				expect(keys).toEqual(expect.arrayContaining(cleanupKeys))
				expect(await instance.objectProvider(f.owner, f.key)).toMatchObject({
					id: f.config.id,
				})
				expect(
					(await storage.list({ prefix: 'migration-cleanup:' })).size,
				).toBe(2)
				throw new Error('interrupted cleanup')
			})
		try {
			await storage.deleteAlarm()
			await instance.alarm()
			expect(intercept).toHaveBeenCalledTimes(1)
		} finally {
			f.onRead(undefined)
			intercept.mockRestore()
		}
		expect(observations).toEqual(
			cleanupKeys.map((key) => ({ key, locator: null, included: true })),
		)
		expect((await storage.list({ prefix: 'migration-cleanup:' })).size).toBe(2)
	})
	expect(
		f.events.filter(
			(event) => event.endsWith(f.key) || event.endsWith(`${f.key}/yjs`),
		),
	).toEqual([
		`PUT ${f.key}`,
		`GET ${f.key}`,
		`PUT ${f.key}/yjs`,
		`GET ${f.key}/yjs`,
	])
	expect(await f.store.storageMigrationStatus(f.owner)).toMatchObject({
		state: 'running',
		migratedRevisions: 2,
		lastError: expect.stringContaining('cleanup'),
	})
	expect(await f.tick()).toBe(true)
	expect(await f.tick()).toBe(true)
	expect(await f.store.storageMigrationStatus(f.owner)).toMatchObject({
		state: 'completed',
		migratedRevisions: 2,
		failedRevisions: 0,
		migratedBytes: combinedBytes,
		remainingBytes: 0,
		lastError: null,
	})
	expect(await f.store.storageUsage(f.owner)).toMatchObject({ usedBytes: 0 })
	for (const key of cleanupKeys)
		expect(await env.FILE_BLOBS.head(key)).toBeNull()
	expect(
		await f.store.read(f.owner, f.input.fileId, f.input.writeId),
	).toMatchObject({ content: f.input.content })
	expect(await f.store.read(f.owner, f.input.fileId)).toMatchObject({
		content: historical.content,
	})
	expect(new Uint8Array(f.objects.get(`${f.key}/yjs`)!)).toEqual(checkpoint)
})

test('corrupted read-back leaves the included pointer and objects intact until a successful retry', async () => {
	silenceExpectedConsoleWarns(['file-store-migration-copy-failed'])
	const f = await fixture()
	await f.store.write(f.input)
	await f.connect()
	f.corrupt(f.key)
	await f.store.startStorageMigration(f.owner)
	expect(await f.tick()).toBe(true)
	expect(await f.tick()).toBe(true)
	expect(await f.store.storageMigrationStatus(f.owner)).toMatchObject({
		state: 'failed',
		migratedRevisions: 0,
		failedRevisions: 1,
		remainingRevisions: 1,
		failures: [
			{
				fileId: f.input.fileId,
				revisionId: f.input.writeId,
				error: 'The copied object failed verification.',
			},
		],
	})
	expect(await f.store.objectProvider(f.owner, f.key)).toBeNull()
	expect(await env.FILE_BLOBS.head(f.key)).not.toBeNull()
	f.corrupt()
	expect(await f.store.startStorageMigration(f.owner)).toMatchObject({
		state: 'running',
		failedRevisions: 0,
	})
	expect(await f.tick()).toBe(true)
	expect(await f.tick()).toBe(true)
	expect(await f.store.storageMigrationStatus(f.owner)).toMatchObject({
		state: 'completed',
		failures: [],
	})
	expect(await env.FILE_BLOBS.head(f.key)).toBeNull()
})

test('restarts from durable batch progress without touching a concurrent external revision', async () => {
	const f = await fixture()
	await f.store.write(f.input)
	for (let i = 0; i < 8; i++) {
		await f.store.write({
			...f.input,
			fileId: crypto.randomUUID(),
			writeId: crypto.randomUUID(),
		})
	}
	await f.connect()
	const newer = {
		...f.input,
		create: undefined,
		writeId: crypto.randomUUID(),
		baseRevisionId: f.input.writeId,
		content: 'Concurrent edit',
	}
	const newKey = fileBlobKey(f.owner, newer.fileId, newer.writeId)
	const started = await f.store.startStorageMigration(f.owner)
	expect(await f.store.startStorageMigration(f.owner)).toEqual(started)
	await runInDurableObject(f.stub, async (instance: FileStore, { storage }) => {
		f.onPut(async () => {
			f.onPut(undefined)
			expect(await instance.write(newer)).toMatchObject({ ok: true })
		})
		await storage.deleteAlarm()
		await instance.alarm()
		expect(await storage.getAlarm()).not.toBeNull()
	})
	const partial = await f.store.storageMigrationStatus(f.owner)
	expect(partial).toMatchObject({
		state: 'running',
		totalRevisions: 9,
		migratedRevisions: 8,
		remainingRevisions: 1,
	})
	expect(await f.store.startStorageMigration(f.owner)).toEqual(partial)
	expect(await f.tick()).toBe(true)
	await f.tick()
	expect(await f.store.storageMigrationStatus(f.owner)).toMatchObject({
		state: 'completed',
		migratedRevisions: 9,
	})
	expect(f.events.filter((event) => event.startsWith('PUT '))).toHaveLength(10)
	expect(f.events.filter((event) => event === `PUT ${newKey}`)).toHaveLength(1)
	expect(await f.store.read(f.owner, f.input.fileId)).toMatchObject({
		revisionId: newer.writeId,
		content: newer.content,
	})
	expect(
		await f.store.read(f.owner, f.input.fileId, f.input.writeId),
	).toMatchObject({ content: f.input.content })
})

test('disconnecting during verification prevents a stale worker from swapping the pointer', async () => {
	const f = await fixture()
	await f.store.write(f.input)
	await f.connect()
	await f.store.startStorageMigration(f.owner)
	await runInDurableObject(f.stub, async (instance: FileStore, { storage }) => {
		f.onRead(async (key) => {
			if (key === f.key) await instance.configureStorage(f.owner, null)
		})
		await storage.deleteAlarm()
		await instance.alarm()
		f.onRead(undefined)
	})
	expect(await f.store.storageMigrationStatus(f.owner)).toMatchObject({
		state: 'failed',
		migratedRevisions: 0,
		lastError: expect.stringContaining('connection changed'),
	})
	expect(await f.store.objectProvider(f.owner, f.key)).toBeNull()
	expect(await env.FILE_BLOBS.head(f.key)).not.toBeNull()
})

test('an unavailable storage credential leaves no staged copy and does not block purge', async () => {
	silenceExpectedConsoleWarns(['file-store-migration-copy-failed'])
	const f = await fixture()
	await f.store.write(f.input)
	await f.connect()
	await env.APP_DB.prepare('DELETE FROM secret_entries WHERE id=?')
		.bind(f.config.credentialId)
		.run()
	await f.store.startStorageMigration(f.owner)
	await f.tick()
	await f.tick()
	expect(await f.store.storageMigrationStatus(f.owner)).toMatchObject({
		state: 'failed',
		failedRevisions: 1,
		migratedRevisions: 0,
		remainingRevisions: 1,
		lastError: expect.stringContaining('Check the storage connection'),
	})
	expect(f.events).toEqual([])
	expect(await env.FILE_BLOBS.head(f.key)).not.toBeNull()
	await runInDurableObject(f.stub, async (_instance, { storage }) => {
		expect((await storage.list({ prefix: 'migration-copy:' })).size).toBe(0)
	})
	expect(await f.store.purge(f.owner)).toEqual({ purged: true })
	expect(await env.FILE_BLOBS.head(f.key)).toBeNull()
})

test('starting requires a connection and completes idempotently when included storage is empty', async () => {
	const f = await fixture()
	const message = await runInDurableObject(
		f.stub,
		async (instance: FileStore) => {
			try {
				await instance.startStorageMigration(f.owner)
				return null
			} catch (error) {
				return error instanceof Error ? error.message : String(error)
			}
		},
	)
	expect(message).toContain('Connect external storage')
	await f.connect()
	const completed = await f.store.startStorageMigration(f.owner)
	expect(completed).toMatchObject({
		state: 'completed',
		totalRevisions: 0,
		totalBytes: 0,
		remainingRevisions: 0,
	})
	expect(await f.store.startStorageMigration(f.owner)).toEqual(completed)
	expect(f.events).toEqual([])
})
