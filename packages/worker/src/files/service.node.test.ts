import type { CatalogQuery } from './catalog.ts'
import {
	setFeatureFlagOrgOverride,
	setFeatureFlagUserOverride,
} from '#worker/feature-flags/service.ts'
import {
	changeFilePublicLink,
	fileSharingWorkspaceRequiredMessage,
	mintFileAssetUrl,
	resolvePublicFileScope,
} from './public-links.ts'
import { isMcpCallerError } from '#worker/errors/caller-error.ts'
import { filesDomain } from '#mcp/capabilities/files/domain.ts'
import type { FileMetadata } from '#universal/files.ts'
import {
	workspaceDirectoryMediaType,
	workspacePageMediaType,
	writeWorkspacePage,
} from '#universal/workspace-page.ts'
import { inviteCreateCapability } from '#mcp/capabilities/access/invites.ts'
import { fileInvitationOffer, acceptFileInvitation } from './invitations.ts'
import { createProfile, revokeProfile } from '#worker/profiles/service.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { expect, test, vi } from 'vitest'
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
	readStorageUsage,
	listPageBacklinks,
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
	await provisionPersonalOrg(db, {
		stableUserId: owner,
		username: 'file-owner',
	})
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
		admitAutomation: vi.fn(async () => {}),
		revision: vi.fn(async () => null),
		objectProvider: vi.fn(async () => null),
		storageUsage: vi.fn(async () => ({
			includedBytes: 1048576,
			usedBytes: 0,
			external: false,
		})),
		list: vi.fn(async (): Promise<Array<FileMetadata>> => [file, hidden]),
		catalogPage: vi.fn(
			async (
				_owner: string,
				query: CatalogQuery,
			): Promise<{
				files: Array<FileMetadata>
				context: Array<FileMetadata>
				nextCursor: NonNullable<CatalogQuery['cursor']> | null
			}> => ({
				files: (await store.list()).filter(
					(item) => query.trash === 'include' || !item.trashedAt,
				),
				context: [],
				nextCursor: null,
			}),
		),
		metadata: vi.fn(
			async (_owner: string, _id: string): Promise<FileMetadata> => file,
		),
		read: vi.fn(
			async (
				_owner: string,
				_id: string,
				_revisionId?: string,
			): Promise<FileMetadata & { content: string }> => ({
				...file,
				content: 'private text',
			}),
		),
		write: vi.fn(async (input) => ({
			ok: true as const,
			file: { ...file, id: input.fileId, content: input.content },
		})),
		remove: vi.fn(async () => true),
		pageBacklinks: vi.fn(async () => ({
			sourceIds: [] as Array<string>,
			nextCursor: null as string | null,
		})),
	}
	const env = {
		APP_DB: db,
		AUDIT_DB: audit.db,
		SENTRY_ENVIRONMENT: 'test',
		FILES_INCLUDED_BYTES: '1048576',
		SECRET_STORE_KEY: 'files-local-test',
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
		const team = await createTeam({
			db: f.db,
			orgId: f.owner,
			slug: 'writers',
			name: 'Writers',
			createdByUserId: f.owner,
			audit: f.audit,
		})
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
			await upsertGrant({
				db: f.db,
				orgId: f.owner,
				resourceType: 'file',
				resourceId: f.file.id,
				subject,
				preset: 'read',
				permissions: null,
				createdByUserId: f.owner,
				audit: f.audit,
			})
		const result = await listResourceCollaborators({
			db: f.db,
			orgId: f.owner,
			resourceType: 'file',
			resourceId: f.file.id,
		})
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
		await f.grant('file', parent.id, ['file:read'])
		await f.grant('file', child.id, ['file:read', 'file:manage_access'])
		await expect(
			authorizeGrantTarget(f.context(), 'file', child.id),
		).rejects.toThrow('access management')
		await f.grant('file', parent.id, ['file:read', 'file:manage_access'])
		await expect(
			authorizeGrantTarget(f.context(), 'file', child.id),
		).resolves.toMatchObject({ family: 'file' })
	} finally {
		f.sqlite.close()
	}
})

