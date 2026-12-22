import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test, vi } from 'vitest'
import { planLimits } from '#universal/plans.ts'
import { reconcileUserD1StorageBytes } from '#worker/entitlements/service.ts'
import { ensureEntitlementTestSchema } from '#worker/entitlements/test-schema.ts'
import { userMeterRpc } from '#worker/entitlements/user-meter-client.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { seedAccount } from '#worker/test-support/workers-seed.ts'
import { ChatMediaStore } from './media.ts'

async function workspace() {
	await ensureEntitlementTestSchema(env.APP_DB)
	const email = crypto.randomUUID() + '@example.com'
	const userId = ownerIdFromStored(testStableUserIdFromEmail(email))
	await seedAccount({
		db: env.APP_DB,
		email,
		username: 'media-' + crypto.randomUUID().slice(0, 8),
		stableUserId: userId,
		plan: 'free',
	})
	const meter = userMeterRpc({ env, userId })
	return {
		userId,
		meter,
		async charges() {
			const monthly = await meter.readChatCharges(new Date().toISOString())
			return Object.values(monthly).reduce((sum, cost) => sum + cost, 0)
		},
		room() {
			const roomId = crypto.randomUUID()
			const stub = env.CHAT_ROOM.get(
				env.CHAT_ROOM.idFromName(`${userId}:chat:${roomId}:v1`),
			)
			const prefix = `chat:v1/${userId}/${roomId}/`
			return {
				roomId,
				prefix,
				async keys() {
					return (await env.FILE_BLOBS.list({ prefix })).objects.map(
						(object) => object.key,
					)
				},
				run<T>(
					fn: (
						store: ChatMediaStore,
						storage: DurableObjectStorage,
					) => Promise<T>,
					bindings: Env = env,
				) {
					return runInDurableObject(stub, async (_, { storage }) =>
						fn(new ChatMediaStore(bindings, storage, userId, roomId), storage),
					)
				},
			}
		},
	}
}

function upload(content: string) {
	return {
		upload_id: crypto.randomUUID(),
		name: 'Meeting.webm',
		media_type: 'video/webm',
		offset: 0,
		content: btoa(content),
		final: true,
	}
}

test('only the uploader can publish a complete attachment, atomically with its message', async () => {
	const owner = await workspace()
	const room = owner.room()
	const first = { ...upload('abc'), final: false }
	const id = first.upload_id
	const last = { ...first, offset: 3, content: btoa('defgh'), final: true }
	await room.run(async (media) => {
		await expect(media.upload('bot', last)).rejects.toBeInstanceOf(
			McpCallerError,
		)
		expect(await media.upload('bot', first)).toEqual({
			id,
			complete: false,
			nextOffset: 3,
		})
		expect(() => media.claim('bot', [id])).toThrow(McpCallerError)
		await expect(media.upload('human', last)).rejects.toBeInstanceOf(
			McpCallerError,
		)
		await expect(
			media.upload('bot', { ...last, name: 'changed' }),
		).rejects.toBeInstanceOf(McpCallerError)
		await expect(
			media.upload('bot', { ...first, final: true }),
		).rejects.toBeInstanceOf(McpCallerError)
		await expect(
			media.upload('bot', { ...first, content: btoa('xyz') }),
		).rejects.toBeInstanceOf(McpCallerError)
	})
	await room.run(async (media, storage) => {
		expect(await media.upload('bot', first)).toEqual({
			id,
			complete: false,
			nextOffset: 3,
		})
		expect(await media.upload('bot', last)).toEqual({
			id,
			complete: true,
			nextOffset: 8,
		})
		expect(media.info(id)).toBeNull()
		expect(media.countExportMedia()).toBe(0)
		await expect(media.download(id, 0, 1)).rejects.toBeInstanceOf(
			McpCallerError,
		)
		expect(() => media.claim('human', [id])).toThrow(McpCallerError)
		expect(() => media.claim('bot', [id, id])).toThrow(McpCallerError)
		expect(() =>
			storage.transactionSync(() => {
				media.claim('bot', [id])
				throw new Error('Message failed')
			}),
		).toThrow('Message failed')
		expect(media.info(id)).toBeNull()
		const metadata = {
			id,
			name: 'Meeting.webm',
			mediaType: 'video/webm',
			bytes: 8,
		}
		expect(storage.transactionSync(() => media.claim('bot', [id]))).toEqual([
			metadata,
		])
		expect(media.info(id)).toEqual(metadata)
		expect(() => media.claim('bot', [id])).toThrow(McpCallerError)
		expect(await media.upload('bot', last)).toEqual({
			id,
			complete: true,
			nextOffset: 8,
		})
		expect(await media.sweep()).toBeNull()
	})
	expect(await owner.charges()).toBe(9) // Two PUTs including markup, rounded down to micro-USD.
	await room.run(async (media) => {
		expect(await media.download(id, 1, 5)).toEqual({
			name: 'Meeting.webm',
			mediaType: 'video/webm',
			bytes: 8,
			content: btoa('bcdef'),
			nextOffset: 6,
		})
	})
	expect(await owner.charges()).toBe(10) // Two GETs cross the next micro-USD.
	await room.run(async (media) => {
		expect(await media.download(id, 6, 192 * 1024)).toMatchObject({
			content: btoa('gh'),
			nextOffset: null,
		})
		await expect(media.download(id, 9, 1)).rejects.toBeInstanceOf(
			McpCallerError,
		)
		await expect(media.download(id, 0, 192 * 1024 + 1)).rejects.toBeInstanceOf(
			McpCallerError,
		)
	})
	await owner.room().run(async (media) => {
		expect(() => media.claim('bot', [id])).toThrow(McpCallerError)
		await expect(media.download(id, 0, 8)).rejects.toBeInstanceOf(
			McpCallerError,
		)
	})
	expect(await owner.meter.readStorageBytes()).toMatchObject({ bytes: 8 })
})

