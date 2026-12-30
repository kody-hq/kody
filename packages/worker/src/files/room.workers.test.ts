import { isMcpCallerError } from '#worker/errors/caller-error.ts'
import {
	env,
	applyD1Migrations,
	runInDurableObject,
	runDurableObjectAlarm,
	type D1Migration,
} from 'cloudflare:test'
import { beforeAll, expect, test, vi } from 'vitest'
import {
	encryptSecretValue,
	sealFileShareValue,
	userSecretContext,
} from '#worker/secrets/crypto.ts'
import {
	workspacePageMediaType,
	writeWorkspacePage,
} from '#universal/workspace-page.ts'
import { readPresentationLiveData } from './presentation-live-data.ts'
import type { FileStore } from './store.ts'
import { fileStoreName, fileStoreRpc } from './client.ts'
import { fileObjectReader, storageEndpoint } from './object-storage.ts'
import { fileBlobKey } from './object-keys.ts'
import * as Y from 'yjs'
import { fileRoomRpc } from './room-client.ts'
import { liveRoomTiming, type FileRoom } from './room.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { setFeatureFlagOrgOverride } from '#worker/feature-flags/service.ts'
import type { AppEnv } from '#worker/env-schema.ts'
import {
	collaborationLimits,
	decodeCollaborationBytes,
	encodeCollaborationBytes,
	type RoomServerMessage,
} from '#universal/file-collaboration.ts'
beforeAll(async () => {
	await applyD1Migrations(
		env.APP_DB,
		(env as Env & { TEST_MIGRATIONS: Array<D1Migration> }).TEST_MIGRATIONS,
	)
})
async function fixture(initial?: {
	content: string
	mediaType: string
	name: string
}) {
	const personId = personIdFromStored(`user_${crypto.randomUUID()}`),
		ownerId = ownerIdFromStored(String(personId)),
		name = `collab-${crypto.randomUUID().slice(0, 8)}`
	await env.APP_DB.prepare(
		"INSERT INTO users (stable_user_id,username,email,password_hash,email_verified_at) VALUES (?,?,?,'test',CURRENT_TIMESTAMP)",
	)
		.bind(personId, name, `${name}@example.com`)
		.run()
	await provisionPersonalOrg(env.APP_DB, {
		stableUserId: personId,
		username: name,
	})
	const request = deriveRequestContext({
		user: { userId: personId, username: name, personalOrgId: ownerId },
		source: { kind: 'session' },
		orgBinding: { org: { id: ownerId, slug: name }, role: 'owner' },
	})
	const fileId = crypto.randomUUID(),
		revisionId = crypto.randomUUID(),
		store = fileStoreRpc(env, ownerId)
	await store.write({
		ownerId,
		fileId,
		writeId: revisionId,
		baseRevisionId: null,
		content: initial?.content ?? 'Hello team',
		actorId: personId,
		profileId: null,
		author: name,
		maxBytes: 1_000_000,
		create: initial
			? { name: initial.name, mediaType: initial.mediaType }
			: { name: 'Notes.md', mediaType: 'text/markdown' },
	})
	const stub = env.FILE_ROOM.get(
		env.FILE_ROOM.idFromName(`${ownerId}:file:${fileId}:v1`),
	)
	await runInDurableObject(stub, async (instance: FileRoom) => {
		const bindings = (instance as unknown as { env: AppEnv }).env
		bindings.FILES_INCLUDED_BYTES = '1000000'
		bindings.WRANGLER_IS_LOCAL_DEV = 'true'
		bindings.FILES_COLLABORATION_ENABLED = 'true'
	})
	return {
		personId,
		ownerId,
		request,
		fileId,
		revisionId,
		room: fileRoomRpc(env, ownerId, fileId),
		stub,
		store,
	}
}

test('an idle room drains a full outbox page and schedules the remaining notification', async () => {
	const f = await fixture()
	const operationId = crypto.randomUUID()
	await f.room.comment(f.request, f.fileId, {
		kind: 'create',
		operationId,
		threadId: crypto.randomUUID(),
		commentId: crypto.randomUUID(),
		anchor: { kind: 'file' },
		body: 'Review this',
	})
	await runInDurableObject(f.stub, async (_instance, { storage }) => {
		// Older, orphaned entries sort before the real command. They cannot
		// acquire recipients and must not block the rest of the queue.
		await storage.put(
			Object.fromEntries(
				Array.from({ length: 100 }, (_, index) => [
					`notification-outbox:!${index}`,
					{ command: { kind: 'resolve', threadId: 'gone' } },
				]),
			),
		)
	})
	expect(await runDurableObjectAlarm(f.stub)).toBe(true)
	await runInDurableObject(f.stub, async (_instance, { storage }) => {
		const pending = await storage.list({ prefix: 'notification-outbox:' })
		expect([...pending.keys()]).toEqual([`notification-outbox:${operationId}`])
		expect(await storage.getAlarm()).not.toBeNull()
	})
	expect(await runDurableObjectAlarm(f.stub)).toBe(true)
	await runInDurableObject(f.stub, async (_instance, { storage }) => {
		expect((await storage.list({ prefix: 'notification-outbox:' })).size).toBe(
			0,
		)
	})
})

test('a delayed transfer lookup cannot postpone a room alarm or rearm a released fence', async () => {
	const f = await fixture()
	await runInDurableObject(f.stub, async (instance: FileRoom, { storage }) => {
		const fence = {
			id: crypto.randomUUID(),
			role: 'source',
			ownerId: f.ownerId,
		}
		const db = (instance as unknown as { env: Env }).env.APP_DB
		const earlier = Date.now() + 60_000
		const expiresAt = Math.floor(earlier / 1000) + 3600
		const lookup = vi.spyOn(db, 'withSession')
		try {
			for (const release of [false, true]) {
				await storage.put('transfer-fence', fence)
				await storage.deleteAlarm()
				lookup.mockReturnValueOnce({
					prepare: () => ({
						bind: () => ({
							first: async () => {
								// Change the room while the D1 snapshot is in flight.
								if (release) await storage.delete('transfer-fence')
								else await storage.setAlarm(earlier)
								return { state: 'staging', expiresAt, expired: 0 }
							},
						}),
					}),
				} as unknown as ReturnType<D1Database['withSession']>)
				await instance.alarm()
				expect(await storage.getAlarm()).toBe(release ? null : earlier)
			}
		} finally {
			lookup.mockRestore()
		}
	})
})

test('persists a Page reorder through the live write API', async () => {
	const first = {
		id: crypto.randomUUID(),
		kind: 'paragraph' as const,
		text: 'First',
	}
	const second = {
		id: crypto.randomUUID(),
		kind: 'paragraph' as const,
		text: 'Second',
	}
	const content = writeWorkspacePage([first, second])
	const f = await fixture({
		content,
		mediaType: workspacePageMediaType,
		name: 'Page',
	})
	const snapshot = await f.room.snapshot(f.request, f.fileId)
	const doc = new Y.Doc()
	try {
		Y.applyUpdate(doc, decodeCollaborationBytes(snapshot.state))
		expect(doc.getMap<number>('page-block-ranks').toJSON()).toEqual({
			[first.id]: 0,
			[second.id]: 1,
		})
		expect(snapshot.revisionId).toBe(f.revisionId)
	} finally {
		doc.destroy()
	}
	const reordered = writeWorkspacePage([second, first])
	const result = await f.room.write(
		f.request,
		f.fileId,
		crypto.randomUUID(),
		f.revisionId,
		reordered,
	)
	expect(result.ok).toBe(true)
	if (result.ok) expect(result.file.content).toBe(reordered)
})
test('does not report a trashed write as saved and checkpoints it after restore', async () => {
	const f = await fixture()
	const writeId = crypto.randomUUID()
	const manage = async (action: 'trash' | 'restore') => {
		const store = fileStoreRpc(env, f.ownerId)
		const file = await store.metadata(f.ownerId, f.fileId)
		return store.manage({
			ownerId: f.ownerId,
			fileId: f.fileId,
			operationId: crypto.randomUUID(),
			expectedVersion: file!.metadataVersion ?? 0,
			action,
			allowedIds: [f.fileId],
			writableParents: [],
			canCreate: true,
		})
	}
	await runInDurableObject(f.stub, async (instance: FileRoom, { storage }) => {
		const checkpoint = instance.checkpoint.bind(instance)
		const intercept = vi
			.spyOn(instance, 'checkpoint')
			.mockImplementationOnce(async () => {
				expect(await storage.get('must-checkpoint')).toBe(writeId)
				await manage('trash')
				await checkpoint()
			})
		try {
			await expect(
				instance.write(
					f.request,
					f.fileId,
					writeId,
					f.revisionId,
					'Pending edit',
				),
			).rejects.toThrow('This file is in trash. Restore it before editing.')
		} finally {
			intercept.mockRestore()
		}
	})
	expect(await runDurableObjectAlarm(f.stub)).toBe(true)
	await runInDurableObject(f.stub, async (_instance, { storage }) => {
		expect(await storage.get('must-checkpoint')).toBe(writeId)
		expect(await storage.get('checkpoint-outbox')).toEqual({
			revisionId: writeId,
		})
		expect(await storage.getAlarm()).not.toBeNull()
	})
	expect((await f.store.metadata(f.ownerId, f.fileId))?.revisionId).toBe(
		f.revisionId,
	)
	await manage('restore')
	expect(await runDurableObjectAlarm(f.stub)).toBe(true)
	expect(await f.store.read(f.ownerId, f.fileId)).toMatchObject({
		revisionId: writeId,
		content: 'Pending edit',
	})
	await runInDurableObject(f.stub, async (_instance, { storage }) => {
		expect(await storage.get('must-checkpoint')).toBeUndefined()
		expect(await storage.get('checkpoint-outbox')).toBeUndefined()
	})
})

