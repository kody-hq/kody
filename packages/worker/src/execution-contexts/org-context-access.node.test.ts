import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { orgContextAccess } from './service.ts'

function setup() {
	const sqlite = new DatabaseSync(':memory:', {
		enableForeignKeyConstraints: false,
	})
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	sqlite.exec(`
		INSERT INTO orgs (id, slug, access_epoch, created_at, updated_at)
			VALUES ('org_acme', 'acme', 0, '2026-10-29', '2026-10-29');
		INSERT INTO org_memberships (org_id, user_id, role, created_at)
			VALUES ('org_acme', 'user_admin', 'admin', '2026-10-29'),
			       ('org_acme', 'user_member', 'member', '2026-10-29');
	`)
	const env = { APP_DB: createD1FromSqlite(sqlite) } as unknown as Env
	const access = (
		userId: string,
		role: 'admin' | 'member',
		scopes: Array<string> | null = null,
	) =>
		orgContextAccess({
			env,
			request: {
				actor: { userId, username: userId },
				org: { id: 'org_acme', slug: 'acme' },
				membership: { role },
				credential: scopes
					? { kind: 'api-token', id: 'tok_1', scopes }
					: { kind: 'session', id: null },
			} as never,
		})
	return { access }
}

test('org-wide context access follows permissions and credential scopes, not the bare role', async () => {
	const { access } = setup()
	await expect(access('user_admin', 'admin')).resolves.toEqual({
		reads: true,
		writes: true,
		managesAccess: true,
	})
	// A token narrows an Admin: the role alone no longer opens every context.
	await expect(
		access('user_admin', 'admin', ['execution_context:read']),
	).resolves.toEqual({ reads: true, writes: false, managesAccess: false })

	await expect(access('user_member', 'member')).resolves.toEqual({
		reads: false,
		writes: false,
		managesAccess: false,
	})
})
