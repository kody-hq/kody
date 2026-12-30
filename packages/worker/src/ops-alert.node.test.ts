import { queuedSubscriptionResponse } from '#worker/test-support/queued-subscription.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import {
	buildOpsAlertEvent,
	dispatchOpsAlert,
	opsAlertTopic,
	readOpsAlertCooldown,
} from '#worker/ops-alert.ts'

const dispatch = vi.hoisted(() => vi.fn())
vi.mock('#worker/package-invocations/admin-package-subscriptions.ts', () => ({
	dispatchAdminPackageSubscriptionEvent: dispatch,
}))

const now = new Date('2026-12-01T00:00:00Z')

function kv() {
	const store = new Map<string, string>()
	return {
		store,
		get: vi.fn(async (key: string) => store.get(key) ?? null),
		put: vi.fn(async (key: string, value: string) => {
			store.set(key, value)
		}),
	}
}

function event() {
	return buildOpsAlertEvent({
		alert: 'app_db_storage',
		incident: '2gb',
		title: 'APP_DB is over 2 GB',
		threshold: '2 GB',
		currentValue: '2.1 GB',
		firstAction: 'Prune the largest log table.',
		summary: 'APP_DB crossed 2 GB.',
		extraLines: ['Largest table: example (1 GB).'],
		now,
	})
}

beforeEach(() => {
	dispatch.mockReset()
})

test('builds a card the factory accepts', () => {
	const built = event()
	expect(built.event).toBe(opsAlertTopic)
	expect(built.card.idempotencyKey).toBe('ops-alert-app_db_storage-2gb')
	expect(built.card.idempotencyKey).toMatch(/^[A-Za-z0-9_-]{8,80}$/)
	expect(built.card.body.startsWith('Ops alert: APP_DB crossed 2 GB.')).toBe(
		true,
	)
	expect(built.card.body).toContain('Threshold: 2 GB.')
	expect(built.card.body).toContain('Current value: 2.1 GB.')
	expect(built.card.body).toContain(
		'First thing to do: Prune the largest log table.',
	)
	expect(built.card.priority).toBe(1)
})

test('slugs incidents into a valid key', () => {
	const built = buildOpsAlertEvent({
		alert: 'vectorize_namespace_limit',
		incident: '2026-12-01T00:00Z/Index 3',
		title: 't',
		threshold: 'x',
		currentValue: 'y',
		firstAction: 'z',
		summary: 's',
		now,
	})
	expect(built.card.idempotencyKey).toMatch(/^ops-alert-[a-z0-9_-]+$/)
})

test('a delivered alert starts the cooldown', async () => {
	const store = kv()
	dispatch.mockResolvedValue([new Response('ok')])
	const env = { BUNDLE_ARTIFACTS_KV: store } as never
	await expect(
		dispatchOpsAlert({
			env,
			event: event(),
			cooldown: { key: 'app_db_storage:2gb', seconds: 3600 },
			source: 'app-db-storage-alert',
		}),
	).resolves.toBe('notified')
	expect(dispatch).toHaveBeenCalledWith(
		expect.objectContaining({ topic: opsAlertTopic }),
	)
	expect(await readOpsAlertCooldown(env, 'app_db_storage:2gb')).toBe(
		now.getTime(),
	)
})

test('an undelivered alert keeps no cooldown', async () => {
	const store = kv()
	dispatch.mockResolvedValue([])
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	const env = { BUNDLE_ARTIFACTS_KV: store } as never
	await expect(
		dispatchOpsAlert({
			env,
			event: event(),
			cooldown: { key: 'app_db_storage:2gb', seconds: 3600 },
			source: 'app-db-storage-alert',
		}),
	).resolves.toBe('notify_failed')
	expect(warn).toHaveBeenCalled()
	expect(await readOpsAlertCooldown(env, 'app_db_storage:2gb')).toBeNull()
	warn.mockRestore()
})

test('a declared handler without a live enablement never starts the cooldown by itself', async () => {
	const store = kv()
	const input = {
		env: { BUNDLE_ARTIFACTS_KV: store } as never,
		event: event(),
		cooldown: { key: 'audit_db_storage:6gb', seconds: 604800 },
		source: 'audit-db-storage-alert',
	}
	const skipped = {
		status: 202,
		body: { ok: true, skipped: { reason: 'no_enablement_on' } },
	}
	const queued = queuedSubscriptionResponse()
	dispatch
		.mockResolvedValueOnce([skipped, null, queued])
		.mockResolvedValueOnce([
			skipped,
			// A successful handler may return the same object as a queued run.
			{ status: 200, body: queued.body },
			queued,
		])
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	await expect(dispatchOpsAlert(input)).resolves.toBe('notify_failed')
	expect(await readOpsAlertCooldown(input.env, input.cooldown.key)).toBeNull()
	await expect(dispatchOpsAlert(input)).resolves.toBe('notified')
	expect(await readOpsAlertCooldown(input.env, input.cooldown.key)).toBe(
		now.getTime(),
	)
	expect(warn).toHaveBeenCalledOnce()
	warn.mockRestore()
})