test('an open human session stays present without heartbeat messages', async () => {
	const f = await fixture()
	const sessionId = crypto.randomUUID()
	const response = await f.room.openSession(f.request, f.fileId, sessionId)
	const socket = response.webSocket!
	socket.accept()
	try {
		await runInDurableObject(f.stub, async (instance: FileRoom, ctx) => {
			const [server] = ctx.getWebSockets()
			if (!server) throw new Error('Expected an open file room socket.')
			const attachment = server.deserializeAttachment()
			attachment.presence.state = 'idle'
			attachment.presence.lastSeen =
				Date.now() - collaborationLimits.agentPresenceMs - 1
			server.serializeAttachment(attachment)
			await instance.alarm()
		})
		expect(
			(await f.room.snapshot(f.request, f.fileId)).presence,
		).toContainEqual(expect.objectContaining({ sessionId, state: 'idle' }))
	} finally {
		socket.close()
	}
})

test('a read for a page that may only be hovered lists no viewer, and opening the file does', async () => {
	const f = await fixture()
	const recent = async () => (await f.room.snapshot(f.request, f.fileId)).recent

	expect(
		(await f.room.read(f.request, f.fileId, { noteView: false })).content,
	).toBe('Hello team')
	expect(await recent()).toEqual([])

	// Opening the file connects a session.
	const response = await f.room.openSession(
		f.request,
		f.fileId,
		crypto.randomUUID(),
	)
	const socket = response.webSocket!
	socket.accept()
	try {
		expect(await recent()).toMatchObject([
			{ actor: { personId: f.personId }, lastAction: 'viewed' },
		])
	} finally {
		socket.close()
	}
})

test('an ordinary read still lists the reader as a viewer', async () => {
	const f = await fixture()
	await f.room.read(f.request, f.fileId)
	expect((await f.room.snapshot(f.request, f.fileId)).recent).toMatchObject([
		{ actor: { personId: f.personId }, lastAction: 'viewed' },
	])
})

test('a revision observer receives changes without joining file presence', async () => {
	const f = await fixture()
	const session = { issuedAt: Date.now(), expiresAt: Date.now() + 60_000 }
	const connection = await f.room.openSession(
		f.request,
		f.fileId,
		crypto.randomUUID(),
		session,
		true,
	)
	const socket = connection.webSocket!
	const messages: Array<unknown> = []
	socket.addEventListener('message', (event) => {
		messages.push(JSON.parse(event.data))
	})
	socket.accept()
	try {
		await expect
			.poll(() => messages)
			.toEqual([{ type: 'revision', revisionId: f.revisionId }])
		expect((await f.room.snapshot(f.request, f.fileId)).presence).toEqual([])
		const nextRevision = crypto.randomUUID()
		await f.room.write(
			f.request,
			f.fileId,
			nextRevision,
			f.revisionId,
			'Updated',
		)
		await expect
			.poll(() => messages)
			.toEqual([
				{ type: 'revision', revisionId: f.revisionId },
				{ type: 'revision', revisionId: nextRevision },
			])
		const closed = new Promise<number>((resolve) => {
			socket.addEventListener('close', (event) => resolve(event.code), {
				once: true,
			})
		})
		await env.APP_DB.prepare(
			'UPDATE users SET suspended_at = CURRENT_TIMESTAMP WHERE stable_user_id = ?',
		)
			.bind(f.personId)
			.run()
		await runInDurableObject(f.stub, async (instance: FileRoom) => {
			await instance.alarm()
		})
		expect(await closed).toBe(4003)
	} finally {
		socket.close()
	}
})

test('two clients merge updates, retry safely, and checkpoint acknowledged content into immutable storage', async () => {
	const f = await fixture(),
		initial = await f.room.snapshot(f.request, f.fileId)
	const human = new Y.Doc(),
		agent = new Y.Doc()
	Y.applyUpdate(human, decodeCollaborationBytes(initial.state))
	Y.applyUpdate(agent, decodeCollaborationBytes(initial.state))
	human.getText('content').insert(6, 'great ')
	agent.getText('content').insert(10, '!')
	const operationId = crypto.randomUUID(),
		update = encodeCollaborationBytes(Y.encodeStateAsUpdate(human))
	const receipt = await f.room.update(f.request, f.fileId, operationId, update)
	expect(await f.room.update(f.request, f.fileId, operationId, update)).toEqual(
		receipt,
	)
	await f.room.update(
		f.request,
		f.fileId,
		crypto.randomUUID(),
		encodeCollaborationBytes(Y.encodeStateAsUpdate(agent)),
	)
	expect((await f.room.read(f.request, f.fileId)).content).toBe(
		'Hello great team!',
	)
	await runInDurableObject(f.stub, async (instance: FileRoom) => {
		await instance.checkpoint()
	})
	expect((await f.store.read(f.ownerId, f.fileId)).content).toBe(
		'Hello great team!',
	)
	expect((await f.store.metadata(f.ownerId, f.fileId))?.revisions).toHaveLength(
		2,
	)
	human.destroy()
	agent.destroy()
})
test('comment commands persist independently from content revisions and an invalid command does not reset the room', async () => {
	const f = await fixture()
	await f.room.snapshot(f.request, f.fileId)
	const threadId = crypto.randomUUID(),
		command = {
			kind: 'create' as const,
			operationId: crypto.randomUUID(),
			threadId,
			commentId: crypto.randomUUID(),
			anchor: { kind: 'file' as const },
			body: 'Please review',
		}
	await f.room.comment(f.request, f.fileId, command)
	expect((await f.room.snapshot(f.request, f.fileId)).comments[0]?.body).toBe(
		'Please review',
	)
	expect((await f.store.metadata(f.ownerId, f.fileId))?.revisions).toHaveLength(
		1,
	)
	await runInDurableObject(f.stub, async (instance: FileRoom) => {
		await expect(
			instance.comment(f.request, f.fileId, {
				kind: 'resolve',
				operationId: crypto.randomUUID(),
				threadId,
				expectedVersion: 99,
				resolved: true,
			}),
		).rejects.toThrow('changed')
	})
	const unknownThread = await f.room
		.comment(f.request, f.fileId, {
			kind: 'resolve',
			operationId: crypto.randomUUID(),
			threadId: crypto.randomUUID(),
			expectedVersion: 1,
			resolved: true,
		})
		.catch((error: unknown) => error)
	expect(isMcpCallerError(unknownThread)).toBe(true)
	expect((unknownThread as Error).message).toBe('Discussion not found.')
	await expect(
		(
			f.stub as unknown as Pick<FileRoom, 'threadCommentsResult'>
		).threadCommentsResult(f.request, f.fileId, crypto.randomUUID()),
	).resolves.toEqual({ ok: false, message: 'Discussion not found.' })
	expect((await f.room.read(f.request, f.fileId)).content).toBe('Hello team')
})
test('room bindings cannot be reused for another file or org', async () => {
	const f = await fixture()
	await f.room.snapshot(f.request, f.fileId)
	await runInDurableObject(f.stub, async (instance: FileRoom) => {
		await expect(
			instance.read(f.request, crypto.randomUUID()),
		).rejects.toThrow()
	})
	expect((await f.room.read(f.request, f.fileId)).content).toBe('Hello team')
})

test('checkpoint recovery preserves relative positions and mixed commands advance one sequence', async () => {
	const f = await fixture()
	const initial = await f.room.snapshot(f.request, f.fileId)
	const doc = new Y.Doc()
	Y.applyUpdate(doc, decodeCollaborationBytes(initial.state))
	const text = doc.getText('content')
	const anchor = Y.createRelativePositionFromTypeIndex(text, 6)
	text.insert(0, 'Welcome! ')
	const id = crypto.randomUUID()
	const receipt = await f.room.update(
		f.request,
		f.fileId,
		id,
		encodeCollaborationBytes(Y.encodeStateAsUpdate(doc)),
	)
	await f.room.comment(f.request, f.fileId, {
		kind: 'create',
		operationId: crypto.randomUUID(),
		threadId: crypto.randomUUID(),
		commentId: crypto.randomUUID(),
		anchor: { kind: 'file' },
		body: 'Reviewed',
	})
	await runInDurableObject(f.stub, async (instance: FileRoom, state) => {
		await instance.checkpoint()
		// Simulate restoring a lost live head from the immutable shared checkpoint.
		await state.storage.delete('room')
	})
	const recovered = await f.room.snapshot(f.request, f.fileId)
	const restored = new Y.Doc()
	Y.applyUpdate(restored, decodeCollaborationBytes(recovered.state))
	expect(
		Y.createAbsolutePositionFromRelativePosition(anchor, restored)?.index,
	).toBe(15)
	expect(recovered.sequence).toBeGreaterThan(receipt.sequence)
	expect(recovered.comments[0]?.body).toBe('Reviewed')
	const revision = (await f.store.metadata(f.ownerId, f.fileId))!.revisions.at(
		-1,
	)!
	expect(revision.collaborationBytes).toBeGreaterThan(0)
	expect(await f.store.inventory(f.ownerId)).toContain(
		`files:v1/${f.ownerId}/${f.fileId}/${revision.id}/yjs`,
	)
	doc.destroy()
	restored.destroy()
})

