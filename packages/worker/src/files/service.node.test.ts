import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { setFeatureFlagOrgOverride } from '#worker/feature-flags/service.ts'
import { resolvePublicFileScope } from './public-links.ts'
import { filesDomain } from '#mcp/capabilities/files/domain.ts'
import type { FileMetadata } from '#universal/files.ts'
import { inviteCreateCapability } from '#mcp/capabilities/access/invites.ts'
import { fileInvitationOffer, acceptFileInvitation } from './invitations.ts'
import { createProfile, revokeProfile } from '#worker/profiles/service.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { expect, test, vi } from 'vitest'
import * as Effect from 'effect/Effect'
import {
	personIdFromStored,
	ownerIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import {
	createMigratedDb,
	insertTestUser,
} from '#worker/test-support/account-export.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import {
	createTeam,
	softDeleteGrant,
	upsertGrant,
} from '#worker/orgs/access-writes.ts'
import { listResourceCollaborators } from '#worker/orgs/package-collaborators.ts'
import { authorizeGrantTarget } from '#mcp/capabilities/access/shared.ts'
import {
	deleteFile,
	getFile,
	getFileAsset,
	listFileDirectory,
	listFiles,
	writeFile,
	manageFile,
	patchPage,
} from './service.ts'

async function fixture() {
	const { sqlite } = createMigratedDb()
	const db = createD1FromSqlite(sqlite)
	const audit = createTestOrgAuditWriter({ appDb: db })
	const owner = 'a'.repeat(64),
		reader = 'b'.repeat(64)
	insertTestUser(sqlite, { id: 1, username: 'file-owner', stableUserId: owner })
	insertTestUser(sqlite, {
		id: 2,
		username: 'file-reader',
		stableUserId: reader,
	})
	await Effect.runPromise(
		provisionPersonalOrg(db, {
			stableUserId: owner,
			username: 'file-owner',
		}),
	)
	sqlite
		.prepare(
			"INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, 'member', 'now')",
		)
		.run(owner, reader)
	const file = {
		id: crypto.randomUUID(),
		name: 'Private.md',
		mediaType: 'text/markdown' as const,
		revisionId: crypto.randomUUID(),
		revisions: [] as FileMetadata['revisions'],
		createdAt: 'now',
		updatedAt: 'now',
	}
	const hidden = {
		...file,
		id: crypto.randomUUID(),
		name: 'Other private file.md',
	}
	const store = {
		revision: vi.fn(async () => null),
		objectProvider: vi.fn(async () => null),
		storageUsage: vi.fn(async () => ({
			includedBytes: 1048576,
			usedBytes: 0,
			external: false,
		})),
		list: vi.fn(async () => [file, hidden]),
		metadata: vi.fn(
			async (_owner: string, _id: string): Promise<FileMetadata> => file,
		),
		read: vi.fn(async () => ({ ...file, content: 'private text' })),
		write: vi.fn(async (input) => ({
			ok: true as const,
			file: { ...file, id: input.fileId, content: input.content },
		})),
		remove: vi.fn(async () => true),
	}
	const env = {
		APP_DB: db,
		AUDIT_DB: audit.db,
		SENTRY_ENVIRONMENT: 'test',
		FILES_INCLUDED_BYTES: '1048576',
		...createInMemoryUserMeterEnv().env,
		FILE_STORE: { idFromName: (name: string) => name, get: () => store },
	} as unknown as Env
	const context = (
		person = reader,
		role: 'owner' | 'member' | null = 'member',
	) =>
		({
			env,
			callerContext: createMcpCallerContext({
				baseUrl: 'http://localhost',
				source: { kind: 'session' },
				user: {
					userId: personIdFromStored(person),
					username: person === owner ? 'file-owner' : 'file-reader',
					email:
						person === owner
							? 'file-owner@example.com'
							: 'file-reader@example.com',
					displayName: 'Files test',
				},
				orgBinding: {
					org: { id: ownerIdFromStored(owner), slug: 'file-owner' },
					role,
				},
			}),
		}) satisfies CapabilityContext
	const grant = (
		resourceType: 'file' | 'org',
		resourceId: string,
		permissions: Parameters<typeof upsertGrant>[0]['permissions'],
	) =>
		upsertGrant({
			db,
			orgId: owner,
			resourceType,
			resourceId,
			subject: { type: 'user', id: reader },
			preset: null,
			permissions,
			createdByUserId: owner,
			audit,
		})
	return {
		sqlite,
		db,
		audit,
		owner,
		reader,
		file,
		hidden,
		store,
		env,
		context,
		grant,
	}
}

