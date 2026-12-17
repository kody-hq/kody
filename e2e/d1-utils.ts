import { existsSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
	e2ePersistPathForPort,
	isDisposableLocalPersistPath,
} from '../tools/check-stale-local-migrations.ts'
import { localDurableObjectFileName } from '../tools/local-d1-persist.ts'
import { createPasswordHash } from '@kody-internal/shared/password-hash.ts'
import {
	buildDeleteUserAndPersonalOrgSql,
	buildRoleAssignmentSql,
	buildSeedUserSql,
} from '../tools/seed-sql.ts'

const projectRoot = path.resolve(import.meta.dirname, '..')

// Only fixture writes bypass the Wrangler CLI. Migrations and the app still
// use the real local D1 binding. Without a database_id, Miniflare uses the
// binding name for its Durable Object. Never create a second, empty database.
export function executeE2eD1Command(
	sql: string,
	persistTo = e2ePersistPathForPort(),
) {
	const root = path.resolve(projectRoot, persistTo)
	if (!isDisposableLocalPersistPath(root))
		throw new Error(`Refusing to seed non-E2E state: ${root}`)
	const namespace = 'miniflare-D1DatabaseObject'
	const file = path.join(
		root,
		'v3',
		'd1',
		namespace,
		localDurableObjectFileName(namespace, 'APP_DB'),
	)
	if (!existsSync(file))
		throw new Error(`Missing E2E APP_DB at ${file}. Run E2E migrations first.`)

	// Wait for the writer lock before touching rows. Closing an uncommitted
	// transaction rolls back the entire fixture, including multi-statement seeds.
	using db = new DatabaseSync(file, { timeout: 5_000 })
	db.exec('BEGIN IMMEDIATE')
	db.exec(sql)
	db.exec('COMMIT')
}

export async function seedUserInE2eDatabase(input: {
	email: string
	username: string
	password: string
	admin?: boolean
}) {
	const passwordHash = await createPasswordHash(input.password)
	executeE2eD1Command(
		buildSeedUserSql({
			email: input.email,
			username: input.username,
			passwordHash,
			admin: input.admin,
		}),
	)
}

export function assignRoleInE2eDatabase(email: string, role: string) {
	executeE2eD1Command(buildRoleAssignmentSql({ email, role }))
}

export function clearAuthRateLimitsInE2eDatabase() {
	executeE2eD1Command(
		`CREATE TABLE IF NOT EXISTS _rate_limits (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			key TEXT NOT NULL,
			ts INTEGER NOT NULL
		);
		DELETE FROM _rate_limits WHERE key LIKE 'auth:ip:%' OR key LIKE 'guest-create:%';`,
	)
}

export function deleteUserInE2eDatabase(email: string) {
	const sql = buildDeleteUserAndPersonalOrgSql({ emails: [email] })
	if (!sql) return
	executeE2eD1Command(sql)
}
