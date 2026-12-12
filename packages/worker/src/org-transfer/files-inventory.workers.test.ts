import {
	applyD1Migrations,
	env,
	runInDurableObject,
	type D1Migration,
} from 'cloudflare:test'
import { beforeAll, expect, test } from 'vitest'
import { fileStoreName, fileStoreRpc } from '#worker/files/client.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { reviewFilesInventory } from './files-inventory.ts'

beforeAll(async () => {
	await applyD1Migrations(
		env.APP_DB,
		(env as Env & { TEST_MIGRATIONS: Array<D1Migration> }).TEST_MIGRATIONS,
	)
})

test('reviews persistent pages and refuses a share after target membership is removed', async () => {
	const from = ownerIdFromStored(crypto.randomUUID())
	const to = ownerIdFromStored(crypto.randomUUID())
	const user = crypto.randomUUID()
	const fileId = crypto.randomUUID()
	const db = env.APP_DB
	await db.batch([
		...[from, to].map((owner) =>
			db
				.prepare(
					'INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)',
				)
				.bind(owner, owner),
		),
		db
			.prepare(
				'INSERT INTO file_storage_quota_overrides (org_id, included_bytes) VALUES (?, 100000)',
			)
			.bind(to),
		db
			.prepare(
				'INSERT INTO users (username, email, password_hash, stable_user_id) VALUES (?, ?, ?, ?)',
			)
			.bind(user, `${user}@example.test`, 'unused', user),
		db
			.prepare(
				"INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, 'member', CURRENT_TIMESTAMP)",
			)
			.bind(to, user),
		db
			.prepare(
				"INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type, subject_id, created_by_user_id, created_at, updated_at) VALUES ('share', ?, 'file', ?, 'user', ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
			)
			.bind(from, fileId, user, user),
		db.prepare(
			"INSERT INTO grant_permissions (grant_id, permission) VALUES ('share', 'read')",
		),
		db
			.prepare(
				"INSERT INTO invites (id, org_id, kind, resource_type, resource_id, token_hash, status, invited_by_user_id, expires_at, created_at) VALUES ('invite', ?, 'grant', 'file', ?, 'token-hash', 'pending', ?, '2999-01-01', CURRENT_TIMESTAMP)",
			)
			.bind(from, fileId, user),
	])
	const store = fileStoreRpc(env, from)
	expect(
		await store.write({
			ownerId: from,
			fileId,
			writeId: crypto.randomUUID(),
			baseRevisionId: null,
			content: 'hello',
			actorId: user,
			profileId: null,
			author: 'Writer',
			maxBytes: 100_000,
			create: { name: 'Notes.txt', mediaType: 'text/plain' },
		}),
	).toMatchObject({ ok: true })
	const names: Array<string> = []
	const review = () =>
		reviewFilesInventory({
			env,
			fromOrgId: from,
			toOrgId: to,
			selection: 'all',
			checkpoint: async (name, work) => {
				names.push(name)
				return work()
			},
		})
	const first = await review()
	expect(first.report).toMatchObject({
		items: 1,
		revisions: 1,
		bytes: 5,
		shares_mapped: 1,
		pending_invites: 1,
		refusals: [],
	})
	expect(first.fingerprint).toMatch(/^[a-f0-9]{64}$/u)
	expect(names).toEqual([
		'Files source items 1',
		'Files source revisions 1',
		'Files target collisions 1',
		'Files inventory time',
		'Files source shares 1',
		'Files pending invites 1',
		'Files target quota',
		'Files source pending uploads',
	])
	const target = fileStoreRpc(env, to)
	const roomId = crypto.randomUUID()
	await target.reserveCollaboration({
		ownerId: to,
		fileId: roomId,
		bytes: 99_996,
		maxBytes: 100_000,
	})
	expect((await review()).report.refusals).toEqual([
		expect.objectContaining({ code: 'files_target_quota' }),
	])
	await target.releaseCollaboration(to, roomId)
	const targetStub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(to)),
	)
	const writeId = crypto.randomUUID()
	await runInDurableObject(targetStub, async (_instance, { storage }) => {
		await storage.put(`pending:${writeId}`, {
			writeId,
			fileId: crypto.randomUUID(),
			key: 'pending-object',
			sha256: 'unused',
			bytes: 99_996,
		})
	})
	expect((await review()).report.refusals).toEqual([
		expect.objectContaining({ code: 'files_target_quota' }),
	])
	await runInDurableObject(targetStub, async (_instance, { storage }) => {
		await storage.delete(`pending:${writeId}`)
	})
	expect((await review()).fingerprint).toBe(first.fingerprint)
	const sourceStub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(from)),
	)
	await runInDurableObject(sourceStub, async (_instance, { storage }) => {
		await storage.put(`pending:${writeId}`, { fileId })
	})
	expect((await review()).report.refusals).toEqual([
		expect.objectContaining({ code: 'files_pending_upload', subject: fileId }),
	])
	await runInDurableObject(sourceStub, async (_instance, { storage }) => {
		await storage.delete(`pending:${writeId}`)
	})
	await db
		.prepare(
			'UPDATE org_memberships SET deleted_at = CURRENT_TIMESTAMP WHERE org_id = ? AND user_id = ?',
		)
		.bind(to, user)
		.run()
	const second = await review()
	expect(second.fingerprint).toBeNull()
	expect(second.report.refusals).toEqual([
		expect.objectContaining({ code: 'files_share_unmapped', subject: 'share' }),
	])
})

test('refuses a previously deleted destination file ID', async () => {
	const from = ownerIdFromStored(crypto.randomUUID())
	const to = ownerIdFromStored(crypto.randomUUID())
	const fileId = crypto.randomUUID()
	const target = fileStoreRpc(env, to)
	const db = env.APP_DB
	await db.batch([
		db
			.prepare(
				'INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)',
			)
			.bind(to, to),
		db
			.prepare(
				'INSERT INTO file_storage_quota_overrides (org_id, included_bytes) VALUES (?, 100000)',
			)
			.bind(to),
	])
	for (const ownerId of [from, to]) {
		expect(
			await fileStoreRpc(env, ownerId).write({
				ownerId,
				fileId,
				writeId: crypto.randomUUID(),
				baseRevisionId: null,
				content: 'Sample',
				actorId: crypto.randomUUID(),
				profileId: null,
				author: 'Writer',
				maxBytes: 100_000,
				create: { name: 'Example.txt', mediaType: 'text/plain' },
			}),
		).toMatchObject({ ok: true })
	}
	expect(await target.remove(to, fileId)).toBe(true)
	expect(await target.metadata(to, fileId)).toBeNull()
	const review = await reviewFilesInventory({
		env,
		fromOrgId: from,
		toOrgId: to,
		selection: 'all',
		checkpoint: (_name, work) => work(),
	})
	expect(review.fingerprint).toBeNull()
	expect(review.report.refusals).toEqual([
		expect.objectContaining({
			code: 'files_target_collision',
			subject: fileId,
		}),
	])
})