test('reused operation IDs reject different updates without losing accepted content', async () => {
	const f = await fixture()
	const initial = await f.room.snapshot(f.request, f.fileId)
	const doc = new Y.Doc()
	Y.applyUpdate(doc, decodeCollaborationBytes(initial.state))
	doc.getText('content').insert(0, 'One ')
	const id = crypto.randomUUID()
	await f.room.update(
		f.request,
		f.fileId,
		id,
		encodeCollaborationBytes(Y.encodeStateAsUpdate(doc)),
	)
	doc.getText('content').insert(0, 'Two ')
	const changed = encodeCollaborationBytes(Y.encodeStateAsUpdate(doc))
	await runInDurableObject(f.stub, async (instance: FileRoom) => {
		await expect(
			instance.update(f.request, f.fileId, id, changed),
		).rejects.toThrow('already used')
	})
	expect((await f.room.read(f.request, f.fileId)).content).toBe(
		'One Hello team',
	)
	doc.destroy()
})

test('a second identity can comment without editing and a revoked grant closes its live connection', async () => {
	const f = await fixture()
	const reader = personIdFromStored(`user_${crypto.randomUUID()}`)
	const username = `reader-${crypto.randomUUID().slice(0, 8)}`
	await env.APP_DB.prepare(
		"INSERT INTO users (stable_user_id,username,email,password_hash,email_verified_at) VALUES (?,?,?,'test',CURRENT_TIMESTAMP)",
	)
		.bind(reader, username, `${username}@example.com`)
		.run()
	await provisionPersonalOrg(env.APP_DB, { stableUserId: reader, username })
	const grantId = crypto.randomUUID()
	await env.APP_DB.batch([
		env.APP_DB.prepare(
			"INSERT INTO grants (id,org_id,resource_type,resource_id,subject_type,subject_id,created_by_user_id,created_at,updated_at) VALUES (?,?,'file',?,'user',?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
		).bind(grantId, f.ownerId, f.fileId, reader, f.personId),
		env.APP_DB.prepare(
			"INSERT INTO grant_permissions (grant_id,permission) VALUES (?,'file:read'),(?,'file:comment')",
		).bind(grantId, grantId),
		env.APP_DB.prepare(
			'UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?',
		).bind(f.ownerId),
	])
	const request = deriveRequestContext({
		user: {
			userId: reader,
			username,
			personalOrgId: ownerIdFromStored(String(reader)),
		},
		source: { kind: 'session' },
		orgBinding: { org: f.request.org, role: null },
	})
	const snapshot = await f.room.snapshot(request, f.fileId)
	expect(snapshot.access).toMatchObject({
		read: true,
		comment: true,
		write: false,
	})
	await f.room.comment(request, f.fileId, {
		kind: 'create',
		operationId: crypto.randomUUID(),
		threadId: crypto.randomUUID(),
		commentId: crypto.randomUUID(),
		anchor: { kind: 'file' },
		body: 'Reader feedback',
	})
	expect(
		(await f.room.snapshot(f.request, f.fileId)).comments[0]?.author.personId,
	).toBe(reader)
	const response = await f.room.openSession(
		request,
		f.fileId,
		crypto.randomUUID(),
	)
	const socket = response.webSocket!
	socket.accept()
	const closed = new Promise<number>((resolve) =>
		socket.addEventListener('close', (event) => resolve(event.code), {
			once: true,
		}),
	)
	await env.APP_DB.batch([
		env.APP_DB.prepare(
			'UPDATE grants SET deleted_at = CURRENT_TIMESTAMP WHERE id = ?',
		).bind(grantId),
		env.APP_DB.prepare(
			'UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?',
		).bind(f.ownerId),
	])
	await runInDurableObject(f.stub, async (instance: FileRoom) => {
		await instance.alarm()
	})
	expect(await closed).toBe(4003)
	expect((await f.room.read(f.request, f.fileId)).content).toBe('Hello team')
})

test('public directory tokens exclude restricted subtrees and revocation invalidates reads', async () => {
	const f = await fixture()
	const { publicFileScope } = await import('./public-links.ts')
	const { sha256Hex } = await import('@kody-internal/shared/sha256.ts')
	const root = crypto.randomUUID(),
		restricted = crypto.randomUUID(),
		visible = crypto.randomUUID(),
		hidden = crypto.randomUUID()
	for (const item of [
		{
			id: root,
			name: 'Shared',
			mediaType: 'application/vnd.kody.directory',
			content: '',
		},
		{
			id: restricted,
			name: 'Private',
			parentId: root,
			mediaType: 'application/vnd.kody.directory',
			content: '',
		},
		{
			id: visible,
			name: 'Visible.txt',
			parentId: root,
			mediaType: 'text/plain',
			content: 'Visible body',
		},
		{
			id: hidden,
			name: 'Hidden.txt',
			parentId: restricted,
			mediaType: 'text/plain',
			content: 'Private body',
		},
	]) {
		await f.store.write({
			ownerId: f.ownerId,
			fileId: item.id,
			writeId: crypto.randomUUID(),
			baseRevisionId: null,
			content: item.content,
			actorId: f.personId,
			profileId: null,
			author: 'Owner',
			maxBytes: 1_000_000,
			create: {
				name: item.name,
				mediaType: item.mediaType,
				parentId: item.parentId,
			},
		})
	}
	const childToken = 'b'.repeat(64)
	await f.store.setPublicLink(
		f.ownerId,
		hidden,
		await sha256Hex(new TextEncoder().encode(childToken)),
	)
	expect(
		(await publicFileScope(env, f.request.org.slug!, hidden, childToken)).file
			.content,
	).toBe('Private body')
	await f.store.manage({
		ownerId: f.ownerId,
		fileId: restricted,
		operationId: crypto.randomUUID(),
		expectedVersion: 0,
		action: 'access',
		accessMode: 'restricted',
		allowedIds: [restricted],
		writableParents: [root],
		canCreate: true,
	})
	await expect(
		publicFileScope(env, f.request.org.slug!, hidden, childToken),
	).rejects.toThrow('unavailable')
	const token = 'a'.repeat(64)
	const sealed = await sealFileShareValue(
		env,
		'public-link',
		`${f.ownerId}:${root}`,
		token,
	)
	await f.store.setPublicLink(
		f.ownerId,
		root,
		await sha256Hex(new TextEncoder().encode(token)),
		sealed,
	)
	expect(await f.store.publicLinkSecret(f.ownerId, root)).toBe(sealed)
	const { readManagedPublicLink } = await import('./public-links.ts')
	expect(
		await readManagedPublicLink(env, f.ownerId, f.request.org.slug!, root),
	).toContain(token)
	const result = await publicFileScope(
		env,
		f.request.org.slug!,
		root,
		token,
		visible,
	)
	expect(result.file.content).toBe('Visible body')
	expect(result.files.map((file) => file.id).sort()).toEqual(
		[root, visible].sort(),
	)
	await expect(
		publicFileScope(env, f.request.org.slug!, root, token, hidden),
	).rejects.toThrow('unavailable')
	await expect(
		publicFileScope(env, f.request.org.slug!, root, token, f.fileId),
	).rejects.toThrow('unavailable')
	await f.store.setPublicLink(f.ownerId, root, null)
	expect(await f.store.publicLinkSecret(f.ownerId, root)).toBeNull()
	await expect(
		publicFileScope(env, f.request.org.slug!, root, token, visible),
	).rejects.toThrow('unavailable')
})

