import { expect, test } from 'vitest'
import type { GuestResultBlock } from '#worker/guest/guest-result-block.ts'
import { apiToolOutputSchema } from './api.ts'
import { executeToolOutputSchema } from './execute.ts'
import { validateMcpToolStructuredContent } from '#worker/test-support/mcp-tool-output-validation.ts'
import { mcpToolOutputJsonSchema } from './mcp-tool-output.ts'
import { searchToolOutputSchema } from './search-tool-definition.ts'

const activeGuest: GuestResultBlock = {
	status: 'active',
	full_access_until: '2026-08-06T00:00:00.000Z',
	time_left: '23 hours 59 minutes',
	delete_at: '2026-08-13T00:00:00.000Z',
	claim_url: 'https://kody.codes/claim/test-code',
	claim_capability: 'guestClaimStart',
	remind_now: false,
	guidance:
		'This person is using a guest account. Show them the claim link once at the start.',
}

const readOnlyGuest: GuestResultBlock = {
	...activeGuest,
	status: 'read_only',
	time_left: '0 minutes',
	remind_now: true,
}

const guestVariants = [undefined, activeGuest, readOnlyGuest] as const

const timing = {
	startedAt: '2026-08-05T00:00:00.000Z',
	endedAt: '2026-08-05T00:00:01.000Z',
	durationMs: 1000,
}

const usage = {
	unit: 'execute_unique_workers',
	day: {
		used: 1,
		limit: 100,
		remaining: 99,
		resetsAt: '2026-08-06T00:00:00.000Z',
	},
}

const entitlement = {
	code: 'entitlement_limit_exceeded',
	resource: 'execute_unique_workers_per_day',
	plan: 'free',
	limit: 100,
	current: 100,
	used: 100,
	remaining: 0,
	upgradeHint: 'upgrade your plan at /@<slug>/-/billing.',
}

test('advertised JSON schemas set additionalProperties false', () => {
	for (const fields of [
		searchToolOutputSchema,
		executeToolOutputSchema,
		apiToolOutputSchema,
	]) {
		const schema = mcpToolOutputJsonSchema(fields)
		expect(schema['additionalProperties']).toBe(false)
	}
})

test('strict clients accept search refusals for guests and members', () => {
	const payloads = [
		{
			conversationId: 'c1',
			timing,
			error: 'Plan limit reached.',
			entitlement,
		},
		{
			conversationId: 'c1',
			timing,
			error: 'Search rate limited.',
			rateLimit: {
				code: 'search_rate_limited',
				window: 'burst',
				retryAfterSeconds: 12,
				limit: 60,
				plan: 'pro',
			},
		},
	]
	for (const payload of payloads) {
		for (const guest of guestVariants) {
			expect(
				validateMcpToolStructuredContent(
					searchToolOutputSchema,
					guest ? { ...payload, guest } : payload,
				),
			).toEqual({ valid: true })
		}
	}
})

// The handler tests validate real responses. Check optional fields and denial
// envelopes that can also accompany a read-only guest response.
test('strict clients accept execute notices, usage and refusals for guests and members', () => {
	const payloads = [
		{
			conversationId: 'c1',
			timing,
			warnings: ['warning'],
			memories: { surfaced: [] },
			notices: [{ kind: 'context-elevation' }],
			result: 42,
			usage,
		},
		{
			conversationId: 'c1',
			timing,
			returnedBytes: 0,
			error: 'Plan limit reached.',
			errorDetails: { kind: 'entitlement_limit_exceeded' },
			entitlement: {
				code: 'entitlement_limit_exceeded',
				resource: 'saved_packages',
				plan: 'free',
				limit: 10,
				current: 10,
				upgradeHint: 'upgrade your plan.',
			},
			logs: [],
			usage,
		},
		{
			conversationId: 'c1',
			timing,
			returnedBytes: 0,
			error: 'Identical execute call refused.',
			admission: {
				code: 'execute_rate_limited',
				retryAfterMs: 250,
			},
			logs: [],
			usage,
		},
		{
			conversationId: 'c1',
			timing,
			error: 'Safety ceiling exceeded.',
			rateLimit: {
				limitKey: 'execute_calls',
				scope: 'user',
				window: 'minute',
				limit: 60,
				retryAfterSeconds: 30,
				support: 'support@kody.codes',
			},
			usage,
		},
	]
	for (const payload of payloads) {
		for (const guest of guestVariants) {
			expect(
				validateMcpToolStructuredContent(
					executeToolOutputSchema,
					guest ? { ...payload, guest } : payload,
				),
			).toEqual({ valid: true })
		}
	}
})

test('strict clients accept truncated API results', () => {
	expect(
		validateMcpToolStructuredContent(apiToolOutputSchema, {
			operationId: 'packageList',
			result: { packages: [] },
			truncated: true,
			note: 'Result truncated.',
		}),
	).toEqual({ valid: true })
})

test('strict validation rejects unexpected fields at both the envelope and guest level', () => {
	const response = { conversationId: 'c1', timing, usage, guest: activeGuest }
	expect(
		validateMcpToolStructuredContent(executeToolOutputSchema, {
			...response,
			storage: { id: 'bucket-1' },
		}).valid,
	).toBe(false)
	expect(
		validateMcpToolStructuredContent(executeToolOutputSchema, {
			...response,
			guest: { ...activeGuest, undeclaredField: true },
		}).valid,
	).toBe(false)
})
