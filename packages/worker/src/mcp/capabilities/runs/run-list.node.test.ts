import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { z } from 'zod'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import * as observability from '#mcp/observability.ts'
import { runListCapability, runListInputSchema } from './run-list.ts'
import { runSummaryCapability } from './run-summary.ts'

function createCapabilityContext() {
	return {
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
}

test('runList rejects unknown keys and suggests supported snake_case filters', () => {
	const result = runListInputSchema.safeParse({
		surface: 'webhook',
		errorTriage: 'all',
		name: 'wake',
		packageId: 'pkg-1',
		limit: 5,
	})
	expect(result.success).toBe(false)
	if (result.success) return
	const message = z.prettifyError(result.error)
	expect(message).toContain(
		'errorTriage is not a parameter; did you mean error_triage?',
	)
	expect(message).toContain('name is not a parameter')
	expect(message).toContain(
		'packageId is not a parameter; did you mean package_id?',
	)
})

test('runList accepts started_by as an exact person-id filter', () => {
	const result = runListInputSchema.safeParse({
		started_by: 'person-alice',
		error_triage: 'all',
	})
	expect(result.success).toBe(true)
	if (!result.success) return
	expect(result.data.started_by).toBe('person-alice')
})

test('runList accepts ISO 8601 timestamps with Z or timezone offset for since', () => {
	for (const since of [
		'2026-07-01T00:00:00.000Z',
		'2026-07-01T00:00:00Z',
		'2026-10-11T00:56:00-06:00',
	]) {
		const result = runListInputSchema.safeParse({ since })
		expect(result.success).toBe(true)
	}
})

test('runList and runSummary reject invalid since timestamps at parse_input as McpCallerError', async () => {
	for (const capability of [runListCapability, runSummaryCapability]) {
		for (const badSince of ['not-a-date', '2026-07-01', '']) {
			const logSpy = vi.spyOn(observability, 'logMcpEvent')
			const error = await capability
				.handler({ since: badSince }, createCapabilityContext())
				.catch((caught: unknown) => caught)
			const failure = logSpy.mock.calls
				.map(([event]) => event)
				.find(
					(event) =>
						event.capabilityName === capability.name &&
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
	}
})