test('external revisions retain their provider through default changes, range reads, export, and deletion', async () => {
	const f = await fixture()
	const endpoint = 'https://' + 'a'.repeat(32) + '.r2.cloudflarestorage.com'
	const keySecret = 'local-storage-fixture-key-only'
	const bucketId = crypto.randomUUID(),
		credentialId = crypto.randomUUID()
	const encrypted = await encryptSecretValue(
		{ SECRET_STORE_KEY: keySecret },
		JSON.stringify({
			accessKeyId: 'fixture-access',
			secretAccessKey: 'fixture-secret',
		}),
		userSecretContext(f.ownerId),
	)
	await env.APP_DB.prepare(
		"INSERT INTO secret_buckets(id,user_id,scope,binding_key) VALUES(?,?,'user','')",
	)
		.bind(bucketId, f.ownerId)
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
	const storeStub = env.FILE_STORE.get(
		env.FILE_STORE.idFromName(fileStoreName(f.ownerId)),
	)
	await runInDurableObject(storeStub, async (instance: FileStore) => {
		;(instance as unknown as { env: AppEnv }).env.SECRET_STORE_KEY = keySecret
	})
	const objects = new Map<string, Uint8Array>()
	const original = globalThis.fetch
	let signed = 0
	let corruptProbe = false
	vi.stubGlobal(
		'fetch',
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const request =
				input instanceof Request ? input : new Request(input, init)
			if (!request.url.startsWith(endpoint)) return original(input, init)
			expect(request.headers.get('authorization')).toContain('AWS4-HMAC-SHA256')
			signed++
			const key = new URL(request.url).pathname
			if (request.method === 'PUT') {
				objects.set(key, new Uint8Array(await request.arrayBuffer()))
				return new Response(null, { status: 200 })
			}
			if (request.method === 'DELETE') {
				objects.delete(key)
				return new Response(null, { status: 204 })
			}
			const bytes =
				corruptProbe && key.includes('/connection-check/')
					? new TextEncoder().encode('wrong probe')
					: objects.get(key)
			if (!bytes) return new Response(null, { status: 404 })
			const headers = new Headers({
				'content-length': String(bytes.byteLength),
				etag: '"fixture-etag"',
				'content-type': 'text/plain',
			})
			if (request.method === 'HEAD') return new Response(null, { headers })
			const range = request.headers.get('range')?.match(/bytes=(\d+)-(\d+)/)
			if (range) {
				const start = Number(range[1]),
					end = Math.min(Number(range[2]), bytes.length - 1)
				headers.set('content-range', `bytes ${start}-${end}/${bytes.length}`)
				headers.set('content-length', String(end - start + 1))
				return new Response(bytes.slice(start, end + 1), {
					status: 206,
					headers,
				})
			}
			return new Response(new Uint8Array(bytes).buffer, { headers })
		},
	)
	try {
		const config = {
			id: crypto.randomUUID(),
			endpoint,
			bucket: 'fixture-files',
			region: 'auto',
			credentialName: 'file-storage',
			authorizedBy: f.personId,
			credentialId,
		}
		await f.store.configureStorage(f.ownerId, config)
		await env.APP_DB.prepare(
			"UPDATE secret_entries SET name='renamed-storage' WHERE id=?",
		)
			.bind(credentialId)
			.run()
		await f.store.reserveCollaboration({
			ownerId: f.ownerId,
			fileId: f.fileId,
			bytes: 100,
			maxBytes: 1,
		})
		await f.store.configureStorage(f.ownerId, null)
		const checkpoint = new Y.Doc()
		checkpoint.getText('content').insert(0, 'External bytes')
		const revisionId = crypto.randomUUID()
		const saved = await f.store.write({
			ownerId: f.ownerId,
			fileId: f.fileId,
			writeId: revisionId,
			baseRevisionId: f.revisionId,
			content: 'External bytes',
			collaborationState: Y.encodeStateAsUpdate(checkpoint),
			actorId: f.personId,
			profileId: null,
			author: 'Fixture',
			maxBytes: 1,
		})
		expect(saved.ok).toBe(true)
		expect(
			(await f.store.metadata(f.ownerId, f.fileId))?.revisions.at(-1)
				?.storageId,
		).toBe(config.id)
		await f.store.configureStorage(f.ownerId, null)
		expect((await f.store.read(f.ownerId, f.fileId)).content).toBe(
			'External bytes',
		)
		expect(
			(await f.store.read(f.ownerId, f.fileId, f.revisionId)).content,
		).toBe('Hello team')
		const blobKey = fileBlobKey(f.ownerId, f.fileId, revisionId)
		const provider = await f.store.objectProvider(f.ownerId, blobKey)
		expect(provider?.id).toBe(config.id)
		// The reader outside the DO uses the same owning credential and locator.
		const fixtureEnv = { ...env, SECRET_STORE_KEY: keySecret } as Env
		const chunk = await fileObjectReader(fixtureEnv, f.ownerId).get(blobKey, {
			range: { offset: 1, length: 4 },
		})
		expect(new TextDecoder().decode(await chunk!.arrayBuffer())).toBe('xter')
		expect(chunk?.size).toBe(14)
		corruptProbe = true
		const invalid = await runInDurableObject(
			storeStub,
			async (instance: FileStore) => {
				try {
					await instance.configureStorage(f.ownerId, {
						...config,
						credentialName: 'renamed-storage',
					})
					return null
				} catch (error) {
					return error instanceof Error ? error.message : String(error)
				}
			},
		)
		expect(invalid).toContain('verification')
		expect((await f.store.storageStatus(f.ownerId)).active).toBeNull()
		expect(
			(await f.store.storageStatus(f.ownerId)).providers[0]?.credentialName,
		).toBe('file-storage')
		corruptProbe = false
		await f.store.configureStorage(f.ownerId, {
			...config,
			credentialName: 'renamed-storage',
		})
		expect((await f.store.read(f.ownerId, f.fileId)).content).toBe(
			'External bytes',
		)

		await env.APP_DB.prepare(
			'UPDATE secret_entries SET expires_at=? WHERE id=?',
		)
			.bind('2000-01-01T00:00:00.000Z', credentialId)
			.run()
		const revoked = await runInDurableObject(
			storeStub,
			async (instance: FileStore) => {
				try {
					await instance.read(f.ownerId, f.fileId)
					return null
				} catch (error) {
					return error instanceof Error ? error.message : String(error)
				}
			},
		)
		expect(revoked).toBeTruthy()

		await env.APP_DB.prepare(
			'UPDATE secret_entries SET expires_at=NULL WHERE id=?',
		)
			.bind(credentialId)
			.run()
		expect(
			(await f.store.exportMetadata(f.ownerId)).storage?.providers[0]?.id,
		).toBe(config.id)
		expect(await f.store.inventory(f.ownerId)).toContain(blobKey)
		await f.store.remove(f.ownerId, f.fileId)
		expect(objects.size).toBe(0)
		expect(signed).toBeGreaterThan(5)
	} finally {
		vi.unstubAllGlobals()
	}
	expect(() => storageEndpoint('https://example.com')).toThrow(
		'R2 or Amazon S3',
	)
	expect(() =>
		storageEndpoint('https://' + new URL(endpoint).host + '/other'),
	).toThrow()
})

test('binary replacements advance discussion revisions and reject CRDT byte replacement', async () => {
	const f = await fixture()
	const imageId = crypto.randomUUID(),
		firstId = crypto.randomUUID(),
		secondId = crypto.randomUUID()
	await f.store.write({
		ownerId: f.ownerId,
		fileId: imageId,
		writeId: firstId,
		baseRevisionId: null,
		content: 'AQID',
		actorId: f.personId,
		profileId: null,
		author: 'Fixture',
		maxBytes: 1_000_000,
		create: { name: 'image.png', mediaType: 'image/png', encoding: 'base64' },
	})
	const room = fileRoomRpc(env, f.ownerId, imageId)
	// The room fixture's environment opt-in applies per instance.
	const stub = env.FILE_ROOM.get(
		env.FILE_ROOM.idFromName(`${f.ownerId}:file:${imageId}:v1`),
	)
	await runInDurableObject(stub, async (instance: FileRoom) => {
		Object.assign((instance as unknown as { env: AppEnv }).env, {
			WRANGLER_IS_LOCAL_DEV: 'true',
			FILES_COLLABORATION_ENABLED: 'true',
			FILES_INCLUDED_BYTES: '1000000',
		})
	})
	await room.snapshot(f.request, imageId)
	await f.store.write({
		ownerId: f.ownerId,
		fileId: imageId,
		writeId: secondId,
		baseRevisionId: firstId,
		content: 'BAUG',
		actorId: f.personId,
		profileId: null,
		author: 'Fixture',
		maxBytes: 1_000_000,
	})
	await room.noteActivity(f.request, imageId, 'edited')
	const command = {
		kind: 'create' as const,
		operationId: crypto.randomUUID(),
		threadId: crypto.randomUUID(),
		commentId: crypto.randomUUID(),
		anchor: { kind: 'file' as const },
		body: 'On the replacement',
	}
	expect(
		(await room.comment(f.request, imageId, command)).threads[0]?.revisionId,
	).toBe(secondId)
	const doc = new Y.Doc()
	doc.getText('content').insert(0, 'AAAA')
	const rejected = await runInDurableObject(
		stub,
		async (instance: FileRoom) => {
			try {
				await instance.update(
					f.request,
					imageId,
					crypto.randomUUID(),
					encodeCollaborationBytes(Y.encodeStateAsUpdate(doc)),
				)
				return null
			} catch (error) {
				return error instanceof Error ? error.message : String(error)
			}
		},
	)
	expect(rejected).toContain('revision-safe replacement')

	expect((await f.store.read(f.ownerId, imageId)).content).toBe('BAUG')
	doc.destroy()
})

