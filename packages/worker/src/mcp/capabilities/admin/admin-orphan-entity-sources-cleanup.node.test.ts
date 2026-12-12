import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	auditEventSummaries,
	logAuditEventSpy,
} from '#worker/test-support/audit-log-spy.ts'
import { adminOrphanEntitySourcesCleanupCapability } from './admin-orphan-entity-sources-cleanup.ts'

const mocks = vi.hoisted(() => ({
	cleanupOrphanedPackageEntitySources: vi.fn(),
}))

vi.mock('#worker/package-registry/orphan-entity-sources.ts', () => ({
	cleanupOrphanedPackageEntitySources:
		mocks.cleanupOrphanedPackageEntitySources,
	orphanedEntitySourcesDefaultMinAgeMinutes: 60,
	orphanedEntitySourcesMaxLimit: 100,
	orphanedEntitySourcesMaxMinAgeMinutes: 525_600,
	orphanedEntitySourcesMaxSourceIds: 90,
}))

function createContext(roles: Array<string>) {
	return {
		env: { APP_DB: {} as D1Database } as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			user: {
				userId: personIdFromStored('actor-1'),
				username: 'actor',
				email: 'actor@example.com',
				displayName: 'Actor',
				roles,
			},
		}),
	}
}

test('admin orphan entity sources cleanup enforces admin role, previews by default, and applies only when asked', async () => {
	await expect(
		adminOrphanEntitySourcesCleanupCapability.handler(
			{},
			createContext(['user']),
		),
	).rejects.toThrow('lacks required role "admin"')
	expect(mocks.cleanupOrphanedPackageEntitySources).not.toHaveBeenCalled()
	expect(logAuditEventSpy).toHaveBeenCalledWith(
		expect.objectContaining({
			category: 'auth',
			action: 'mcp_capability_denied',
			result: 'failure',
			reason: 'role',
		}),
	)

	const orphan = {
		id: 'src-orphan-1',
		userId: 'user-1',
		entityId: 'pkg-orphan-1',
		hasPublishedCommit: true,
		hasServingCommit: true,
		createdAt: '2026-12-07T00:00:00.000Z',
		updatedAt: '2026-12-07T00:00:00.000Z',
	}
	mocks.cleanupOrphanedPackageEntitySources.mockResolvedValueOnce({
		applied: false,
		softDeletedCount: 0,
		skippedCount: 0,
		orphans: [orphan],
	})
	await adminOrphanEntitySourcesCleanupCapability.handler(
		{},
		createContext(['admin']),
	)
	expect(mocks.cleanupOrphanedPackageEntitySources).toHaveBeenLastCalledWith({
		env: expect.anything(),
		apply: false,
		limit: undefined,
		sourceIds: undefined,
		minAgeMinutes: undefined,
	})

	mocks.cleanupOrphanedPackageEntitySources.mockResolvedValueOnce({
		applied: true,
		softDeletedCount: 1,
		skippedCount: 0,
		orphans: [orphan],
	})
	const result = await adminOrphanEntitySourcesCleanupCapability.handler(
		{
			apply: true,
			limit: 5,
			source_ids: ['src-orphan-1'],
			min_age_minutes: 120,
		},
		createContext(['admin']),
	)
	expect(mocks.cleanupOrphanedPackageEntitySources).toHaveBeenLastCalledWith({
		env: expect.anything(),
		apply: true,
		limit: 5,
		sourceIds: ['src-orphan-1'],
		minAgeMinutes: 120,
	})
	expect(result).toEqual({
		applied: true,
		soft_deleted_count: 1,
		skipped_count: 0,
		orphans: [
			{
				id: 'src-orphan-1',
				user_id: 'user-1',
				entity_id: 'pkg-orphan-1',
				has_published_commit: true,
				has_serving_commit: true,
				created_at: '2026-12-07T00:00:00.000Z',
				updated_at: '2026-12-07T00:00:00.000Z',
			},
		],
	})
	expect(auditEventSummaries()).toEqual([
		'mcp_capability_denied:failure',
		'adminOrphanEntitySourcesCleanup:success',
		'adminOrphanEntitySourcesCleanup:success',
	])
})