test('file listing reuses the permission tree and includes trash only on request', async () => {
	const f = await fixture()
	try {
		const trashed = { ...f.file, trashedAt: '2026-12-01T00:00:00.000Z' }
		f.store.list.mockResolvedValue([trashed, f.hidden])
		await f.grant('file', trashed.id, ['file:read'])

		expect((await listFiles(f.context())).files).toEqual([])
		expect(f.store.list).toHaveBeenCalledTimes(1)
		expect(
			(await listFiles(f.context(), true)).files.map((file) => file.id),
		).toEqual([trashed.id])
		expect(f.store.list).toHaveBeenCalledTimes(2)
	} finally {
		f.sqlite.close()
	}
})

test('the storage meter reads no catalog, and hides usage without workspace-wide file access', async () => {
	const f = await fixture()
	try {
		f.store.storageUsage.mockResolvedValue({
			includedBytes: 1048576,
			usedBytes: 4096,
			external: false,
		})
		await expect(readStorageUsage(f.context())).rejects.toThrow(
			'Missing file:read',
		)
		await f.grant('file', f.file.id, ['file:read'])
		await expect(readStorageUsage(f.context())).resolves.toEqual({
			includedBytes: 1048576,
			usedBytes: null,
			external: false,
		})
		expect(
			(await readStorageUsage(f.context(f.owner, 'owner'))).usedBytes,
		).toBe(4096)
		expect(f.store.list).not.toHaveBeenCalled()
	} finally {
		f.sqlite.close()
	}
})

test('file reads are filtered, and a read grant never permits writing or deleting', async () => {
	const f = await fixture()
	expect(await listFiles(f.context())).toMatchObject({
		files: [],
		storage: { usedBytes: null },
	})
	await expect(getFile(f.context(), f.file.id)).rejects.toThrow()
	expect(f.store.read).not.toHaveBeenCalled()
	await f.grant('file', f.file.id, ['file:read'])
	expect((await listFiles(f.context())).storage.usedBytes).toBeNull()
	expect((await listFiles(f.context())).files.map((file) => file.id)).toEqual([
		f.file.id,
	])
	expect(await getFile(f.context(), f.file.id)).toMatchObject({
		file: { content: 'private text' },
		access: { write: false, delete: false },
	})
	await expect(
		writeFile(f.context(), {
			file_id: f.file.id,
			write_id: crypto.randomUUID(),
			base_revision_id: f.file.revisionId,
			content: 'unauthorized',
		}),
	).rejects.toThrow()
	await expect(deleteFile(f.context(), f.file.id)).rejects.toThrow()
	for (const action of ['rename', 'move', 'trash', 'restore'] as const) {
		await expect(
			manageFile(f.context(), {
				file_id: f.file.id,
				operation_id: crypto.randomUUID(),
				expected_version: 0,
				action,
				name: 'No access',
				parent_id: null,
			}),
		).rejects.toThrow()
	}
	await expect(
		patchPage(f.context(), {
			file_id: f.file.id,
			write_id: crypto.randomUUID(),
			base_revision_id: f.file.revisionId,
			operations: [{ kind: 'remove', block_id: crypto.randomUUID() }],
		}),
	).rejects.toThrow()
	expect(f.store.write).not.toHaveBeenCalled()
	expect(f.store.remove).not.toHaveBeenCalled()
	f.sqlite.close()
})