test('agent presence appears in the live room and clears on request', async () => {
	const f = await fixture()
	const agent = deriveRequestContext({
		user: {
			userId: f.personId,
			username: f.request.org.slug!,
			personalOrgId: f.ownerId,
		},
		source: { kind: 'mcp-oauth' },
		orgBinding: { org: f.request.org, role: 'owner' },
	})
	await f.room.setAgentPresence(agent, f.fileId, { state: 'working' })
	const snapshot = await f.room.snapshot(f.request, f.fileId)
	expect(snapshot.presence).toMatchObject([
		{ actor: { kind: 'agent' }, state: 'working' },
	])
	await f.room.setAgentPresence(agent, f.fileId, null)
	expect((await f.room.snapshot(f.request, f.fileId)).presence).toEqual([])
})

test('an OAuth client can clear live presence when its client metadata lookup fails', async () => {
	const f = await fixture()
	const agent = deriveRequestContext({
		user: {
			userId: f.personId,
			username: f.request.org.slug!,
			personalOrgId: f.ownerId,
		},
		source: { kind: 'mcp-oauth' },
		oauthClientId: 'generic-client-registration',
		orgBinding: { org: f.request.org, role: 'owner' },
	})
	await runInDurableObject(f.stub, async (instance: FileRoom) => {
		const bindings = (
			instance as unknown as {
				env: {
					OAUTH_PROVIDER?: { lookupClient(): Promise<{ clientName: string }> }
				}
			}
		).env
		const original = bindings.OAUTH_PROVIDER
		bindings.OAUTH_PROVIDER = {
			lookupClient: async () => ({ clientName: 'Claude Code' }),
		}
		try {
			await instance.setAgentPresence(agent, f.fileId, { state: 'working' })
			await instance.setAgentPresence(
				{ ...agent, clientKind: 'grok-bot' },
				f.fileId,
				{ state: 'working' },
			)
			const before = await instance.snapshot(f.request, f.fileId)
			expect(before.presence).toMatchObject([
				{ actor: { clientKind: 'claude' } },
				{ actor: { clientKind: 'grok-bot' } },
			])
			bindings.OAUTH_PROVIDER = {
				lookupClient: async () => {
					throw new Error('OAuth metadata unavailable')
				},
			}
			await instance.setAgentPresence(agent, f.fileId, null)
			const after = await instance.snapshot(f.request, f.fileId)
			expect(after.presence).toMatchObject([
				{ actor: { clientKind: 'grok-bot' } },
			])
		} finally {
			bindings.OAUTH_PROVIDER = original
		}
	})
})

test('an edit from a Kody CLI connection retains its client kind in recent presence', async () => {
	const f = await fixture()
	const cli = deriveRequestContext({
		user: {
			userId: f.personId,
			username: f.request.org.slug!,
			personalOrgId: f.ownerId,
		},
		source: { kind: 'cli' },
		orgBinding: { org: f.request.org, role: 'owner' },
	})
	const id = `${f.personId}:agent:cli`
	await runInDurableObject(f.stub, async (_instance, ctx) => {
		await ctx.storage.put(`recent:${id}`, {
			id,
			actor: {
				id,
				personId: f.personId,
				name: 'Agent',
				kind: 'agent',
				profileId: null,
				runId: null,
			},
			lastAction: 'edited',
			lastSeen: Date.now() - 6000,
		})
	})
	await f.room.noteActivity(cli, f.fileId, 'edited')
	expect((await f.room.snapshot(f.request, f.fileId)).recent).toMatchObject([
		{ actor: { clientKind: 'kody-cli' }, lastAction: 'edited' },
	])
})

test('live links isolate sessions and keep the presenter and audience on the starting revision', async () => {
	const slide = {
		id: crypto.randomUUID(),
		title: 'Opening',
		html: '<h1>Original</h1>',
		fragments: [0, 1],
		notes: 'Private cue',
	}
	const sources = { sales: { fileId: crypto.randomUUID() } }
	const content = JSON.stringify({
		version: 1,
		dataSources: sources,
		slides: [slide],
	})
	const approved = { sales: { count: 12 } }
	const f = await fixture({
		content,
		mediaType: 'application/vnd.kody.presentation+json',
		name: 'Talk',
	})
	const first = crypto.randomUUID()
	const second = crypto.randomUUID()
	await f.room.approvePresentationAudienceData(
		f.request,
		f.fileId,
		f.revisionId,
		approved,
	)
	const initial = await f.room.setPresentationSession(
		f.request,
		f.fileId,
		first,
		'start',
		{ slideId: slide.id, fragment: 0 },
	)
	const revision = crypto.randomUUID()
	await f.room.write(
		f.request,
		f.fileId,
		revision,
		initial.session.revisionId,
		JSON.stringify({
			version: 1,
			slides: [{ ...slide, html: '<h1>Draft change</h1>' }],
		}),
	)
	await f.room.setPresentationSession(f.request, f.fileId, second, 'start', {
		slideId: slide.id,
		fragment: 0,
	})
	await f.room.setPresentationSession(f.request, f.fileId, first, 'advance', {
		slideId: slide.id,
		fragment: 1,
		media: [{ key: 'audio:cue', time: 1.75, paused: false, rate: 1 }],
	})
	const original = await f.room.publicPresentationSession(
		f.ownerId,
		f.fileId,
		first,
	)
	const updated = await f.room.publicPresentationSession(
		f.ownerId,
		f.fileId,
		second,
	)
	expect(original?.position).toMatchObject({
		fragment: 1,
		revisionId: initial.session.revisionId,
		media: [{ key: 'audio:cue', time: 1.75, paused: false, rate: 1 }],
	})
	expect(original?.deck?.content).toContain('Original')
	expect(original?.deck?.content).not.toContain('Private cue')
	expect(JSON.parse(original!.deck!.content).audienceData).toEqual(approved)
	expect(JSON.parse(original!.deck!.content).dataSources).toBeUndefined()
	expect(JSON.parse(updated!.deck!.content).audienceData).toBeUndefined()
	expect(updated?.position).toMatchObject({
		fragment: 0,
		revisionId: revision,
	})
	expect(updated?.deck?.content).toContain('Draft change')
	expect(
		(await f.room.setPresentationSession(f.request, f.fileId, first, 'resume'))
			.content,
	).toBe(content)
	await f.room.setPresentationSession(f.request, f.fileId, first, 'end')
	expect(
		(await f.room.publicPresentationSession(f.ownerId, f.fileId, first))
			?.status,
	).toBe('ended')
	expect(
		(await f.room.publicPresentationSession(f.ownerId, f.fileId, second))
			?.status,
	).toBe('live')
})

test('a live invitation cannot expose a pinned timeline with speaker notes', async () => {
	const fileId = crypto.randomUUID()
	const revisionId = crypto.randomUUID()
	const slideId = crypto.randomUUID()
	const f = await fixture({
		content: JSON.stringify({
			version: 1,
			slides: [{ id: slideId, title: 'Opening', sceneId: 'opening', html: '' }],
			timelineFile: { fileId, revisionId },
		}),
		mediaType: 'application/vnd.kody.presentation+json',
		name: 'Report',
	})
	await f.store.write({
		ownerId: f.ownerId,
		fileId,
		writeId: revisionId,
		baseRevisionId: null,
		content:
			'<div data-composition-id="opening"></div><script type="application/hyperframes-slideshow+json">{"slides":[{"sceneId":"opening","fragments":[0],"notes":"Keep private"}]}</script>',
		actorId: f.personId,
		profileId: null,
		author: 'Owner',
		maxBytes: 1_000_000,
		create: { name: 'Timeline.html', mediaType: 'text/html' },
	})
	const sessionId = crypto.randomUUID()
	await f.room.setPresentationSession(f.request, f.fileId, sessionId, 'start', {
		slideId,
		fragment: 0,
	})
	await runInDurableObject(f.stub, async (instance: FileRoom) => {
		await expect(
			instance.setPresentationSession(
				f.request,
				f.fileId,
				sessionId,
				'invite',
				undefined,
				'a'.repeat(64),
			),
		).rejects.toThrow('Fix the linked timeline before sharing this deck.')
	})
})