test('export pages and range reads follow ordered chunks and omit drafts and empty files', async () => {
	const owner = await workspace()
	const room = owner.room()
	const input = upload('01')
	const id = input.upload_id
	const empty = upload('')
	const draft = upload('private')
	await room.run(async (media, storage) => {
		for (let index = 0; index < 7; index++) {
			await media.upload('author', {
				...input,
				offset: index * 2,
				final: index === 6,
			})
		}
		await media.upload('author', empty)
		await media.upload('author', draft)
		expect(
			storage
				.transactionSync(() => media.claim('author', [empty.upload_id, id]))
				.map((item) => item.bytes),
		).toEqual([0, 14])
		expect(await media.download(empty.upload_id, 0, 1)).toMatchObject({
			bytes: 0,
			content: '',
			nextOffset: null,
		})
		const first = await media.download(id, 0, 14)
		expect(atob(first.content)).toBe('010101010101')
		expect(await media.download(id, first.nextOffset!, 14)).toMatchObject({
			content: btoa('01'),
			nextOffset: null,
		})
		expect(media.countExportMedia()).toBe(7)
		const page1 = media.exportMediaPage(null, 4)
		const page2 = media.exportMediaPage(page1.next, 4)
		expect(page1.next).toBe(page1.keys.at(-1))
		expect(() => media.exportMediaPage(page1.next + '/extra', 1)).toThrow(
			McpCallerError,
		)
		expect(() => media.exportMediaPage(room.prefix + 'invalid', 1)).toThrow(
			McpCallerError,
		)
		expect(page2.next).toBeNull()
		const published = (await room.keys()).filter((key) =>
			key.startsWith(room.prefix + id + '/'),
		)
		expect([...page1.keys, ...page2.keys]).toEqual(published)
	})
	expect(await owner.meter.readStorageBytes()).toMatchObject({ bytes: 21 })
})

test('a lost R2 reply leaves an immutable, unclaimable intent that can resume once', async () => {
	const owner = await workspace()
	const room = owner.room()
	const input = upload('abcdefgh')
	const id = input.upload_id
	const broken = new Proxy(env.FILE_BLOBS, {
		get(target, property) {
			if (property === 'put')
				return async (key: string, value: Uint8Array) => {
					await target.put(key, value)
					throw new Error('Lost PUT response')
				}
			return Reflect.get(target, property, target)
		},
	})
	await room.run(
		async (media) => {
			await expect(media.upload('actor', input)).rejects.toThrow(
				'Lost PUT response',
			)
			expect(() => media.claim('actor', [id])).toThrow(McpCallerError)
		},
		{ ...env, FILE_BLOBS: broken },
	)
	expect(await room.keys()).toHaveLength(1)
	await reconcileUserD1StorageBytes({
		db: env.APP_DB,
		env,
		userId: owner.userId,
	})
	expect(await owner.meter.readStorageBytes()).toMatchObject({ bytes: 8 })
	expect(await owner.charges()).toBe(0)
	await room.run(async (media, storage) => {
		await expect(
			media.upload('actor', { ...input, content: btoa('other') }),
		).rejects.toBeInstanceOf(McpCallerError)
		expect(await media.upload('actor', input)).toEqual({
			id,
			complete: true,
			nextOffset: 8,
		})
		storage.transactionSync(() => media.claim('actor', [id]))
		expect((await media.download(id, 0, 10)).content).toBe(input.content)
	})
	expect(await owner.meter.readStorageBytes()).toMatchObject({ bytes: 8 })
	expect(await owner.charges()).toBe(5)
})