test('a member with explicit create permission receives access only to their new file', async () => {
	const f = await fixture()
	await f.grant('org', f.owner, ['file:create'])
	const id = crypto.randomUUID()
	await writeFile(f.context(), {
		file_id: id,
		write_id: crypto.randomUUID(),
		name: 'Mine.md',
		media_type: 'text/markdown',
		content: 'hello',
	})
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
	await expect(getFile(f.context(), f.hidden.id)).rejects.toThrow()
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
	const profile = await createProfile(caller, {
		name: 'file-reviewer',
		grants: [
			{
				resourceType: 'file',
				resourceId: f.file.id,
				permissions: ['file:read'],
			},
		],
	})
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
	expect((await listFiles(scoped())).files.map((file) => file.id)).toEqual([
		f.file.id,
	])
	await expect(
		writeFile(scoped(), {
			file_id: f.file.id,
			write_id: crypto.randomUUID(),
			base_revision_id: f.file.revisionId,
			content: 'no access',
		}),
	).rejects.toThrow()
	expect(f.store.write).not.toHaveBeenCalled()
	await revokeProfile(caller, { profileId: profile.id })
	await expect(getFile(scoped(), f.file.id)).rejects.toThrow()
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
	const profile = await createProfile(caller, {
		name: 'file-creator',
		grants: [
			{
				resourceType: 'org',
				resourceId: f.owner,
				permissions: ['file:create'],
			},
		],
	})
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
	await writeFile(scoped(), input)
	const grant = f.sqlite
		.prepare(
			'SELECT id FROM grants WHERE subject_id = ? AND resource_id = ? AND deleted_at IS NULL',
		)
		.get(profile.id, input.file_id) as { id: string }
	expect(grant).toBeTruthy()
	await softDeleteGrant({
		db: f.db,
		orgId: f.owner,
		grantId: grant.id,
		audit: createTestOrgAuditWriter({
			appDb: f.db,
			db: f.env.AUDIT_DB,
			actorUserId: f.owner,
		}),
	})
	await writeFile(scoped(), input)
	expect(
		f.sqlite
			.prepare(
				'SELECT COUNT(*) AS n FROM grants WHERE subject_id = ? AND resource_id = ? AND deleted_at IS NULL',
			)
			.get(profile.id, input.file_id),
	).toEqual({ n: 0 })
	await expect(getFile(scoped(), input.file_id)).rejects.toThrow()
	f.sqlite.close()
})

test('a file invitation is visible only to its recipient and accepts into file access', async () => {
	const f = await fixture()
	const created = await inviteCreateCapability.handler(
		{
			kind: 'grant',
			resource_type: 'file',
			resource_id: f.file.id,
			email: 'file-reader@example.com',
			preset: 'read',
		},
		f.context(f.owner, 'owner'),
	)
	f.store.metadata.mockClear()
	expect(
		(await fileInvitationOffer(f.context(f.owner, 'owner'), created.token)).ok,
	).toBe(false)
	expect(f.store.metadata).not.toHaveBeenCalled()
	const offer = await fileInvitationOffer(f.context(), created.token)
	expect(offer).toMatchObject({ ok: true, name: f.file.name, accepted: false })
	await acceptFileInvitation(f.context(), created.token)
	expect(await getFile(f.context(), f.file.id)).toMatchObject({
		access: { write: false, delete: false },
	})
	expect(await fileInvitationOffer(f.context(), created.token)).toMatchObject({
		ok: true,
		accepted: true,
	})
	f.sqlite.close()
})

test('only a read that asks not to be noted reaches the room without noting a view', async () => {
	const f = await fixture()
	await f.grant('file', f.file.id, ['file:read'])
	f.env.FILES_COLLABORATION_ENABLED = 'true'
	f.env.WRANGLER_IS_LOCAL_DEV = 'true'
	const read = vi.fn(async (..._args: Array<unknown>) => ({
		...f.file,
		content: 'live text',
	}))
	Object.assign(f.env, {
		FILE_ROOM: { idFromName: (id: string) => id, get: () => ({ read }) },
	})

	await getFile(f.context(), f.file.id)
	await getFile(f.context(), f.file.id, undefined, { streamBinary: true })
	expect(read.mock.calls.map((args) => args.slice(1))).toEqual([
		[f.file.id],
		[f.file.id],
	])

	read.mockClear()
	expect(
		await getFile(f.context(), f.file.id, undefined, { noteView: false }),
	).toMatchObject({ file: { content: 'live text' } })
	expect(read.mock.calls.map((args) => args.slice(1))).toEqual([
		[f.file.id, { noteView: false }],
	])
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
		getFile(f.context(), f.file.id, revisionId, { streamBinary: true })
	await expect(preview()).rejects.toThrow()
	expect(f.store.metadata).not.toHaveBeenCalled()
	await f.grant('file', f.file.id, ['file:read'])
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
		getFileAsset(f.context(), f.file.id, undefined, 'bytes=10-19'),
	).rejects.toThrow()
	expect(read).not.toHaveBeenCalled()
	await f.grant('file', f.file.id, ['file:read'])
	f.store.metadata.mockClear()
	const asset = await getFileAsset(
		f.context(),
		f.file.id,
		undefined,
		'bytes=10-19',
	)
	expect(asset.range).toEqual({ offset: 10, length: 10 })
	expect(read).toHaveBeenCalledWith(
		`files:v1/${f.owner}/${f.file.id}/${f.file.revisionId}`,
		{ range: { offset: 10, length: 10 } },
	)
	expect(f.store.metadata).toHaveBeenCalledTimes(1)
	expect(f.store.read).not.toHaveBeenCalled()
	read.mockClear()
	const head = await getFileAsset(f.context(), f.file.id, undefined, null, true)
	expect(head.object).toBeNull()
	expect(read).not.toHaveBeenCalled()
	const invalid = await getFileAsset(
		f.context(),
		f.file.id,
		undefined,
		'bytes=100-',
	)
	expect(invalid.range).toBe(false)
	expect(read).not.toHaveBeenCalled()
})

