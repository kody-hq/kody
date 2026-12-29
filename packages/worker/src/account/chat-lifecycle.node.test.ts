import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { deleteUserAccount } from '#worker/app/account-deletion.ts'
import {
	hardPurgeOrg,
	hardPurgeSoftDeletedUser,
} from '#worker/orgs/hard-purge.ts'
import { softDeleteUserAccount } from '#worker/orgs/soft-delete.ts'
import { createSuccessfulDeletionEnv } from '#worker/test-support/account-deletion.ts'
import {
	createMailboxBinding,
	createMigratedDbWithUser,
	createStubNamespace,
} from '#worker/test-support/account-export.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import {
	createAccountExport,
	createAccountExportManifest,
	readAccountExportSection,
} from './export.ts'

const account = {
	dbUserId: 1,
	ownerUserId: ownerIdFromStored('personal-org'),
	personUserId: personIdFromStored('user-aaa'),
}

type Scope = { orgId: string; roomId: string }

test('directory, event pages and full export share owner and direct-message visibility', async () => {
	const { sqlite, db } = createMigratedDbWithUser()
	sqlite.exec(`
		INSERT INTO chat_rooms (org_id, id, name, kind, created_by, direct_user_id, created_at, deleted_at) VALUES
		 ('personal-org', 'a', 'Group', 'room', 'someone', NULL, '2026-02-01', NULL),
		 ('personal-org', 'b', 'Incoming', 'direct', 'someone', 'user-aaa', '2026-02-02', NULL),
		 ('personal-org', 'c', 'Outgoing', 'direct', 'user-aaa', 'another', '2026-02-03', NULL),
		 ('personal-org', 'd', 'Private', 'direct', 'someone', 'another', '2026-02-04', NULL),
		 ('personal-org', 'e', 'Deleted', 'room', 'user-aaa', NULL, '2026-02-05', '2026-03-05'),
		 ('user-aaa', 'f', 'Other org', 'room', 'user-aaa', NULL, '2026-02-06', NULL),
		 ('team-org', 'g', 'Other org DM', 'direct', 'peer', 'user-aaa', '2026-02-07', NULL);
		INSERT INTO chat_grants (id, org_id, resource_type, resource_id, subject_type, subject_id,
		 created_by_user_id, created_at, updated_at) VALUES
		 ('granted-to-peer', 'personal-org', 'chat', 'c', 'user', 'another', 'user-aaa', '2026-02-03', '2026-02-03'),
		 ('own-grant', 'personal-org', 'chat', 'c', 'user', 'user-aaa', 'user-aaa', '2026-02-03', '2026-02-03'),
		 ('received', 'team-org', 'chat', 'g', 'user', 'user-aaa', 'peer', '2026-02-07', '2026-02-07');
	`)
	const events = vi.fn(
		async ({ roomId }: Scope, after: number, _limit: number) => {
			if (roomId === 'a' && after === 0)
				return { events: [{ sequence: 2 }], next: 2 }
			return { events: [{ sequence: after + 5 }], next: null }
		},
	)
	const env = {
		APP_DB: db,
		MAILBOX: createMailboxBinding(),
		CHAT_ROOM: createStubNamespace({
			exportPage: events,
			countExportMedia: async () => 0,
		}),
	} as unknown as Env
	const manifest = await createAccountExportManifest({ env, ...account })
	expect(manifest.sections['d1.chat_rooms']?.count).toBe(3)
	expect(manifest.sections.chat_rooms).toMatchObject({
		count: 3,
		discovery: { section: 'chat_rooms' },
	})
	expect(events).not.toHaveBeenCalled()
	const directory = await readAccountExportSection({
		env,
		...account,
		section: 'd1_table',
		table: 'chat_rooms',
	})
	expect(directory.items).toMatchObject([
		{ id: 'a', created_by: '[redacted]', direct_user_id: null },
		{ id: 'b', created_by: '[redacted]', direct_user_id: 'user-aaa' },
		{ id: 'c', created_by: 'user-aaa', direct_user_id: '[redacted]' },
	])

	const read = (startAfter?: string | null) =>
		readAccountExportSection({
			env,
			...account,
			section: 'chat_rooms',
			pageSize: 1,
			startAfter: startAfter ?? undefined,
		})
	await expect(read('a:-1')).rejects.toThrow('Invalid chat_rooms cursor')
	const first = await read()
	expect(first.items).toEqual([{ roomId: 'a', events: [{ sequence: 2 }] }])
	const second = await read(first.nextStartAfter)
	expect(second.items).toEqual([{ roomId: 'a', events: [{ sequence: 7 }] }])
	const third = await read(second.nextStartAfter)
	expect(third.items).toEqual([{ roomId: 'b', events: [{ sequence: 5 }] }])
	const last = await read(third.nextStartAfter)
	expect(last).toMatchObject({
		items: [{ roomId: 'c', events: [{ sequence: 5 }] }],
		truncated: false,
		nextStartAfter: null,
	})
	expect(events.mock.calls).toEqual([
		[{ orgId: 'personal-org', roomId: 'a' }, 0, 1],
		[{ orgId: 'personal-org', roomId: 'a' }, 2, 1],
		[{ orgId: 'personal-org', roomId: 'b' }, 0, 1],
		[{ orgId: 'personal-org', roomId: 'c' }, 0, 1],
	])
	expect((await read('d:0')).items).toEqual([])
	events.mockResolvedValueOnce({ events: [{ sequence: 7 }], next: 8 })
	await expect(read('a:2')).rejects.toThrow('invalid continuation')
	const capped = await readAccountExportSection({
		env,
		...account,
		section: 'chat_rooms',
		pageSize: 500,
	})
	expect(capped.pageSize).toBe(100)
	expect(events).toHaveBeenLastCalledWith(
		{ orgId: 'personal-org', roomId: 'a' },
		0,
		100,
	)

	const file = await createAccountExport({ env, ...account })
	expect(file.d1.chat_grants?.rows).toMatchObject([
		{ id: 'granted-to-peer', subject_id: '[redacted]' },
		{ id: 'own-grant', subject_id: 'user-aaa' },
	])
	expect(file.durableObjects.chatRooms.map((room) => room.roomId)).toEqual([
		'a',
		'b',
		'c',
	])
	expect(file.manifest.sections.chat_rooms?.warnings).toEqual([
		expect.stringContaining('start_after "a:2"'),
	])
	sqlite.exec(`UPDATE chat_rooms SET deleted_at='2026-03-01' WHERE id='a'`)
	expect((await read(first.nextStartAfter)).items).toEqual([
		{ roomId: 'b', events: [{ sequence: 5 }] },
	])
	sqlite.close()
})