test('message transactions can claim a ready file during a different upload but never its unfinished bytes', async () => {
	const owner = await workspace()
	const room = owner.room()
	const ready = upload('available')
	const content = '\x00\xff\xab'.repeat(64 * 1024)
	const video = { ...upload(content), final: false }
	const id = video.upload_id
	await room.run(async (media, storage) => {
		await media.upload('actor', ready)
		await media.upload('actor', video)
		const bucket = new Proxy(env.FILE_BLOBS, {
			get(target, property) {
				if (property === 'put')
					return async (
						key: string,
						body: Uint8Array,
						options: R2PutOptions,
					) => {
						const written = await target.put(key, body, options)
						expect(() => media.claim('actor', [id])).toThrow(McpCallerError)
						storage.transactionSync(() =>
							media.claim('actor', [ready.upload_id]),
						)
						return written
					}
				return Reflect.get(target, property, target)
			},
		})
		const uploading = new ChatMediaStore(
			{ ...env, FILE_BLOBS: bucket },
			storage,
			owner.userId,
			room.roomId,
		)
		await uploading.upload('actor', {
			...video,
			offset: content.length,
			content: btoa('end'),
			final: true,
		})
		expect(media.info(ready.upload_id)).toMatchObject({ bytes: 9 })
		expect(media.info(id)).toBeNull()
		storage.transactionSync(() => media.claim('actor', [id]))
		expect((await media.download(id, 0, content.length)).content).toBe(
			video.content,
		)
		expect(await media.download(id, content.length - 2, 5)).toMatchObject({
			content: btoa('\xff\xabend'),
			nextOffset: null,
		})
	})
	expect(await owner.meter.readStorageBytes()).toMatchObject({
		bytes: content.length + 12,
	})
})

test('owner quota is atomic across rooms, survives D1 reconciliation, and releases only deleted bytes', async () => {
	const owner = await workspace()
	const rooms = [owner.room(), owner.room()]
	const input = upload('data')
	const limit = planLimits.free.maxStorageBytes
	await owner.meter.setStorageBytes({
		bytes: limit - 4,
		updatedAt: new Date().toISOString(),
	})
	const attempts = await Promise.all(
		rooms.map((room) =>
			room.run(async (media) => {
				try {
					await media.upload('bot', input)
					return true
				} catch (error) {
					if (!(error instanceof McpCallerError)) throw error
					expect(error.message).toMatch(/storage limit/)
					return false
				}
			}),
		),
	)
	expect(attempts.filter(Boolean)).toHaveLength(1)
	expect(await owner.meter.readStorageBytes()).toMatchObject({ bytes: limit })
	await reconcileUserD1StorageBytes({
		db: env.APP_DB,
		env,
		userId: owner.userId,
	})
	expect(await owner.meter.readStorageBytes()).toMatchObject({ bytes: 4 })
	expect(await owner.meter.readStorageBytes({ d1Only: true })).toMatchObject({
		bytes: 0,
	})
	const winner = rooms[attempts.indexOf(true)]!
	const other = rooms[attempts.indexOf(false)]!
	expect(await other.keys()).toHaveLength(0)
	await other.run(async (media) => {
		await media.upload('actor', input)
	})
	await winner.run(async (media) => {
		await media.purge()
		await media.purge()
	})
	expect(await winner.keys()).toHaveLength(0)
	expect(await other.keys()).toHaveLength(1)
	expect(await owner.meter.readStorageBytes()).toMatchObject({ bytes: 4 })
	await other.run(async (media) => {
		await media.purge()
	})
	expect(await owner.meter.readStorageBytes()).toMatchObject({ bytes: 0 })
})

test('sweep expires both kinds of draft and retries a lost delete response without releasing live data', async () => {
	const owner = await workspace()
	const room = owner.room()
	const published = upload('keep')
	const ready = upload('completed')
	const partial = { ...upload('partial'), final: false }
	const expiry = await room.run(async (media, storage) => {
		await media.upload('agent', published)
		storage.transactionSync(() => media.claim('agent', [published.upload_id]))
		await media.upload('agent', ready)
		await media.upload('agent', partial)
		return media.sweep()
	})
	expect(expiry).toBeGreaterThan(Date.now() + 23 * 3600 * 1000)
	expect(await room.keys()).toHaveLength(3)
	expect(await owner.meter.readStorageBytes()).toMatchObject({ bytes: 20 })
	await room.run(
		async (media) => {
			using _clock = vi.spyOn(Date, 'now').mockReturnValue(expiry! + 60_000)
			await expect(media.sweep()).rejects.toThrow('Lost DELETE response')
			expect(() => media.claim('agent', [ready.upload_id])).toThrow(
				McpCallerError,
			)
		},
		{
			...env,
			FILE_BLOBS: new Proxy(env.FILE_BLOBS, {
				get(target, property) {
					if (property === 'delete')
						return async (keys: Array<string>) => {
							await target.delete(keys)
							throw new Error('Lost DELETE response')
						}
					return Reflect.get(target, property, target)
				},
			}),
		},
	)
	expect(await owner.meter.readStorageBytes()).toMatchObject({ bytes: 20 })
	await room.run(async (media) => {
		expect(() => media.claim('agent', [ready.upload_id])).toThrow(
			McpCallerError,
		)
		expect(await media.sweep()).toBeNull()
		expect(media.countExportMedia()).toBe(1)
		expect(await media.download(published.upload_id, 0, 4)).toMatchObject({
			content: btoa('keep'),
		})
	})
	expect(await room.keys()).toHaveLength(1)
	expect(await owner.meter.readStorageBytes()).toMatchObject({ bytes: 4 })
})

