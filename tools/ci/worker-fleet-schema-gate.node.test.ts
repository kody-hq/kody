import { expect, test } from 'vitest'
import { fleetMigrationError } from './worker-fleet-schema-gate.ts'

test('blocks edits to shipped SQL and destructive or contract rollout migrations', () => {
	expect(fleetMigrationError('existing.sql', 'M', '')).toMatch(
		/Already-shipped/,
	)
	expect(fleetMigrationError('new.sql', 'A', 'DROP TABLE grants;')).toMatch(
		/rollback/,
	)
	expect(
		fleetMigrationError(
			'new.sql',
			'A',
			'-- rollback-safety: contract retired\nDROP TABLE grants;',
		),
	).toMatch(/separate rollout/)
})

test('accepts additive schema and annotated rollback-readable repair', () => {
	expect(
		fleetMigrationError('new.sql', 'A', 'CREATE TABLE coverage (id TEXT);'),
	).toBeNull()
	expect(
		fleetMigrationError(
			'new.sql',
			'A',
			"-- rollback-safety: expand restore old atom\nUPDATE api_tokens SET scopes = 'integration:read';",
		),
	).toBeNull()
})
