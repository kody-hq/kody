import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import { resolveOrgManagementAccess } from '#app/org-management-access.ts'
import { createOrganization } from '#worker/orgs/create-organization.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { loadOrgBindingForSlug } from '#worker/orgs/repo.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createCountingD1 } from '#worker/test-support/counting-d1.ts'
import {
	createAuditTestDb,
	createTestOrgAuditWriter,
} from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { maxD1BoundParameters } from '@kody-internal/shared/chunk.ts'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { loadOrgCollaboratorsData } from './org-collaborators.ts'
import { grantRevokeAllowed, loadOrgGrantsData } from './org-grants.ts'
import { loadOrgSubjectAccessData } from './org-subject-access.ts'

const now = '2026-10-13T00:00:00.000Z'
const viewers = ['bea', 'ann'] as const
type Viewer = (typeof viewers)[number]

function personId(index: number) {
	return testStableUserIdFromEmail(`person-${index}@example.com`)
}

/**
 * A team organization that Bea owns. Ann is a member who may manage access
 * (`member:write`) and holds no credential permission. `people` other people
 * each hold one grant on their own credential; the first `members` of them
 * are members and the rest are outside collaborators. Team `team-a` holds
 * `teamGrants` credential grants. The database refuses a statement with more
 * than 100 bound values, as D1 does.
 */