test('public links and signed assets tell owners only Kody can enable Files for the workspace', async () => {
	const f = await fixture()
	await setFeatureFlagUserOverride(f.db, {
		key: 'files-workspace',
		userId: 1,
		enabled: true,
		updatedBy: 1,
	})
	const ownerCtx = f.context(f.owner, 'owner')
	const publicLinkError = await changeFilePublicLink(
		ownerCtx,
		f.file.id,
		true,
	).catch((error: unknown) => error)
	const signedAssetError = await mintFileAssetUrl(
		ownerCtx,
		f.file.id,
		15,
	).catch((error: unknown) => error)
	for (const error of [publicLinkError, signedAssetError]) {
		expect(isMcpCallerError(error)).toBe(true)
		expect(error).toMatchObject({
			message: fileSharingWorkspaceRequiredMessage,
		})
	}
	expect(fileSharingWorkspaceRequiredMessage).toContain('Only Kody')
	expect(fileSharingWorkspaceRequiredMessage).toContain(
		'no workspace owner setting',
	)
	expect(fileSharingWorkspaceRequiredMessage).toContain('/support')
	expect(fileSharingWorkspaceRequiredMessage).toContain(
		'metaPlatformFeedbackSubmit',
	)
	f.sqlite.close()
})

test('a public link mutation refused by the store stays a caller error', async () => {
	const f = await fixture()
	await setFeatureFlagOrgOverride(f.db, {
		key: 'files-workspace',
		orgId: f.owner,
		enabled: true,
		updatedByStableUserId: null,
	})
	const setPublicLink = vi.fn(async () => ({ ok: false }))
	Object.assign(f.store, { setPublicLink })
	const error = await changeFilePublicLink(
		f.context(f.owner, 'owner'),
		f.file.id,
		false,
	).catch((error: unknown) => error)
	expect(setPublicLink).toHaveBeenCalledOnce()
	expect(isMcpCallerError(error)).toBe(true)
	expect(error).toMatchObject({ message: 'File not found.' })
	f.sqlite.close()
})

test('an org opt-out suspends public links without replacing their tokens', async () => {
	const f = await fixture()
	Object.assign(f.store, {
		publicLinkMatches: vi.fn(async () => true),
		ancestors: vi.fn(async () => [f.file]),
	})
	const openLink = () =>
		resolvePublicFileScope(f.env, 'file-owner', f.file.id, 'a'.repeat(64))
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
	await setRollout(true)
	await expect(openLink()).resolves.toMatchObject({ file: { id: f.file.id } })
	await setRollout(false)
	await expect(openLink()).rejects.toThrow('Shared file unavailable.')
	await setRollout(true)
	await expect(openLink()).resolves.toMatchObject({ file: { id: f.file.id } })
	f.sqlite.close()
})