test('R2 export scans bounded room pages and reads published chunks from Kody storage', async () => {
	const { sqlite, db } = createMigratedDbWithUser()
	const insert = sqlite.prepare(
		`INSERT INTO chat_rooms (org_id, id, name, kind, created_by, created_at)
		 VALUES ('personal-org', ?, 'Room', 'room', 'user-aaa', '2026-01-01')`,
	)
	for (let i = 0; i < 10; i++) insert.run(`empty-${i}`)
	insert.run('media')
	sqlite.exec(`
		INSERT INTO chat_rooms (org_id, id, name, kind, created_by, direct_user_id, created_at) VALUES
		 ('personal-org', 'private', 'Private DM', 'direct', 'peer', 'other', '2026-01-01'),
		 ('another-org', 'media', 'Other org', 'room', 'user-aaa', NULL, '2026-01-01');
	`)
	const prefix = 'chat:v1/personal-org/media/file/'
	const key1 = prefix + '0000000000'
	const key2 = prefix + '0000000003'
	const get = vi.fn(async (key: string) => {
		const data = new TextEncoder().encode(key === key1 ? 'one' : 'two')
		return {
			size: data.byteLength,
			httpEtag: '"etag"',
			arrayBuffer: async () => data.buffer,
		}
	})
	const objectProvider = vi.fn(async () => null)
	const media = vi.fn(
		async ({ orgId, roomId }: Scope, after: string | null, limit: number) => {
			expect(orgId).toBe('personal-org')
			expect(roomId).not.toBe('private')
			expect(limit).toBe(1)
			if (roomId !== 'media') return { keys: [], next: null }
			if (after === null) return { keys: [key1], next: key1 }
			expect(after).toBe(key1)
			return { keys: [key2], next: null }
		},
	)
	const env = {
		APP_DB: db,
		COOKIE_SECRET: 'chat-export-cookie',
		MAILBOX: createMailboxBinding(),
		FILE_BLOBS: { get },
		CHAT_ROOM: createStubNamespace({
			countExportMedia: async ({ roomId }: Scope) =>
				roomId === 'media' ? 2 : 0,
			exportMediaPage: media,
		}),
		FILE_STORE: createStubNamespace({
			objectProvider,
			inventory: async () => [],
			exportCounts: async () => ({ files: 0, objects: 0 }),
			exportMetadata: async () => ({ files: [] }),
		}),
	} as unknown as Env
	const manifest = await createAccountExportManifest({ env, ...account })
	expect(manifest.sections.r2_object?.count).toBe(2)
	expect(get).not.toHaveBeenCalled()
	const read = (startAfter?: string | null) =>
		readAccountExportSection({
			env,
			...account,
			section: 'r2_object',
			startAfter: startAfter ?? undefined,
		})
	const empty = await read()
	expect(empty).toMatchObject({ items: [], truncated: true })
	expect(media).toHaveBeenCalledTimes(10)
	const first = await read(empty.nextStartAfter)
	expect(first.items).toEqual([
		expect.objectContaining({
			binding: 'FILE_BLOBS',
			surfaceId: 'chat_media',
			key: key1,
			contentBase64: btoa('one'),
		}),
	])
	const second = await read(first.nextStartAfter)
	expect(second.items).toEqual([
		expect.objectContaining({ key: key2, contentBase64: btoa('two') }),
	])
	expect(await read(second.nextStartAfter)).toMatchObject({
		items: [],
		truncated: false,
	})
	expect(media).toHaveBeenCalledTimes(12)
	media.mockResolvedValueOnce({
		keys: ['chat:v1/another-org/media/file/0000000000'],
		next: null,
	})
	await expect(read(empty.nextStartAfter)).rejects.toThrow('outside the room')
	media.mockResolvedValueOnce({ keys: [key1], next: key1 })
	await expect(read(first.nextStartAfter)).rejects.toThrow('did not advance')
	sqlite.exec(
		`UPDATE chat_rooms SET deleted_at='2026-04-01' WHERE org_id='personal-org' AND id='media'`,
	)
	expect((await read(first.nextStartAfter)).items).toEqual([])
	expect(get.mock.calls.map(([key]) => key)).toEqual([key1, key2])
	expect(objectProvider).not.toHaveBeenCalled()
	sqlite.close()
})

