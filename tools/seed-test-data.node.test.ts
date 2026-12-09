import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { fileLinkEnabled } from '#worker/files/feature.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { seedStableUserIdFromEmail, seedTeamOrgIds } from './seed-sql.ts'
import { buildSeedSql, parseArgs } from './seed-test-data.ts'

const ownerEmail = 'seed-owner@example.com'
const memberEmail = 'seed-member@example.com'
const teamOrgSlug = 'seed-team'

function seedPreview(
	sqlite: DatabaseSync,
	enableFlags: Array<'files-workspace' | 'mcp-tasks'>,
) {
	sqlite.exec(
		buildSeedSql(
			[
				{
					email: ownerEmail,
					username: 'seed-owner',
					passwordHash: 'hash',
					admin: false,
				},
				{
					email: memberEmail,
					username: 'seed-member',
					passwordHash: 'hash',
					admin: false,
				},
			],
			{
				enableFlags,
				reconcilePreviewFlags: true,
				teamOrg: { slug: teamOrgSlug, ownerEmail, memberEmail },
			},
		),
	)
}

function createSeedDb() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(
		sqlite,
		new URL('../packages/worker/migrations/', import.meta.url),
	)
	const env = { APP_DB: createD1FromSqlite(sqlite) } as unknown as Env
	return { sqlite, env }
}

const seededOrgIds = [
	seedStableUserIdFromEmail(ownerEmail),
	seedStableUserIdFromEmail(memberEmail),
	seedTeamOrgIds(teamOrgSlug).orgId,
]

test('mcp-tasks opts in only the primary synthetic preview account', () => {
	const { sqlite } = createSeedDb()
	seedPreview(sqlite, ['mcp-tasks', 'files-workspace'])
	expect(
		sqlite
			.prepare(`SELECT users.email FROM feature_flag_user_overrides
		JOIN users ON users.id = user_id WHERE flag_key = 'mcp-tasks'`)
			.all(),
	).toEqual([{ email: ownerEmail }])
	expect(
		sqlite
			.prepare(`SELECT org_id FROM feature_flag_org_overrides
		WHERE flag_key = 'mcp-tasks'`)
			.all(),
	).toEqual([{ org_id: seededOrgIds[0] }])
	expect(
		sqlite
			.prepare(`SELECT COUNT(*) AS count FROM feature_flag_org_overrides
		WHERE flag_key = 'files-workspace'`)
			.get(),
	).toEqual({ count: 3 })
})

test('--enable-flag files-workspace turns on sharing links for every seeded org', async () => {
	const { sqlite, env } = createSeedDb()
	seedPreview(sqlite, ['files-workspace'])
	for (const orgId of seededOrgIds) {
		expect(await fileLinkEnabled(env, orgId)).toBe(true)
	}
	seedPreview(sqlite, ['files-workspace'])
	expect(
		sqlite
			.prepare(
				`SELECT COUNT(*) AS count FROM feature_flag_org_overrides WHERE flag_key = 'files-workspace'`,
			)
			.get(),
	).toEqual({ count: seededOrgIds.length })
})

test('a preview reseed without the flag clears the seeded org rows', async () => {
	const { sqlite, env } = createSeedDb()
	seedPreview(sqlite, ['files-workspace'])
	seedPreview(sqlite, [])
	for (const orgId of seededOrgIds) {
		expect(await fileLinkEnabled(env, orgId)).toBe(false)
	}
	expect(
		sqlite
			.prepare(
				`SELECT COUNT(*) AS count FROM feature_flag_user_overrides WHERE flag_key = 'files-workspace'`,
			)
			.get(),
	).toEqual({ count: 0 })
})

test('a preview reseed keeps org rows the seed did not write', async () => {
	const { sqlite, env } = createSeedDb()
	seedPreview(sqlite, [])
	const { orgId } = seedTeamOrgIds(teamOrgSlug)
	sqlite.exec(
		`INSERT INTO feature_flag_org_overrides (flag_key, org_id, enabled, note) VALUES ('files-workspace', '${orgId}', 1, 'Set by an admin')`,
	)
	seedPreview(sqlite, [])
	expect(await fileLinkEnabled(env, orgId)).toBe(true)
})

test('sharing links follow the org row, not a member user override', async () => {
	const { sqlite, env } = createSeedDb()
	seedPreview(sqlite, ['files-workspace'])
	sqlite.exec(`DELETE FROM feature_flag_org_overrides`)
	expect(
		sqlite
			.prepare(
				`SELECT COUNT(*) AS count FROM feature_flag_user_overrides WHERE flag_key = 'files-workspace'`,
			)
			.get(),
	).toEqual({ count: 2 })
	for (const orgId of seededOrgIds) {
		expect(await fileLinkEnabled(env, orgId)).toBe(false)
	}
})

test('--extra-email seeds more preview accounts once each', () => {
	const options = parseArgs([
		'--remote',
		'--env',
		'preview',
		'--extra-email',
		'ec-e2e-ubuntu-latest@example.com',
		'--extra-email',
		'ec-e2e-macos-latest@example.com',
		'--extra-email',
		'ec-e2e-ubuntu-latest@example.com',
	])
	expect(options.extraEmails).toEqual([
		'ec-e2e-ubuntu-latest@example.com',
		'ec-e2e-macos-latest@example.com',
	])
})
