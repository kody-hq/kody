import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	createPackageCodemodRun,
	getPackageCodemodRunById,
	updatePackageCodemodRunStatus,
} from '#worker/package-codemods/ledger.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { logAuditEventSpy } from '#worker/test-support/audit-log-spy.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	adminCodemodStaleRunListCapability,
	adminCodemodStaleRunRecoverCapability,
} from './admin-codemod-stale-run.ts'

function createContext(db: D1Database, roles: Array<string>) {
	return {
		env: { APP_DB: db } as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://example.com',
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

test('stale codemod preview and recovery both refuse non-admins', async () => {
	const ctx = createContext({} as D1Database, ['user'])
	await expect(
		adminCodemodStaleRunListCapability.handler({}, ctx),
	).rejects.toThrow('lacks required role "admin"')
	await expect(
		adminCodemodStaleRunRecoverCapability.handler(
			{ action: 'abandon', runId: 'run-1' },
			ctx,
		),
	).rejects.toThrow('lacks required role "admin"')
})

test('admins can preview and recover stale runs without overwriting fresh heartbeats', async () => {
	const now = '2026-07-30T13:00:00.000Z'
	using clock = vi.spyOn(Date, 'now')
	clock.mockReturnValue(Date.parse(now))
	using sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(
		sqlite,
		new URL('../../../../migrations/', import.meta.url),
	)
	const db = createD1FromSqlite(sqlite)
	const ctx = createContext(db, ['admin'])
	const startedAt = '2026-07-30T10:00:00.000Z'
	const lastHeartbeatAt = '2026-07-30T11:59:59.999Z'
	const filtersJson = JSON.stringify({ packageIds: ['package-1'] })
	for (const [id, status, updatedAt] of [
		['run-1', 'running', lastHeartbeatAt],
		['run-2', 'running', lastHeartbeatAt],
		['run-boundary', 'running', '2026-07-30T12:00:00.000Z'],
		['run-completed', 'completed', lastHeartbeatAt],
	] as const) {
		await createPackageCodemodRun(db, {
			id,
			mode: 'apply',
			codemodId: 'codemod-1',
			scopeUserId: null,
			initiatedByUserId: 'actor-1',
			filtersJson,
			status,
			createdAt: startedAt,
			updatedAt,
		})
	}

	const firstPage = await adminCodemodStaleRunListCapability.handler(
		{ limit: 1 },
		ctx,
	)
	expect(firstPage).toEqual({
		runs: [
			{
				runId: 'run-1',
				codemodId: 'codemod-1',
				mode: 'apply',
				scopeUserId: null,
				filtersJson,
				revertOfRunId: null,
				startedAt,
				lastHeartbeatAt,
				status: 'running',
				action: 'abandon',
			},
		],
		nextCursor: 'run-1',
	})
	const secondPage = await adminCodemodStaleRunListCapability.handler(
		{ cursor: firstPage.nextCursor!, limit: 1 },
		ctx,
	)
	expect(secondPage.runs.map((run) => run.runId)).toEqual(['run-2'])
	expect(secondPage.nextCursor).toBeNull()

	await updatePackageCodemodRunStatus(db, {
		id: 'run-2',
		status: 'running',
		updatedAt: now,
	})
	const recover = (runId: string, action: 'abandon' | 'resume') =>
		adminCodemodStaleRunRecoverCapability.handler({ runId, action }, ctx)
	await expect(recover('run-2', 'abandon')).rejects.toThrow(
		'no longer eligible',
	)
	await expect(recover('run-completed', 'resume')).rejects.toThrow(
		'no longer eligible',
	)
	for (const [action, status, updatedAt] of [
		['abandon', 'abandoned', now],
		['resume', 'running', '2026-07-30T13:00:00.001Z'],
	] as const) {
		await expect(recover('run-1', action)).resolves.toEqual({
			runId: 'run-1',
			codemodId: 'codemod-1',
			revertOfRunId: null,
			status,
			updatedAt,
		})
		expect(await getPackageCodemodRunById(db, 'run-1')).toMatchObject({
			status,
			updatedAt,
		})
		expect(logAuditEventSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				category: 'admin',
				action: 'adminCodemodStaleRunRecover',
				result: 'success',
				email: 'actor@example.com',
				reason: `run_id=run-1;codemod_id=codemod-1;action=${action};status=${status}`,
			}),
		)
	}
	await expect(
		adminCodemodStaleRunListCapability.handler({}, ctx),
	).resolves.toEqual({ runs: [], nextCursor: null })

	await createPackageCodemodRun(db, {
		id: 'run-failed-revert',
		mode: 'revert',
		codemodId: 'codemod-1',
		initiatedByUserId: 'actor-1',
		scopeUserId: null,
		status: 'failed',
		revertOfRunId: 'run-completed',
	})
	await expect(recover('run-failed-revert', 'resume')).resolves.toMatchObject({
		runId: 'run-failed-revert',
		revertOfRunId: 'run-completed',
		status: 'running',
	})
})

test('a stale history repair can be abandoned but cannot be resumed by run ID', async () => {
	using clock = vi.spyOn(Date, 'now')
	const now = '2026-07-30T13:00:00.000Z'
	clock.mockReturnValue(Date.parse(now))
	using sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(
		sqlite,
		new URL('../../../../migrations/', import.meta.url),
	)
	const db = createD1FromSqlite(sqlite)
	const ctx = createContext(db, ['admin'])
	const runId = 'run-repair'
	const heartbeat = '2026-07-30T10:00:00.000Z'
	await createPackageCodemodRun(db, {
		id: runId,
		codemodId: 'history-repair',
		mode: 'apply',
		scopeUserId: null,
		initiatedByUserId: 'actor-1',
		createdAt: heartbeat,
		updatedAt: heartbeat,
	})

	const recover = (action: 'abandon' | 'resume') =>
		adminCodemodStaleRunRecoverCapability.handler({ runId, action }, ctx)
	await expect(recover('resume')).rejects.toThrow('no longer eligible')
	expect(
		(await adminCodemodStaleRunListCapability.handler({}, ctx)).runs,
	).toMatchObject([{ runId, action: 'abandon', lastHeartbeatAt: heartbeat }])
	await expect(recover('abandon')).resolves.toMatchObject({
		status: 'abandoned',
	})

	clock.mockReturnValue(Date.parse(now) + 1000)
	await expect(recover('resume')).rejects.toThrow('no longer eligible')
	expect(await getPackageCodemodRunById(db, runId)).toMatchObject({
		status: 'abandoned',
		updatedAt: now,
	})
})
