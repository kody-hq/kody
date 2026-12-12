import {
	applyD1Migrations,
	env,
	runInDurableObject,
	type D1Migration,
} from 'cloudflare:test'
import { beforeAll, expect, test } from 'vitest'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { workspaceDirectoryMediaType } from '#universal/workspace-page.ts'
import { fileStoreName, fileStoreRpc } from '#worker/files/client.ts'
import { CommentLedger } from '#worker/files/comment-ledger.ts'
import { fileBlobKey } from '#worker/files/object-keys.ts'
import { fileRoomRpc } from '#worker/files/room.ts'
import { resolvePublicFileScope } from '#worker/files/public-links.ts'
import {
	runOrgTransferApply,
	runPackageTransferDryRunJob,
} from '#worker/package-transfer/apply-workflow.ts'
import type { WorkflowStep } from 'cloudflare:workers'
import { filesTransferApply } from './files-apply.ts'
import { reviewFilesInventory } from './files-inventory.ts'

beforeAll(() =>
	applyD1Migrations(
		env.APP_DB,
		(env as Env & { TEST_MIGRATIONS: Array<D1Migration> }).TEST_MIGRATIONS,
	),
)

async function fixture() {
	const from = ownerIdFromStored(crypto.randomUUID())
	const to = ownerIdFromStored(crypto.randomUUID())
	const fromStore = fileStoreRpc(env, from)
	const toStore = fileStoreRpc(env, to)
	const user = crypto.randomUUID()
	const db = env.APP_DB
	await db.batch([
		...[from, to].flatMap((owner) => [
			db
				.prepare(
					'INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)',
				)
				.bind(owner, owner),
			db
				.prepare(
					'INSERT INTO file_storage_quota_overrides (org_id, included_bytes) VALUES (?, 100000000)',
				)
				.bind(owner),
		]),
		db
			.prepare(
				'INSERT INTO users (username, email, password_hash, stable_user_id) VALUES (?, ?, ?, ?)',
			)
			.bind(user, `${user}@example.test`, 'unused', user),
		...[from, to].map((owner) =>
			db
				.prepare(
					"INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, 'owner', CURRENT_TIMESTAMP)",
				)
				.bind(owner, user),
		),
		db
			.prepare(
				"INSERT INTO user_roles (user_id, role_id) SELECT u.id, r.id FROM users u CROSS JOIN roles r WHERE u.stable_user_id = ? AND r.name = 'admin' AND u.deleted_at IS NULL",
			)
			.bind(user),
	])
	const steps = new Map<string, unknown>()
	const checkpoint = async <T>(name: string, work: () => Promise<T>) => {
		if (!steps.has(name)) steps.set(name, await work())
		return steps.get(name) as T
	}
	const review = () =>
		reviewFilesInventory({
			env,
			fromOrgId: from,
			toOrgId: to,
			selection: 'all',
			checkpoint: (_name, work) => work(),
		})
	const transferId = crypto.randomUUID()
	const prepare = (fingerprint: string) =>
		filesTransferApply({
			env,
			fromOrgId: from,
			toOrgId: to,
			transferId,
			review: {
				selection: 'all',
				fingerprint,
				packageFingerprint: 'package-plan',
			},
			checkpoint,
		})
	return {
		from,
		to,
		fromStore,
		toStore,
		user,
		db,
		steps,
		transferId,
		review,
		prepare,
	}
}

