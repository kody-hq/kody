import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import type { ChatViewer } from '#worker/chat/access.ts'
import { chatRoomRpc } from '#worker/chat/room-client.ts'
import { userMeterRpc } from '#worker/entitlements/user-meter-client.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { seedAccount } from '#worker/test-support/workers-seed.ts'
import { markAccountDeleting } from './deletion-state.ts'
import { readAccountExportSection } from './export.ts'

test('account export reads published room history and media without exposing or deleting private uploads', async () => {
	const { TEST_MIGRATIONS } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(env.APP_DB, TEST_MIGRATIONS)
	const username = 'chat-' + crypto.randomUUID().slice(0, 8)
	const email = username + '@example.com'
	const stableUserId = testStableUserIdFromEmail(email)
	const dbUserId = await seedAccount({
		db: env.APP_DB,
		email,
		username,
		stableUserId,
		plan: 'free',
	})
	const ownerUserId = ownerIdFromStored(stableUserId)
	const personUserId = personIdFromStored(stableUserId)
	const roomId = crypto.randomUUID()
	await env.APP_DB.prepare(
		`INSERT INTO chat_rooms (org_id, id, name, kind, created_by, created_at)
		 VALUES (?, ?, 'Notes', 'room', ?, CURRENT_TIMESTAMP)`,
	)
		.bind(ownerUserId, roomId, personUserId)
		.run()
	const viewer: ChatViewer = {
		orgId: ownerUserId,
		userId: personUserId,
		room: {
			id: roomId,
			name: 'Notes',
			kind: 'room',
			createdAt: new Date().toISOString(),
			orgSlug: username,
			href: '/@' + username + '/-/chat?room=' + roomId,
			canWrite: true,
			actions: ['read', 'write', 'upload', 'download'],
			canManage: true,
		},
		actor: {
			id: crypto.randomUUID(),
			username,
			name: username,
			kind: 'human',
			source: 'website',
			profile: null,
		},
	}
	const room = chatRoomRpc(env, ownerUserId, roomId)
	const upload = (content: string) =>
		room.upload(viewer, {
			room_id: roomId,
			upload_id: crypto.randomUUID(),
			name: 'notes.txt',
			media_type: 'text/plain',
			offset: 0,
			content: btoa(content),
			final: true,
		})
	const published = await upload('shared notes')
	await upload('unsent notes')
	await room.command(viewer, {
		type: 'send',
		room_id: roomId,
		attachments: [published.id],
	})
	const account = { env, dbUserId, ownerUserId, personUserId }
	const history = await readAccountExportSection({
		...account,
		section: 'chat_rooms',
	})
	expect(history.items).toEqual([
		{
			roomId,
			events: expect.arrayContaining([
				expect.objectContaining({
					type: 'message',
					attachments: [expect.objectContaining({ id: published.id })],
				}),
			]),
		},
	])
	const prefix = `chat:v1/${ownerUserId}/${roomId}/`
	const media = await readAccountExportSection({
		...account,
		section: 'r2_object',
	})
	expect(media.items).toMatchObject([
		{
			binding: 'FILE_BLOBS',
			surfaceId: 'chat_media',
			key: prefix + published.id + '/0000000000',
			contentBase64: btoa('shared notes'),
		},
	])
	const end = await readAccountExportSection({
		...account,
		section: 'r2_object',
		startAfter: media.nextStartAfter!,
	})
	expect(end).toMatchObject({ items: [], truncated: false })
	expect((await env.FILE_BLOBS.list({ prefix })).objects).toHaveLength(2)

	const meter = userMeterRpc({ env, userId: ownerUserId })
	expect(await meter.readStorageBytes()).toMatchObject({ bytes: 24 })
	const fence = await markAccountDeleting({ env, db: env.APP_DB, dbUserId })
	expect(fence).toMatchObject({ created: true, leaseCount: 0 })
	await room.purge()
	await room.purge()
	expect((await env.FILE_BLOBS.list({ prefix })).objects).toHaveLength(0)
	expect(await meter.readStorageBytes()).toMatchObject({ bytes: 0 })
	expect(await meter.readDeletionState()).toEqual({
		deletingAt: fence.deletingAt,
	})
	expect(await room.exportPage(0)).toEqual({ events: [], next: null })
})
