import {
	assignUserRole,
	removeUserRole,
} from '#worker/identity/permissions-db.ts'
import { createOrganization } from '#worker/orgs/create-organization.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'

export const now = '2026-10-11T00:00:00.000Z'

export async function insertAccount(
	db: D1Database,
	input: { email: string; username: string },
) {
	const stableUserId = testStableUserIdFromEmail(input.email)
	await db
		.prepare(
			`INSERT INTO users (username, email, password_hash, email_verified_at, stable_user_id)
			 VALUES (?, ?, 'test-password-hash', ?, ?)`,
		)
		.bind(input.username, input.email, now, stableUserId)
		.run()
	await provisionPersonalOrg(db, {
		stableUserId,
		username: input.username,
		createdAt: now,
	})
	return personIdFromStored(stableUserId)
}

export async function setSiteAdmin(
	db: D1Database,
	stableUserId: string,
	enabled: boolean,
) {
	const user = await db
		.prepare(
			'SELECT id FROM users WHERE stable_user_id = ? AND deleted_at IS NULL',
		)
		.bind(stableUserId)
		.first<{ id: number }>()
	if (!user) throw new Error('Missing test user')
	const changeRole = enabled ? assignUserRole : removeUserRole
	await changeRole({ db, userId: user.id, roleName: 'admin' })
}

export async function createTeam(db: D1Database) {
	const ownerId = await insertAccount(db, {
		email: 'owner@acme.example',
		username: 'owner',
	})
	const beaId = await insertAccount(db, {
		email: 'bea@acme.example',
		username: 'bea',
	})
	const cyId = await insertAccount(db, {
		email: 'cy@acme.example',
		username: 'cy',
	})
	const created = await createOrganization(
		db,
		{} as Pick<Env, 'BUNDLE_ARTIFACTS_KV'>,
		{
			personId: ownerId,
			audit: createTestOrgAuditWriter(),
			slug: 'quillworks',
			displayName: 'Acme',
		},
	)
	if (!created.ok) throw new Error(created.error)
	const teamOrg = await db
		.prepare('SELECT id FROM orgs WHERE slug = ? AND deleted_at IS NULL')
		.bind(created.slug)
		.first<{ id: string }>()
	if (!teamOrg) throw new Error('Missing team org')
	const orgId = ownerIdFromStored(teamOrg.id)
	for (const memberId of [beaId, cyId]) {
		await db
			.prepare(
				`INSERT INTO org_memberships (org_id, user_id, role, created_at)
				 VALUES (?, ?, 'member', ?)`,
			)
			.bind(orgId, memberId, now)
			.run()
	}
	return { orgId, ownerId, beaId, cyId }
}

export async function createModuleArtifactFixture({
	savedPackage,
}: {
	savedPackage: {
		id: string
		userId: string
		kodyId: string
		sourceId: string
	}
}) {
	return {
		artifact: {
			version: 1,
			kind: 'module',
			artifactName: 'handler',
			sourceId: savedPackage.sourceId,
			publishedCommit: 'commit-1',
			entryPoint: 'src/handler.ts',
			mainModule: 'dist/handler.js',
			modules: { 'dist/handler.js': 'export default () => null' },
			dependencies: [],
			packageContext: {
				packageId: savedPackage.id,
				kodyId: savedPackage.kodyId,
				sourceId: savedPackage.sourceId,
			},
			createdAt: now,
		},
		source: {
			id: savedPackage.sourceId,
			user_id: savedPackage.userId,
			entity_kind: 'package',
			entity_id: savedPackage.id,
			repo_id: `repo-${savedPackage.id}`,
			published_commit: 'commit-1',
			indexed_commit: null,
			manifest_path: 'package.json',
			source_root: '/',
			created_at: now,
			updated_at: now,
		},
	}
}
