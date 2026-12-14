import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type * as MemoryService from '#mcp/memory/service.ts'
import { expect, test, vi } from 'vitest'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { toApiError } from '#worker/open-api/errors.ts'
const mockModule = vi.hoisted(() => ({
	deleteMemory: vi.fn(),
	getMemory: vi.fn(),
	searchMemoryRecords: vi.fn(),
	verifyMemoryCandidate: vi.fn(),
}))

vi.mock('#mcp/memory/service.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof MemoryService>()
	return {
		...actual,
		deleteMemory: (...args: Array<unknown>) => mockModule.deleteMemory(...args),
		getMemory: (...args: Array<unknown>) => mockModule.getMemory(...args),
		searchMemoryRecords: (...args: Array<unknown>) =>
			mockModule.searchMemoryRecords(...args),
		verifyMemoryCandidate: (...args: Array<unknown>) =>
			mockModule.verifyMemoryCandidate(...args),
	}
})

const { metaMemoryDeleteCapability } = await import('./meta-memory-delete.ts')
const { metaMemorySearchCapability } = await import('./meta-memory-search.ts')
const { metaMemoryUpsertCapability } = await import('./meta-memory-upsert.ts')
const {
	memoryDetailsMaxLength,
	memorySubjectMaxLength,
	memorySummaryMaxLength,
} = await import('./meta-memory-shared.ts')
const { metaMemoryVerifyCapability } = await import('./meta-memory-verify.ts')

function createSignedInCapabilityContext() {
	return {
		env: {} as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			user: {
				userId: personIdFromStored('user-123'),
				email: 'user@example.com',
				displayName: 'User',
			},
		}),
	}
}

test('memory verification and upsert report the limit and actual length of oversized fields', async () => {
	const context = createSignedInCapabilityContext()
	const oversize = {
		subject: 'x'.repeat(memorySubjectMaxLength + 1),
		summary: 'x'.repeat(memorySummaryMaxLength + 1),
		details: 'x'.repeat(memoryDetailsMaxLength + 1),
	}
	async function expectLimits(call: Promise<unknown>) {
		const error = await call.catch((caught: unknown) => caught)
		expect(error).toBeInstanceOf(McpCallerError)
		expect((error as Error).message).toContain(
			'subject must be at most 200 characters, got 201',
		)
		expect((error as Error).message).toContain(
			'summary must be at most 500 characters, got 501',
		)
		expect((error as Error).message).toContain(
			'details must be at most 2000 characters, got 2001',
		)
	}
	await expectLimits(metaMemoryVerifyCapability.handler(oversize, context))
	await expectLimits(
		metaMemoryUpsertCapability.handler(
			{ ...oversize, verified_by_agent: true },
			context,
		),
	)
})