test('a failed room purge retains the directory and meter until retry, anonymizing only links in other orgs', async () => {
	const { sqlite } = createMigratedDbWithUser()
	sqlite.exec(`
		UPDATE users SET personal_org_id='personal-org' WHERE id=1;
		INSERT INTO chat_rooms (org_id, id, name, kind, created_by, direct_user_id, created_at, deleted_at) VALUES
		 ('personal-org', 'a', 'Live', 'room', 'user-aaa', NULL, '2026-01-01', NULL),
		 ('personal-org', 'b', 'Gone', 'direct', 'user-aaa', 'peer', '2026-01-02', '2026-02-02'),
		 ('team', 'a', 'Team', 'room', 'user-aaa', NULL, '2026-01-01', NULL),
		 ('team', 'b', 'Private', 'direct', 'peer', 'user-aaa', '2026-01-02', NULL),
		 ('team', 'c', 'Another pair', 'direct', 'personal-org', 'peer', '2026-01-03', NULL);
	`)
	const meter = createInMemoryUserMeterEnv()
	await meter.seedStorageBytes({ userId: 'personal-org', bytes: 1536 })
	let mediaUnavailable = true
	const purge = vi.fn(async ({ orgId, roomId }: Scope) => {
		expect(meter.storageByUser.get(orgId)?.bytes).toBe(1536)
		expect(
			sqlite
				.prepare('SELECT id FROM chat_rooms WHERE org_id=? AND id=?')
				.get(orgId, roomId),
		).toBeDefined()
		if (roomId === 'b' && mediaUnavailable) throw new Error('media unavailable')
	})
	const env = createSuccessfulDeletionEnv(createD1FromSqlite(sqlite), {
		CHAT_ROOM: createStubNamespace({ purge }),
		USER_METER: meter.env.USER_METER,
	})
	const remove = () =>
		deleteUserAccount({
			env,
			dbUserId: 1,
			mcpUserId: account.ownerUserId,
			personUserId: account.personUserId,
		})
	await expect(remove()).rejects.toMatchObject({
		name: 'AccountDeletionCleanupError',
		cleanupErrors: ['Chat room b purge failed: media unavailable'],
		partialResult: { clearedDurableObjects: { chatRooms: 1, userMeters: 0 } },
	})
	expect(
		sqlite.prepare('SELECT deleting_at FROM users WHERE id=1').get(),
	).toEqual({ deleting_at: expect.any(String) })
	expect(sqlite.prepare('SELECT COUNT(*) AS n FROM chat_rooms').get()).toEqual({
		n: 5,
	})
	mediaUnavailable = false
	const result = await remove()
	expect(result.clearedDurableObjects).toMatchObject({
		chatRooms: 2,
		userMeters: 1,
	})
	expect(result.deletedRowCounts.chat_rooms).toBe(2)
	expect(result.updatedRowCounts.chat_rooms).toBe(2)
	expect(meter.storageByUser.has('personal-org')).toBe(false)
	expect(purge.mock.calls).toEqual([
		[{ orgId: 'personal-org', roomId: 'a' }],
		[{ orgId: 'personal-org', roomId: 'b' }],
		[{ orgId: 'personal-org', roomId: 'a' }],
		[{ orgId: 'personal-org', roomId: 'b' }],
	])
	expect(
		sqlite
			.prepare(
				'SELECT org_id, kind, created_by, direct_user_id FROM chat_rooms ORDER BY id',
			)
			.all(),
	).toEqual([
		{
			org_id: 'team',
			kind: 'room',
			created_by: 'deleted-user',
			direct_user_id: null,
		},
		{
			org_id: 'team',
			kind: 'direct',
			created_by: 'peer',
			direct_user_id: 'deleted-user',
		},
		{
			org_id: 'team',
			kind: 'direct',
			created_by: 'personal-org',
			direct_user_id: 'peer',
		},
	])
	sqlite.close()
})

