import { expect, test, vi } from 'vitest'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import type { RequestSource } from '#worker/request-context/request-context.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	collaboratorPeople,
	type CollaboratorPerson,
	collaboratorsNow,
	insertCollaboratorGrant,
	type PackageCollaboratorsSeed,
	seedPackageCollaborators,
} from '#worker/test-support/package-collaborators-seed.ts'

const mocks = vi.hoisted(() => ({ resolveSavedPackage: vi.fn() }))

vi.mock('#worker/package-invocations/module-artifacts.ts', () => ({
	resolveSavedPackage: (...args: Array<unknown>) =>
		mocks.resolveSavedPackage(...args),
}))

const {
	packageCollaboratorRemoveCapability,
	packageCollaboratorSetCapability,
} = await import('./package-collaborators.ts')

async function createSeed() {
	const seed = await seedPackageCollaborators()
	mocks.resolveSavedPackage.mockReset()
	mocks.resolveSavedPackage.mockImplementation(
		async (input: { packageIdOrKodyId: string }) =>
			seed.savedPackages.find(
				(savedPackage) =>
					savedPackage.id === input.packageIdOrKodyId ||
					savedPackage.kodyId === input.packageIdOrKodyId,
			) ?? null,
	)
	return seed
}

function grantCustom(
	seed: PackageCollaboratorsSeed,
	input: {
		id: string
		subjectType: 'user' | 'profile'
		subjectId: string
		permissions: ReadonlyArray<OrgPermission>
	},
) {
	seed.sqlite
		.prepare(
			`INSERT INTO grants (
			   id, org_id, resource_type, resource_id, subject_type, subject_id,
			   preset, created_by_user_id, created_at, updated_at
			 ) VALUES (?, ?, 'package', 'pkg-1', ?, ?, NULL, ?, ?, ?)`,
		)
		.run(
			input.id,
			seed.orgId,
			input.subjectType,
			input.subjectId,
			collaboratorPeople.ada.personId,
			collaboratorsNow,
			collaboratorsNow,
		)
	for (const permission of input.permissions) {
		seed.sqlite
			.prepare(
				`INSERT INTO grant_permissions (grant_id, permission) VALUES (?, ?)`,
			)
			.run(input.id, permission)
	}
}

function grantPreset(
	seed: PackageCollaboratorsSeed,
	person: CollaboratorPerson,
	preset: 'use' | 'manage',
) {
	insertCollaboratorGrant(seed, {
		id: `grant-${person}`,
		packageId: 'pkg-1',
		subjectType: 'user',
		subjectId: collaboratorPeople[person].personId,
		preset,
	})
}

