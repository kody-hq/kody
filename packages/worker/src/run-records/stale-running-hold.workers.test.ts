import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { env } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { expect, test } from 'vitest'
import type { RunLog } from './run-log-do.ts'
import {
	ensureRunRecordStarted,
	getRunRecord,
	getSqlBillingStats,
} from './service.ts'
import {
	runRecordPlatformInterruptedErrorName,
	runRecordStaleRunningTtlMsShortLived,
	type RunRecordHandle,
} from './types.ts'

const iso = (ms: number) => new Date(ms).toISOString()

function runLogStub(userId: string) {
	const namespace = env.RUN_LOG as DurableObjectNamespace<RunLog>
	return namespace.get(namespace.idFromName(userId))
}

function executeHandle(userId: string, id: string): RunRecordHandle {
	return {
		id,
		userId: ownerIdFromStored(userId),
		// Older than the 3-minute execute TTL, like a long run on a context.
		startedAt: iso(Date.now() - runRecordStaleRunningTtlMsShortLived - 1_000),
		persistence: 'eager',
		context: { surface: 'execute', name: null },
	}
}

test('a held start costs no extra write and identical renewals still succeed', async () => {
	const userId = `repeat-hold-${crypto.randomUUID()}`
	const stub = runLogStub(userId)
	const handle = executeHandle(userId, 'held')
	const staleAfter = iso(Date.now() + 60_000)
	const writes = async () =>
		(await getSqlBillingStats({ env, userId: handle.userId })).rowsWrittenTotal
	await ensureRunRecordStarted({ env, handle: executeHandle(userId, 'warmup') })
	const before = await writes()
	expect(
		await ensureRunRecordStarted({
			env,
			handle: executeHandle(userId, 'plain'),
		}),
	).toBe(true)
	const plain = await writes()
	expect(await ensureRunRecordStarted({ env, handle, staleAfter })).toBe(true)
	const held = await writes()
	expect(await ensureRunRecordStarted({ env, handle, staleAfter })).toBe(true)
	expect(
		await stub.holdRunRunningUntil({ runId: handle.id, staleAfter }),
	).toEqual({ held: true })
	const renewed = await writes()
	expect(held - plain).toBe(plain - before)
	expect(renewed).toBe(held)
	const later = iso(Date.now() + 120_000)
	expect(await ensureRunRecordStarted({ env, handle, staleAfter: later })).toBe(
		true,
	)
	expect(await writes()).toBe(held + 1)
	await runInDurableObject(stub, (_instance: RunLog, state) => {
		expect(
			state.storage.sql
				.exec(`SELECT stale_after FROM runs WHERE id = ?`, handle.id)
				.one().stale_after,
		).toBe(later)
	})
	expect(
		await stub.holdRunRunningUntil({ runId: 'missing', staleAfter }),
	).toEqual({ held: false })
})

test('a held execute run stays running past the execute TTL until its stale_after', async () => {
	const userId = `stale-hold-${crypto.randomUUID()}`
	const held = executeHandle(userId, 'held-run')
	const lapsed = executeHandle(userId, 'lapsed-run')
	const plain = executeHandle(userId, 'plain-run')
	const heldUntil = Date.now() + 10 * 60_000
	expect(
		await ensureRunRecordStarted({
			env,
			handle: held,
			staleAfter: iso(heldUntil),
		}),
	).toBe(true)
	await ensureRunRecordStarted({
		env,
		handle: lapsed,
		staleAfter: iso(Date.now() - 1_000),
	})
	await ensureRunRecordStarted({ env, handle: plain })

	// The alarm's reconcile pass leaves the held row alone.
	await runInDurableObject(runLogStub(userId), async (instance: RunLog) => {
		await instance.alarm()
	})
	const read = (runId: string) =>
		getRunRecord({ env, userId: ownerIdFromStored(userId), runId })
	expect((await read('held-run'))?.run).toMatchObject({
		status: 'running',
		finishedAt: null,
	})
	for (const runId of ['lapsed-run', 'plain-run']) {
		expect((await read(runId))?.run).toMatchObject({
			status: 'error',
			errorName: runRecordPlatformInterruptedErrorName,
		})
	}

	// The next wake is the held row's stale_after, not an immediate retry.
	const alarmAt = await runInDurableObject(
		runLogStub(userId),
		async (_instance: RunLog, state) => await state.storage.getAlarm(),
	)
	expect(alarmAt).toBe(heldUntil)

	// Once stale_after passes, reading the row heals it as before.
	await runInDurableObject(
		runLogStub(userId),
		async (_instance: RunLog, state) => {
			state.storage.sql.exec(
				`UPDATE runs SET stale_after = ? WHERE id = 'held-run'`,
				iso(Date.now() - 1_000),
			)
		},
	)
	expect((await read('held-run'))?.run).toMatchObject({
		status: 'error',
		errorName: runRecordPlatformInterruptedErrorName,
	})
})
