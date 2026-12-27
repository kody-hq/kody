import { DatabaseSync } from 'node:sqlite'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { createOrganization } from '#worker/orgs/create-organization.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import {
	createAuditTestDb,
	createTestOrgAuditWriter,
} from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { isPermissionDeniedError } from '#universal/permission-denied.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { expect, vi } from 'vitest'

vi.mock(
	'#worker/test-support/apply-all-migrations.ts',
	async (importOriginal) =>
		(
			await import('#worker/credentials/cached-migrations.test-support.ts')
		).withCachedMigrations(await importOriginal()),
)

export type WebsiteUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

export const now = '2026-10-12T00:00:00.000Z'
export const teamSlug = 'test-team'

export async function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const env = {
		APP_DB: db,
		AUDIT_DB: createAuditTestDb(),
		...createInMemoryUserMeterEnv().env,
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	} as unknown as Env
	const people = {
		owner: testStableUserIdFromEmail('team-owner@example.com'),
		member: testStableUserIdFromEmail('team-member@example.com'),
		other: testStableUserIdFromEmail('other-member@example.com'),
		admin: testStableUserIdFromEmail('team-admin@example.com'),
	}
	for (const [username, stableUserId] of Object.entries(people)) {
		await provisionPersonalOrg(db, {
			stableUserId,
			username: `test-${username}`,
			createdAt: now,
		})
	}
	const created = await createOrganization(
		db,
		{} as Pick<Env, 'BUNDLE_ARTIFACTS_KV'>,
		{
			personId: personIdFromStored(people.owner),
			audit: createTestOrgAuditWriter(),
			slug: teamSlug,
			displayName: 'Test Team',
		},
	)
	if (!created.ok) throw new Error(created.error)
	const team = await db
		.prepare(`SELECT id FROM orgs WHERE slug = ? AND deleted_at IS NULL`)
		.bind(teamSlug)
		.first<{ id: string }>()
	const teamId = ownerIdFromStored(team!.id)
	await db
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', ?)`,
		)
		.bind(teamId, people.member, now)
		.run()
	for (const [person, role] of [
		['other', 'member'],
		['admin', 'admin'],
	] as const) {
		await db
			.prepare(
				`INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, ?, ?)`,
			)
			.bind(teamId, people[person], role, now)
			.run()
	}

	const userFor = (
		person: keyof typeof people,
		org: { id: OwnerId; role: OrgRole } | null,
	): WebsiteUser => {
		const user = {
			userId: personIdFromStored(people[person]),
			username: `test-${person}`,
		}
		return {
			mcpUser: { ...user, email: `team-${person}@example.com` },
			request: deriveRequestContext({
				user,
				source: { kind: 'session' },
				...(org
					? {
							orgBinding: {
								org: { id: org.id, slug: teamSlug },
								role: org.role,
							},
						}
					: {}),
			}),
		} as unknown as WebsiteUser
	}
	return {
		env,
		db,
		sqlite,
		teamId,
		teamOwner: userFor('owner', { id: teamId, role: 'owner' }),
		teamMember: userFor('member', { id: teamId, role: 'member' }),
		otherMember: userFor('other', { id: teamId, role: 'member' }),
		teamAdmin: userFor('admin', { id: teamId, role: 'admin' }),
		memberPersonal: userFor('member', null),
		userFor,
	}
}

export async function expectDenied(
	promise: Promise<unknown>,
	permission: string,
) {
	const error = await promise.then(
		() => null,
		(caught: unknown) => caught,
	)
	expect(isPermissionDeniedError(error)).toBe(true)
	expect(error).toMatchObject({ status: 403, permission })
	expect((error as Error).message).toContain(`organization`)
	expect((error as Error).message).toContain(permission)
}
