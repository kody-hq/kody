import { expect, test, vi } from 'vitest'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { runScheduledLane } from './scheduled-lanes.ts'
import { getScheduledLaneCadence } from '@kody-internal/shared/jobs/scheduled-lanes.ts'

test('scheduled lanes use their intended cadences', () => {
	const hourly = getScheduledLaneCadence(new Date('2026-09-02T12:00:00.000Z'))
	expect(hourly).toContain('retention')
	expect(hourly).toContain('unverified_account_purge')
	const offHour = getScheduledLaneCadence(new Date('2026-09-02T12:05:00.000Z'))
	expect(offHour.includes('retention')).toBe(false)
	expect(offHour.includes('unverified_account_purge')).toBe(false)
	expect(
		getScheduledLaneCadence(new Date('2026-09-02T12:00:00.000Z')),
	).toContain('dlq_depth_alert')
	expect(
		getScheduledLaneCadence(new Date('2026-09-02T12:05:00.000Z')),
	).toContain('dlq_depth_alert')
	expect(
		getScheduledLaneCadence(new Date('2026-09-02T12:20:00.000Z')),
	).toContain('durable_object_duration_attribution')
	expect(
		getScheduledLaneCadence(new Date('2026-09-02T12:00:00.000Z')),
	).not.toContain('durable_object_duration_attribution')
	expect(
		getScheduledLaneCadence(new Date('2026-09-02T12:40:00.000Z')),
	).toContain('recap_rollups')
	for (const minute of ['00', '20', '41']) {
		expect(
			getScheduledLaneCadence(new Date(`2026-09-02T12:${minute}:00.000Z`)),
		).not.toContain('recap_rollups')
	}
	for (const minute of ['00', '05', '25', '55']) {
		expect(
			getScheduledLaneCadence(new Date(`2026-10-15T12:${minute}:00Z`)),
		).toEqual(
			expect.arrayContaining([
				'second_agent_gift_reconciliation',
				'second_agent_gift_invoice_credits',
			]),
		)
	}
	expect(
		getScheduledLaneCadence(new Date('2026-10-19T12:00:00.000Z')),
	).toContain('fleet_users_affected_alert')
	expect(
		getScheduledLaneCadence(new Date('2026-10-19T12:15:00.000Z')),
	).toContain('fleet_users_affected_alert')
	expect(
		getScheduledLaneCadence(new Date('2026-10-19T12:05:00.000Z')),
	).not.toContain('fleet_users_affected_alert')
	expect(
		getScheduledLaneCadence(new Date('2026-10-19T12:30:00.000Z')),
	).toContain('app_db_storage_alert')
	expect(
		getScheduledLaneCadence(new Date('2026-10-19T12:35:00.000Z')),
	).not.toContain('app_db_storage_alert')
	expect(
		getScheduledLaneCadence(new Date('2026-10-19T12:35:00.000Z')),
	).toContain('vectorize_account_alert')
	expect(
		getScheduledLaneCadence(new Date('2026-10-19T12:30:00.000Z')),
	).not.toContain('vectorize_account_alert')
	expect(
		getScheduledLaneCadence(new Date('2026-10-24T01:00:00.000Z')),
	).toContain('dr_d1_paced_backup')
	expect(
		getScheduledLaneCadence(new Date('2026-10-24T06:15:00.000Z')),
	).toContain('dr_d1_paced_backup_watchdog')
	expect(
		getScheduledLaneCadence(new Date('2026-10-24T12:05:00.000Z')),
	).toContain('dr_d1_paced_backup')
	expect(
		getScheduledLaneCadence(new Date('2026-10-24T12:45:00.000Z')),
	).toContain('dr_d1_paced_freshness')
	expect(
		getScheduledLaneCadence(new Date('2026-10-25T07:05:00.000Z')),
	).toContain('dr_d1_paced_restore_drill')
})

const checks = vi.hoisted(() => ({
	replica: vi.fn(),
	overload: vi.fn(),
	storage: vi.fn(),
}))
vi.mock('#worker/d1-replica-read-alert.ts', () => ({
	checkD1ReplicaReadsAndAlert: checks.replica,
}))
vi.mock('#worker/d1-overload-alert.ts', () => ({
	checkD1OverloadAndAlert: checks.overload,
}))
vi.mock('#worker/app-db-storage-alert.ts', () => ({
	checkD1StorageAndAlert: checks.storage,
}))

const scheduledAt = new Date('2026-12-30T01:30:00Z')

test('a log feed failure cannot obscure the replica check or expose a provider response', async () => {
	const warn = consoleWarn.mockImplementation(() => {})
	checks.replica.mockResolvedValueOnce({ status: 'notified' })
	checks.overload.mockRejectedValueOnce(new Error('private provider response'))
	await expect(
		runScheduledLane({
			env: {} as Env,
			lane: 'd1_replica_read_alert',
			scheduledAt,
		}),
	).resolves.toEqual({
		status: 'notified',
		overload: { status: 'skipped', reason: 'overload_alert_failed' },
	})
	expect(warn.mock.calls).toEqual([['d1-overload-alert-failed']])
})

test('audit capacity is still checked when APP_DB cannot respond', async () => {
	checks.storage
		.mockRejectedValueOnce(new Error('APP_DB unavailable'))
		.mockResolvedValueOnce({ status: 'notified' })
	await expect(
		runScheduledLane({
			env: {} as Env,
			lane: 'app_db_storage_alert',
			scheduledAt,
		}),
	).rejects.toThrow('APP_DB unavailable')
	expect(
		checks.storage.mock.calls.map(([options]) => options.database),
	).toEqual(['APP_DB', 'AUDIT_DB'])
})