test('file collaborator lists use the same team, member, and outside subject model as packages', async () => {
	const f = await fixture()
	try {
		const team = await Effect.runPromise(
			createTeam({
				db: f.db,
				orgId: f.owner,
				slug: 'writers',
				name: 'Writers',
				createdByUserId: f.owner,
				audit: f.audit,
			}),
		)
		const outside = 'c'.repeat(64)
		insertTestUser(f.sqlite, {
			id: 3,
			username: 'outside-reader',
			stableUserId: outside,
		})
		for (const subject of [
			{ type: 'team' as const, id: team.id },
			{ type: 'user' as const, id: outside },
		])
			await Effect.runPromise(
				upsertGrant({
					db: f.db,
					orgId: f.owner,
					resourceType: 'file',
					resourceId: f.file.id,
					subject,
					preset: 'read',
					permissions: null,
					createdByUserId: f.owner,
					audit: f.audit,
				}),
			)
		const result = await Effect.runPromise(
			listResourceCollaborators({
				db: f.db,
				orgId: f.owner,
				resourceType: 'file',
				resourceId: f.file.id,
			}),
		)
		expect(
			result.collaborators.map((person) => [person.kind, person.label]),
		).toEqual([
			['team', 'Writers'],
			['outside', '@outside-reader'],
		])
		expect(result.options.teams).toEqual([])
		expect(result.options.members.map((person) => person.userId)).toEqual([
			f.reader,
		])
	} finally {
		f.sqlite.close()
	}
})

test('grant management cannot bypass a restricted ancestor through a direct child grant', async () => {
	const f = await fixture()
	try {
		const parent = { ...f.hidden, accessMode: 'restricted' as const }
		const child = { ...f.file, parentId: parent.id }
		f.store.metadata.mockImplementation(async (_owner, id) =>
			id === parent.id ? parent : child,
		)
		await Effect.runPromise(f.grant('file', parent.id, ['file:read']))
		await Effect.runPromise(
			f.grant('file', child.id, ['file:read', 'file:manage_access']),
		)
		await expect(
			Effect.runPromise(authorizeGrantTarget(f.context(), 'file', child.id)),
		).rejects.toThrow('access management')
		await Effect.runPromise(
			f.grant('file', parent.id, ['file:read', 'file:manage_access']),
		)
		await expect(
			Effect.runPromise(authorizeGrantTarget(f.context(), 'file', child.id)),
		).resolves.toMatchObject({ family: 'file' })
	} finally {
		f.sqlite.close()
	}
})

test('file reads are filtered, and a read grant never permits writing or deleting', async () => {
	const f = await fixture()
	expect(await runEdge(listFiles(f.context()))).toMatchObject({
		files: [],
		storage: { usedBytes: null },
	})
	await expect(runEdge(getFile(f.context(), f.file.id))).rejects.toThrow()
	expect(f.store.read).not.toHaveBeenCalled()
	await Effect.runPromise(f.grant('file', f.file.id, ['file:read']))
	expect((await runEdge(listFiles(f.context()))).storage.usedBytes).toBeNull()
	expect(
		(await runEdge(listFiles(f.context()))).files.map((file) => file.id),
	).toEqual([f.file.id])
	expect(await runEdge(getFile(f.context(), f.file.id))).toMatchObject({
		file: { content: 'private text' },
		access: { write: false, delete: false },
	})
	await expect(
		runEdge(
			writeFile(f.context(), {
				file_id: f.file.id,
				write_id: crypto.randomUUID(),
				base_revision_id: f.file.revisionId,
				content: 'unauthorized',
			}),
		),
	).rejects.toThrow()
	await expect(runEdge(deleteFile(f.context(), f.file.id))).rejects.toThrow()
	for (const action of ['rename', 'move', 'trash', 'restore'] as const) {
		await expect(
			runEdge(
				manageFile(f.context(), {
					file_id: f.file.id,
					operation_id: crypto.randomUUID(),
					expected_version: 0,
					action,
					name: 'No access',
					parent_id: null,
				}),
			),
		).rejects.toThrow()
	}
	await expect(
		runEdge(
			patchPage(f.context(), {
				file_id: f.file.id,
				write_id: crypto.randomUUID(),
				base_revision_id: f.file.revisionId,
				operations: [{ kind: 'remove', block_id: crypto.randomUUID() }],
			}),
		),
	).rejects.toThrow()
	expect(f.store.write).not.toHaveBeenCalled()
	expect(f.store.remove).not.toHaveBeenCalled()
	f.sqlite.close()
})