test('viewers use an approved snapshot until granted access to the live JSON source', async () => {
	const source = crypto.randomUUID()
	const slide = {
		id: crypto.randomUUID(),
		title: 'Opening',
		html: '<h1>Report</h1>',
	}
	const f = await fixture({
		content: JSON.stringify({
			version: 1,
			slides: [slide],
			dataSources: { sales: { fileId: source } },
		}),
		mediaType: 'application/vnd.kody.presentation+json',
		name: 'Report',
	})
	await f.store.write({
		ownerId: f.ownerId,
		fileId: source,
		writeId: crypto.randomUUID(),
		baseRevisionId: null,
		content: '{"total":91}',
		actorId: f.personId,
		profileId: null,
		author: 'Owner',
		maxBytes: 1_000_000,
		create: { name: 'Sales.json', mediaType: 'application/json' },
	})
	const viewer = personIdFromStored(`user_${crypto.randomUUID()}`)
	const username = `viewer-${crypto.randomUUID().slice(0, 8)}`
	await env.APP_DB.prepare(
		"INSERT INTO users (stable_user_id,username,email,password_hash,email_verified_at) VALUES (?,?,?,'test',CURRENT_TIMESTAMP)",
	)
		.bind(viewer, username, `${username}@example.com`)
		.run()
	await provisionPersonalOrg(env.APP_DB, { stableUserId: viewer, username })
	const request = deriveRequestContext({
		user: {
			userId: viewer,
			username,
			personalOrgId: ownerIdFromStored(String(viewer)),
		},
		source: { kind: 'session' },
		orgBinding: { org: f.request.org, role: null },
	})
	async function grant(fileId: string) {
		const id = crypto.randomUUID()
		await env.APP_DB.batch([
			env.APP_DB.prepare(
				"INSERT INTO grants (id,org_id,resource_type,resource_id,subject_type,subject_id,created_by_user_id,created_at,updated_at) VALUES (?,?,'file',?,'user',?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
			).bind(id, f.ownerId, fileId, viewer, f.personId),
			env.APP_DB.prepare(
				"INSERT INTO grant_permissions (grant_id,permission) VALUES (?,'file:read')",
			).bind(id),
			env.APP_DB.prepare(
				'UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?',
			).bind(f.ownerId),
		])
		return id
	}
	await grant(f.fileId)
	await f.room.approvePresentationAudienceData(
		f.request,
		f.fileId,
		f.revisionId,
		{ sales: { total: 8 } },
	)
	const id = crypto.randomUUID()
	await f.room.setPresentationSession(f.request, f.fileId, id, 'start', {
		slideId: slide.id,
		fragment: 0,
	})
	const listener = await f.room.publicPresentationSession(
		f.ownerId,
		f.fileId,
		id,
	)
	expect(JSON.parse(listener!.deck!.content).audienceData).toEqual({
		sales: { total: 8 },
	})
	expect(
		await readPresentationLiveData(env, request, f.fileId, f.revisionId),
	).toEqual({})
	expect(
		await readPresentationLiveData(env, f.request, f.fileId, f.revisionId),
	).toEqual({ sales: { total: 91 } })
	const sourceGrant = await grant(source)
	expect(
		await readPresentationLiveData(env, request, f.fileId, f.revisionId),
	).toEqual({ sales: { total: 91 } })
	await env.APP_DB.batch([
		env.APP_DB.prepare('DELETE FROM grants WHERE id = ?').bind(sourceGrant),
		env.APP_DB.prepare(
			'UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?',
		).bind(f.ownerId),
	])
	expect(
		await readPresentationLiveData(env, request, f.fileId, f.revisionId),
	).toEqual({})
})

type RoomInternals = {
	resolveAccess: (...args: Array<unknown>) => Promise<unknown>
	broadcastPresence: () => Promise<void>
}
async function openSockets(
	f: Awaited<ReturnType<typeof fixture>>,
	count: number,
	session = { issuedAt: Date.now(), expiresAt: Date.now() + 10 * 60_000 },
) {
	return Promise.all(
		Array.from({ length: count }, async () => {
			const sessionId = crypto.randomUUID()
			const socket = (
				await f.room.openSession(f.request, f.fileId, sessionId, session)
			).webSocket!
			socket.accept()
			const closed = new Promise<number>((resolve) =>
				socket.addEventListener('close', (event) => resolve(event.code), {
					once: true,
				}),
			)
			return { sessionId, socket, closed }
		}),
	)
}

test('a broadcast resolves access once per session and still closes revoked sockets', async () => {
	const f = await fixture()
	const sockets = await openSockets(f, 3)
	try {
		await runInDurableObject(f.stub, async (instance: FileRoom) => {
			const room = instance as unknown as RoomInternals
			const resolveAccess = vi.spyOn(room, 'resolveAccess')
			try {
				await room.broadcastPresence()
				expect(resolveAccess).toHaveBeenCalledTimes(1)
				await room.broadcastPresence()
				expect(resolveAccess).toHaveBeenCalledTimes(2)
			} finally {
				resolveAccess.mockRestore()
			}
		})
		await env.APP_DB.prepare(
			'UPDATE users SET suspended_at = CURRENT_TIMESTAMP WHERE stable_user_id = ?',
		)
			.bind(f.personId)
			.run()
		await runInDurableObject(f.stub, async (instance: FileRoom) => {
			await (instance as unknown as RoomInternals).broadcastPresence()
		})
		expect(await Promise.all(sockets.map((s) => s.closed))).toEqual([
			4003, 4003, 4003,
		])
	} finally {
		for (const { socket } of sockets) socket.close()
	}
})

test('a broadcast looks up each person once instead of once per session', async () => {
	const f = await fixture()
	// Distinct issuedAt values give each socket its own session key, so the
	// per-session cache alone cannot dedupe them.
	const sockets = (
		await Promise.all(
			[0, 1, 2].map((offset) =>
				openSockets(f, 1, {
					issuedAt: Date.now() - offset * 1000,
					expiresAt: Date.now() + 10 * 60_000,
				}),
			),
		)
	).flat()
	try {
		await runInDurableObject(f.stub, async (instance: FileRoom) => {
			const room = instance as unknown as RoomInternals & { env: Env }
			const prepare = vi.spyOn(room.env.APP_DB, 'prepare')
			const bindings = room.env as AppEnv
			const localDev = bindings.WRANGLER_IS_LOCAL_DEV
			try {
				// Exercise the D1-backed flag lookup rather than the local override.
				bindings.WRANGLER_IS_LOCAL_DEV = 'false'
				await room.broadcastPresence()
				const sql = prepare.mock.calls.map(([query]) => String(query))
				expect(
					sql.filter((query) =>
						query.includes('FROM users WHERE stable_user_id IN'),
					),
				).toHaveLength(1)
				expect(
					sql.filter((query) =>
						query.includes('SELECT id FROM users WHERE stable_user_id ='),
					),
				).toHaveLength(1)
				expect(
					sql.filter((query) =>
						query.includes(
							'SELECT o.id AS org_id, o.slug AS org_slug, m.role AS role',
						),
					),
				).toHaveLength(1)
			} finally {
				bindings.WRANGLER_IS_LOCAL_DEV = localDev
				prepare.mockRestore()
			}
		})
	} finally {
		for (const { socket } of sockets) socket.close()
	}
})

test('a password change invalidates only room sessions issued before it', async () => {
	const f = await fixture()
	const now = Date.now()
	const expiresAt = now + 10 * 60_000
	const [old] = await openSockets(f, 1, { issuedAt: now - 2000, expiresAt })
	const [fresh] = await openSockets(f, 1, { issuedAt: now, expiresAt })
	try {
		await env.APP_DB.prepare(
			'UPDATE users SET password_changed_at = ? WHERE stable_user_id = ?',
		)
			.bind(new Date(now - 1000).toISOString(), f.personId)
			.run()
		await runInDurableObject(f.stub, async (instance: FileRoom, ctx) => {
			const target = ctx
				.getWebSockets()
				.find(
					(ws) =>
						ws.deserializeAttachment().presence.sessionId === fresh!.sessionId,
				)!
			await (instance as unknown as RoomInternals).broadcastPresence()
			expect(target.readyState).toBe(WebSocket.OPEN)
		})
		expect(await old!.closed).toBe(4003)
	} finally {
		old!.socket.close()
		fresh!.socket.close()
	}
})

test('a shared session lookup still closes an expired socket with 4000', async () => {
	const f = await fixture()
	const [expired, live] = await openSockets(f, 2)
	let liveClosed: number | null = null
	void live!.closed.then((code) => (liveClosed = code))
	const presence = new Promise<void>((resolve) =>
		live!.socket.addEventListener('message', (event) => {
			if (
				(JSON.parse(String(event.data)) as { type: string }).type === 'presence'
			)
				resolve()
		}),
	)
	try {
		await runInDurableObject(f.stub, async (instance: FileRoom, ctx) => {
			const target = ctx
				.getWebSockets()
				.find(
					(ws) =>
						ws.deserializeAttachment().presence.sessionId ===
						expired!.sessionId,
				)!
			const attachment = target.deserializeAttachment()
			attachment.session.expiresAt = Date.now() - 1
			target.serializeAttachment(attachment)
			await (instance as unknown as RoomInternals).broadcastPresence()
		})
		expect(await expired!.closed).toBe(4000)
		await presence
		expect(liveClosed).toBeNull()
	} finally {
		expired!.socket.close()
		live!.socket.close()
	}
})