test('cuts over 135 live items, two trash items, and 491 revisions with exact managed bytes', async () => {
	const f = await fixture()
	const ids = Array.from({ length: 137 }, () => crypto.randomUUID())
	const now = new Date().toISOString()
	const revisions = Array.from({ length: 491 }, () => crypto.randomUUID())
	const wide = 'a'.repeat(106_167)
	const last = 'b'.repeat(105_566)
	const digests = await Promise.all(
		['', wide, last].map((content) => sha256Hex(content)),
	)
	await f.fromStore.list(f.from)
	const stub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(f.from)),
	)
	const rows = ids.map((id, index) => ({
		id,
		name: index < 37 ? `Folder ${index}` : `File ${index}.txt`,
		mediaType: index < 37 ? workspaceDirectoryMediaType : 'text/plain',
		encoding: 'utf8',
		createdAt: now,
		updatedAt: now,
		createdBy: f.user,
		createdProfileId: null,
		metadataVersion: 0,
		revisionId: revisions[index]!,
		...(index >= 37 && { parentId: ids[index % 37] }),
		...(index >= 37 && index < 58 && { accessMode: 'restricted' }),
		...(index >= 135 && { trashedAt: now, trashBatch: 'trash-batch' }),
	}))
	let bytes = 0
	const objects = revisions.map((id, index) => {
		const fileId = ids[index < 137 ? index : 37 + ((index - 137) % 100)]!
		const kind = index < 37 ? 0 : index === 490 ? 2 : 1
		const content = ['', wide, last][kind]!
		bytes += content.length
		return {
			fileId,
			content,
			revision: {
				id,
				createdAt: now,
				bytes: content.length,
				sha256: digests[kind]!,
				author: 'Writer',
			},
		}
	})
	expect(bytes).toBeCloseTo(48_200_000, -4)
	await runInDurableObject(stub, async (_instance, { storage }) => {
		for (const row of rows)
			storage.sql.exec(
				'INSERT INTO file_catalog (id,parent_id,name,trashed,data) VALUES (?,?,?,?,?)',
				row.id,
				row.parentId ?? null,
				row.name,
				row.trashedAt ? 1 : 0,
				JSON.stringify(row),
			)
		for (const { fileId, revision } of objects)
			storage.sql.exec(
				'INSERT INTO file_history (file_id,id,created_at,bytes,data) VALUES (?,?,?,?,?)',
				fileId,
				revision.id,
				revision.createdAt,
				revision.bytes,
				JSON.stringify(revision),
			)
	})
	for (const { fileId, revision, content } of objects)
		await env.FILE_BLOBS.put(fileBlobKey(f.from, fileId, revision.id), content)
	const linked = ids[0]!
	const token = 'a'.repeat(64)
	await f.fromStore.setPublicLink(f.from, linked, await sha256Hex(token))
	await f.db.batch(
		rows
			.slice(37, 51)
			.flatMap(({ id }) => [
				f.db
					.prepare(
						"INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type, subject_id, created_by_user_id, created_at, updated_at) VALUES (?, ?, 'file', ?, 'user', ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
					)
					.bind(id, f.from, id, f.user, f.user),
				f.db
					.prepare(
						"INSERT INTO grant_permissions (grant_id, permission) VALUES (?, 'read')",
					)
					.bind(id),
			]),
	)
	const bindings = {
		...env,
		JOBS: {
			listJobsForUser: async () => [],
			syncAlarm: async ({ userId }: { userId: string }) => ({
				userId,
				nextRunAt: null,
			}),
		},
		OPERATOR_BACKUPS: env.FILE_BLOBS,
		WRANGLER_IS_LOCAL_DEV: 'true',
		FILES_COLLABORATION_ENABLED: 'true',
	} as unknown as Env
	const payload = {
		fromOrgId: f.from,
		toOrgId: f.to,
		actor: { userId: f.user, username: f.user },
		baseUrl: 'https://example.test',
		packageIds: [],
		credentialIds: [],
	}
	const dryRunId = crypto.randomUUID()
	const separateCheckpoints = (
		cache: Map<string, unknown>,
		beforeApply?: () => Promise<void>,
	) => ({
		do: (async (
			name: string,
			_config: unknown,
			work: () => Promise<unknown>,
		) => {
			if (cache.has(name)) return cache.get(name)
			if (name === 'apply') await beforeApply?.()
			const result = await work()
			cache.set(name, result)
			return result
		}) as WorkflowStep['do'],
	})
	const reviewed = await runPackageTransferDryRunJob({
		env: bindings,
		instanceId: dryRunId,
		startedAt: Date.now(),
		payload: { ...payload, files: 'all', dryRun: true },
		step: separateCheckpoints(new Map()),
	})
	if (
		reviewed.outcome !== 'complete' ||
		!reviewed.plan ||
		!reviewed.reviewedFiles
	)
		throw new Error(
			`Files dry run did not complete: ${JSON.stringify(reviewed)}`,
		)
	expect(reviewed.plan.files).toMatchObject({
		items: 137,
		folders: 37,
		trash: 2,
		revisions: 491,
		bytes,
		shares_mapped: 14,
		restrictions: 21,
		links_aliased: 1,
		refusals: [],
	})
	const request = {
		env: bindings,
		instanceId: f.transferId,
		payload: {
			...payload,
			dryRunJobId: dryRunId,
			expectedFingerprint: reviewed.plan.fingerprint,
			reviewedFiles: reviewed.reviewedFiles,
		},
		step: separateCheckpoints(f.steps, async () => {
			expect(await f.toStore.list(f.to, true)).toEqual([])
			expect(
				await f.toStore.publicLinkMatches(f.to, linked, await sha256Hex(token)),
			).toBe(false)
			expect(await f.fromStore.list(f.from)).toHaveLength(135)
		}),
	}
	const result = await runOrgTransferApply(request)
	expect(result).toMatchObject({
		applied: true,
		outcome: 'applied',
		fingerprint: reviewed.plan.fingerprint,
	})
	expect(await runOrgTransferApply(request)).toEqual(result)
	const copySteps = [...f.steps].filter(([name]) =>
		name.startsWith('Copy Files '),
	)
	expect(copySteps).toHaveLength(491)
	expect(await f.fromStore.list(f.from, true)).toEqual([])
	expect(await f.toStore.list(f.to)).toHaveLength(135)
	expect(await f.toStore.list(f.to, true)).toHaveLength(137)
	expect(
		await f.toStore.publicLinkMatches(f.to, linked, await sha256Hex(token)),
	).toBe(true)
	expect(
		await resolvePublicFileScope(bindings, f.from, linked, token, ids[74]),
	).toMatchObject({ ownerId: f.to, file: { id: ids[74] } })
	await expect(
		resolvePublicFileScope(bindings, f.from, linked, token, ids[37]),
	).rejects.toThrow('Shared file unavailable.')
	await expect(
		resolvePublicFileScope(bindings, f.from, linked, 'b'.repeat(64)),
	).rejects.toThrow('Shared file unavailable.')
	await f.toStore.setPublicLink(f.to, linked, null)
	await expect(
		resolvePublicFileScope(bindings, f.from, linked, token),
	).rejects.toThrow('Shared file unavailable.')
	expect(
		await f.db
			.prepare(
				'SELECT target_org_id FROM file_public_root_aliases WHERE source_slug=? AND root_id=?',
			)
			.bind(f.from, linked)
			.first('target_org_id'),
	).toBe(f.to)
	expect(
		await f.db
			.prepare(
				"SELECT COUNT(*) AS count FROM grants WHERE org_id=? AND resource_type='file'",
			)
			.bind(f.to)
			.first('count'),
	).toBe(14)
	expect(
		(await f.toStore.transferExportItem(f.to, ids[135]!)).item.trashBatch,
	).toBe('trash-batch')
	for (const { fileId, revision, content } of objects) {
		expect(await f.toStore.revision(f.to, fileId, revision.id)).toEqual(
			revision,
		)
		const blob = await env.FILE_BLOBS.get(
			fileBlobKey(f.to, fileId, revision.id),
		)
		expect(await blob?.text()).toBe(content)
	}
	expect(
		(
			await env.FILE_BLOBS.head(
				fileBlobKey(f.from, objects[0]!.fileId, objects[0]!.revision.id),
			)
		)?.size,
	).toBe(0)
}, 180_000)