test('only permanent deletion clears the person’s Chat grants and their permissions in a surviving org', async () => {
	const { sqlite } = createMigratedDbWithUser()
	const env = createSuccessfulDeletionEnv(createD1FromSqlite(sqlite), {
		AUDIT_DB: createAuditTestDb(),
	})
	sqlite.exec(`UPDATE users SET personal_org_id='personal-org' WHERE id=1`)
	const addGrant = (resource: string) =>
		sqlite.prepare(
			`INSERT INTO ${resource === 'chat' ? 'chat_grants' : 'grants'} (id, org_id, resource_type, resource_id, subject_type, subject_id,
		 created_by_user_id, created_at, updated_at, deleted_at)
		 VALUES (?, 'team', ?, 'shared', ?, ?, 'inviter', '2026-01-01', '2026-01-01', ?)`,
		)
	const addPermission = sqlite.prepare(
		'INSERT INTO grant_permissions (grant_id, permission) VALUES (?, ?)',
	)
	for (const [id, resource, type, subject, deletedAt] of [
		['outside', 'chat', 'user', 'user-aaa', null],
		['tombstoned', 'chat', 'user', 'user-aaa', '2026-01-02'],
		['teammate', 'chat', 'user', 'peer', null],
		['owner-id', 'chat', 'user', 'personal-org', null],
		['bot', 'chat', 'profile', 'user-aaa', null],
		['team', 'chat', 'team', 'user-aaa', null],
		['other-resource', 'package', 'user', 'user-aaa', null],
	] as const) {
		addGrant(resource).run(id, resource, type, subject, deletedAt)
		addPermission.run(id, resource + ':read')
	}
	const grants = sqlite.prepare('SELECT * FROM all_grants ORDER BY id')
	const permissions = sqlite.prepare(
		'SELECT * FROM grant_permissions ORDER BY grant_id',
	)
	const before = grants.all()
	const originalPermissions = permissions.all()
	const stableUserId = ownerIdFromStored('user-aaa')
	const deleted = await softDeleteUserAccount({ env, userId: stableUserId })
	expect(grants.all()).toEqual(before)
	expect(permissions.all()).toEqual(originalPermissions)

	await hardPurgeSoftDeletedUser({
		env,
		dbUserId: account.dbUserId,
		stableUserId,
		expectedDeletedAt: deleted.deletedAt,
	})
	const removed = new Set(['outside', 'tombstoned'])
	expect(grants.all()).toEqual(
		before.filter(({ id }) => !removed.has(String(id))),
	)
	expect(permissions.all()).toEqual(
		originalPermissions.filter(
			({ grant_id }) => !removed.has(String(grant_id)),
		),
	)
	sqlite.close()
})

