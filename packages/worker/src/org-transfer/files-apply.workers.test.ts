import type { CatalogQuery } from '#worker/files/catalog.ts'
import {
	applyD1Migrations,
	env,
	runInDurableObject,
	runDurableObjectAlarm,
	type D1Migration,
} from 'cloudflare:test'
import { beforeAll, expect, test } from 'vitest'
import * as Y from 'yjs'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { workspaceDirectoryMediaType } from '#universal/workspace-page.ts'
import { fileStoreName, fileStoreRpc } from '#worker/files/client.ts'
import { CommentLedger } from '#worker/files/comment-ledger.ts'
import { fileBlobKey } from '#worker/files/object-keys.ts'
import { fileRoomRpc } from '#worker/files/room-client.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { resolvePublicFileScope } from '#worker/files/public-links.ts'
import {
	writePublishedCredentialNeeds,
	writePublishedSourceSnapshot,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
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
	const prepare = (fingerprint: string, attemptId = transferId) =>
		filesTransferApply({
			env,
			fromOrgId: from,
			toOrgId: to,
			transferId: attemptId,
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
	async function listed(
		store: typeof f.fromStore,
		ownerId: typeof f.from,
		includeTrash = false,
	) {
		const files = []
		let cursor: CatalogQuery['cursor']
		do {
			const page = await store.catalogPage(ownerId, {
				cursor,
				trash: includeTrash ? 'include' : undefined,
			})
			files.push(...page.files)
			cursor = page.nextCursor ?? undefined
		} while (cursor)
		return files
	}
	const revisions = Array.from({ length: 491 }, () => crypto.randomUUID())
	const wide = 'a'.repeat(106_167)
	const last = 'b'.repeat(105_566)
	const digests = await Promise.all(
		['', wide, last].map((content) => sha256Hex(content)),
	)
	await f.fromStore.catalogPage(f.from, {})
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
	const reviewed = await runPackageTransferDryRunJob({
		env: bindings,
		instanceId: dryRunId,
		startedAt: Date.now(),
		payload: { ...payload, files: 'all', dryRun: true },
		step: workflowSteps(new Map()),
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
		step: workflowSteps(f.steps, {
			before: async (name) => {
				if (name !== 'apply') return
				expect(await listed(f.toStore, f.to, true)).toEqual([])
				expect(
					await f.toStore.publicLinkMatches(
						f.to,
						linked,
						await sha256Hex(token),
					),
				).toBe(false)
				expect(await listed(f.fromStore, f.from)).toHaveLength(135)
			},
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
	expect(await listed(f.fromStore, f.from, true)).toEqual([])
	expect(await listed(f.toStore, f.to)).toHaveLength(135)
	expect(await listed(f.toStore, f.to, true)).toHaveLength(137)
	const moveBack = await reviewFilesInventory({
		env,
		fromOrgId: f.to,
		toOrgId: f.from,
		selection: { rootIds: [linked] },
		checkpoint: (_name, work) => work(),
	})
	expect(moveBack.fingerprint).toBeNull()
	expect(moveBack.report.refusals).toContainEqual(
		expect.objectContaining({
			code: 'files_target_collision',
			subject: linked,
		}),
	)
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

test.each(['share', 'invite'] as const)(
	'copies room records privately and rolls back when a new %s appears at cutover',
	async (change) => {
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
				checkpointId: revisionId,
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
		expect(
			preview.roomBatches.flatMap(({ records }) =>
				records.map(({ key }) => key),
			),
		).toEqual(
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
		if (change === 'share')
			await f.db
				.prepare(
					"INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type, subject_id, created_by_user_id, created_at, updated_at) VALUES (?, ?, 'file', ?, 'user', ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
				)
				.bind(crypto.randomUUID(), f.from, fileId, f.user, f.user)
				.run()
		else
			await f.db
				.prepare(
					"INSERT INTO invites (id, org_id, kind, resource_type, resource_id, token_hash, status, invited_by_user_id, expires_at, created_at) VALUES (?, ?, 'grant', 'file', ?, ?, 'pending', ?, '2999-01-01', CURRENT_TIMESTAMP)",
				)
				.bind(crypto.randomUUID(), f.from, fileId, crypto.randomUUID(), f.user)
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
	},
)

test('reviews an exact room page and refuses edits that still need a checkpoint', async () => {
	const f = await workflowFixture()
	await f.fromStore.activateCollaboration(f.from, f.fileId)
	const stub = env.FILE_ROOM.get(
		env.FILE_ROOM.idFromName(`${f.from}:file:${f.fileId}:v1`),
	)
	const room = fileRoomRpc(env, f.from, f.fileId)
	await runInDurableObject(stub, async (_instance, { storage }) => {
		await storage.put(
			Object.fromEntries(
				Array.from({ length: 31 }, (_, i) => [`record:${i}`, i]),
			),
		)
		await storage.put('room', {
			ownerId: f.from,
			fileId: f.fileId,
			revisionId: f.revisionId,
			checkpointId: f.revisionId,
		})
	})
	const page = await room.transferReviewRecord(f.from, f.fileId, null)
	expect(page.rows).toHaveLength(32)
	expect(page.nextCursor).toBeNull()
	const reviewedPage = await f.review()
	expect(reviewedPage.fingerprint).not.toBeNull()
	const transfer = f.prepare(reviewedPage.fingerprint!)
	const evidence = await transfer.review()
	await transfer.stage(evidence)
	expect(await room.transferReviewRecord(f.from, f.fileId, null)).toEqual(page)
	await transfer.clean(evidence)
	await runInDurableObject(stub, async (_instance, { storage }) => {
		await storage.deleteAlarm()
		await storage.put('room-log:0000000000000001', {
			revisionId: crypto.randomUUID(),
		})
	})
	const reviewed = await f.review()
	expect(reviewed.fingerprint).toBeNull()
	expect(reviewed.report.refusals).toEqual([
		expect.objectContaining({
			code: 'files_pending_checkpoint',
			subject: f.fileId,
		}),
	])
})

test.each(['restore', 'delete'] as const)(
	'transfers a trashed room with its pending log and reserves the full checkpoint until %s',
	checkTrashedTransfer,
)

async function checkTrashedTransfer(action: 'restore' | 'delete') {
	const f = await workflowFixture()
	await f.fromStore.activateCollaboration(f.from, f.fileId)
	const file = (await f.fromStore.metadata(f.from, f.fileId))!
	await f.fromStore.manage({
		ownerId: f.from,
		fileId: f.fileId,
		operationId: crypto.randomUUID(),
		expectedVersion: file.metadataVersion ?? 0,
		action: 'trash',
		allowedIds: [f.fileId],
		writableParents: [],
		canCreate: true,
	})
	const doc = new Y.Doc()
	const text = doc.getText('content')
	text.insert(0, 'Example')
	const state = Y.encodeStateAsUpdate(doc)
	const vector = Y.encodeStateVector(doc)
	text.insert(text.length, ' edit')
	const update = Y.encodeStateAsUpdate(doc, vector)
	const checkpointBytes =
		new TextEncoder().encode(text.toString()).byteLength +
		Y.encodeStateAsUpdate(doc).byteLength
	doc.destroy()
	const head = {
		revisionId: f.revisionId,
		sequence: 0,
		updatedAt: new Date().toISOString(),
		author: 'Writer',
		actorId: f.user,
		profileId: null,
	}
	const roomState = {
		...head,
		ownerId: f.from,
		fileId: f.fileId,
		mediaType: 'text/plain',
		state,
		checkpointId: f.revisionId,
		hash: await sha256Hex('Example'),
		bytes: 7,
	}
	const logKey = 'room-log:0000000000000001'
	const entry = {
		updates: [update],
		head: { ...head, revisionId: crypto.randomUUID(), sequence: 1 },
	}
	const roomStub = (ownerId: typeof f.from) =>
		env.FILE_ROOM.get(
			env.FILE_ROOM.idFromName(`${ownerId}:file:${f.fileId}:v1`),
		)
	await runInDurableObject(roomStub(f.from), async (_instance, { storage }) => {
		await storage.put({ room: roomState, [logKey]: entry })
	})
	const updateQuota = (bytes: number) =>
		f.db
			.prepare(
				'UPDATE file_storage_quota_overrides SET included_bytes = ? WHERE org_id = ?',
			)
			.bind(bytes, f.to)
			.run()
	const { roomBytes } = await fileRoomRpc(
		env,
		f.from,
		f.fileId,
	).transferReviewRecord(f.from, f.fileId, null)
	expect(roomBytes).toBeGreaterThanOrEqual(state.byteLength + update.byteLength)
	const required = file.revisions[0]!.bytes + roomBytes + checkpointBytes
	await updateQuota(required - 1)
	const refused = await f.review()
	expect(refused.fingerprint).toBeNull()
	expect(refused.report).toMatchObject({
		bytes: required,
		refusals: [expect.objectContaining({ code: 'files_target_quota' })],
	})
	await updateQuota(required)
	const reviewed = await f.review()
	expect(reviewed.report).toMatchObject({
		bytes: required,
		trash: 1,
		refusals: [],
	})
	expect(reviewed.fingerprint).not.toBeNull()
	const transfer = f.prepare(reviewed.fingerprint!)
	const evidence = await transfer.review()
	const final = await transfer.stage(evidence)
	await f.db.batch(transfer.cutover(final, f.from, new Date().toISOString()))
	const trashed = (await f.toStore.metadata(f.to, f.fileId))!
	expect(trashed.trashedAt).toBeTruthy()
	await transfer.clean(evidence)
	expect(await f.toStore.transferQuota(f.to)).toMatchObject({
		availableBytes: roomBytes,
	})
	expect(await runDurableObjectAlarm(roomStub(f.to))).toBe(true)
	await runInDurableObject(roomStub(f.to), async (_instance, { storage }) => {
		expect(await storage.get('room')).toEqual({ ...roomState, ownerId: f.to })
		expect(await storage.get(logKey)).toEqual(entry)
	})
	if (action === 'delete') {
		expect(await f.toStore.remove(f.to, f.fileId)).toBe(true)
		expect(await f.toStore.remove(f.to, f.fileId)).toBe(false)
		expect(await f.toStore.transferQuota(f.to)).toMatchObject({
			availableBytes: required,
		})
		const stub = env.FILE_STORE.get(
			env.FILE_STORE.idFromName(fileStoreName(f.to)),
		)
		await runInDurableObject(stub, async (_instance, { storage }) => {
			expect(await storage.get(`reservation:${f.fileId}`)).toBeUndefined()
			expect(
				await storage.get(`reservation-provider:${f.fileId}`),
			).toBeUndefined()
		})
		return
	}
	await f.toStore.manage({
		ownerId: f.to,
		fileId: f.fileId,
		operationId: crypto.randomUUID(),
		expectedVersion: trashed.metadataVersion ?? 0,
		action: 'restore',
		allowedIds: [f.fileId],
		writableParents: [],
		canCreate: true,
	})
	expect(await runDurableObjectAlarm(roomStub(f.to))).toBe(true)
	expect(await f.toStore.read(f.to, f.fileId)).toMatchObject({
		revisionId: entry.head.revisionId,
		content: 'Example edit',
	})
	expect(await f.toStore.transferQuota(f.to)).toMatchObject({
		availableBytes: roomBytes,
	})
}

async function workflowFixture(withPackage = false) {
	const f = await fixture()
	const bindings = {
		...env,
		REPO_SESSION: undefined,
		JOBS: {
			listJobsForUser: async () => [],
			syncAlarm: async ({ userId }: { userId: string }) => ({
				userId,
				nextRunAt: null,
			}),
		},
		OPERATOR_BACKUPS: env.FILE_BLOBS,
		WRANGLER_IS_LOCAL_DEV: 'true',
	} as unknown as Env
	const fileId = crypto.randomUUID()
	const revisionId = crypto.randomUUID()
	const packageId = crypto.randomUUID()
	const sourceId = crypto.randomUUID()
	if (withPackage) {
		const repoId = crypto.randomUUID()
		const publishedCommit = 'example-commit'
		await f.db.batch([
			f.db
				.prepare('INSERT INTO user_repos (id, user_id, name) VALUES (?, ?, ?)')
				.bind(repoId, f.from, 'example'),
			f.db
				.prepare(`INSERT INTO entity_sources
				(id, user_id, entity_kind, entity_id, repo_id, published_commit, manifest_path, created_at, updated_at)
				VALUES (?, ?, 'package', ?, ?, ?, 'package.json', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`)
				.bind(sourceId, f.from, packageId, repoId, publishedCommit),
			f.db
				.prepare(`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
				VALUES (?, ?, ?, 'example', 'Example package', ?)`)
				.bind(packageId, f.from, `@${f.from}/example`, sourceId),
		])
		const source = await getEntitySourceById(f.db, sourceId)
		if (!source) throw new Error('Missing synthetic package source.')
		await writePublishedSourceSnapshot({
			env: bindings,
			source,
			files: {
				'package.json': JSON.stringify({
					name: `@${f.from}/example`,
					kody: { description: 'Example package' },
				}),
			},
		})
		await writePublishedCredentialNeeds({
			env: bindings,
			sourceId,
			publishedCommit,
			needs: [],
		})
	}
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
	const discussions: Array<{ threadId: string; commentId: string }> = []
	if (withPackage) {
		await f.fromStore.activateCollaboration(f.from, fileId)
		const room = env.FILE_ROOM.get(
			env.FILE_ROOM.idFromName(`${f.from}:file:${fileId}:v1`),
		)
		await runInDurableObject(room, async (_instance, { storage }) => {
			const ledger = new CommentLedger(storage)
			for (let index = 0; index < 44; index++) {
				const threadId = crypto.randomUUID()
				const commentId = crypto.randomUUID()
				await ledger.command({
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
				discussions.push({ threadId, commentId })
			}
		})
		const { roomBatches } = await f.review()
		expect(
			roomBatches.flatMap(({ records }) => records).length,
		).toBeGreaterThan(256)
		expect(roomBatches.length).toBeLessThan(20)
	}
	const payload = {
		fromOrgId: f.from,
		toOrgId: f.to,
		actor: { userId: f.user, username: f.user },
		baseUrl: 'https://example.test',
		packageIds: withPackage ? [packageId] : [],
		credentialIds: [],
	}
	const dryRunJobId = crypto.randomUUID()
	const reviewed = await runPackageTransferDryRunJob({
		env: bindings,
		instanceId: dryRunJobId,
		startedAt: Date.now(),
		payload: { ...payload, files: { rootIds: [fileId] }, dryRun: true },
		step: workflowSteps(new Map()),
	})
	if (
		reviewed.outcome !== 'complete' ||
		!reviewed.plan ||
		!reviewed.reviewedFiles
	)
		throw new Error(`Dry run did not complete: ${JSON.stringify(reviewed)}`)
	const { plan, reviewedFiles } = reviewed
	return {
		...f,
		fileId,
		revisionId,
		packageId,
		sourceId,
		discussions,
		plan,
		apply: (step: Pick<WorkflowStep, 'do'>) =>
			runOrgTransferApply({
				env: bindings,
				instanceId: f.transferId,
				payload: {
					...payload,
					dryRunJobId,
					expectedFingerprint: plan.fingerprint,
					reviewedFiles,
				},
				step,
			}),
	}
}

function workflowSteps(
	cache: Map<string, unknown>,
	hooks?: {
		before?: (name: string) => Promise<void>
		after?: (name: string) => void
		maxSteps?: number
	},
): Pick<WorkflowStep, 'do'> {
	return {
		do: (async (
			name: string,
			_config: unknown,
			work: () => Promise<unknown>,
		) => {
			if (cache.has(name)) return cache.get(name)
			if (cache.size >= (hooks?.maxSteps ?? Infinity))
				throw new Error('Synthetic workflow step limit exceeded.')
			await hooks?.before?.(name)
			const result = await work()
			hooks?.after?.(name)
			cache.set(name, result)
			return result
		}) as WorkflowStep['do'],
	}
}

test('moves a selected package and Files in the same workflow cutover', async () => {
	const f = await workflowFixture(true)
	const readPackage = () =>
		f.db
			.prepare(
				'SELECT user_id, name FROM saved_packages WHERE id=? AND deleted_at IS NULL',
			)
			.bind(f.packageId)
			.first()
	expect(f.plan.files).toMatchObject({ items: 1, revisions: 1 })
	expect(f.plan.summary.packages).toContainEqual(
		expect.objectContaining({ id: f.packageId }),
	)
	const result = await f.apply(
		workflowSteps(f.steps, {
			maxSteps: 150,
			before: async (name) => {
				if (name !== 'apply') return
				expect(await readPackage()).toMatchObject({ user_id: f.from })
				expect(await f.toStore.metadata(f.to, f.fileId)).toBeNull()
			},
		}),
	)
	expect(result).toMatchObject({
		applied: true,
		fingerprint: f.plan.fingerprint,
	})
	expect(await readPackage()).toEqual({
		user_id: f.to,
		name: `@${f.to}/example`,
	})
	expect(
		await f.db
			.prepare(
				'SELECT user_id FROM entity_sources WHERE id=? AND deleted_at IS NULL',
			)
			.bind(f.sourceId)
			.first('user_id'),
	).toBe(f.to)
	expect((await f.toStore.read(f.to, f.fileId)).content).toBe('Example')
	expect(await f.fromStore.metadata(f.from, f.fileId)).toBeNull()
	const batches = [...f.steps.keys()].filter((name) =>
		name.startsWith('Stage Files room batch '),
	)
	expect(batches.length).toBeGreaterThan(0)
	expect(batches.length).toBeLessThan(20)
	const room = env.FILE_ROOM.get(
		env.FILE_ROOM.idFromName(`${f.to}:file:${f.fileId}:v1`),
	)
	await runInDurableObject(room, async (_instance, { storage }) => {
		const ledger = new CommentLedger(storage)
		for (const { threadId, commentId } of f.discussions)
			expect((await ledger.listComments(threadId)).comments).toMatchObject([
				{ id: commentId, body: 'Example note' },
			])
	})
})

test.each(['alarm', 'resumed cleanup'] as const)(
	'recovers expired staging through %s and allows a new attempt',
	async (cleanup) => {
		const f = await workflowFixture(true)
		const evidence = await f.review()
		const exhausted = await reviewFilesInventory({
			env,
			fromOrgId: f.from,
			toOrgId: f.to,
			selection: 'all',
			otherApplySteps: 9_800,
			checkpoint: (_name, work) => work(),
		})
		expect(exhausted.fingerprint).toBeNull()
		expect(exhausted.report.refusals).toEqual([
			expect.objectContaining({ code: 'files_workflow_step_limit' }),
		])
		expect(
			await f.db
				.prepare('SELECT state FROM file_transfer_attempts WHERE id=?')
				.bind(f.transferId)
				.first(),
		).toBeNull()
		const transfer = f.prepare(evidence.fingerprint!)
		const final = await transfer.stage(await transfer.review())
		expect(await f.toStore.metadata(f.to, f.fileId)).toBeNull()
		const stagedKey = fileBlobKey(f.to, f.fileId, f.revisionId)
		expect(
			(await env.FILE_BLOBS.head(stagedKey))?.customMetadata?.filesTransferId,
		).toBe(f.transferId)
		const targetStore = env.FILE_STORE.get(
			env.FILE_STORE.idFromName(fileStoreName(f.to)),
		)
		const privateKey = `transfer-item:${f.transferId}:${crypto.randomUUID()}`
		await runInDurableObject(targetStore, async (_instance, { storage }) => {
			expect(await storage.getAlarm()).not.toBeNull()
			await storage.put(privateKey, { digest: 'uninstalled' })
		})
		const sourceRoomStub = env.FILE_ROOM.get(
			env.FILE_ROOM.idFromName(`${f.from}:file:${f.fileId}:v1`),
		)
		expect(await runDurableObjectAlarm(sourceRoomStub)).toBe(true)
		await runInDurableObject(sourceRoomStub, async (_instance, { storage }) => {
			expect(await storage.getAlarm()).not.toBeNull()
		})
		await f.db
			.prepare('UPDATE file_transfer_attempts SET expires_at=0 WHERE id=?')
			.bind(f.transferId)
			.run()
		await expect(
			f.db.batch(transfer.cutover(final, f.from, new Date().toISOString())),
		).rejects.toThrow()
		if (cleanup === 'alarm') {
			consoleWarn.mockImplementation(() => {})
			expect(await runDurableObjectAlarm(sourceRoomStub)).toBe(true)
			const purgeId = crypto.randomUUID()
			await runInDurableObject(targetStore, async (_instance, { storage }) => {
				await storage.put('transfer-gc:000', true)
				await storage.put(`delete-room:${purgeId}`, true)
			})
			expect(await runDurableObjectAlarm(targetStore)).toBe(true)
			expect(consoleWarn).toHaveBeenCalledWith(
				'file-store-alarm-transfer-cleanup-failed',
				expect.anything(),
			)
			await runInDurableObject(targetStore, async (_instance, { storage }) => {
				expect(await storage.get('transfer-gc:000')).toBe(true)
				expect(await storage.get(`delete-room:${purgeId}`)).toBeUndefined()
			})
			expect(await runDurableObjectAlarm(targetStore)).toBe(true)
			expect(await env.FILE_BLOBS.head(stagedKey)).toBeNull()
			await runInDurableObject(targetStore, async (_instance, { storage }) => {
				await storage.delete('transfer-gc:000')
			})
		}
		for (const [ownerId, store] of [
			[f.from, f.fromStore],
			[f.to, f.toStore],
		] as const) {
			const result = await store.write({
				ownerId,
				fileId: crypto.randomUUID(),
				writeId: crypto.randomUUID(),
				baseRevisionId: null,
				content: 'New content',
				actorId: f.user,
				profileId: null,
				author: 'Writer',
				maxBytes: 100_000,
				create: { name: 'New.txt', mediaType: 'text/plain' },
			})
			expect(result).toMatchObject({ ok: true })
		}
		const sourceRoom = fileRoomRpc(env, f.from, f.fileId)
		const targetRoom = fileRoomRpc(env, f.to, f.fileId)
		expect(
			(await sourceRoom.transferReviewRecord(f.from, f.fileId, null)).rows
				.length,
		).toBeGreaterThan(0)
		expect(await targetRoom.transferReviewRecord(f.to, f.fileId, null)).toEqual(
			{
				rows: [],
				nextCursor: null,
				pendingCheckpoint: false,
				roomBytes: 0,
				checkpointBytes: 0,
			},
		)
		expect(await f.fromStore.metadata(f.from, f.fileId)).not.toBeNull()
		expect(await f.toStore.metadata(f.to, f.fileId)).toBeNull()
		await runInDurableObject(targetStore, async (_instance, { storage }) => {
			expect(await storage.get(privateKey)).toBeUndefined()
		})
		await transfer.clean(evidence)
		expect(await env.FILE_BLOBS.head(stagedKey)).toBeNull()
		expect(
			await env.FILE_BLOBS.head(fileBlobKey(f.from, f.fileId, f.revisionId)),
		).not.toBeNull()
		expect(
			await f.db
				.prepare('SELECT state FROM file_transfer_attempts WHERE id=?')
				.bind(f.transferId)
				.first(),
		).toEqual({ state: 'aborted' })
		f.steps.clear()
		const retry = f.prepare(
			(await f.review()).fingerprint!,
			crypto.randomUUID(),
		)
		const retryEvidence = await retry.review()
		const retryFinal = await retry.stage(retryEvidence)
		await f.db.batch(
			retry.cutover(retryFinal, f.from, new Date().toISOString()),
		)
		await retry.clean(retryEvidence)
		await runDurableObjectAlarm(targetStore)
		expect((await f.toStore.read(f.to, f.fileId)).content).toBe('Example')
	},
)

test('preserves a staging refusal and releases fences when blob cleanup fails', async () => {
	const f = await workflowFixture()
	const result = await f.apply(
		workflowSteps(f.steps, {
			before: async (name) => {
				if (name.startsWith('Discard Files objects'))
					throw new Error('Blob cleanup failed')
			},
			after: (name) => {
				if (name.startsWith('Copy Files content'))
					throw new Error('Staging failed')
			},
		}),
	)
	expect(result).toMatchObject({
		applied: false,
		refusals: [{ code: 'plan_drifted', message: 'Staging failed' }],
	})
	for (const owner of [f.from, f.to]) {
		const stub = env.FILE_STORE.get(
			env.FILE_STORE.idFromName(fileStoreName(owner)),
		)
		await runInDurableObject(stub, async (_instance, { storage }) => {
			expect(await storage.get('transfer-fence')).toBeUndefined()
		})
	}
})

test('cleans committed Files staging when the cutover checkpoint is missing on replay', async () => {
	const f = await workflowFixture()
	const cleanupStep = `Discard Files item staging ${f.fileId}`
	const result = await f.apply(
		workflowSteps(f.steps, {
			before: async (name) => {
				if (name === cleanupStep) throw new Error('Cleanup interrupted.')
			},
		}),
	)
	expect(result).toMatchObject({
		applied: true,
		post_commit_warnings: [
			expect.objectContaining({ code: 'post_commit_step_failed' }),
		],
	})
	expect(f.steps.has(cleanupStep)).toBe(false)
	f.steps.set('Cutover Files source items 1', {
		key: 'expired-test-checkpoint',
		digest: 'missing',
	})
	expect(await f.apply(workflowSteps(f.steps))).toMatchObject({
		applied: true,
		post_commit_warnings: [],
	})
	expect(f.steps.has(cleanupStep)).toBe(true)
})

test.each(['before', 'after'] as const)(
	'handles an apply step rejection %s the cutover commits',
	async (when) => {
		const f = await workflowFixture()
		const stopped = new Error('Apply step rejected.')
		const result = f.apply(
			workflowSteps(f.steps, {
				before: async (name) => {
					if (name === 'apply' && when === 'before') throw stopped
				},
				after: (name) => {
					if (name === 'apply' && when === 'after') throw stopped
				},
			}),
		)
		if (when === 'after') {
			await expect(result).resolves.toMatchObject({
				outcome: 'applied',
				applied: true,
				fingerprint: f.plan.fingerprint,
			})
			expect((await f.toStore.read(f.to, f.fileId)).content).toBe('Example')
		} else {
			await expect(result).rejects.toBe(stopped)
			expect(await f.toStore.metadata(f.to, f.fileId)).toBeNull()
		}
		expect(f.steps.has('apply')).toBe(false)
		expect(f.steps.has(`Discard Files item staging ${f.fileId}`)).toBe(true)
	},
)

test.each(['staging', 'cleanup'] as const)(
	'resumes after the workflow is interrupted during %s',
	async (phase) => {
		const f = await workflowFixture()
		const interruptedStep =
			phase === 'staging'
				? `Copy Files content ${f.fileId} ${f.revisionId}`
				: `Discard Files item staging ${f.fileId}`
		const stopped = new Error('Workflow terminated')
		let terminated = false
		const interrupted = f.apply(
			workflowSteps(f.steps, {
				// A terminated run cannot start catch-path cleanup checkpoints.
				before: async () => {
					if (terminated) throw stopped
				},
				after: (name) => {
					if (name !== interruptedStep) return
					terminated = true
					throw stopped
				},
			}),
		)
		if (phase === 'staging')
			await expect(interrupted).resolves.toMatchObject({
				applied: false,
				refusals: [{ code: 'plan_drifted', message: stopped.message }],
			})
		else
			await expect(interrupted).resolves.toMatchObject({
				applied: true,
				post_commit_warnings: expect.arrayContaining([
					expect.objectContaining({ code: 'post_commit_step_failed' }),
				]),
			})
		expect(terminated).toBe(true)
		expect(f.steps.has(interruptedStep)).toBe(false)
		const state = () =>
			f.db
				.prepare('SELECT state FROM file_transfer_attempts WHERE id=?')
				.bind(f.transferId)
				.first('state')
		expect(await state()).toBe(phase === 'staging' ? 'staging' : 'committed')
		expect(f.steps.has('apply')).toBe(phase === 'cleanup')
		const targetKey = fileBlobKey(f.to, f.fileId, f.revisionId)
		expect(await (await env.FILE_BLOBS.get(targetKey))?.text()).toBe('Example')
		if (phase === 'staging') {
			expect(await f.toStore.metadata(f.to, f.fileId)).toBeNull()
			expect((await f.fromStore.read(f.from, f.fileId)).content).toBe('Example')
		}
		const resumedSteps = workflowSteps(f.steps, {
			before: async (name) => {
				if (phase === 'cleanup') expect(name).not.toBe('apply')
			},
		})
		const result = await f.apply(resumedSteps)
		expect(result).toMatchObject({
			applied: true,
			fingerprint: f.plan.fingerprint,
		})
		expect(f.steps.has(interruptedStep)).toBe(true)
		expect(await state()).toBe('committed')
		expect((await f.toStore.read(f.to, f.fileId)).content).toBe('Example')
		expect(await f.fromStore.metadata(f.from, f.fileId)).toBeNull()
		expect(
			await (
				await env.FILE_BLOBS.get(fileBlobKey(f.from, f.fileId, f.revisionId))
			)?.text(),
		).toBe('Example')
		expect(await f.apply(resumedSteps)).toEqual(result)
		f.steps.set('Review Files source items 1', {
			key: 'expired-test-checkpoint',
			digest: 'missing',
		})
		expect(await f.apply(resumedSteps)).toMatchObject({
			applied: true,
			fingerprint: f.plan.fingerprint,
		})
	},
)