async function liveSocket(f: Awaited<ReturnType<typeof fixture>>) {
	const socket = (
		await f.room.openSession(f.request, f.fileId, crypto.randomUUID())
	).webSocket!
	socket.accept()
	const messages: Array<RoomServerMessage> = []
	const waiters: Array<() => void> = []
	socket.addEventListener('message', (event) => {
		messages.push(JSON.parse(event.data as string) as RoomServerMessage)
		for (const wake of waiters.splice(0)) wake()
	})
	async function next<T extends RoomServerMessage['type']>(type: T) {
		for (;;) {
			const index = messages.findIndex((m) => m.type === type)
			if (index >= 0)
				return messages.splice(index, 1)[0] as Extract<
					RoomServerMessage,
					{ type: T }
				>
			await new Promise<void>((resolve) => waiters.push(resolve))
		}
	}
	const { snapshot } = await next('snapshot')
	const doc = new Y.Doc()
	Y.applyUpdate(doc, decodeCollaborationBytes(snapshot.state))
	return { socket, next, messages, doc }
}

test('live socket edits relay without per-keystroke D1 or RPC round trips and survive losing the live document', async () => {
	const f = await fixture()
	const typist = await liveSocket(f),
		reader = await liveSocket(f)
	const outgoing: Array<Uint8Array> = []
	typist.doc.on('update', (update: Uint8Array) => outgoing.push(update))
	const type = async (text: string, operationId = crypto.randomUUID()) => {
		const content = typist.doc.getText('content')
		content.insert(content.length, text)
		const update = encodeCollaborationBytes(outgoing.shift()!)
		typist.socket.send(JSON.stringify({ type: 'update', operationId, update }))
		typist.socket.send(JSON.stringify({ type: 'presence', state: 'editing' }))
		const [relayed, ack] = await Promise.all([
			reader.next('update'),
			typist.next('ack'),
		])
		Y.applyUpdate(reader.doc, decodeCollaborationBytes(relayed.update))
		return { operationId, update, ack }
	}
	const warmupAt = Date.now()
	await type(' ')
	const counts = { d1: 0, rpc: 0 }
	const restore: Array<() => void> = []
	const startedAt = Date.now()
	await runInDurableObject(f.stub, async (instance: FileRoom) => {
		const bindings = (instance as unknown as { env: Env }).env
		const prepare = bindings.APP_DB.prepare.bind(bindings.APP_DB)
		const spy = vi
			.spyOn(bindings.APP_DB, 'prepare')
			.mockImplementation((query: string) => {
				counts.d1++
				return prepare(query)
			})
		restore.push(() => spy.mockRestore())
		for (const name of ['FILE_STORE', 'USER_METER'] as const) {
			const namespace = bindings[name] as DurableObjectNamespace
			const get = namespace.get.bind(namespace)
			const spy = vi
				.spyOn(namespace, 'get')
				.mockImplementation((id: DurableObjectId) => {
					counts.rpc++
					return get(id)
				})
			restore.push(() => spy.mockRestore())
		}
	})
	const keystrokes = 40
	let last: Awaited<ReturnType<typeof type>> | undefined
	for (let i = 0; i < keystrokes; i++) last = await type('x')
	for (const undo of restore) undo()
	const endedAt = Date.now()
	const elapsedMs = endedAt - startedAt
	const sinceWarmupMs = endedAt - warmupAt
	// The exact path made 15 D1 queries and 10 RPCs per keystroke. The live
	// path reuses access and the write lease; only the debounced commit,
	// lease renewal, and access refresh touch D1 or other objects on
	// wall-clock timers, so scale the allowance with elapsed time.
	const maxCommits = Math.floor(elapsedMs / liveRoomTiming.commitMs) + 2
	const maxLeaseRenewals = Math.floor(sinceWarmupMs / liveRoomTiming.leaseMs)
	const maxAccessRefreshes = Math.floor(sinceWarmupMs / liveRoomTiming.accessMs)
	const maxD1 = maxCommits * 4 + maxLeaseRenewals * 4 + maxAccessRefreshes * 20
	const maxRpc = maxCommits * 3 + maxLeaseRenewals * 2 + maxAccessRefreshes * 4
	expect(counts.d1).toBeLessThanOrEqual(maxD1)
	expect(counts.rpc).toBeLessThanOrEqual(maxRpc)
	const expected = 'Hello team ' + 'x'.repeat(keystrokes)
	expect(reader.doc.getText('content').toString()).toBe(expected)

	// Live edits were appended to the log, not rewritten into the room record.
	await runInDurableObject(f.stub, async (instance: FileRoom) => {
		const storage = (instance as unknown as { ctx: DurableObjectState }).ctx
			.storage
		expect((await storage.list({ prefix: 'room-log:' })).size).toBeGreaterThan(
			0,
		)
	})

	// A retried operation is acknowledged once and not applied again; a reused
	// operation id with different content is refused.
	typist.socket.send(
		JSON.stringify({
			type: 'update',
			operationId: last!.operationId,
			update: last!.update,
		}),
	)
	expect((await typist.next('ack')).sequence).toBe(last!.ack.sequence)
	typist.socket.send(
		JSON.stringify({
			type: 'update',
			operationId: last!.operationId,
			update: encodeCollaborationBytes(Y.encodeStateAsUpdate(typist.doc)),
		}),
	)
	expect((await typist.next('error')).message).toBe(
		'Operation id was already used.',
	)

	// Simulate eviction: the next reader must rebuild from storage alone.
	await runInDurableObject(f.stub, async (instance: FileRoom) => {
		;(instance as unknown as { invalidateLive(): void }).invalidateLive()
	})
	const late = await liveSocket(f)
	expect(late.doc.getText('content').toString()).toBe(expected)
	expect((await f.room.read(f.request, f.fileId)).content).toBe(expected)
	await runInDurableObject(f.stub, async (instance: FileRoom) => {
		await instance.checkpoint()
		const storage = (instance as unknown as { ctx: DurableObjectState }).ctx
			.storage
		expect((await storage.list({ prefix: 'room-log:' })).size).toBe(0)
	})
	expect((await f.store.read(f.ownerId, f.fileId)).content).toBe(expected)
	for (const s of [typist, reader, late]) s.socket.close()
})

test('an oversized replacement of shared text is a caller error', async () => {
	const f = await fixture()
	const error = await f.room
		.write(
			f.request,
			f.fileId,
			crypto.randomUUID(),
			f.revisionId,
			'x'.repeat(65_537),
		)
		.catch((error: unknown) => error)
	expect(isMcpCallerError(error)).toBe(true)
	expect(error).toMatchObject({
		message: expect.stringContaining('Text files may contain at most 64 KiB.'),
	})
	expect((await f.room.read(f.request, f.fileId)).content).toBe('Hello team')
})

test('a live socket edit that breaks room limits is refused by the exact path', async () => {
	const f = await fixture()
	const typist = await liveSocket(f),
		reader = await liveSocket(f)
	const big = new Y.Doc()
	Y.applyUpdate(big, Y.encodeStateAsUpdate(typist.doc))
	const before = Y.encodeStateVector(big)
	big.getText('content').insert(0, 'y'.repeat(70_000))
	typist.socket.send(
		JSON.stringify({
			type: 'update',
			operationId: crypto.randomUUID(),
			update: encodeCollaborationBytes(Y.encodeStateAsUpdate(big, before)),
		}),
	)
	expect((await typist.next('error')).message).toBe(
		'This shared document is too large.',
	)
	expect(reader.messages.some((m) => m.type === 'update')).toBe(false)
	expect((await f.room.read(f.request, f.fileId)).content).toBe('Hello team')
	for (const s of [typist, reader]) s.socket.close()
})

test('flushForRead skips room binding when clean and checkpoints when dirty', async () => {
	const f = await fixture()
	expect(await f.room.flushForRead(f.request, f.fileId)).toBe(false)
	const stub = env.FILE_ROOM.get(
		env.FILE_ROOM.idFromName(`${f.ownerId}:file:${f.fileId}:v1`),
	)
	await runInDurableObject(stub, async (_instance, { storage }) => {
		expect(await storage.get('room')).toBeUndefined()
	})
	const typist = await liveSocket(f)
	const before = Y.encodeStateVector(typist.doc)
	typist.doc.getText('content').insert(0, 'Hi ')
	typist.socket.send(
		JSON.stringify({
			type: 'update',
			operationId: crypto.randomUUID(),
			update: encodeCollaborationBytes(
				Y.encodeStateAsUpdate(typist.doc, before),
			),
		}),
	)
	await typist.next('ack')
	expect(await f.room.flushForRead(f.request, f.fileId)).toBe(true)
	expect((await f.store.read(f.ownerId, f.fileId)).content).toBe(
		'Hi Hello team',
	)
	expect(await f.room.flushForRead(f.request, f.fileId)).toBe(false)
	typist.socket.close()
})

const flagPersonRead = 'SELECT id FROM users WHERE stable_user_id ='
const flagValueRead = 'FROM feature_flags'
/**
 * Calls `before` with the SQL or `store.<method>` of every outside read the
 * room starts, and turns Files on through its stored flag so that read runs.
 */
