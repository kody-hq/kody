import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { assembleMcpServerInstructionsForCaller } from './assemble-mcp-server-instructions.ts'
import { createMcpCallerContext } from './context.ts'

test('a failed org kind read drops only the workspace note', async () => {
	using sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE users (stable_user_id TEXT, personal_org_id TEXT, deleted_at TEXT, deleting_at TEXT);
		CREATE TABLE mcp_user_server_instructions (user_id TEXT, instructions TEXT, deleted_at TEXT, deleting_at TEXT);
		INSERT INTO users VALUES ('person', 'person', NULL, NULL);
		INSERT INTO mcp_user_server_instructions VALUES ('person', 'Always answer in French.', NULL, NULL);
	`)
	const assemble = () =>
		assembleMcpServerInstructionsForCaller({
			env: { APP_DB: createD1FromSqlite(sqlite) } as Env,
			callerContext: createMcpCallerContext({
				source: { kind: 'mcp-oauth' },
				baseUrl: 'https://example.com',
				executionOrigin: 'interactive',
				user: {
					userId: personIdFromStored('person'),
					email: 'person@example.com',
					displayName: 'Person',
				},
				orgBinding: { org: { id: 'person', slug: 'ada' }, role: 'owner' },
			}),
		})

	const complete = await assemble()
	expect(complete).toContain('Always answer in French.')
	expect(complete).toContain('@ada (personal workspace)')

	sqlite.exec('DROP TABLE users')
	const withoutKind = await assemble()
	expect(withoutKind).toContain('Always answer in French.')
	expect(withoutKind).not.toContain('@ada')

	sqlite.exec('DROP TABLE mcp_user_server_instructions')
	await expect(assemble()).rejects.toThrow('mcp_user_server_instructions')
})