test('a member with explicit create permission receives access only to their new file', async () => {
	const f = await fixture()
	await Effect.runPromise(f.grant('org', f.owner, ['file:create']))
	const id = crypto.randomUUID()
	await runEdge(
		writeFile(f.context(), {
			file_id: id,
			write_id: crypto.randomUUID(),
			name: 'Mine.md',
			media_type: 'text/markdown',
			content: 'hello',
		}),
	)
	const grants = f.sqlite
		.prepare(
			"SELECT resource_id FROM grants WHERE subject_id = ? AND resource_type = 'file' AND deleted_at IS NULL",
		)
		.all(f.reader)
	expect(grants).toEqual([{ resource_id: id }])
	expect(f.store.write).toHaveBeenCalledWith(
		expect.objectContaining({
			ownerId: f.owner,
			actorId: f.reader,
			fileId: id,
			maxBytes: 1048576,
		}),
	)
	await expect(runEdge(getFile(f.context(), f.hidden.id))).rejects.toThrow()
	f.sqlite.close()
})

test('a scoped profile intersects its owner permissions and stops working after revocation', async () => {
	const f = await fixture()
	const ownerContext = f.context(f.owner, 'owner')
	const caller = {
		env: f.env,
		request: ownerContext.callerContext.request!,
		orgId: f.owner,
		actor: { userId: f.owner, profileId: null, isOwner: true },
		holds: () => true,
	}
	const profile = await Effect.runPromise(
		createProfile(caller, {
			name: 'file-reviewer',
			grants: [
				{
					resourceType: 'file',
					resourceId: f.file.id,
					permissions: ['file:read'],
				},
			],
		}),
	)
	const scoped = () => ({
		env: f.env,
		callerContext: createMcpCallerContext({
			baseUrl: 'http://localhost',
			source: { kind: 'session' },
			user: ownerContext.callerContext.user,
			orgBinding: {
				org: { id: ownerIdFromStored(f.owner), slug: 'file-owner' },
				role: 'owner',
			},
			profileId: profile.id,
		}),
	})
	expect(
		(await runEdge(listFiles(scoped()))).files.map((file) => file.id),
	).toEqual([f.file.id])
	await expect(
		runEdge(
			writeFile(scoped(), {
				file_id: f.file.id,
				write_id: crypto.randomUUID(),
				base_revision_id: f.file.revisionId,
				content: 'no access',
			}),
		),
	).rejects.toThrow()
	expect(f.store.write).not.toHaveBeenCalled()
	await Effect.runPromise(revokeProfile(caller, { profileId: profile.id }))
	await expect(runEdge(getFile(scoped(), f.file.id))).rejects.toThrow()
	f.sqlite.close()
})

test('retrying a profile create does not restore a revoked file grant', async () => {
	const f = await fixture()
	const ownerContext = f.context(f.owner, 'owner')
	const caller = {
		env: f.env,
		request: ownerContext.callerContext.request!,
		orgId: f.owner,
		actor: { userId: f.owner, profileId: null, isOwner: true },
		holds: () => true,
	}
	const profile = await Effect.runPromise(
		createProfile(caller, {
			name: 'file-creator',
			grants: [
				{
					resourceType: 'org',
					resourceId: f.owner,
					permissions: ['file:create'],
				},
			],
		}),
	)
	const scoped = () => ({
		env: f.env,
		callerContext: createMcpCallerContext({
			baseUrl: 'http://localhost',
			source: { kind: 'session' },
			user: ownerContext.callerContext.user,
			orgBinding: {
				org: { id: ownerIdFromStored(f.owner), slug: 'file-owner' },
				role: 'owner',
			},
			profileId: profile.id,
		}),
	})
	const input = {
		file_id: crypto.randomUUID(),
		write_id: crypto.randomUUID(),
		name: 'Created.md',
		media_type: 'text/markdown' as const,
		content: 'hello',
	}
	await runEdge(writeFile(scoped(), input))
	const grant = f.sqlite
		.prepare(
			'SELECT id FROM grants WHERE subject_id = ? AND resource_id = ? AND deleted_at IS NULL',
		)
		.get(profile.id, input.file_id) as { id: string }
	expect(grant).toBeTruthy()
	await Effect.runPromise(
		softDeleteGrant({
			db: f.db,
			orgId: f.owner,
			grantId: grant.id,
			audit: createTestOrgAuditWriter({
				appDb: f.db,
				db: f.env.AUDIT_DB,
				actorUserId: f.owner,
			}),
		}),
	)
	await runEdge(writeFile(scoped(), input))
	expect(
		f.sqlite
			.prepare(
				'SELECT COUNT(*) AS n FROM grants WHERE subject_id = ? AND resource_id = ? AND deleted_at IS NULL',
			)
			.get(profile.id, input.file_id),
	).toEqual({ n: 0 })
	await expect(runEdge(getFile(scoped(), input.file_id))).rejects.toThrow()
	f.sqlite.close()
})