test('team hard purge refuses a missing room binding and retries with the original directory', async () => {
	const { sqlite } = createMigratedDbWithUser()
	const db = createD1FromSqlite(sqlite)
	sqlite.exec(`
		INSERT INTO orgs (id, slug, display_name, plan, entitlement_ladder, deleted_at, created_at, updated_at)
		VALUES ('team', 'team', 'Team', 'free', 'public', '2026-05-01', '2026-01-01', '2026-05-01');
		INSERT INTO chat_rooms (org_id, id, name, kind, created_by, created_at, deleted_at) VALUES
		 ('team', 'shared-id', 'Team room', 'room', 'user-aaa', '2026-01-01', '2026-05-01'),
		 ('personal-org', 'shared-id', 'Personal', 'room', 'user-aaa', '2026-01-05', NULL);
	`)
	const orgId = ownerIdFromStored('team')
	const env = createSuccessfulDeletionEnv(db, { AUDIT_DB: createAuditTestDb() })
	await expect(hardPurgeOrg({ env, orgId })).rejects.toMatchObject({
		name: 'AccountDeletionInventoryError',
		inventoryErrors: [expect.stringContaining('CHAT_ROOM')],
	})
	const directory = sqlite.prepare(
		'SELECT org_id FROM chat_rooms ORDER BY org_id',
	)
	expect(directory.all()).toEqual([
		{ org_id: 'personal-org' },
		{ org_id: 'team' },
	])
	const purge = vi.fn(async () => {
		expect(directory.all()).toEqual([
			{ org_id: 'personal-org' },
			{ org_id: 'team' },
		])
	})
	await hardPurgeOrg({
		env: {
			...env,
			CHAT_ROOM: createStubNamespace({ purge }) as unknown as Env['CHAT_ROOM'],
		},
		orgId,
	})
	expect(purge).toHaveBeenCalledExactlyOnceWith({
		orgId: 'team',
		roomId: 'shared-id',
	})
	expect(directory.all()).toEqual([{ org_id: 'personal-org' }])
	sqlite.close()
})