test('a public root alias checks the destination token and live hierarchy', async () => {
	const f = await fixture()
	const matches = vi.fn(async () => true)
	Object.assign(f.store, { publicLinkMatches: matches })
	f.env.WRANGLER_IS_LOCAL_DEV = 'true'
	f.env.FILES_COLLABORATION_ENABLED = 'true'
	const parent = { ...f.hidden, accessMode: 'restricted' as const }
	const token = 'a'.repeat(64)
	Object.assign(f.store, { ancestors: vi.fn(async () => [f.file]) })
	const open = (rootId = f.file.id) =>
		resolvePublicFileScope(f.env, 'old-workspace', rootId, token)
	await f.db
		.prepare(
			'INSERT INTO file_public_root_aliases (source_slug, root_id, target_org_id) VALUES (?, ?, ?)',
		)
		.bind('old-workspace', f.file.id, f.owner)
		.run()
	await expect(open()).resolves.toMatchObject({ ownerId: f.owner })
	expect(matches).toHaveBeenCalledWith(
		f.owner,
		f.file.id,
		expect.stringMatching(/^[a-f0-9]{64}$/u),
	)
	await expect(open(f.hidden.id)).rejects.toThrow('Shared file unavailable.')
	expect(matches).toHaveBeenCalledTimes(1)
	const nested = { ...f.file, parentId: parent.id }
	Object.assign(f.store, { ancestors: vi.fn(async () => [nested, parent]) })
	await expect(open()).rejects.toThrow('Shared file unavailable.')
	matches.mockResolvedValueOnce(false)
	await expect(open()).rejects.toThrow('Shared file unavailable.')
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
	await f.grant('file', folder.id, ['file:read', 'file:write'])
	await f.grant('file', f.hidden.id, ['file:read'])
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
	await expect(createChild(folder.id)).resolves.toMatchObject({ ok: true })
	await expect(createChild()).rejects.toMatchObject({
		code: 'missing_permission',
		message: expect.stringMatching(/^Missing file:create\. An org Owner /),
	})
	await expect(createChild(f.hidden.id)).rejects.toThrow(
		`Missing file:write on file "${f.hidden.id}". An org Owner can grant it.`,
	)
	await expect(createChild(crypto.randomUUID())).rejects.toThrow(
		'Parent page or directory not found.',
	)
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
		await f.grant('file', f.hidden.id, ['file:read'])
		const missing = getFile(f.context(), crypto.randomUUID())
		await expect(missing).rejects.toThrow('File not found.')
		await expect(missing).rejects.not.toThrow(genericDenial)
		await expect(getFile(f.context(), orphan.id)).rejects.toThrow(
			'Parent page or directory not found.',
		)
		await expect(listFileDirectory(f.context(), orphan.id)).rejects.toThrow(
			'Parent page or directory not found.',
		)
		expect(f.store.read).not.toHaveBeenCalled()
	} finally {
		f.sqlite.close()
	}
})