test('a file invitation is visible only to its recipient and accepts into file access', async () => {
	const f = await fixture()
	const created = await Effect.runPromise(
		inviteCreateCapability.handler(
			{
				kind: 'grant',
				resource_type: 'file',
				resource_id: f.file.id,
				email: 'file-reader@example.com',
				preset: 'read',
			},
			f.context(f.owner, 'owner'),
		),
	)
	f.store.metadata.mockClear()
	expect(
		(
			await Effect.runPromise(
				fileInvitationOffer(f.context(f.owner, 'owner'), created.token),
			)
		).ok,
	).toBe(false)
	expect(f.store.metadata).not.toHaveBeenCalled()
	const offer = await Effect.runPromise(
		fileInvitationOffer(f.context(), created.token),
	)
	expect(offer).toMatchObject({ ok: true, name: f.file.name, accepted: false })
	await Effect.runPromise(acceptFileInvitation(f.context(), created.token))
	expect(await runEdge(getFile(f.context(), f.file.id))).toMatchObject({
		access: { write: false, delete: false },
	})
	expect(
		await Effect.runPromise(fileInvitationOffer(f.context(), created.token)),
	).toMatchObject({
		ok: true,
		accepted: true,
	})
	f.sqlite.close()
})

test('binary previews enforce grants without loading file contents', async () => {
	const f = await fixture()
	f.store.metadata.mockResolvedValue({
		...f.file,
		mediaType: 'image/png',
		encoding: 'base64',
	})
	const preview = (revisionId?: string) =>
		runEdge(getFile(f.context(), f.file.id, revisionId, { streamBinary: true }))
	await expect(preview()).rejects.toThrow()
	expect(f.store.metadata).not.toHaveBeenCalled()
	await Effect.runPromise(f.grant('file', f.file.id, ['file:read']))
	expect(await preview()).toMatchObject({
		file: { id: f.file.id, content: '' },
		access: { write: false, delete: false },
	})
	expect(f.store.read).not.toHaveBeenCalled()
	await expect(preview(crypto.randomUUID())).rejects.toThrow(
		'File revision not found',
	)
})

test('private range reads authorize once, use the owning namespace, and do not decode file bodies', async () => {
	const f = await fixture()
	f.file.revisions.push({
		id: f.file.revisionId,
		bytes: 100,
		sha256: 'hash',
		createdAt: 'now',
		author: 'Owner',
	})
	const read = vi.fn(async () => ({ body: new Response('0123456789').body }))
	Object.assign(f.env, { FILE_BLOBS: { get: read } })
	await expect(
		runEdge(getFileAsset(f.context(), f.file.id, undefined, 'bytes=10-19')),
	).rejects.toThrow()
	expect(read).not.toHaveBeenCalled()
	await Effect.runPromise(f.grant('file', f.file.id, ['file:read']))
	f.store.metadata.mockClear()
	const asset = await runEdge(
		getFileAsset(f.context(), f.file.id, undefined, 'bytes=10-19'),
	)
	expect(asset.range).toEqual({ offset: 10, length: 10 })
	expect(read).toHaveBeenCalledWith(
		`files:v1/${f.owner}/${f.file.id}/${f.file.revisionId}`,
		{ range: { offset: 10, length: 10 } },
	)
	expect(f.store.metadata).toHaveBeenCalledTimes(1)
	expect(f.store.read).not.toHaveBeenCalled()
	read.mockClear()
	const head = await runEdge(
		getFileAsset(f.context(), f.file.id, undefined, null, true),
	)
	expect(head.object).toBeNull()
	expect(read).not.toHaveBeenCalled()
	const invalid = await runEdge(
		getFileAsset(f.context(), f.file.id, undefined, 'bytes=100-'),
	)
	expect(invalid.range).toBe(false)
	expect(read).not.toHaveBeenCalled()
})

