import { expect, test } from 'vitest'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { createOpenApiTestHarness } from '#worker/test-support/open-api-http.ts'
import { resolveMcpCallWorkspace } from '../../call-workspace.ts'
import { createMcpCallerContext } from '../../context.ts'
import {
	experimentListCapability,
	experimentSetCapability,
} from './experiments.ts'

async function createPerson() {
	const { sqlite, userId, env } = await createOpenApiTestHarness()
	// The files flag has a global row for the experiments audience; MCP Tasks has none.
	sqlite.exec(`
		INSERT INTO feature_flags (key, enabled, audience)
		VALUES ('files-workspace', 1, 'experiments_opt_in')
	`)
	const { id, orgId, slug } = sqlite
		.prepare(
			`SELECT u.id, o.id AS orgId, o.slug FROM users u
			 JOIN orgs o ON o.id = u.personal_org_id WHERE u.stable_user_id = ?`,
		)
		.get(userId) as { id: number; orgId: string; slug: string }
	const caller = await resolveMcpCallWorkspace(
		env,
		createMcpCallerContext({
			baseUrl: 'http://localhost',
			source: { kind: 'mcp-oauth' },
			user: {
				userId: personIdFromStored(userId),
				email: 'api-user@example.com',
				displayName: 'API User',
			},
			orgRouting: { mode: 'all' },
		}),
		slug,
	)
	const ctx = { env, callerContext: caller }
	return {
		sqlite,
		id,
		orgId,
		async list() {
			const { experiments } = await experimentListCapability.handler({}, ctx)
			return Object.fromEntries(
				experiments
					.filter(({ id }) => id === 'files' || id === 'mcp-tasks')
					.map(({ id, enabled, choice }) => [id, { enabled, choice }]),
			)
		},
		async set(experiment: 'files' | 'mcp-tasks', enabled: boolean) {
			const state = await experimentSetCapability.handler(
				{ experiment, enabled },
				ctx,
			)
			return { enabled: state.enabled, choice: state.choice }
		},
	}
}

const on = { enabled: true, choice: 'you' }
const off = { enabled: false, choice: 'you' }

test('a person turns Files and MCP Tasks on and off for themselves', async () => {
	const person = await createPerson()
	expect(await person.list()).toEqual({
		files: { enabled: false, choice: 'kody' },
		'mcp-tasks': { enabled: false, choice: 'kody' },
	})
	for (const experiment of ['files', 'mcp-tasks'] as const) {
		expect(await person.set(experiment, true)).toEqual(on)
		expect(await person.set(experiment, false)).toEqual(off)
	}
	person.sqlite.exec('UPDATE users SET experiments_opt_in = 1')
	expect(await person.list()).toEqual({ files: off, 'mcp-tasks': off })
})

test('experimenters and workspaces with an override keep Files and MCP Tasks', async () => {
	const person = await createPerson()
	person.sqlite.exec('UPDATE users SET experiments_opt_in = 1')
	expect(await person.list()).toEqual({
		files: { enabled: true, choice: 'kody' },
		'mcp-tasks': { enabled: false, choice: 'kody' },
	})
	person.sqlite.exec('UPDATE users SET experiments_opt_in = 0')
	const insert = person.sqlite.prepare(
		`INSERT INTO feature_flag_org_overrides (flag_key, org_id, enabled)
		 VALUES (?, ?, 1)`,
	)
	insert.run('files-workspace', person.orgId)
	insert.run('mcp-tasks', person.orgId)
	expect(await person.list()).toEqual({
		files: { enabled: true, choice: 'kody' },
		'mcp-tasks': { enabled: true, choice: 'kody' },
	})
})

test('a global disable keeps MCP Tasks off for every opt-in', async () => {
	const person = await createPerson()
	await person.set('mcp-tasks', true)
	person.sqlite.exec(
		"INSERT INTO feature_flags (key, enabled) VALUES ('mcp-tasks', 0)",
	)
	expect((await person.list())['mcp-tasks']).toEqual({
		enabled: false,
		choice: 'kody',
	})
})
