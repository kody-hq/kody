import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { bindWorkflowEffectRun } from '#worker/package-runtime/workflow-effect-journal.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { capabilityProxyWorkflowEffectScope } from './capability-proxy-workflow-effect-scope.ts'

const userId = 'org-1' as OwnerId
const scope = {
	userId,
	workflowId: 'workflow-1',
	step: 'invoke saved package workflow export',
	attempt: 2,
}

async function setup() {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(
		readFileSync(
			new URL(
				'../../migrations/0325-workflow-effect-journal.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	const db = createD1FromSqlite(sqlite)
	await bindWorkflowEffectRun({ db, scope, runId: 'context-run-1' })
	return (credential: { kind: string; id: string } | null) =>
		({
			env: { APP_DB: db },
			callerContext: { request: { org: { id: userId }, credential } },
		}) as unknown as Parameters<typeof capabilityProxyWorkflowEffectScope>[0]
}

const post = new Request('https://api.example.test/items', { method: 'POST' })

test('a write from a context run bound to a workflow step gets that step scope', async () => {
	const ctx = await setup()
	await expect(
		capabilityProxyWorkflowEffectScope(
			ctx({ kind: 'execution-context-run', id: 'context-run-1' }),
			post,
		),
	).resolves.toEqual(scope)
})

test('reads, unbound runs, and other credentials are not journaled', async () => {
	const ctx = await setup()
	const contextRun = ctx({ kind: 'execution-context-run', id: 'context-run-1' })
	await expect(
		capabilityProxyWorkflowEffectScope(
			contextRun,
			new Request('https://api.example.test/items'),
		),
	).resolves.toBeNull()
	await expect(
		capabilityProxyWorkflowEffectScope(
			ctx({ kind: 'execution-context-run', id: 'context-run-2' }),
			post,
		),
	).resolves.toBeNull()
	await expect(
		capabilityProxyWorkflowEffectScope(
			ctx({ kind: 'api-token', id: 'context-run-1' }),
			post,
		),
	).resolves.toBeNull()
	await expect(
		capabilityProxyWorkflowEffectScope(ctx(null), post),
	).resolves.toBeNull()
})