test('an org opt-out suspends public links without replacing their tokens', async () => {
	const f = await fixture()
	Object.assign(f.store, { publicLinkMatches: vi.fn(async () => true) })
	const openLink = () =>
		runEdge(
			resolvePublicFileScope(f.env, 'file-owner', f.file.id, 'a'.repeat(64)),
		)
	const setRollout = (enabled: boolean) =>
		setFeatureFlagOrgOverride(f.db, {
			key: 'files-workspace',
			orgId: f.owner,
			enabled,
			updatedByStableUserId: null,
		})
	const setGlobal = (enabled: boolean, percent: number | null) =>
		f.db
			.prepare(
				`INSERT INTO feature_flags (key, enabled, rollout_percent, audience)
			 VALUES ('files-workspace', ?, ?, 'everyone')
			 ON CONFLICT(key) DO UPDATE SET enabled = excluded.enabled,
			   rollout_percent = excluded.rollout_percent`,
			)
			.bind(Number(enabled), percent)
			.run()
	await expect(openLink()).rejects.toThrow('Shared file unavailable.')
	await setGlobal(true, 100)
	await expect(openLink()).resolves.toMatchObject({ file: { id: f.file.id } })
	await setGlobal(true, 0)
	await expect(openLink()).rejects.toThrow('Shared file unavailable.')
	await setGlobal(false, null)
	await expect(openLink()).rejects.toThrow('Shared file unavailable.')
	await Effect.runPromise(setRollout(true))
	await expect(openLink()).resolves.toMatchObject({ file: { id: f.file.id } })
	await Effect.runPromise(setRollout(false))
	await expect(openLink()).rejects.toThrow('Shared file unavailable.')
	await Effect.runPromise(setRollout(true))
	await expect(openLink()).resolves.toMatchObject({ file: { id: f.file.id } })
	f.sqlite.close()
})

test('folder contributors can create inside their folder without root creation access', async () => {
	const f = await fixture()
	const folder = {
		...f.file,
		mediaType: 'application/vnd.kody.directory' as const,
	}
	f.store.metadata.mockImplementation(async (_owner, id) =>
		id === folder.id ? folder : f.hidden,
	)
	f.store.write.mockImplementation(async (input) => ({
		ok: true,
		file: { ...f.file, id: input.fileId, content: input.content },
	}))
	await Effect.runPromise(
		f.grant('file', folder.id, ['file:read', 'file:write']),
	)
	await Effect.runPromise(f.grant('file', f.hidden.id, ['file:read']))
	f.env.FILES_COLLABORATION_ENABLED = 'true'
	f.env.WRANGLER_IS_LOCAL_DEV = 'true'
	Object.assign(f.env, {
		FILE_ROOM: {
			idFromName: (id: string) => id,
			get: () => ({ noteActivity: async () => {} }),
		},
	})
	const create = filesDomain.capabilities.find(
		(capability) => capability.name === 'fileCreate',
	)!
	const createChild = (parent_id?: string) =>
		create.handler(
			{
				file_id: crypto.randomUUID(),
				write_id: crypto.randomUUID(),
				name: 'Notes.md',
				media_type: 'text/markdown',
				content: 'Draft',
				parent_id,
			},
			f.context(f.reader, null),
		)
	await expect(
		Effect.runPromise(createChild(folder.id)),
	).resolves.toMatchObject({ ok: true })
	await expect(Effect.runPromise(createChild())).rejects.toMatchObject({
		code: 'missing_permission',
		message: expect.stringMatching(/^Missing file:create\. An org Owner /),
	})
	await expect(Effect.runPromise(createChild(f.hidden.id))).rejects.toThrow(
		`Missing file:write on file "${f.hidden.id}". An org Owner can grant it.`,
	)
	await expect(
		Effect.runPromise(createChild(crypto.randomUUID())),
	).rejects.toThrow('Parent page or directory not found.')
	expect(f.store.write).toHaveBeenCalledTimes(1)
	f.sqlite.close()
})