test('copies room and comment records privately and rolls back when a new share appears at cutover', async () => {
	const f = await fixture()
	const fileId = crypto.randomUUID()
	const revisionId = crypto.randomUUID()
	await f.fromStore.write({
		ownerId: f.from,
		fileId,
		writeId: revisionId,
		baseRevisionId: null,
		content: 'Example',
		actorId: f.user,
		profileId: null,
		author: 'Writer',
		maxBytes: 100_000,
		create: { name: 'Example.txt', mediaType: 'text/plain' },
	})
	await f.fromStore.activateCollaboration(f.from, fileId)
	const sourceStub = env.FILE_ROOM.get(
		env.FILE_ROOM.idFromName(`${f.from}:file:${fileId}:v1`),
	)
	const threadId = crypto.randomUUID()
	const commentId = crypto.randomUUID()
	await runInDurableObject(sourceStub, async (_instance, { storage }) => {
		await storage.put('room', {
			ownerId: f.from,
			fileId,
			mediaType: 'text/plain',
			state: Uint8Array.of(0, 0),
			revisionId,
		})
		await new CommentLedger(storage).command({
			command: {
				kind: 'create',
				operationId: crypto.randomUUID(),
				threadId,
				commentId,
				anchor: { kind: 'file' },
				body: 'Example note',
			},
			actor: {
				id: f.user,
				personId: f.user,
				kind: 'person',
				name: 'Writer',
				profileId: null,
				runId: null,
			},
			access: { read: true, write: true, comment: true, manage: true },
			fileId,
			revisionId,
			sequence: 0,
		})
	})
	const preview = await f.review()
	expect(preview.roomRecords.map(({ key }) => key)).toEqual(
		expect.arrayContaining([
			`comment:${threadId}:${commentId}`,
			`thread:${threadId}`,
			'room',
		]),
	)
	const transfer = f.prepare(preview.fingerprint!)
	const evidence = await transfer.review()
	const final = await transfer.stage(evidence)
	const targetStub = env.FILE_ROOM.get(
		env.FILE_ROOM.idFromName(`${f.to}:file:${fileId}:v1`),
	)
	await runInDurableObject(targetStub, async (_instance, { storage }) => {
		expect(await storage.get('room')).toMatchObject({
			ownerId: f.to,
			state: Uint8Array.of(0, 0),
		})
		expect(
			(await new CommentLedger(storage).listComments(threadId)).comments,
		).toMatchObject([{ id: commentId, body: 'Example note' }])
	})
	await f.db
		.prepare(
			"INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type, subject_id, created_by_user_id, created_at, updated_at) VALUES (?, ?, 'file', ?, 'user', ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
		)
		.bind(crypto.randomUUID(), f.from, fileId, f.user, f.user)
		.run()
	await expect(
		f.db.batch(transfer.cutover(final, f.from, new Date().toISOString())),
	).rejects.toThrow('CHECK constraint')
	await transfer.clean(evidence)
	await transfer.clean(evidence)
	expect((await f.fromStore.read(f.from, fileId)).content).toBe('Example')
	expect(await f.toStore.metadata(f.to, fileId)).toBeNull()
	expect(
		await env.FILE_BLOBS.head(fileBlobKey(f.to, fileId, revisionId)),
	).toBeNull()
	expect(
		await fileRoomRpc(env, f.to, fileId).exportMetadata(f.to, fileId),
	).toBeNull()
})