test('lost quota, confirmation and release replies converge after reopening the room', async () => {
	const owner = await workspace()
	const room = owner.room()
	const input = upload('receipt')
	await owner.meter.initializeStorageBytes({
		bytes: 25,
		updatedAt: new Date().toISOString(),
	})
	function loseReply(on: 'reservation' | 'confirmation' | 'release') {
		return {
			...env,
			USER_METER: {
				idFromName: env.USER_METER.idFromName.bind(env.USER_METER),
				get() {
					return {
						async setStorageAllocation(
							allocation: Parameters<
								typeof owner.meter.setStorageAllocation
							>[0],
						) {
							const result = await userMeterRpc({
								env,
								userId: owner.userId,
							}).setStorageAllocation(allocation)
							const step = !allocation.bytes
								? 'release'
								: allocation.storedBytes
									? 'confirmation'
									: 'reservation'
							if (on === step) throw new Error('Lost ' + step)
							return result
						},
					}
				},
			},
		} as unknown as Env
	}
	await room.run(async (media) => {
		await expect(media.upload('bot', input)).rejects.toThrow('Lost reservation')
	}, loseReply('reservation'))
	expect(await room.keys()).toHaveLength(0)
	expect(await owner.meter.readStorageBytes()).toMatchObject({ bytes: 32 })
	await room.run(async (media) => {
		expect(await media.sweep()).toBeNull()
	})
	expect(await owner.meter.readStorageBytes()).toMatchObject({ bytes: 25 })
	expect(await owner.charges()).toBe(0)
	await room.run(async (media) => {
		await expect(media.upload('bot', input)).rejects.toThrow(
			'Lost confirmation',
		)
		expect(() => media.claim('bot', [input.upload_id])).toThrow(McpCallerError)
	}, loseReply('confirmation'))
	expect(await room.keys()).toHaveLength(1)
	expect(await owner.charges()).toBe(4)
	await room.run(async (media, storage) => {
		expect(await media.upload('bot', input)).toMatchObject({ complete: true })
		storage.transactionSync(() => media.claim('bot', [input.upload_id]))
	})
	expect(await owner.meter.readStorageBytes()).toMatchObject({ bytes: 32 })
	expect(await owner.charges()).toBe(4)
	await room.run(async (media) => {
		await expect(media.purge()).rejects.toThrow('Lost release')
		expect(media.info(input.upload_id)).toBeNull()
	}, loseReply('release'))
	await room.run(async (media) => {
		await media.purge()
	})
	expect(await room.keys()).toHaveLength(0)
	expect(await owner.meter.readStorageBytes()).toMatchObject({ bytes: 25 })
	expect(await owner.charges()).toBe(4)
})

test('empty wallets cannot add bytes, while top-ups allow upload and cleanup never needs credits', async () => {
	const owner = await workspace()
	const room = owner.room()
	const input = upload('audio')
	await env.APP_DB.prepare(
		"UPDATE orgs SET plan = 'pro', admin_credits_eligible = 1 WHERE id = ?",
	)
		.bind(owner.userId)
		.run()
	await room.run(async (media) => {
		await expect(media.upload('bot', input)).rejects.toThrow(/more credits/)
	})
	expect(await room.keys()).toHaveLength(0)
	await env.APP_DB.prepare(
		'INSERT INTO credit_wallets (user_id, balance_micro_usd, created_at, updated_at) VALUES (?, 100, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)',
	)
		.bind(owner.userId)
		.run()
	await room.run(async (media) => {
		await media.upload('bot', input)
	})
	expect(await room.keys()).toHaveLength(1)
	await env.APP_DB.prepare(
		'UPDATE credit_wallets SET balance_micro_usd = 0 WHERE user_id = ?',
	)
		.bind(owner.userId)
		.run()
	await room.run(async (media) => {
		await expect(media.upload('bot', upload('more'))).rejects.toThrow(
			/more credits/,
		)
		expect(await media.upload('bot', input)).toMatchObject({ complete: true })
		await media.purge()
	})
	expect(await room.keys()).toHaveLength(0)
	expect(await owner.meter.readStorageBytes()).toMatchObject({ bytes: 0 })
})
