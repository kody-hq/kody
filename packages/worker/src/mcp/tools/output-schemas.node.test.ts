/**
 * Advertising an MCP `outputSchema` makes strict clients (Claude Code, the
 * MCP SDK Ajv validator) reject any `structuredContent` key missing from the
 * advertised JSON Schema (`additionalProperties: false`). Server-side Zod
 * `safeParse` strips unknown keys and cannot catch that drift.
 *
 * These tests convert each tool's Zod field record the same way tools/list
 * does, then validate representative envelopes with Ajv — including usage,
 * admission, entitlement, and search rateLimit paths.
 */

import { expect, test } from 'vitest'
import type { GuestResultBlock } from '#worker/guest/guest-result-block.ts'
import { apiToolOutputSchema } from './api.ts'
import { executeToolOutputSchema } from './execute.ts'
import {
	expectMcpToolStructuredContent,
	validateMcpToolStructuredContent,
} from '#worker/test-support/mcp-tool-output-validation.ts'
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

test('search structured content passes strict client validation for all return paths', () => {
	const payloads = [
		{
			conversationId: 'c1',
			timing,
			result: {
				offline: false,
				warnings: [],
				telemetry: { topResultTypes: ['capability'] },
				phaseTimings: { formattingMs: 2 },
				matches: [{ type: 'capability', name: 'emailSend' }],
			},
		},
		{
			conversationId: 'c1',
			timing,
			result: { entityRef: 'capability:x' },
		},
		{
			conversationId: 'c1',
			timing,
			result: [{ entityRef: 'capability:a', error: 'not found' }],
			error: 'All entity lookups failed.',
		},
		{
			conversationId: 'c1',
			timing,
			result: [
				{ entityRef: 'guide:a#one', guideMetadataRef: 'guide:a' },
				{ entityRef: 'guide:a#two', guideMetadataRef: 'guide:a' },
			],
			guides: {
				'guide:a': { id: 'a', title: 'A', description: 'd', sections: [] },
			},
		},
		{ conversationId: 'c1', timing, error: 'Provide "query".' },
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
			expectMcpToolStructuredContent(
				searchToolOutputSchema,
				guest ? { ...payload, guest } : payload,
			)
		}
	}
})

test('execute structured content passes strict client validation for all return paths', () => {
	const payloads = [
		{
			conversationId: 'c1',
			timing: { ...timing, serverTiming: [{ name: 'registry', ms: 5 }] },
			returnedBytes: 42,
			result: { anything: ['goes', 1, null] },
			logs: ['log line', { level: 'warn' }],
			warnings: ['Consider integration auth helpers for api.example.com.'],
			memories: { surfaced: [], suppressedCount: 0 },
			usage,
		},
		{
			conversationId: 'c1',
			timing,
			returnedBytes: 100000,
			truncated: true,
			note: 'Result truncated to fit responseLimit.',
			result: 'partial…',
			logs: [],
			usage,
		},
		{
			conversationId: 'c1',
			timing,
			returnedBytes: 0,
			error: 'ReferenceError: foo is not defined',
			errorDetails: { phase: 'sandbox' },
			logs: [],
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
			runId: 'run-1',
			replayed: true,
			returnedBytes: 0,
			result: { ok: true },
			logs: [],
			usage,
		},
		{
			conversationId: 'c1',
			timing,
			runId: 'run-1',
			idempotencyKey: 'execute:key-1',
			inProgress: true,
			status: 'running',
			ranOn: {
				kind: 'cloud',
				id: 'cloud',
				name: 'Kody cloud',
				attempts: [],
				fellBackToCloud: false,
			},
			usage,
		},
		{
			conversationId: 'c1',
			timing,
			runId: 'run-2',
			idempotencyKey: 'execute:key-2',
			replayed: true,
			returnedBytes: 0,
			error: 'Sandbox failed.',
			errorName: 'TypeError',
			errorDetails: { phase: 'sandbox' },
			logs: [],
			usage,
		},
		{
			conversationId: 'c1',
			timing,
			error: 'No execution context available (no_execution_context_available)',
			errorCode: 'no_execution_context_available',
			attempts: [{ target: 'ec_1', name: 'laptop', outcome: 'offline' }],
			usage,
		},
		{
			conversationId: 'c1',
			timing,
			runId: 'run-3',
			result: { ok: true },
			ranOn: {
				kind: 'context',
				id: 'ec_1',
				name: 'laptop',
				attempts: [{ target: 'ec_1', name: 'laptop', outcome: 'ran' }],
				fellBackToCloud: false,
				workerUnits: 0,
			},
			executionContext: {
				id: 'ec_1',
				name: 'laptop',
				attempts: [{ target: 'ec_1', name: 'laptop', outcome: 'ran' }],
				fellBackToCloud: false,
			},
			notices: [
				{
					kind: 'context-elevation',
					contextId: 'ec_1',
					contextName: 'laptop',
					fingerprint: 'fp-1',
					summary: 'Elevated context',
					href: '/contexts/ec_1',
					dismissible: true,
				},
			],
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
			expectMcpToolStructuredContent(
				executeToolOutputSchema,
				guest ? { ...payload, guest } : payload,
			)
		}
	}
})