const genericDenial = 'You do not have access to this file operation.'

test('a missing file or ancestor reads as not found, not as a permission denial', async () => {
	const f = await fixture()
	try {
		const orphan = { ...f.file, parentId: crypto.randomUUID() }
		f.store.metadata.mockImplementation(async (_owner, id) =>
			id === orphan.id ? orphan : (null as unknown as FileMetadata),
		)
		await Effect.runPromise(f.grant('file', f.hidden.id, ['file:read']))
		const missing = runEdge(getFile(f.context(), crypto.randomUUID()))
		await expect(missing).rejects.toThrow('File not found.')
		await expect(missing).rejects.not.toThrow(genericDenial)
		await expect(runEdge(getFile(f.context(), orphan.id))).rejects.toThrow(
			'Parent page or directory not found.',
		)
		await expect(
			runEdge(listFileDirectory(f.context(), orphan.id)),
		).rejects.toThrow('Parent page or directory not found.')
		expect(f.store.read).not.toHaveBeenCalled()
	} finally {
		f.sqlite.close()
	}
})

test('file denials surface the authorizer message instead of a generic sentence', async () => {
	const f = await fixture()
	try {
		await expect(
			runEdge(getFile(f.context(), f.file.id)),
		).rejects.toMatchObject({
			name: 'AuthorizationError',
			code: 'missing_permission',
			message: expect.stringMatching(/^Missing file:read\. An org Owner /),
		})
		const directory = { ...f.file, accessMode: 'restricted' as const }
		f.store.metadata.mockResolvedValue(directory)
		await Effect.runPromise(f.grant('org', f.owner, ['file:read']))
		await expect(
			runEdge(listFileDirectory(f.context(), directory.id)),
		).rejects.toThrow(
			`Missing file:read on file "${directory.id}". An org Owner can grant it.`,
		)
		f.store.metadata.mockResolvedValue(f.file)
		await Effect.runPromise(f.grant('file', f.file.id, ['file:read']))
		const write = runEdge(
			writeFile(f.context(), {
				file_id: f.file.id,
				write_id: crypto.randomUUID(),
				base_revision_id: f.file.revisionId,
				content: 'unauthorized',
			}),
		)
		await expect(write).rejects.toThrow(
			`Missing file:write on file "${f.file.id}". An org Owner can grant it.`,
		)
		await expect(write).rejects.not.toThrow(genericDenial)
		await expect(runEdge(deleteFile(f.context(), f.file.id))).rejects.toThrow(
			`Missing file:delete on file "${f.file.id}". An org Owner can grant it.`,
		)
		expect(f.store.write).not.toHaveBeenCalled()
	} finally {
		f.sqlite.close()
	}
})

test('a profile denial names the profile grant the file operation lacks', async () => {
	const f = await fixture()
	try {
		const ownerContext = f.context(f.owner, 'owner')
		const profile = await Effect.runPromise(
			createProfile(
				{
					env: f.env,
					request: ownerContext.callerContext.request!,
					orgId: f.owner,
					actor: { userId: f.owner, profileId: null, isOwner: true },
					holds: () => true,
				},
				{
					name: 'file-reviewer',
					grants: [
						{
							resourceType: 'file',
							resourceId: f.file.id,
							permissions: ['file:read'],
						},
					],
				},
			),
		)
		const scoped = {
			env: f.env,
			callerContext: createMcpCallerContext({
				baseUrl: 'http://localhost',
				source: { kind: 'session' },
				user: ownerContext.callerContext.user,
				orgBinding: {
					org: { id: ownerIdFromStored(f.owner), slug: 'file-owner' },
					role: 'owner',
				},
				profileId: profile.id,
			}),
		}
		await expect(
			runEdge(
				writeFile(scoped, {
					file_id: f.file.id,
					write_id: crypto.randomUUID(),
					base_revision_id: f.file.revisionId,
					content: 'no access',
				}),
			),
		).rejects.toMatchObject({
			code: 'profile_grant',
			message: `Profile "file-reviewer" was not granted file:write on file "${f.file.id}". The person it acts for can grant it with accessGrant (resource_type "file", subject_type "profile", subject_id the profile id).`,
		})
	} finally {
		f.sqlite.close()
	}
})