async function setup(shape: {
	people: number
	members: number
	teamGrants: number
}) {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../../migrations/', import.meta.url))
	const counting = createCountingD1(
		createD1FromSqlite(sqlite, { maxBindings: maxD1BoundParameters }),
	)
	const db = counting.db
	const env = {
		APP_DB: db,
		AUDIT_DB: createAuditTestDb(),
		...createInMemoryUserMeterEnv().env,
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	} as unknown as Env
	const viewerIds = Object.fromEntries(
		viewers.map((username) => [
			username,
			testStableUserIdFromEmail(`${username}@example.com`),
		]),
	) as Record<Viewer, string>
	const insertUser = sqlite.prepare(
		`INSERT INTO users (id, username, email, password_hash, created_at, updated_at, stable_user_id)
		 VALUES (?, ?, ?, 'h', ?, ?, ?)`,
	)
	for (const [index, username] of viewers.entries()) {
		insertUser.run(
			index + 1,
			username,
			`${username}@example.com`,
			now,
			now,
			viewerIds[username],
		)
		await provisionPersonalOrg(db, {
			stableUserId: viewerIds[username],
			username,
			createdAt: now,
		})
	}
	const created = await createOrganization(
		db,
		{} as Pick<Env, 'BUNDLE_ARTIFACTS_KV'>,
		{
			personId: personIdFromStored(viewerIds.bea),
			audit: createTestOrgAuditWriter(),
			slug: 'work-co',
			displayName: 'Work Co',
		},
	)
	if (!created.ok) throw new Error(created.error)
	const orgId = (await db
		.prepare(`SELECT id FROM orgs WHERE slug = 'work-co'`)
		.first<{ id: string }>())!.id
	const insertMember = sqlite.prepare(
		`INSERT INTO org_memberships (org_id, user_id, role, created_at)
		 VALUES (?, ?, 'member', ?)`,
	)
	const insertCredential = sqlite.prepare(
		`INSERT INTO credentials (id, org_id, kind, name, deleted_at)
		 VALUES (?, ?, 'secret', ?, ?)`,
	)
	const insertGrant = sqlite.prepare(
		`INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type, subject_id, preset, created_by_user_id, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	)
	const grant = (
		id: string,
		resourceType: string,
		resourceId: string,
		subjectType: string,
		subjectId: string,
		preset: string | null = 'use',
	) =>
		insertGrant.run(
			id,
			orgId,
			resourceType,
			resourceId,
			subjectType,
			subjectId,
			preset,
			viewerIds.bea,
			now,
			now,
		)
	insertMember.run(orgId, viewerIds.ann, now)
	grant('grant-ann-manage-access', 'org', orgId, 'user', viewerIds.ann, null)
	sqlite
		.prepare(
			`INSERT INTO grant_permissions (grant_id, permission)
			 VALUES ('grant-ann-manage-access', 'member:write')`,
		)
		.run()
	for (let index = 0; index < shape.people; index += 1) {
		insertUser.run(
			index + 10,
			`person-${index}`,
			`person-${index}@example.com`,
			now,
			now,
			personId(index),
		)
		if (index < shape.members) insertMember.run(orgId, personId(index), now)
		insertCredential.run(`cred-${index}`, orgId, `KEY_${index}`, null)
		grant(
			`grant-person-${index}`,
			'credential',
			`cred-${index}`,
			'user',
			personId(index),
		)
	}
	sqlite
		.prepare(
			`INSERT INTO teams (id, org_id, slug, name, created_by_user_id, created_at, updated_at)
			 VALUES ('team-a', ?, 'team-a', 'Team A', ?, ?, ?)`,
		)
		.run(orgId, viewerIds.bea, now, now)
	for (let index = 0; index < shape.teamGrants; index += 1) {
		insertCredential.run(`team-cred-${index}`, orgId, `TEAM_KEY_${index}`, null)
		grant(
			`grant-team-${index}`,
			'credential',
			`team-cred-${index}`,
			'team',
			'team-a',
		)
	}
	// Leftover grants: one on a deleted credential, one whose credential row
	// is gone.
	insertCredential.run('cred-deleted', orgId, 'OLD_KEY', now)
	grant('grant-team-deleted', 'credential', 'cred-deleted', 'team', 'team-a')
	grant('grant-team-missing', 'credential', 'cred-missing', 'team', 'team-a')

	const signIn = async (viewer: Viewer) => {
		const binding = (await loadOrgBindingForSlug(
			db,
			viewerIds[viewer],
			'work-co',
		))!
		const mcpUser = {
			userId: personIdFromStored(viewerIds[viewer]),
			username: viewer,
			email: `${viewer}@example.com`,
			displayName: viewer,
		}
		const user = {
			userId: viewers.indexOf(viewer) + 1,
			username: viewer,
			email: `${viewer}@example.com`,
			mcpUser,
			request: deriveRequestContext({
				user: mcpUser,
				source: { kind: 'session' },
				orgBinding: binding,
			}),
		} as AuthenticatedAppUser
		const access = await resolveOrgManagementAccess({
			env,
			request: new Request('https://kody.test/@work-co/-/grants'),
			user,
			orgSlug: 'work-co',
			permission: 'member:read',
		})
		if (!access.ok) throw new Error(access.error)
		return { env, user, org: access.org }
	}
	return { counting, signIn }
}

test('grants, access and collaborators pages load when grants name more than 100 people', async () => {
	const { signIn } = await setup({ people: 130, members: 100, teamGrants: 3 })
	const owner = await signIn('bea')

	const page = await loadOrgGrantsData(owner)
	// 130 people, 3 team grants, 2 leftover team grants and Ann's own grant.
	expect(page.grants).toHaveLength(136)
	expect(
		page.grants.find((grant) => grant.id === 'grant-person-129'),
	).toMatchObject({
		subjectLabel: '@person-129',
		resourceLabel: 'Secret KEY_129',
		canRevoke: true,
	})
	expect(
		page.grants.find((grant) => grant.id === 'grant-team-2'),
	).toMatchObject({
		subjectLabel: 'Team A (@team-a)',
		resourceLabel: 'Secret TEAM_KEY_2',
		canRevoke: true,
	})
	expect(page.grants.every((grant) => grant.canRevoke)).toBe(true)

	const collaborators = await loadOrgCollaboratorsData(owner)
	expect(
		collaborators.collaborators.map((person) => person.username).toSorted(),
	).toEqual(
		Array.from(
			{ length: 30 },
			(_, index) => `person-${index + 100}`,
		).toSorted(),
	)

	const team = await loadOrgSubjectAccessData({
		...owner,
		subject: { kind: 'team', teamId: 'team-a' },
	})
	expect(team?.grants.map((grant) => [grant.id, grant.canRevoke])).toEqual(
		expect.arrayContaining([
			['grant-team-0', true],
			['grant-team-deleted', true],
			['grant-team-missing', true],
		]),
	)
	const person = await loadOrgSubjectAccessData({
		...owner,
		userId: personId(129),
	})
	expect(person?.grants).toEqual([
		expect.objectContaining({ id: 'grant-person-129', canRevoke: true }),
	])
})

test('a listed grant gets the revoke answer its own check gives', async () => {
	const { signIn } = await setup({ people: 12, members: 8, teamGrants: 4 })
	for (const viewer of viewers) {
		const signedIn = await signIn(viewer)
		const page = await loadOrgGrantsData(signedIn)
		const team = await loadOrgSubjectAccessData({
			...signedIn,
			subject: { kind: 'team', teamId: 'team-a' },
		})
		const listed = [...page.grants, ...(team?.grants ?? [])]
		expect(listed.length).toBeGreaterThan(20)
		for (const grant of listed) {
			// Without the list's targets the check reads its own credential.
			expect([grant.id, grant.canRevoke]).toEqual([
				grant.id,
				await grantRevokeAllowed(signedIn.env, signedIn.user, grant),
			])
		}
	}
	// Ann may manage access and holds no credential permission, so she may
	// revoke only her own organization grant and the grant whose credential
	// row is gone. A deleted credential still asks for its own permission.
	const ann = await signIn('ann')
	const annPage = await loadOrgGrantsData(ann)
	expect(
		annPage.grants
			.filter((grant) => grant.canRevoke)
			.map((grant) => grant.id)
			.toSorted(),
	).toEqual(['grant-ann-manage-access', 'grant-team-missing'])
})

test('the number of D1 round trips does not grow with the number of grants', async () => {
	async function roundTrips(shape: Parameters<typeof setup>[0]) {
		const { counting, signIn } = await setup(shape)
		const owner = await signIn('bea')
		counting.reset()
		await loadOrgGrantsData(owner)
		const grantsPage = counting.roundTrips
		counting.reset()
		await loadOrgSubjectAccessData({
			...owner,
			subject: { kind: 'team', teamId: 'team-a' },
		})
		const teamPage = counting.roundTrips
		counting.reset()
		await loadOrgCollaboratorsData(owner)
		return { grantsPage, teamPage, collaborators: counting.roundTrips }
	}
	const small = await roundTrips({ people: 4, members: 2, teamGrants: 2 })
	const large = await roundTrips({ people: 230, members: 110, teamGrants: 40 })
	expect(large).toEqual(small)
})
