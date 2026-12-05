import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'

const mockModule = vi.hoisted(() => ({
	cancelWorkflowRunForUser: vi.fn(),
	listWorkflowRunPageForUser: vi.fn(),
}))

vi.mock('#worker/package-runtime/package-workflows.ts', () => ({
	cancelWorkflowRunForUser: (...args: Array<unknown>) =>
		mockModule.cancelWorkflowRunForUser(...args),
	listWorkflowRunPageForUser: (...args: Array<unknown>) =>
		mockModule.listWorkflowRunPageForUser(...args),
}))

const { workflowCancelCapability } = await import('./workflow-cancel.ts')

test('workflowRunCancel maps service outcomes for the signed-in user', async () => {
	const sqlite = new DatabaseSync(':memory:', {
		enableForeignKeyConstraints: false,
	})
	applyAllMigrations(
		sqlite,
		new URL('../../../../migrations/', import.meta.url),
	)
	const db = createD1FromSqlite(sqlite)
	await provisionPersonalOrg(db, {
		stableUserId: 'user-123',
		username: 'user-123',
	})
	const env = { APP_DB: db } as unknown as Env
	const callerContext = createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://example.com',
		user: {
			userId: personIdFromStored('user-123'),
			email: 'user@example.com',
			displayName: 'User Example',
		},
	})

	mockModule.listWorkflowRunPageForUser.mockResolvedValueOnce({
		workflows: [],
		nextCursor: null,
	})
	await expect(
		workflowCancelCapability.handler(
			{ id: 'dynwf-missing' },
			{ env, callerContext },
		),
	).rejects.toThrow('was not found for the current user')

	mockModule.listWorkflowRunPageForUser.mockResolvedValueOnce({
		workflows: [],
		nextCursor: null,
	})
	await expect(
		workflowCancelCapability.handler(
			{ id: 'dynwf-missing' },
			{
				env,
				callerContext: createMcpCallerContext({
					source: { kind: 'mcp-oauth' },
					baseUrl: 'https://example.com',
					user: callerContext.user,
					scopes: ['job:read'],
				}),
			},
		),
	).rejects.toMatchObject({
		name: 'AuthorizationError',
		permission: 'job:execute',
	})

	mockModule.listWorkflowRunPageForUser.mockResolvedValueOnce({
		workflows: [{ id: 'dynwf-123', packageId: null, sourceId: null }],
		nextCursor: null,
	})
	mockModule.cancelWorkflowRunForUser.mockResolvedValueOnce({
		outcome: 'cancelled',
		run: {
			id: 'dynwf-123',
			status: 'cancelled',
		},
	})
	const cancelled = await workflowCancelCapability.handler(
		{ id: 'dynwf-123' },
		{ env, callerContext },
	)
	expect(cancelled).toEqual({
		id: 'dynwf-123',
		cancelled: true,
		already_terminal: false,
		status: 'cancelled',
		message: 'Workflow run cancelled.',
	})

	mockModule.listWorkflowRunPageForUser.mockResolvedValueOnce({
		workflows: [{ id: 'dynwf-done', packageId: null, sourceId: null }],
		nextCursor: null,
	})
	mockModule.cancelWorkflowRunForUser.mockResolvedValueOnce({
		outcome: 'already_terminal',
		run: {
			id: 'dynwf-done',
			status: 'complete',
		},
	})
	const alreadyTerminal = await workflowCancelCapability.handler(
		{ id: 'dynwf-done' },
		{ env, callerContext },
	)
	expect(alreadyTerminal).toMatchObject({
		id: 'dynwf-done',
		cancelled: false,
		already_terminal: true,
		status: 'complete',
	})
	expect(alreadyTerminal.message).toContain('complete')
	expect(mockModule.cancelWorkflowRunForUser).toHaveBeenCalledWith({
		env,
		userId: ownerIdFromStored('user-123'),
		workflowRunId: 'dynwf-123',
	})
	sqlite.close()
})