function insertProfile(
	seed: PackageCollaboratorsSeed,
	person: CollaboratorPerson,
	id: string,
) {
	const { personId } = collaboratorPeople[person]
	seed.sqlite
		.prepare(
			`INSERT INTO profiles
			 (id, org_id, acting_user_id, name, depth, created_by_user_id, created_at, updated_at)
			 VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
		)
		.run(
			id,
			seed.orgId,
			personId,
			id,
			personId,
			collaboratorsNow,
			collaboratorsNow,
		)
}

function context(
	seed: PackageCollaboratorsSeed,
	person: CollaboratorPerson,
	role: 'owner' | 'admin' | 'member' | null,
	options: {
		source?: RequestSource
		scopes?: ReadonlyArray<OrgPermission>
		profileId?: string
	} = {},
) {
	const { personId } = collaboratorPeople[person]
	return {
		env: { APP_DB: seed.db, AUDIT_DB: seed.auditDb } as Env,
		callerContext: createMcpCallerContext({
			source: options.source ?? { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			user: {
				userId: personIdFromStored(personId),
				email: `${person}@example.com`,
				displayName: person,
				username: person,
			},
			orgBinding: {
				org: { id: ownerIdFromStored(seed.orgId), slug: 'zeta-co' },
				role,
			},
			scopes: options.scopes ?? null,
			profileId: options.profileId ?? null,
		}),
	}
}

function setRole(
	seed: PackageCollaboratorsSeed,
	person: CollaboratorPerson,
	role: 'owner' | 'admin' | 'member',
) {
	seed.sqlite
		.prepare(
			`UPDATE org_memberships SET role = ? WHERE org_id = ? AND user_id = ?`,
		)
		.run(role, seed.orgId, collaboratorPeople[person].personId)
}

async function liveGrantPermissions(
	seed: PackageCollaboratorsSeed,
	subjectId: string,
) {
	const rows = await seed.db
		.prepare(
			`SELECT gp.permission FROM grants g
			 JOIN grant_permissions gp ON gp.grant_id = g.id
			 WHERE g.resource_id = 'pkg-1' AND g.subject_id = ? AND g.deleted_at IS NULL
			 ORDER BY gp.permission`,
		)
		.bind(subjectId)
		.all<{ permission: string }>()
	return rows.results.map((row) => row.permission)
}

const giveDanUse = {
	package_id: 'pkg-1',
	username: 'dan',
	preset: 'use',
} as const

test('an Admin without a grant on the package cannot share it', async () => {
	const seed = await createSeed()
	setRole(seed, 'bob', 'admin')
	await expect(
		packageCollaboratorSetCapability.handler(
			giveDanUse,
			context(seed, 'bob', 'admin'),
		),
	).rejects.toThrow(/package:manage_access/)
	expect(
		await liveGrantPermissions(seed, collaboratorPeople.dan.personId),
	).toEqual([])
})

test('an Owner needs an explicit package grant to share it', async () => {
	const seed = await createSeed()
	await expect(
		packageCollaboratorSetCapability.handler(
			giveDanUse,
			context(seed, 'ada', 'owner'),
		),
	).rejects.toThrow(/Missing package:manage_access/)
	expect(
		await liveGrantPermissions(seed, collaboratorPeople.dan.personId),
	).toEqual([])
	grantPreset(seed, 'ada', 'manage')
	await packageCollaboratorSetCapability.handler(
		giveDanUse,
		context(seed, 'ada', 'owner'),
	)
	expect(
		await liveGrantPermissions(seed, collaboratorPeople.dan.personId),
	).toEqual(['package:execute', 'package:read'])
})

test('an Admin with Manage, a Member with Manage, and an outside collaborator with Manage can share what they hold', async () => {
	const seed = await createSeed()
	setRole(seed, 'bob', 'admin')
	grantPreset(seed, 'bob', 'manage')
	await packageCollaboratorSetCapability.handler(
		giveDanUse,
		context(seed, 'bob', 'admin'),
	)
	setRole(seed, 'bob', 'member')
	await packageCollaboratorSetCapability.handler(
		{ package_id: 'pkg-1', username: 'erin', preset: 'manage' },
		context(seed, 'bob', 'member'),
	)
	await packageCollaboratorSetCapability.handler(
		{ package_id: 'pkg-1', username: 'dan', preset: 'contribute' },
		context(seed, 'erin', null),
	)
	expect(
		await liveGrantPermissions(seed, collaboratorPeople.dan.personId),
	).toEqual(['package:execute', 'package:read', 'package:write'])
})

test('a Member holding only Modify permissions cannot confer or revoke access they lack', async () => {
	const seed = await createSeed()
	grantCustom(seed, {
		id: 'grant-bob',
		subjectType: 'user',
		subjectId: collaboratorPeople.bob.personId,
		permissions: ['package:manage_access'],
	})
	grantPreset(seed, 'dan', 'use')
	const bob = context(seed, 'bob', 'member')
	await expect(
		packageCollaboratorSetCapability.handler(
			{ package_id: 'pkg-1', username: 'erin', preset: 'read' },
			bob,
		),
	).rejects.toThrow(/package:read/)
	await expect(
		packageCollaboratorRemoveCapability.handler(
			{ package_id: 'pkg-1', grant_id: 'grant-dan' },
			bob,
		),
	).rejects.toThrow(/package:(read|execute)/)
	expect(
		await liveGrantPermissions(seed, collaboratorPeople.dan.personId),
	).toEqual(['package:execute', 'package:read'])
})

test('a manager cannot escalate their own grant past what they hold', async () => {
	const seed = await createSeed()
	grantCustom(seed, {
		id: 'grant-bob',
		subjectType: 'user',
		subjectId: collaboratorPeople.bob.personId,
		permissions: ['package:read', 'package:execute', 'package:manage_access'],
	})
	await expect(
		packageCollaboratorSetCapability.handler(
			{ package_id: 'pkg-1', username: 'bob', preset: 'manage' },
			context(seed, 'bob', 'member'),
		),
	).rejects.toThrow(/package:write/)
	expect(
		await liveGrantPermissions(seed, collaboratorPeople.bob.personId),
	).toEqual(['package:execute', 'package:manage_access', 'package:read'])
})

test('a profile confers only what its chain holds, on both the person and profile branches', async () => {
	const seed = await createSeed()
	grantPreset(seed, 'ada', 'manage')
	insertProfile(seed, 'ada', 'profile-ada')
	insertProfile(seed, 'ada', 'profile-sub')
	grantCustom(seed, {
		id: 'grant-profile-ada',
		subjectType: 'profile',
		subjectId: 'profile-ada',
		permissions: ['package:read', 'package:manage_access'],
	})
	const asProfile = context(seed, 'ada', 'owner', { profileId: 'profile-ada' })
	await expect(
		packageCollaboratorSetCapability.handler(giveDanUse, asProfile),
	).rejects.toThrow(/package:execute/)
	await expect(
		packageCollaboratorSetCapability.handler(
			{ package_id: 'pkg-1', profile_id: 'profile-sub', preset: 'use' },
			asProfile,
		),
	).rejects.toThrow(/package:execute/)
	expect(
		await liveGrantPermissions(seed, collaboratorPeople.dan.personId),
	).toEqual([])
	expect(await liveGrantPermissions(seed, 'profile-sub')).toEqual([])
})

test('an API token cannot confer a permanent grant that outlives it', async () => {
	const seed = await createSeed()
	grantPreset(seed, 'bob', 'manage')
	seed.sqlite.exec(
		`CREATE TABLE api_tokens (
		   id TEXT PRIMARY KEY, user_id TEXT NOT NULL, scopes_json TEXT NOT NULL,
		   expires_at TEXT NOT NULL, max_expires_at TEXT NOT NULL,
		   revoked_at TEXT, deleted_at TEXT
		 )`,
	)
	const scopes: Array<OrgPermission> = [
		'package:read',
		'package:execute',
		'package:manage_access',
	]
	seed.sqlite
		.prepare(
			`INSERT INTO api_tokens VALUES ('token-bob', ?, ?, '2999-01-01T00:00:00.000Z', '2999-01-01T00:00:00.000Z', NULL, NULL)`,
		)
		.run(collaboratorPeople.bob.personId, JSON.stringify(scopes))
	await expect(
		packageCollaboratorSetCapability.handler(
			giveDanUse,
			context(seed, 'bob', 'member', {
				source: { kind: 'api-token', tokenId: 'token-bob' },
				scopes,
			}),
		),
	).rejects.toThrow(/outlive this API token/)
	expect(
		await liveGrantPermissions(seed, collaboratorPeople.dan.personId),
	).toEqual([])
})

test('removing a profile grant needs its permissions and is fenced at commit', async () => {
	const seed = await createSeed()
	insertProfile(seed, 'bob', 'profile-bob')
	insertCollaboratorGrant(seed, {
		id: 'grant-profile-bob',
		packageId: 'pkg-1',
		subjectType: 'org',
		subjectId: seed.orgId,
		preset: 'read',
	})
	seed.sqlite
		.prepare(
			`UPDATE grants SET subject_type = 'profile', subject_id = 'profile-bob' WHERE id = 'grant-profile-bob'`,
		)
		.run()
	grantCustom(seed, {
		id: 'grant-bob',
		subjectType: 'user',
		subjectId: collaboratorPeople.bob.personId,
		permissions: ['package:manage_access'],
	})
	const removeProfileGrant = {
		package_id: 'pkg-1',
		grant_id: 'grant-profile-bob',
	}
	await expect(
		packageCollaboratorRemoveCapability.handler(
			removeProfileGrant,
			context(seed, 'bob', 'member'),
		),
	).rejects.toThrow(/package:read/)

	grantPreset(seed, 'ada', 'manage')
	const ada = context(seed, 'ada', 'owner')
	const prepare = seed.db.prepare.bind(seed.db)
	const spy = vi.spyOn(seed.db, 'prepare').mockImplementation((sql) => {
		if (/UPDATE grants\s+SET deleted_at/.test(sql)) {
			seed.sqlite
				.prepare(`UPDATE org_memberships SET role = 'member' WHERE user_id = ?`)
				.run(collaboratorPeople.ada.personId)
		}
		return prepare(sql)
	})
	await expect(
		packageCollaboratorRemoveCapability.handler(removeProfileGrant, ada),
	).rejects.toThrow(/Access changed before the write/)
	spy.mockRestore()
	expect(await liveGrantPermissions(seed, 'profile-bob')).toEqual([
		'package:read',
	])

	setRole(seed, 'ada', 'owner')
	expect(
		await packageCollaboratorRemoveCapability.handler(removeProfileGrant, ada),
	).toEqual({ grant_id: 'grant-profile-bob', removed: true })
	expect(await liveGrantPermissions(seed, 'profile-bob')).toEqual([])
})
