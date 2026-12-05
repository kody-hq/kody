import { expect, test } from 'vitest'
import { migrationRollbackSafetyError } from './check-migration-rollback-safety.ts'

test.each([
	'DROP TABLE IF EXISTS grants;',
	'ALTER TABLE "people" RENAME COLUMN name TO display_name;',
	'ALTER TABLE [v1] RENAME TO v2;',
	"UPDATE api_tokens SET scopes_json = replace(scopes_json, 'old:read', 'new:read');",
	"INSERT INTO rewrites VALUES ('secret:read_local', 'secret:read'); DELETE FROM grant_permissions WHERE permission IN (SELECT old FROM rewrites);",
])('requires a compatibility note for risky new migration: %s', (sql) => {
	expect(migrationRollbackSafetyError('9999-test.sql', sql)).toContain(
		'may break Worker rollback',
	)
})

test.each([
	'-- DROP TABLE old;\nCREATE TABLE new (id INTEGER);',
	'ALTER TABLE live ADD COLUMN new_name TEXT;',
	'-- rollback-safety: contract Old readers were retired in the prior release.\nDROP TABLE old;',
])('allows migrations that are additive or document a contract: %s', (sql) => {
	expect(migrationRollbackSafetyError('9999-test.sql', sql)).toBeNull()
})