test('memory capabilities support a verify-first mutation workflow', async () => {
	mockModule.searchMemoryRecords.mockResolvedValueOnce({
		query: 'theme preference',
		matches: [
			{
				id: 'memory-1',
				category: 'preference',
				status: 'active',
				subject: 'Preferred editor theme',
				summary: 'User prefers a dark editor theme.',
				details: '',
				tags: ['theme'],
				sourceUris: ['https://docs.example.com/preferences/editor-theme'],
				dedupeKey: 'pref:editor-theme',
				createdAt: '2026-01-01T00:00:00.000Z',
				updatedAt: '2026-01-02T00:00:00.000Z',
				lastAccessedAt: null,
				deletedAt: null,
				score: 0.98,
			},
		],
		suppressedCount: 0,
	})

	const searchResult = await metaMemorySearchCapability.handler(
		{
			query: 'theme preference',
		},
		createSignedInCapabilityContext(),
	)

	expect(mockModule.searchMemoryRecords).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerIdFromStored('user-123'),
			query: 'theme preference',
		}),
	)
	expect(searchResult.matches).toEqual([
		expect.objectContaining({
			id: 'memory-1',
			can_mutate: true,
		}),
	])

	mockModule.verifyMemoryCandidate.mockResolvedValueOnce({
		candidate: {
			subject: 'Editor theme preference',
			summary: 'User prefers dark mode in editors.',
			details: 'Long supporting details that should stay out of verify output.',
			category: 'preference',
			tags: ['theme'],
			source_uris: ['https://docs.example.com/preferences/editor-theme'],
			dedupe_key: 'pref:editor-theme',
		},
		relatedMemories: [
			{
				memory: {
					id: 'memory-1',
					category: 'preference',
					status: 'active',
					subject: 'Preferred editor theme',
					summary: 'User prefers a dark theme in editors.',
					details:
						'Existing stored details should also stay out of verify output.',
					tags: ['theme', 'dark-mode'],
					sourceUris: ['https://docs.example.com/preferences/editor-theme'],
					dedupeKey: 'pref:editor-theme',
				},
				score: 0.98,
			},
		],
		suppressedCount: 0,
	})

	const verifyResult = await metaMemoryVerifyCapability.handler(
		{
			subject: 'Editor theme preference',
			summary: 'User prefers dark mode in editors.',
			details: 'Candidate details still need to reach the verify service.',
			category: 'preference',
			tags: ['theme'],
			source_uris: ['https://docs.example.com/preferences/editor-theme'],
			dedupe_key: 'pref:editor-theme',
		},
		createSignedInCapabilityContext(),
	)

	expect(mockModule.verifyMemoryCandidate).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerIdFromStored('user-123'),
			candidate: expect.objectContaining({
				details: 'Candidate details still need to reach the verify service.',
			}),
		}),
	)
	expect(verifyResult).toEqual({
		candidate: {
			subject: 'Editor theme preference',
			summary: 'User prefers dark mode in editors.',
			category: 'preference',
			tags: ['theme'],
			source_uris: ['https://docs.example.com/preferences/editor-theme'],
			dedupe_key: 'pref:editor-theme',
		},
		related_memories: [
			{
				id: 'memory-1',
				category: 'preference',
				status: 'active',
				subject: 'Preferred editor theme',
				summary: 'User prefers a dark theme in editors.',
				tags: ['theme', 'dark-mode'],
				source_uris: ['https://docs.example.com/preferences/editor-theme'],
				dedupe_key: 'pref:editor-theme',
				score: 0.98,
			},
		],
		recommended_actions: ['upsert', 'delete', 'upsert_and_delete', 'none'],
	})
	expect(verifyResult.candidate).not.toHaveProperty('details')
	expect(verifyResult.related_memories[0]).not.toHaveProperty('details')

	const storedMemory = {
		id: 'memory-1',
		category: 'preference',
		status: 'active',
		subject: 'Preferred editor theme',
		summary: 'User prefers a dark theme in editors.',
		details: 'Stored details for the existing memory.',
		tags: ['theme', 'dark-mode'],
		sourceUris: ['https://docs.example.com/preferences/editor-theme'],
		dedupeKey: 'pref:editor-theme',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-02T00:00:00.000Z',
		lastAccessedAt: null,
		deletedAt: null,
	}
	mockModule.getMemory.mockResolvedValueOnce(storedMemory)
	mockModule.deleteMemory.mockResolvedValueOnce({
		...storedMemory,
		status: 'deleted',
		updatedAt: '2026-01-03T00:00:00.000Z',
		deletedAt: '2026-01-03T00:00:00.000Z',
	})

	const deleteResult = await metaMemoryDeleteCapability.handler(
		{
			memory_id: 'memory-1',
			verified_by_agent: true,
		},
		createSignedInCapabilityContext(),
	)

	expect(mockModule.getMemory).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerIdFromStored('user-123'),
			memoryId: 'memory-1',
		}),
	)
	expect(mockModule.deleteMemory).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerIdFromStored('user-123'),
			memoryId: 'memory-1',
			force: false,
		}),
	)
	expect(deleteResult).toMatchObject({
		ok: true,
		force: false,
		memory: {
			id: 'memory-1',
			status: 'deleted',
		},
	})
})

test('metaMemoryDelete force hard-deletes an already soft-deleted memory', async () => {
	const softDeleted = {
		id: 'memory-soft-deleted',
		category: 'preference',
		status: 'deleted',
		subject: 'Preferred editor theme',
		summary: 'User prefers a dark editor theme.',
		details: '',
		tags: ['theme'],
		sourceUris: [],
		dedupeKey: 'pref:editor-theme',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-03T00:00:00.000Z',
		lastAccessedAt: null,
		deletedAt: '2026-01-03T00:00:00.000Z',
	}
	mockModule.getMemory.mockReset()
	mockModule.deleteMemory.mockReset()
	mockModule.getMemory.mockImplementation(
		async (input: { includeDeleted?: boolean }) =>
			input.includeDeleted === true ? softDeleted : null,
	)
	mockModule.deleteMemory.mockResolvedValueOnce(softDeleted)

	const result = await metaMemoryDeleteCapability.handler(
		{
			memory_id: 'memory-soft-deleted',
			force: true,
			verified_by_agent: true,
		},
		createSignedInCapabilityContext(),
	)

	expect(mockModule.getMemory).toHaveBeenCalledWith(
		expect.objectContaining({
			memoryId: 'memory-soft-deleted',
			includeDeleted: true,
		}),
	)
	expect(mockModule.deleteMemory).toHaveBeenCalledWith(
		expect.objectContaining({
			memoryId: 'memory-soft-deleted',
			force: true,
		}),
	)
	expect(result).toMatchObject({
		ok: true,
		force: true,
		memory: { id: 'memory-soft-deleted', status: 'deleted' },
	})
	mockModule.getMemory.mockReset()
})

test('metaMemoryDelete with an unknown memory id is a caller not-found', async () => {
	mockModule.getMemory.mockResolvedValueOnce(null)
	mockModule.deleteMemory.mockClear()
	const missing = await metaMemoryDeleteCapability
		.handler(
			{ memory_id: 'missing-memory', verified_by_agent: true },
			createSignedInCapabilityContext(),
		)
		.catch((error: unknown) => error)
	expect(missing).toBeInstanceOf(McpCallerError)
	expect(toApiError(missing)).toMatchObject({
		status: 404,
		code: 'not_found',
		message: expect.stringContaining(
			'Memory "missing-memory" was not found in mutable memory storage for this signed-in user.',
		),
	})
	expect(mockModule.deleteMemory).not.toHaveBeenCalled()
})