test('file denials surface the authorizer message instead of a generic sentence', async () => {
	const f = await fixture()
	try {
		await expect(getFile(f.context(), f.file.id)).rejects.toMatchObject({
			name: 'AuthorizationError',
			code: 'missing_permission',
			message: expect.stringMatching(/^Missing file:read\. An org Owner /),
		})
		const directory = { ...f.file, accessMode: 'restricted' as const }
		f.store.metadata.mockResolvedValue(directory)
		await f.grant('org', f.owner, ['file:read'])
		await expect(listFileDirectory(f.context(), directory.id)).rejects.toThrow(
			`Missing file:read on file "${directory.id}". An org Owner can grant it.`,
		)
		f.store.metadata.mockResolvedValue(f.file)
		await f.grant('file', f.file.id, ['file:read'])
		const write = writeFile(f.context(), {
			file_id: f.file.id,
			write_id: crypto.randomUUID(),
			base_revision_id: f.file.revisionId,
			content: 'unauthorized',
		})
		await expect(write).rejects.toThrow(
			`Missing file:write on file "${f.file.id}". An org Owner can grant it.`,
		)
		await expect(write).rejects.not.toThrow(genericDenial)
		await expect(deleteFile(f.context(), f.file.id)).rejects.toThrow(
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
		const profile = await createProfile(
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
			writeFile(scoped, {
				file_id: f.file.id,
				write_id: crypto.randomUUID(),
				base_revision_id: f.file.revisionId,
				content: 'no access',
			}),
		).rejects.toMatchObject({
			code: 'profile_grant',
			message: `Profile "file-reviewer" was not granted file:write on file "${f.file.id}". The person it acts for can grant it with accessGrant (resource_type "file", subject_type "profile", subject_id "${profile.id}").`,
		})
	} finally {
		f.sqlite.close()
	}
})

test('a page patch that cannot apply returns the current version and page without writing', async () => {
	const f = await fixture()
	try {
		const kept = crypto.randomUUID(),
			added = crypto.randomUUID(),
			olderRevisionId = crypto.randomUUID()
		const head = writeWorkspacePage([
			{ id: kept, kind: 'paragraph', text: 'Kept' },
			{ id: added, kind: 'paragraph', text: 'Added later' },
		])
		f.store.read.mockImplementation(
			async (_owner: string, _id: string, revisionId?: string) => {
				if (
					revisionId &&
					revisionId !== f.file.revisionId &&
					revisionId !== olderRevisionId
				)
					throw new Error('File revision not found.')
				return {
					...f.file,
					mediaType: workspacePageMediaType,
					content:
						revisionId === olderRevisionId
							? writeWorkspacePage([
									{ id: kept, kind: 'paragraph', text: 'Kept' },
								])
							: head,
				}
			},
		)
		const patch = (base_revision_id: string, block_id: string) =>
			patchPage(f.context(f.owner, 'owner'), {
				file_id: f.file.id,
				write_id: crypto.randomUUID(),
				base_revision_id,
				operations: [{ kind: 'move', block_id, after_id: null }],
			})
		const current = {
			ok: false,
			code: 'invalid_patch',
			current_revision_id: f.file.revisionId,
			current: head,
		}
		const missing = crypto.randomUUID()
		expect(await patch(f.file.revisionId, missing)).toEqual({
			...current,
			operation_index: 0,
			message: `operations[0]: No block has id ${missing}. Use an id from the current page.`,
		})
		expect(await patch(olderRevisionId, added)).toMatchObject({
			...current,
			operation_index: 0,
			message: expect.stringContaining('rebuild it from current'),
		})
		expect(await patch(crypto.randomUUID(), kept)).toMatchObject({
			...current,
			operation_index: null,
			message: expect.stringContaining('base_revision_id is not a version'),
		})
		expect(f.store.write).not.toHaveBeenCalled()
	} finally {
		f.sqlite.close()
	}
})

async function pageBacklinkFixture() {
	const f = await fixture()
	const targetId = crypto.randomUUID()
	const sourceId = crypto.randomUUID()
	const target: FileMetadata = {
		...f.file,
		id: targetId,
		name: 'launch',
		mediaType: workspacePageMediaType,
	}
	const source: FileMetadata = {
		...f.file,
		id: sourceId,
		name: 'launch copy',
		mediaType: workspacePageMediaType,
	}
	f.store.list.mockResolvedValue([source, target])
	f.store.metadata.mockImplementation(async (_owner, id) =>
		id === targetId ? target : source,
	)
	f.store.pageBacklinks.mockResolvedValue({
		sourceIds: [sourceId],
		nextCursor: null,
	})
	return { f, targetId, sourceId }
}

test('Page backlinks look up text links on the caller origin and APP_BASE_URL', async () => {
	const { f, targetId, sourceId } = await pageBacklinkFixture()
	try {
		const ctx = f.context(f.owner, 'owner')
		ctx.env.APP_BASE_URL = 'https://kody.example'
		const result = await listPageBacklinks(ctx, targetId)
		expect(f.store.pageBacklinks).toHaveBeenCalledWith(
			ownerIdFromStored(f.owner),
			targetId,
			[
				'http://localhost/@file-owner/-/files',
				'https://kody.example/@file-owner/-/files',
			],
			expect.arrayContaining([sourceId, targetId]),
			undefined,
		)
		expect(result.pages).toEqual([{ id: sourceId, name: 'launch copy' }])
	} finally {
		f.sqlite.close()
	}
})

test('Page backlinks do not duplicate the caller origin when it is APP_BASE_URL', async () => {
	const { f, targetId, sourceId } = await pageBacklinkFixture()
	try {
		const ctx = f.context(f.owner, 'owner')
		ctx.env.APP_BASE_URL = 'http://localhost'
		await listPageBacklinks(ctx, targetId)
		expect(f.store.pageBacklinks).toHaveBeenCalledWith(
			ownerIdFromStored(f.owner),
			targetId,
			['http://localhost/@file-owner/-/files'],
			expect.arrayContaining([sourceId, targetId]),
			undefined,
		)
	} finally {
		f.sqlite.close()
	}
})

test('getFileAsset skips flushForRead for base64 files, avoids redundant metadata reads, and uses single-RPC ancestors', async () => {
	const f = await fixture()
	try {
		const folderId = crypto.randomUUID()
		const revId = crypto.randomUUID()
		const folder: FileMetadata = {
			...f.file,
			id: folderId,
			name: 'gallery',
			mediaType: 'application/vnd.kody.directory+json',
			revisions: [],
		}
		const imageFile: FileMetadata = {
			...f.file,
			id: crypto.randomUUID(),
			parentId: folderId,
			name: 'shot.png',
			mediaType: 'image/png',
			encoding: 'base64',
			collaboration: true,
			revisionId: revId,
			revisions: [
				{
					id: revId,
					bytes: 4,
					sha256: 'deadbeef',
					createdAt: 'now',
					author: f.owner,
				},
			],
		}
		const ancestors = vi.fn(async () => [imageFile, folder])
		const flushForRead = vi.fn(async () => false)
		;(f.store as Record<string, unknown>).ancestors = ancestors
		;(f.env as unknown as Record<string, unknown>).FILE_ROOM = {
			idFromName: () => ({}),
			get: () => ({ flushForRead }),
		}
		const blobGet = vi.fn(async () => ({
			body: new ReadableStream(),
			size: 4,
		}))
		;(f.env as unknown as Record<string, unknown>).FILE_BLOBS = {
			get: blobGet,
		}
		await f.grant('file', folderId, ['file:read'])

		const result = await getFileAsset(f.context(), imageFile.id)
		expect(result.etag).toBe('"deadbeef"')
		expect(result.notModified).toBe(false)
		expect(ancestors).toHaveBeenCalledTimes(1)
		expect(f.store.metadata).not.toHaveBeenCalled()
		expect(flushForRead).not.toHaveBeenCalled()
		expect(blobGet).toHaveBeenCalledTimes(1)

		const textFile: FileMetadata = {
			...imageFile,
			id: crypto.randomUUID(),
			name: 'data.json',
			mediaType: 'application/json',
			encoding: 'utf8',
		}
		ancestors.mockResolvedValueOnce([textFile, folder])
		const cleanText = await getFileAsset(f.context(), textFile.id)
		expect(cleanText.notModified).toBe(false)
		expect(flushForRead).toHaveBeenCalledTimes(1)
		expect(f.store.metadata).not.toHaveBeenCalled()

		flushForRead.mockResolvedValueOnce(true)
		ancestors.mockResolvedValueOnce([textFile, folder])
		f.store.metadata.mockResolvedValueOnce(textFile)
		await getFileAsset(f.context(), textFile.id)
		expect(f.store.metadata).toHaveBeenCalledTimes(1)
	} finally {
		f.sqlite.close()
	}
})

test('getFileAsset answers conditional ETag hits without reading storage and still blocks after revocation', async () => {
	const f = await fixture()
	try {
		const revId = crypto.randomUUID()
		const assetFile: FileMetadata = {
			...f.file,
			name: 'report.json',
			mediaType: 'application/json',
			encoding: 'utf8',
			revisionId: revId,
			revisions: [
				{
					id: revId,
					bytes: 12,
					sha256: 'sha256-rev-1',
					createdAt: 'now',
					author: f.owner,
				},
			],
		}
		f.store.metadata.mockResolvedValue(assetFile)
		const blobGet = vi.fn(async () => ({
			body: new ReadableStream(),
			size: 12,
		}))
		;(f.env as unknown as Record<string, unknown>).FILE_BLOBS = {
			get: blobGet,
		}
		await f.grant('file', assetFile.id, ['file:read'])

		const initial = await getFileAsset(f.context(), assetFile.id)
		expect(initial.etag).toBe('"sha256-rev-1"')
		expect(initial.notModified).toBe(false)
		expect(blobGet).toHaveBeenCalledTimes(1)

		const hit = await getFileAsset(
			f.context(),
			assetFile.id,
			undefined,
			null,
			false,
			initial.etag,
		)
		expect(hit.notModified).toBe(true)
		expect(hit.object).toBeNull()
		expect(blobGet).toHaveBeenCalledTimes(1)

		const miss = await getFileAsset(
			f.context(),
			assetFile.id,
			undefined,
			null,
			false,
			'"sha256-old"',
		)
		expect(miss.notModified).toBe(false)
		expect(blobGet).toHaveBeenCalledTimes(2)

		const grant = f.sqlite
			.prepare(
				'SELECT id FROM all_grants WHERE resource_id = ? AND deleted_at IS NULL',
			)
			.get(assetFile.id) as { id: string }
		await softDeleteGrant({
			db: f.db,
			orgId: f.owner,
			grantId: grant.id,
			audit: createTestOrgAuditWriter({
				appDb: f.db,
				db: f.env.AUDIT_DB,
				actorUserId: f.owner,
			}),
		})
		await expect(
			getFileAsset(
				f.context(),
				assetFile.id,
				undefined,
				null,
				false,
				initial.etag,
			),
		).rejects.toThrow('Missing file:read')
		expect(blobGet).toHaveBeenCalledTimes(2)
	} finally {
		f.sqlite.close()
	}
})

test('a shared folder reads one page per request and scopes its cursor to the link', async () => {
	const f = await fixture()
	const root = { ...f.file, mediaType: workspaceDirectoryMediaType }
	const child = { ...f.hidden, parentId: root.id }
	const directoryPage = vi.fn(
		async (_id: string, _parent: string, after?: unknown) =>
			after
				? { files: [], nextCursor: null }
				: { files: [child], nextCursor: child.id },
	)
	Object.assign(f.env, {
		WRANGLER_IS_LOCAL_DEV: 'true',
		FILES_COLLABORATION_ENABLED: 'true',
	})
	Object.assign(f.store, {
		publicLinkMatches: vi.fn(async () => true),
		ancestors: vi.fn(async () => [root]),
		directoryPage,
	})
	const page = (cursor?: string, token = 'a'.repeat(64)) =>
		resolvePublicFileScope(
			f.env,
			'file-owner',
			root.id,
			token,
			root.id,
			'browse',
			cursor,
		)
	const first = await page()
	expect(first.files.map((item) => item.id)).toEqual([root.id, child.id])
	expect(directoryPage).toHaveBeenCalledTimes(1)
	expect(first.nextCursor).toBeTruthy()
	expect(first.nextCursor).not.toContain(child.id)
	await expect(page(first.nextCursor!, 'b'.repeat(64))).rejects.toThrow(
		'Invalid folder page',
	)
	expect(directoryPage).toHaveBeenCalledTimes(1)
	expect((await page(first.nextCursor!)).nextCursor).toBeNull()
	expect(directoryPage.mock.calls.at(-1)?.[2]).toEqual({
		id: child.id,
		name: child.name,
	})
	f.sqlite.close()
})

test('a private directory boundary is never exposed to a reader', async () => {
	const f = await fixture()
	await f.grant('file', f.file.id, ['file:read'])
	const directoryPage = vi.fn(async () => ({
		files: [f.file, f.hidden],
		nextCursor: f.hidden.id,
	}))
	Object.assign(f.store, { directoryPage })
	const first = await listFileDirectory(f.context(), null)
	expect(first.files.map((item) => item.id)).toEqual([f.file.id])
	expect(first.nextCursor).toBeTruthy()
	expect(JSON.stringify(first)).not.toContain(f.hidden.id)
	await expect(
		listFileDirectory(f.context(), null, f.hidden.id),
	).rejects.toThrow('Invalid folder page')
	expect(directoryPage).toHaveBeenCalledTimes(1)
	f.sqlite.close()
})
