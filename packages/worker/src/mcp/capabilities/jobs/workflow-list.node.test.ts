import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { z } from 'zod'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import * as observability from '#mcp/observability.ts'
import {
	workflowListCapability,
	workflowRunListOutputSchema,
	workflowRunListInputSchema,
} from './workflow-list.ts'

test('workflowRunList rejects unknown keys and suggests supported snake_case filters', () => {
	const result = workflowRunListInputSchema.safeParse({
		workflowId: 'dynwf-1',
		packageId: 'pkg-1',
		name: 'publish',
		limit: 5,
	})
	expect(result.success).toBe(false)
	if (result.success) return
	const message = z.prettifyError(result.error)
	expect(message).toContain(
		'workflowId is not a parameter; did you mean workflow_id?',
	)
	expect(message).toContain(
		'packageId is not a parameter; did you mean package_id?',
	)
	expect(message).toContain('name is not a parameter')
})

test('workflowRunList accepts workflow_id, status, package_id, and since', () => {
	const result = workflowRunListInputSchema.safeParse({
		workflow_id: 'dynwf-1',
		status: 'running',
		package_id: 'pkg-1',
		since: '2026-07-01T00:00:00.000Z',
		limit: 10,
	})
	expect(result.success).toBe(true)
	if (!result.success) return
	expect(result.data).toEqual({
		workflow_id: 'dynwf-1',
		status: 'running',
		package_id: 'pkg-1',
		since: '2026-07-01T00:00:00.000Z',
		limit: 10,
	})
})

test('workflowRunList accepts an opaque cursor', () => {
	const result = workflowRunListInputSchema.safeParse({
		cursor: 'opaque-cursor',
		limit: 100,
	})
	expect(result.success).toBe(true)
})

test('workflowRunList documents idempotency_key as opaque and returns next_cursor', () => {
	const output = z.toJSONSchema(workflowRunListOutputSchema) as unknown as {
		properties: {
			next_cursor: unknown
			workflows: {
				items: { properties: Record<string, { description?: string }> }
			}
		}
	}
	expect(output.properties.next_cursor).toBeDefined()
	expect(
		output.properties.workflows.items.properties['idempotency_key']
			?.description,
	).toMatch(/opaque/i)
})

test('workflowRunList rejects invalid since timestamps at parse_input as McpCallerError', async () => {
	const ctx = {
		env: {} as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			user: {
				userId: personIdFromStored('user-1'),
				email: 'user@example.com',
				displayName: 'User',
			},
		}),
	}
	for (const badSince of ['not-a-date', '2026-07-01', '']) {
		const logSpy = vi.spyOn(observability, 'logMcpEvent')
		const error = await workflowListCapability
			.handler({ since: badSince }, ctx)
			.catch((caught: unknown) => caught)
		const failure = logSpy.mock.calls
			.map(([event]) => event)
			.find(
				(event) =>
					event.capabilityName === workflowListCapability.name &&
					event.outcome === 'failure',
			)
		logSpy.mockRestore()

		expect(error).toBeInstanceOf(McpCallerError)
		expect(error).toMatchObject({
			code: 'invalid_request',
			message: expect.stringMatching(/ISO 8601/i),
		})
		expect(error instanceof Error ? error.message : '').toContain('since')
		expect(failure).toMatchObject({
			failurePhase: 'parse_input',
			errorName: 'McpCallerError',
		})
	}
})