test('api structured content passes strict client validation for success and error paths', () => {
	const payloads = [
		{
			operationId: 'metaGetCurrentUser',
			result: { user: { email: 'a@example.com' } },
		},
		{
			operationId: 'webhookSyntheticDispatch',
			error: {
				code: 'not_found',
				message: 'Unknown operationId "webhookSyntheticDispatch".',
			},
		},
		{
			operationId: 'packageList',
			result: { packages: [] },
			truncated: true,
			note: 'Result truncated to fit the response limit.',
		},
	]
	for (const payload of payloads) {
		expectMcpToolStructuredContent(apiToolOutputSchema, payload)
	}
})

test('strict validation rejects undeclared top-level fields the way Claude Code does', () => {
	const withExtra = {
		conversationId: 'c1',
		timing,
		returnedBytes: 1,
		result: { ok: true },
		logs: [],
		usage,
		storage: { id: 'bucket-1' },
	}
	const result = validateMcpToolStructuredContent(
		executeToolOutputSchema,
		withExtra,
	)
	expect(result.valid).toBe(false)
	if (result.valid) throw new Error('expected invalid')
	expect(result.errorMessage).toContain('must NOT have additional properties')

	const searchWithExtra = {
		conversationId: 'c1',
		timing,
		error: 'boom',
		unexpected: true,
	}
	const searchResult = validateMcpToolStructuredContent(
		searchToolOutputSchema,
		searchWithExtra,
	)
	expect(searchResult.valid).toBe(false)
})

test('stale execute schema without usage rejects modern usage responses', () => {
	// Documents the 2026-10-11 Claude Code failure: clients that cached
	// tools/list from before #3267 (usage on every execute response) reject
	// live structuredContent with "data must NOT have additional properties".
	const { usage: _usage, ...staleFields } = executeToolOutputSchema
	void _usage
	const modernResponse = {
		conversationId: 'c1',
		timing,
		returnedBytes: 1,
		result: { ok: true },
		logs: [],
		usage,
	}
	const result = validateMcpToolStructuredContent(staleFields, modernResponse)
	expect(result.valid).toBe(false)
	if (result.valid) throw new Error('expected invalid')
	expect(result.errorMessage).toContain('must NOT have additional properties')
})

test('strict validation enforces guest schema and rejects stale or extra guest keys', () => {
	const { guest: _guest, ...staleWithoutGuest } = executeToolOutputSchema
	void _guest
	const guestFollowResponse = {
		conversationId: 'c1',
		timing,
		runId: 'run-1',
		idempotencyKey: 'execute:key-1',
		inProgress: true,
		status: 'running',
		usage,
		guest: activeGuest,
	}
	const staleResult = validateMcpToolStructuredContent(
		staleWithoutGuest,
		guestFollowResponse,
	)
	expect(staleResult.valid).toBe(false)
	if (staleResult.valid) throw new Error('expected invalid')
	expect(staleResult.errorMessage).toContain(
		'must NOT have additional properties',
	)

	const extraGuestKeyResult = validateMcpToolStructuredContent(
		executeToolOutputSchema,
		{
			...guestFollowResponse,
			guest: { ...activeGuest, undeclaredField: true },
		},
	)
	expect(extraGuestKeyResult.valid).toBe(false)
	if (extraGuestKeyResult.valid) throw new Error('expected invalid')
	expect(extraGuestKeyResult.errorMessage).toContain(
		'must NOT have additional properties',
	)
})