async function withRoomReads<T>(
	f: Awaited<ReturnType<typeof fixture>>,
	before: (read: string) => Promise<void> | void,
	run: (room: FileRoom) => Promise<T>,
) {
	await setFeatureFlagOrgOverride(env.APP_DB, {
		key: 'files-workspace',
		orgId: f.ownerId,
		enabled: true,
		updatedByStableUserId: null,
	})
	return runInDurableObject(f.stub, async (instance: FileRoom) => {
		const { env: roomEnv } = instance as unknown as { env: Env }
		const { APP_DB: db, FILE_STORE: stores } = roomEnv
		const bindings = roomEnv as AppEnv
		const localDev = bindings.WRANGLER_IS_LOCAL_DEV
		const sources = new WeakMap<object, [D1PreparedStatement, string]>()
		const statement = (
			source: D1PreparedStatement,
			sql: string,
		): D1PreparedStatement => {
			const watched = {
				bind: (...values: Array<unknown>) =>
					statement(source.bind(...values), sql),
				first: async () => (await before(sql), source.first()),
				all: async () => (await before(sql), source.all()),
				run: async () => (await before(sql), source.run()),
			} as unknown as D1PreparedStatement
			sources.set(watched, [source, sql])
			return watched
		}
		const prepareSource = db.prepare.bind(db),
			batchSource = db.batch.bind(db),
			getSource = stores.get.bind(stores)
		const prepare = vi
			.spyOn(db, 'prepare')
			.mockImplementation((sql) => statement(prepareSource(sql), sql))
		const batch = vi
			.spyOn(db, 'batch')
			.mockImplementation(async (statements) => {
				const real = statements.map((item) => sources.get(item)!)
				await before(real.map(([, sql]) => sql).join(';'))
				return batchSource(real.map(([source]) => source))
			})
		const get = vi.spyOn(stores, 'get').mockImplementation((id) => {
			const store = getSource(id) as unknown as Record<
				string,
				(...args: Array<unknown>) => Promise<unknown>
			>
			return new Proxy(store, {
				get:
					(_target, method: string) =>
					async (...args: Array<unknown>) => {
						await before(`store.${method}`)
						return store[method]!(...args)
					},
			}) as unknown as ReturnType<typeof stores.get>
		})
		bindings.WRANGLER_IS_LOCAL_DEV = 'false'
		try {
			return await run(instance)
		} finally {
			bindings.WRANGLER_IS_LOCAL_DEV = localDev
			for (const spy of [prepare, batch, get]) spy.mockRestore()
		}
	})
}

async function addMember(f: Awaited<ReturnType<typeof fixture>>) {
	const userId = personIdFromStored(`user_${crypto.randomUUID()}`)
	const username = `member-${crypto.randomUUID().slice(0, 8)}`
	await env.APP_DB.prepare(
		"INSERT INTO users (stable_user_id,username,email,password_hash,email_verified_at) VALUES (?,?,?,'test',CURRENT_TIMESTAMP)",
	)
		.bind(userId, username, `${username}@example.com`)
		.run()
	await env.APP_DB.prepare(
		"INSERT INTO org_memberships (org_id,user_id,role,created_at) VALUES (?,?,'member',CURRENT_TIMESTAMP)",
	)
		.bind(f.ownerId, userId)
		.run()
	return deriveRequestContext({
		user: {
			userId,
			username,
			personalOrgId: ownerIdFromStored(String(userId)),
		},
		source: { kind: 'session' },
		orgBinding: { org: f.request.org, role: 'member' },
	})
}

test('an open room starts the flag read beside permissions and ancestry, and never reads the file twice', async () => {
	const f = await fixture()
	await f.room.read(f.request, f.fileId)
	const member = await addMember(f)
	for (const [request, expected] of [
		[f.request, ['flag', 'ancestors']],
		[member, ['flag', 'ancestors', 'permissions']],
	] as const) {
		const started: Array<string> = []
		const overlapped = Promise.withResolvers<void>()
		await withRoomReads(
			f,
			async (sql) => {
				const read = sql.includes(flagPersonRead)
					? 'flag'
					: sql.includes('access_epoch')
						? 'permissions'
						: sql.replace('store.', '')
				started.push(read)
				if ((expected as ReadonlyArray<string>).includes(read))
					await overlapped.promise
			},
			async (room) => {
				const result = room.read(request, f.fileId)
				try {
					// Every held read has to start while the others are unanswered.
					await vi.waitFor(() =>
						expect(started).toEqual(expect.arrayContaining([...expected])),
					)
				} finally {
					overlapped.resolve()
				}
				expect((await result).content).toBe('Hello team')
			},
		)
		expect(started).not.toContain('metadata')
	}
})

test('an open room notices a rename, a move, trash and lost membership on the next operation', async () => {
	const f = await fixture()
	const member = await addMember(f)
	const folderId = crypto.randomUUID()
	await f.store.write({
		ownerId: f.ownerId,
		fileId: folderId,
		writeId: crypto.randomUUID(),
		baseRevisionId: null,
		content: '',
		actorId: f.personId,
		profileId: null,
		author: 'Owner',
		maxBytes: 1_000_000,
		create: { name: 'Folder', mediaType: 'application/vnd.kody.directory' },
	})
	const manage = async (
		change:
			| { action: 'rename'; name: string }
			| { action: 'move'; parentId: string }
			| { action: 'trash' | 'restore' },
	) => {
		const file = await f.store.metadata(f.ownerId, f.fileId)
		await f.store.manage({
			ownerId: f.ownerId,
			fileId: f.fileId,
			operationId: crypto.randomUUID(),
			expectedVersion: file!.metadataVersion ?? 0,
			allowedIds: [f.fileId, folderId],
			writableParents: [folderId],
			canCreate: true,
			...change,
		})
	}
	const read = () => f.room.read(member, f.fileId)
	const refusal = () =>
		runInDurableObject(f.stub, (room: FileRoom) =>
			room.read(member, f.fileId).then(
				() => null,
				(error: Error) => error.message,
			),
		)
	expect(await read()).toMatchObject({ name: 'Notes.md' })
	await manage({ action: 'rename', name: 'Plan.md' })
	expect(await read()).toMatchObject({ name: 'Plan.md' })
	await manage({ action: 'move', parentId: folderId })
	expect(await read()).toMatchObject({ parentId: folderId })
	await manage({ action: 'trash' })
	expect(await refusal()).toBe('File access was revoked.')
	await manage({ action: 'restore' })
	expect(await read()).toMatchObject({ content: 'Hello team' })
	await env.APP_DB.prepare(
		'UPDATE org_memberships SET deleted_at = CURRENT_TIMESTAMP WHERE org_id = ? AND user_id = ?',
	)
		.bind(f.ownerId, member.actor!.userId)
		.run()
	expect(await refusal()).toBe('File access was revoked.')
})

test('a first open pairs content with its own revision when the file changes after the access check', async () => {
	const f = await fixture()
	const revisionId = crypto.randomUUID()
	let changed = false
	const opened = await withRoomReads(
		f,
		async (read) => {
			if (changed || !['store.metadata', 'store.read'].includes(read)) return
			changed = true
			// The room cannot use a store connection opened outside it.
			await fileStoreRpc(env, f.ownerId).write({
				ownerId: f.ownerId,
				fileId: f.fileId,
				writeId: revisionId,
				baseRevisionId: f.revisionId,
				content: 'Changed while opening',
				actorId: f.personId,
				profileId: null,
				author: 'Owner',
				maxBytes: 1_000_000,
			})
		},
		(room) => room.read(f.request, f.fileId),
	)
	expect(opened).toMatchObject({
		headVersion: revisionId,
		content: 'Changed while opening',
	})
})

test('a failed flag read refuses or limits a room operation without hiding a file error', async () => {
	const f = await fixture()
	await f.room.read(f.request, f.fileId)
	const member = await addMember(f)
	const failing = (sql: string) => (read: string) => {
		if (read.includes(sql)) throw new Error('Flag storage failed.')
	}
	// A failed flag value counts as off: owners read only, members lose access.
	await withRoomReads(f, failing(flagValueRead), async (room) => {
		expect((await room.snapshot(f.request, f.fileId)).access).toMatchObject({
			read: true,
			write: false,
			comment: false,
		})
		await expect(room.snapshot(member, f.fileId)).rejects.toThrow(
			'File access was revoked.',
		)
	})
	// A failed person lookup fails the operation.
	await withRoomReads(f, failing(flagPersonRead), async (room) => {
		for (const request of [f.request, member])
			await expect(room.snapshot(request, f.fileId)).rejects.toThrow(
				'Flag storage failed.',
			)
	})
	await withRoomReads(
		f,
		async (read) => {
			if (read.includes(flagPersonRead)) throw new Error('Flag storage failed.')
			if (read !== 'store.ancestors') return
			// The flag and permission reads have already settled when this fails.
			await scheduler.wait(50)
			throw new Error('File storage failed.')
		},
		async (room) => {
			for (const request of [f.request, member])
				await expect(room.snapshot(request, f.fileId)).rejects.toThrow(
					'File storage failed.',
				)
		},
	)
})
