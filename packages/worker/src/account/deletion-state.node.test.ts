import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	userMeterRpc,
	type UserMeterEnv,
	type UserMeterRpc,
} from '#worker/entitlements/user-meter-client.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { durableObjectInstanceInactiveCloseMessage } from '#worker/sentry-options.ts'
import { isMcpCallerError } from '#worker/errors/caller-error.ts'
import {
	accountWriteLeaseHeartbeatMs,
	endedRunWriteLeaseGraceMs,
	writeLeaseTtlMs,
} from './write-lease-timing.ts'
import {
	AccountDeletionInProgressError,
	AccountWriteLeaseLostError,
	accountDeletionWritersActive,
	abortAccountDeleting,
	abortAccountDeletingByStableUserId,
	assertAccountWritableDb,
	clearUserMeterDeletionTombstone,
	listActiveAccountWriteLeases,
	markAccountDeleting,
	endRunAccountWriteLease,
	measureAccountWriteLease,
	repairAccountWriteLease,
	withAccountWriteLease,
	withRunAccountWriteLease,
} from './deletion-state.ts'

const fence = '2099-01-01 00:00:00'
const atMinute = (minute: number) => new Date(Date.UTC(2099, 0, 1, 0, minute))
const repairReason = 'Inspected worker crash and confirmed process termination.'

/**
 * Wraps the in-memory UserMeter so tests can intercept individual RPCs;
 * `wrap` runs once per `namespace.get` (one RPC stub).
 */
function createWrappedMeterEnv(
	wrap: (stub: UserMeterRpc, stubId: number) => Partial<UserMeterRpc>,
) {
	const namespace = createInMemoryUserMeterEnv().env.USER_METER
	let stubCount = 0
	return {
		USER_METER: {
			idFromName: namespace.idFromName.bind(namespace),
			get(id: DurableObjectId) {
				const stub = namespace.get(id) as unknown as UserMeterRpc
				return { ...stub, ...wrap(stub, ++stubCount) }
			},
		},
	} as unknown as UserMeterEnv
}

function failingMeterEnv(methods: Record<string, () => Promise<never>>) {
	return {
		USER_METER: {
			idFromName: (name: string) => ({ name, toString: () => name }),
			get: () => methods,
		},
	} as unknown as UserMeterEnv
}

function createTrackedLeaseDoEnv(
	input: {
		acquireResetCount?: number
		releaseResetCount?: number
		rpcTimeoutMs?: number
	} = {},
) {
	const calls: Array<{ stubId: number; method: string }> = []
	const attempts = { acquireWriteLease: 0, releaseWriteLease: 0 }
	const resets = {
		acquireWriteLease: input.acquireResetCount ?? 0,
		releaseWriteLease: input.releaseResetCount ?? 0,
	}
	const env = createWrappedMeterEnv((stub, stubId) => {
		const createdAt = Date.now()
		const track = (
			method:
				| 'acquireWriteLease'
				| 'assertWriteLeaseHeld'
				| 'releaseWriteLease',
		) => {
			calls.push({ stubId, method })
			if (
				input.rpcTimeoutMs != null &&
				Date.now() - createdAt > input.rpcTimeoutMs
			) {
				throw new Error('Durable Object RPC stub exceeded its timeout.')
			}
			if (method !== 'assertWriteLeaseHeld') {
				attempts[method] += 1
				if (attempts[method] <= resets[method]) {
					throw new Error(durableObjectInstanceInactiveCloseMessage)
				}
			}
		}
		return {
			acquireWriteLease: async (args) => {
				track('acquireWriteLease')
				return stub.acquireWriteLease(args)
			},
			assertWriteLeaseHeld: async (args) => {
				track('assertWriteLeaseHeld')
				return stub.assertWriteLeaseHeld(args)
			},
			releaseWriteLease: async (args) => {
				track('releaseWriteLease')
				return stub.releaseWriteLease(args)
			},
		}
	})
	return { env, calls, attempts }
}

function createLeaseHarness(
	env: UserMeterEnv = createInMemoryUserMeterEnv().env,
) {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE users (
			id INTEGER PRIMARY KEY,
			stable_user_id TEXT UNIQUE,
			personal_org_id TEXT,
			deleting_at TEXT,
			deleted_at TEXT,
			active_write_count INTEGER NOT NULL DEFAULT 0,
			updated_at TEXT
		);
		INSERT INTO users (id, stable_user_id, personal_org_id) VALUES (1, 'user-a', 'user-a');
		INSERT INTO users (id, stable_user_id, personal_org_id) VALUES (2, 'user-b', 'user-b');
		CREATE TABLE orgs (
			id TEXT PRIMARY KEY NOT NULL,
			slug TEXT NOT NULL UNIQUE,
			deleted_at TEXT,
			deleting_at TEXT,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);
		INSERT INTO orgs (id, slug, created_at, updated_at)
			VALUES ('team-org-a', 'acme', '2026-01-01', '2026-01-01');
		INSERT INTO orgs (id, slug, created_at, updated_at)
			VALUES ('user-a', 'user-a', '2026-01-01', '2026-01-01');
		CREATE TABLE account_write_lease_repairs (
			id TEXT PRIMARY KEY,
			target_user_id TEXT NOT NULL,
			lease_token TEXT NOT NULL,
			lease_holder TEXT NOT NULL,
			lease_acquired_at TEXT NOT NULL,
			repaired_by_user_id TEXT NOT NULL,
			reason TEXT NOT NULL,
			created_at TEXT NOT NULL
		);
	`)
	const db = createD1FromSqlite(sqlite)
	return {
		sqlite,
		db,
		env,
		// Getters so RPC stubs are only opened when a test reads the meter.
		get meterA() {
			return userMeterRpc({ env, userId: ownerIdFromStored('user-a') })
		},
		get meterB() {
			return userMeterRpc({ env, userId: ownerIdFromStored('user-b') })
		},
		lease<T>(
			write: () => Promise<T>,
			input: { ownerId?: OwnerId; holder?: string } = {},
		) {
			return withAccountWriteLease({
				db,
				ownerId: ownerIdFromStored('user-a'),
				env,
				write,
				...input,
			})
		},
		runLease<T>(write: () => Promise<T>, runKey = 'ec_1:run_1') {
			return withRunAccountWriteLease({
				db,
				ownerId: ownerIdFromStored('user-a'),
				runKey,
				env,
				write,
			})
		},
		markDeleting(minute = 0, markEnv = env) {
			return markAccountDeleting({
				db,
				dbUserId: 1,
				now: atMinute(minute),
				env: markEnv,
			})
		},
		d1DeletingAt() {
			return sqlite.prepare(`SELECT deleting_at FROM users WHERE id = 1`).get()
		},
		repairCount() {
			return sqlite
				.prepare(`SELECT COUNT(*) AS count FROM account_write_lease_repairs`)
				.get()
		},
		async countA() {
			const meterA = userMeterRpc({ env, userId: ownerIdFromStored('user-a') })
			return (await meterA.countActiveWriteLeases()).count
		},
		activeHolders(stableUserId = ownerIdFromStored('user-a')) {
			return listActiveAccountWriteLeases(env, stableUserId).then((leases) =>
				leases.map((lease) => lease.holder),
			)
		},
	}
}

type LeaseHarness = ReturnType<typeof createLeaseHarness>

function holdDoWriteLease(h: LeaseHarness, holder: string) {
	let finish: () => void = () => undefined
	const finished = new Promise<void>((resolve) => {
		finish = resolve
	})
	let started: () => void = () => undefined
	const startedPromise = new Promise<void>((resolve) => {
		started = resolve
	})
	const lease = { token: '', acquiredAt: '' }
	const operation = h.lease(
		async () => {
			const [active] = await listActiveAccountWriteLeases(
				h.env,
				ownerIdFromStored('user-a'),
			)
			lease.token = active!.token
			lease.acquiredAt = active!.acquired_at
			started()
			await finished
			return 'lost'
		},
		{ holder },
	)
	return {
		operation,
		started: startedPromise,
		finish: () => finish(),
		get token() {
			return lease.token
		},
		get acquiredAt() {
			return lease.acquiredAt
		},
	}
}

type HeldLease = ReturnType<typeof holdDoWriteLease>

function repairHeld(h: LeaseHarness, held: HeldLease) {
	return repairAccountWriteLease({
		db: h.db,
		stableUserId: ownerIdFromStored('user-a'),
		token: held.token,
		expectedAcquiredAt: held.acquiredAt,
		repairedByUserId: 'admin-user',
		reason: repairReason,
		env: h.env,
	})
}

async function prepareRepairWithAuditRow(
	h: LeaseHarness,
	held: HeldLease,
	holder: string,
) {
	const prepared = await h.meterA.prepareWriteLeaseRepair({
		token: held.token,
		expectedAcquiredAt: held.acquiredAt,
	})
	expect(prepared.prepared).toBe(true)
	const repairId = prepared.prepared ? prepared.repairId : 'missing-repair-id'
	h.sqlite
		.prepare(
			`INSERT INTO account_write_lease_repairs (
				id, target_user_id, lease_token, lease_holder,
				lease_acquired_at, repaired_by_user_id, reason, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.run(
			repairId,
			'user-a',
			held.token,
			holder,
			held.acquiredAt,
			'admin-user',
			repairReason,
			fence,
		)
	return repairId
}

const isHeld = (h: LeaseHarness, held: HeldLease) =>
	h.meterA.assertWriteLeaseHeld({ token: held.token })

const settle = (promise: Promise<unknown>) =>
	promise.then(
		() => 'resolved' as const,
		(error: unknown) => error,
	)

test('env is required: UserMeter authoritative for acquire/held/release with D1 deleting_at gate', async () => {
	const h = createLeaseHarness()

	await h.lease(
		async () => {
			expect(await h.activeHolders()).toEqual(['test:do-authority'])
			expect(await h.countA()).toBe(1)
		},
		{ holder: 'test:do-authority' },
	)
	expect(await h.activeHolders()).toEqual([])
	expect(await h.countA()).toBe(0)

	const held = holdDoWriteLease(h, 'test:do-repair')
	await held.started
	expect(await h.countA()).toBe(1)

	await expect(h.markDeleting()).resolves.toEqual({
		leaseCount: 1,
		blockingLeases: [
			{ holder: 'test:do-repair', acquiredAt: expect.any(String) },
		],
		created: true,
		deletingAt: fence,
	})
	expect(await h.meterA.readDeletionState()).toEqual({ deletingAt: fence })

	await repairHeld(h, held)
	held.finish()
	await expect(held.operation).rejects.toBeInstanceOf(
		AccountWriteLeaseLostError,
	)
	expect(await h.countA()).toBe(0)
	expect(
		h.sqlite.prepare(`SELECT reason FROM account_write_lease_repairs`).get(),
	).toEqual({ reason: repairReason })

	await expect(h.lease(async () => 'blocked')).rejects.toBeInstanceOf(
		AccountDeletionInProgressError,
	)
	await expect(
		h.lease(async () => 'ok', {
			ownerId: ownerIdFromStored('user-b'),
			holder: 'test:other-user',
		}),
	).resolves.toBe('ok')
	expect(await h.meterB.readDeletionState()).toEqual({ deletingAt: null })
})

test('nested same-user lease reuses the outer lease, detached work re-acquires, and release is awaited', async () => {
	const h = createLeaseHarness()

	const nested = await h.lease(
		async () => {
			expect(await h.countA()).toBe(1)
			return await h.lease(
				async () => {
					// Still only the outer lease: the nested call must not pay
					// another acquire/release round trip.
					expect(await h.countA()).toBe(1)
					expect(await h.activeHolders()).toEqual(['test:outer'])
					return 'nested-result'
				},
				{ holder: 'test:nested' },
			)
		},
		{ holder: 'test:outer' },
	)
	expect(nested).toBe('nested-result')
	// The outer release is the only release.
	expect(await h.activeHolders()).toEqual([])

	let detached: Promise<void> = Promise.resolve()
	let releaseOuter: () => void = () => undefined
	const outerReleased = new Promise<void>((resolve) => {
		releaseOuter = resolve
	})
	await h.lease(
		async () => {
			// Created inside the lease scope (inheriting the AsyncLocalStorage
			// context) but running only after the outer lease has been released.
			detached = (async () => {
				await outerReleased
				await h.lease(
					async () => {
						expect(await h.activeHolders()).toEqual(['test:detached'])
					},
					{ holder: 'test:detached' },
				)
			})()
		},
		{ holder: 'test:outer' },
	)
	releaseOuter()
	await detached
	expect(await h.countA()).toBe(0)

	// Release is awaited: withAccountWriteLease does not settle until DO release completes.
	let releaseEntered = false
	let openGate: () => void = () => undefined
	const releaseGate = new Promise<void>((resolve) => {
		openGate = resolve
	})
	const gated = createLeaseHarness(
		createWrappedMeterEnv((stub) => ({
			async releaseWriteLease(args) {
				releaseEntered = true
				await releaseGate
				return stub.releaseWriteLease(args)
			},
		})),
	)
	let settled = false
	const awaitedRelease = gated
		.lease(async () => 'ok', { holder: 'test:await-do-release' })
		.then((value) => {
			settled = true
			return value
		})
	await vi.waitFor(
		async () => {
			expect(releaseEntered).toBe(true)
			expect(await gated.countA()).toBe(1)
		},
		{ timeout: 2_000, interval: 1 },
	)
	expect(settled).toBe(false)
	openGate()
	await expect(awaitedRelease).resolves.toBe('ok')
	expect(await gated.countA()).toBe(0)
})

test('nested lease for a different user and sequential siblings each acquire their own lease', async () => {
	const h = createLeaseHarness()

	await h.lease(
		async () => {
			await h.lease(
				async () => {
					expect(await h.countA()).toBe(1)
					expect(await h.meterB.countActiveWriteLeases()).toEqual({
						count: 1,
					})
					expect(await h.activeHolders(ownerIdFromStored('user-b'))).toEqual([
						'test:other-user',
					])
				},
				{
					ownerId: ownerIdFromStored('user-b'),
					holder: 'test:other-user',
				},
			)
		},
		{ holder: 'test:outer' },
	)
	expect(await h.activeHolders(ownerIdFromStored('user-a'))).toEqual([])
	expect(await h.activeHolders(ownerIdFromStored('user-b'))).toEqual([])

	for (const holder of ['test:first', 'test:second']) {
		await h.lease(
			async () => {
				expect(await h.activeHolders()).toEqual([holder])
			},
			{ holder },
		)
	}
	expect(await h.activeHolders()).toEqual([])
})

test('long write callback does not retain a UserMeter RPC stub', async () => {
	vi.useFakeTimers()
	try {
		vi.setSystemTime(new Date('2099-01-01T00:00:00.000Z'))
		const rpcTimeoutMs = 90_000
		const meter = createTrackedLeaseDoEnv({ rpcTimeoutMs })
		const h = createLeaseHarness(meter.env)

		const operation = h.lease(
			async () => {
				await new Promise((resolve) => setTimeout(resolve, rpcTimeoutMs + 1))
				return 'finished'
			},
			{ holder: 'test:long-write' },
		)
		await vi.runAllTimersAsync()

		await expect(operation).resolves.toBe('finished')
		// Heartbeats open their own stubs in between; none is the acquire stub.
		expect(meter.calls).toEqual([
			{ stubId: 1, method: 'acquireWriteLease' },
			{ stubId: expect.any(Number), method: 'releaseWriteLease' },
		])
		expect(meter.calls[1]?.stubId).not.toBe(1)
	} finally {
		vi.useRealTimers()
	}
})

test('UserMeter instance-inactive acquire and release retry then fail closed', async () => {
	vi.useFakeTimers()
	try {
		const recovered = createTrackedLeaseDoEnv({
			acquireResetCount: 1,
			releaseResetCount: 1,
		})
		let recoveredWrites = 0
		const recoveredOperation = createLeaseHarness(recovered.env).lease(
			async () => {
				recoveredWrites += 1
				return 'recovered'
			},
		)
		await vi.runAllTimersAsync()
		await expect(recoveredOperation).resolves.toBe('recovered')
		expect(recoveredWrites).toBe(1)
		expect(recovered.attempts).toEqual({
			acquireWriteLease: 2,
			releaseWriteLease: 2,
		})

		const inactiveError = expect.objectContaining({
			message: durableObjectInstanceInactiveCloseMessage,
		})
		const acquireUnavailable = createTrackedLeaseDoEnv({
			acquireResetCount: 4,
		})
		let blockedWrites = 0
		const blockedResult = settle(
			createLeaseHarness(acquireUnavailable.env).lease(async () => {
				blockedWrites += 1
			}),
		)
		await vi.runAllTimersAsync()
		expect(await blockedResult).toEqual(inactiveError)
		expect(acquireUnavailable.attempts.acquireWriteLease).toBe(4)
		expect(blockedWrites).toBe(0)

		const releaseUnavailable = createTrackedLeaseDoEnv({
			releaseResetCount: 4,
		})
		const releaseHarness = createLeaseHarness(releaseUnavailable.env)
		let completedWrites = 0
		const releaseFailedResult = settle(
			releaseHarness.lease(async () => {
				completedWrites += 1
			}),
		)
		await vi.runAllTimersAsync()
		expect(await releaseFailedResult).toEqual(inactiveError)
		expect(completedWrites).toBe(1)
		expect(releaseUnavailable.attempts.releaseWriteLease).toBe(4)
		expect(await releaseHarness.countA()).toBe(1)
	} finally {
		vi.useRealTimers()
	}
})

test('USER_METER failures fail closed (missing binding throws)', async () => {
	const h = createLeaseHarness(
		failingMeterEnv({
			async acquireWriteLease() {
				throw new Error('do acquire failed')
			},
			async markDeleting() {
				throw new Error('do mark failed')
			},
		}),
	)

	await expect(h.lease(async () => 'mutated')).rejects.toThrow(
		'do acquire failed',
	)
	await expect(h.markDeleting()).rejects.toThrow('do mark failed')
	expect(h.d1DeletingAt()).toEqual({ deleting_at: null })

	await expect(
		withAccountWriteLease({
			db: h.db,
			ownerId: ownerIdFromStored('user-a'),
			env: {},
			async write() {
				return 'blocked'
			},
		}),
	).rejects.toThrow('USER_METER Durable Object binding is not configured.')
})

test('held UserMeter lease is exported in deletion state without D1 mirror operations', async () => {
	const h = createLeaseHarness()
	h.db.batch = (async () => {
		throw new Error(
			'D1 batch must not be called in env path after mirror retirement',
		)
	}) as D1Database['batch']
	const mirrorCalls: Array<string> = []
	const originalPrepare = h.db.prepare.bind(h.db)
	h.db.prepare = ((query: string) => {
		if (query.includes('active_write_count')) mirrorCalls.push(query)
		return originalPrepare(query)
	}) as D1Database['prepare']

	const held = holdDoWriteLease(h, 'test:do-no-mirror')
	await held.started
	expect(await h.countA()).toBe(1)
	expect(
		(await h.meterA.exportCounters({ pageSize: 1 })).deletionState,
	).toEqual({
		deletingAt: null,
		activeWriteLeaseCount: 1,
		writeLeases: [{ acquiredAt: held.acquiredAt }],
	})

	held.finish()
	await expect(held.operation).resolves.toBe('lost')
	expect(await h.countA()).toBe(0)
	expect(mirrorCalls).toEqual([])
})

test('DO repair prepare/audit/finalize is idempotent and lease-lost aware', async () => {
	const h = createLeaseHarness()
	const held = holdDoWriteLease(h, 'test:do-repair-protocol')
	await held.started

	const prepare = () =>
		h.meterA.prepareWriteLeaseRepair({
			token: held.token,
			expectedAcquiredAt: held.acquiredAt,
		})
	const prepared = await prepare()
	expect(prepared).toEqual(
		expect.objectContaining({
			prepared: true,
			token: held.token,
			acquiredAt: held.acquiredAt,
		}),
	)
	const repairId = prepared.prepared ? prepared.repairId : 'missing-repair-id'
	expect(await prepare()).toEqual(
		expect.objectContaining({ prepared: true, repairId }),
	)
	expect(await isHeld(h, held)).toEqual({ held: true })
	expect(await h.countA()).toBe(1)

	await expect(repairHeld(h, held)).resolves.toEqual({
		repaired: true,
		repairId,
	})
	expect(await isHeld(h, held)).toEqual({ held: false })
	expect(
		h.sqlite
			.prepare(
				`SELECT id, lease_token, lease_acquired_at FROM account_write_lease_repairs`,
			)
			.get(),
	).toEqual({
		id: repairId,
		lease_token: held.token,
		lease_acquired_at: held.acquiredAt,
	})

	// Idempotent retry returns the same repairId without creating a second audit row.
	await expect(repairHeld(h, held)).resolves.toEqual({
		repaired: true,
		repairId,
	})
	expect(h.repairCount()).toEqual({ count: 1 })

	held.finish()
	await expect(held.operation).rejects.toBeInstanceOf(
		AccountWriteLeaseLostError,
	)
})

test('DO repair is audit-first: an existing prepared audit row is adopted before finalize', async () => {
	const h = createLeaseHarness()
	const held = holdDoWriteLease(h, 'test:do-repair-mirror')
	await held.started
	const repairId = await prepareRepairWithAuditRow(
		h,
		held,
		'test:do-repair-mirror',
	)
	expect(await isHeld(h, held)).toEqual({ held: true })

	for (let attempt = 0; attempt < 2; attempt += 1) {
		await expect(repairHeld(h, held)).resolves.toEqual({
			repaired: true,
			repairId,
		})
		expect(await isHeld(h, held)).toEqual({ held: false })
		expect(h.repairCount()).toEqual({ count: 1 })
	}

	held.finish()
	await expect(held.operation).rejects.toBeInstanceOf(
		AccountWriteLeaseLostError,
	)
})

test('lost-finalize retry returns stable repairId and leaves DO released', async () => {
	const h = createLeaseHarness()
	const held = holdDoWriteLease(h, 'test:stale-after-finalize')
	await held.started
	const repairId = await prepareRepairWithAuditRow(
		h,
		held,
		'test:stale-after-finalize',
	)
	// Simulate: finalize completed but the repairAccountWriteLease response was lost.
	await h.meterA.finalizeWriteLeaseRepair({
		token: held.token,
		repairId,
		expectedAcquiredAt: held.acquiredAt,
	})
	expect(await isHeld(h, held)).toEqual({ held: false })

	await expect(repairHeld(h, held)).resolves.toEqual({
		repaired: true,
		repairId,
	})
	expect(h.repairCount()).toEqual({ count: 1 })

	held.finish()
	await expect(held.operation).rejects.toBeInstanceOf(
		AccountWriteLeaseLostError,
	)
})

test('finalize failure leaves DO held and retry succeeds', async () => {
	let finalizeAttempts = 0
	const h = createLeaseHarness(
		createWrappedMeterEnv((stub) => ({
			async finalizeWriteLeaseRepair(args) {
				finalizeAttempts += 1
				if (finalizeAttempts === 1) {
					throw new Error('simulated finalize transport failure')
				}
				return stub.finalizeWriteLeaseRepair(args)
			},
		})),
	)
	const held = holdDoWriteLease(h, 'test:finalize-fail-closed')
	await held.started

	await expect(repairHeld(h, held)).rejects.toThrow(
		'simulated finalize transport failure',
	)
	expect(await isHeld(h, held)).toEqual({ held: true })

	await expect(repairHeld(h, held)).resolves.toEqual(
		expect.objectContaining({ repaired: true }),
	)
	expect(await isHeld(h, held)).toEqual({ held: false })
	expect(finalizeAttempts).toBe(2)

	held.finish()
	await expect(held.operation).rejects.toBeInstanceOf(
		AccountWriteLeaseLostError,
	)
})

test('D1 deleting_at race: a deletion that marked only D1 refuses the write and is left no lease', async () => {
	const h = createLeaseHarness()
	// Pre-mark D1 deleting_at (simulates another worker racing to delete).
	h.sqlite.prepare(`UPDATE users SET deleting_at = ? WHERE id = 1`).run(fence)

	const write = vi.fn(async () => 'should not run')
	await expect(h.lease(write)).rejects.toBeInstanceOf(
		AccountDeletionInProgressError,
	)
	expect(write).not.toHaveBeenCalled()
	// The deletion's next step counts leases, so the refusal must leave none.
	expect((await h.markDeleting()).leaseCount).toBe(0)
})

/** The harness database with `before` run ahead of every read or batch. */
function createGatedDb(h: LeaseHarness, before: () => Promise<void>) {
	const ungated = new WeakMap<object, D1PreparedStatement>()
	const gated = async <T>(read: () => Promise<T>) => {
		await before()
		return await read()
	}
	return {
		prepare: (sql: string) => ({
			bind: (...values: Array<unknown>) => {
				const bound = h.db.prepare(sql).bind(...values)
				const statement = {
					first: () => gated(() => bound.first()),
					all: () => gated(() => bound.all()),
				}
				ungated.set(statement, bound)
				return statement
			},
		}),
		batch: (statements: Array<object>) =>
			gated(() =>
				h.db.batch(statements.map((statement) => ungated.get(statement)!)),
			),
	} as unknown as D1Database
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

test('the write waits for the slower of the D1 check and the lease, not for both in turn', async () => {
	vi.useFakeTimers()
	try {
		for (const { d1Ms, meterMs, writeStartsAt } of [
			{ d1Ms: 35, meterMs: 35, writeStartsAt: 35 },
			{ d1Ms: 80, meterMs: 20, writeStartsAt: 80 },
			{ d1Ms: 20, meterMs: 80, writeStartsAt: 80 },
		]) {
			const h = createLeaseHarness(
				createWrappedMeterEnv((stub) => ({
					acquireWriteLease: async (args) => {
						await wait(meterMs)
						return await stub.acquireWriteLease(args)
					},
				})),
			)
			const startedAt = Date.now()
			const timing: Array<{ name: string; durationMs: number }> = []
			let wroteAt = -1
			const operation = measureAccountWriteLease(
				timing,
				async () => {
					wroteAt = Date.now() - startedAt
					await wait(5)
				},
				(write, serverTiming) =>
					withAccountWriteLease({
						db: createGatedDb(h, () => wait(d1Ms)),
						ownerId: ownerIdFromStored('user-a'),
						env: h.env,
						serverTiming,
						write,
					}),
			)
			await vi.advanceTimersByTimeAsync(200)
			await operation
			expect(wroteAt).toBe(writeStartsAt)
			// The overlap is counted once, so the phases still add up to the wait.
			expect(timing).toEqual([
				{ name: 'accountState', durationMs: d1Ms },
				{ name: 'write_lease', durationMs: writeStartsAt - d1Ms },
			])
		}
	} finally {
		vi.useRealTimers()
	}
})

test('a D1 refusal or failure always wins, never writes, and leaves no lease', async () => {
	using info = vi.spyOn(console, 'info').mockImplementation(() => {})
	const d1Failed = new Error('D1 read failed')
	for (const d1 of ['refuses', 'fails'] as const) {
		for (const acquire of [
			'held',
			'refused',
			'failed',
			'landed, reply lost',
		] as const) {
			for (const releaseFails of [false, true]) {
				info.mockClear()
				const releases: Array<unknown> = []
				const h = createLeaseHarness(
					createWrappedMeterEnv((stub) => ({
						acquireWriteLease: async (args) => {
							if (acquire === 'failed') throw new Error('acquire failed')
							const result = await stub.acquireWriteLease(args)
							if (acquire === 'landed, reply lost')
								throw new Error('reply lost')
							return result
						},
						releaseWriteLease: async (args) => {
							releases.push(args)
							if (releaseFails) throw new Error('release failed')
							return await stub.releaseWriteLease(args)
						},
					})),
				)
				if (d1 === 'refuses')
					h.sqlite
						.prepare(`UPDATE users SET deleting_at = ? WHERE id = 1`)
						.run(fence)
				if (acquire === 'refused')
					await h.meterA.markDeleting({ deletingAt: fence })
				const write = vi.fn(async () => 'should not run')

				const error = await settle(
					withAccountWriteLease({
						db: createGatedDb(h, async () => {
							if (d1 === 'fails') throw d1Failed
						}),
						ownerId: ownerIdFromStored('user-a'),
						env: h.env,
						write,
					}),
				)

				const label = `D1 ${d1}, acquire ${acquire}, release fails: ${releaseFails}`
				if (d1 === 'fails') expect(error, label).toBe(d1Failed)
				else expect(error, label).toBeInstanceOf(AccountDeletionInProgressError)
				expect(write, label).not.toHaveBeenCalled()
				expect(releases, label).toEqual(
					acquire === 'refused'
						? []
						: [{ token: expect.any(String), unused: true }],
				)
				expect(await h.countA(), label).toBe(
					releaseFails && (acquire === 'held' || acquire.startsWith('landed'))
						? 1
						: 0,
				)
				expect(
					info.mock.calls.map(([line]) => JSON.parse(String(line))),
					label,
				).toEqual(
					releaseFails && acquire !== 'refused'
						? [
								{
									event: 'handled_error',
									label: 'release-unused-account-write-lease',
									error: 'release failed',
								},
							]
						: [],
				)
			}
		}
	}
})

test('an unused lease whose release failed stops blocking deletion after the TTL', async () => {
	using _info = vi.spyOn(console, 'info').mockImplementation(() => {})
	vi.useFakeTimers()
	try {
		const h = createLeaseHarness(
			createWrappedMeterEnv(() => ({
				releaseWriteLease: async () => {
					throw new Error('release failed')
				},
			})),
		)
		h.sqlite.prepare(`UPDATE users SET deleting_at = ? WHERE id = 1`).run(fence)
		await expect(h.lease(async () => 'no')).rejects.toBeInstanceOf(
			AccountDeletionInProgressError,
		)
		expect((await h.markDeleting()).leaseCount).toBe(1)
		// Nothing renews it.
		await vi.advanceTimersByTimeAsync(writeLeaseTtlMs + 1_000)
		expect((await h.markDeleting()).leaseCount).toBe(0)
	} finally {
		vi.useRealTimers()
	}
})

test('a failed acquire is thrown only after D1 passes', async () => {
	let passD1: () => void = () => undefined
	const d1 = new Promise<void>((resolve) => {
		passD1 = resolve
	})
	const h = createLeaseHarness(
		failingMeterEnv({
			async acquireWriteLease() {
				throw new Error('acquire failed')
			},
		}),
	)
	const write = vi.fn(async () => 'should not run')
	let settled = false
	const operation = settle(
		withAccountWriteLease({
			db: createGatedDb(h, () => d1),
			ownerId: ownerIdFromStored('user-a'),
			env: h.env,
			write,
		}),
	).finally(() => {
		settled = true
	})
	await new Promise((resolve) => setImmediate(resolve))
	expect(settled).toBe(false)
	passD1()
	expect(await operation).toEqual(
		expect.objectContaining({ message: 'acquire failed' }),
	)
	expect(write).not.toHaveBeenCalled()
})

test('an acquire or first renewal that fails after D1 passes leaves no lease', async () => {
	using _info = vi.spyOn(console, 'info').mockImplementation(() => {})
	vi.useFakeTimers()
	try {
		for (const fails of ['acquire reply', 'renewal'] as const) {
			for (const releaseFails of [false, true]) {
				const h = createLeaseHarness(
					createWrappedMeterEnv((stub) => ({
						acquireWriteLease: async (args) => {
							const result = await stub.acquireWriteLease(args)
							if (fails === 'acquire reply') throw new Error(fails)
							return result
						},
						renewWriteLease: async () => {
							throw new Error(fails)
						},
						releaseWriteLease: async (args) => {
							if (releaseFails) throw new Error('release failed')
							return await stub.releaseWriteLease(args)
						},
					})),
				)
				const write = vi.fn(async () => 'should not run')
				const operation = settle(
					withAccountWriteLease({
						// Slow enough that the lease is renewed before the write.
						db: createGatedDb(h, () => wait(40_000)),
						ownerId: ownerIdFromStored('user-a'),
						env: h.env,
						write,
					}),
				)
				await vi.advanceTimersByTimeAsync(100_000)

				const label = `${fails} fails, release fails: ${releaseFails}`
				expect(await operation, label).toEqual(
					expect.objectContaining({ message: fails }),
				)
				expect(write, label).not.toHaveBeenCalled()
				expect(await h.countA(), label).toBe(releaseFails ? 1 : 0)
			}
		}
	} finally {
		vi.useRealTimers()
	}
})

test('a lease granted by a reply that took most of its lifetime cannot start a write', async () => {
	vi.useFakeTimers()
	try {
		for (const late of ['first renewal', 'acquire after a leftover']) {
			const h = createLeaseHarness(
				createWrappedMeterEnv((stub) => ({
					acquireWriteLease: async (args) => {
						const result = await stub.acquireWriteLease(args)
						if (late !== 'first renewal' && result.acquired) {
							await wait(writeLeaseTtlMs)
						}
						return result
					},
					renewWriteLease: async (args) => {
						const result = await stub.renewWriteLease(args)
						await wait(writeLeaseTtlMs)
						return result
					},
				})),
			)
			if (late !== 'first renewal') {
				await h.meterA.markDeleting({ deletingAt: '2026-08-31 15:22:12' })
			}
			const write = vi.fn(async () => 'should not run')
			const operation = settle(
				withAccountWriteLease({
					// Slow enough that a lease acquired beside it is renewed.
					db: createGatedDb(h, () => wait(40_000)),
					ownerId: ownerIdFromStored('user-a'),
					env: h.env,
					write,
				}),
			)
			await vi.advanceTimersByTimeAsync(600_000)

			expect(await operation, late).toBeInstanceOf(AccountWriteLeaseLostError)
			expect(write, late).not.toHaveBeenCalled()
			expect(await h.countA(), late).toBe(0)
		}
	} finally {
		vi.useRealTimers()
	}
})

test('a lease that lapsed behind a slow D1 check cannot start a write after deletion dropped it', async () => {
	vi.useFakeTimers()
	try {
		const run = async (deletes: boolean) => {
			const h = createLeaseHarness()
			// D1 reads a live account at once, but its reply arrives after the TTL.
			const write = vi.fn(async () => 'wrote')
			const operation = settle(
				withAccountWriteLease({
					db: {
						prepare: (sql: string) => {
							const statement = h.db.prepare(sql)
							return {
								bind: (...values: Array<unknown>) => {
									const bound = statement.bind(...values)
									const late = async <T>(read: Promise<T>) => {
										const result = await read
										await wait(writeLeaseTtlMs + 2_000)
										return result
									}
									return {
										first: () => late(bound.first()),
										all: () => late(bound.all()),
									}
								},
							}
						},
						batch: (statements: Array<D1PreparedStatement>) =>
							Promise.all(statements.map((statement) => statement.all())),
					} as unknown as D1Database,
					ownerId: ownerIdFromStored('user-a'),
					env: h.env,
					write,
				}),
			)
			await vi.advanceTimersByTimeAsync(writeLeaseTtlMs + 1_000)
			if (deletes) expect((await h.markDeleting()).leaseCount).toBe(0)
			await vi.advanceTimersByTimeAsync(writeLeaseTtlMs * 2)
			return { result: await operation, writes: write.mock.calls.length }
		}
		expect(await run(true)).toEqual({
			result: expect.any(AccountDeletionInProgressError),
			writes: 0,
		})
		expect(await run(false)).toEqual({ result: 'resolved', writes: 1 })
	} finally {
		vi.useRealTimers()
	}
})

test('purge resets lease state but preserves deletingAt tombstone', async () => {
	const h = createLeaseHarness()
	// Hold a lease while the account is still writable (before marking for deletion).
	const held = holdDoWriteLease(h, 'test:pre-purge')
	await held.started
	expect(await h.countA()).toBe(1)

	await h.markDeleting()
	await h.meterA.purge()
	expect(await h.meterA.readDeletionState()).toEqual({ deletingAt: fence })
	expect(await h.countA()).toBe(0)
	// D1 gate still blocks (deleting_at is permanent).
	await expect(h.lease(async () => 'blocked')).rejects.toBeInstanceOf(
		AccountDeletionInProgressError,
	)
	held.finish()
	await expect(held.operation).rejects.toBeInstanceOf(
		AccountWriteLeaseLostError,
	)
})

test('abortAccountDeleting clears the D1 gate and UserMeter tombstone only for the matching fence', async () => {
	const h = createLeaseHarness()
	const expectFence = async (deletingAt: string | null) => {
		expect(h.d1DeletingAt()).toEqual({ deleting_at: deletingAt })
		expect(await h.meterA.readDeletionState()).toEqual({ deletingAt })
	}

	await h.markDeleting()
	await expectFence(fence)

	await abortAccountDeleting({
		db: h.db,
		dbUserId: 1,
		now: atMinute(5),
		env: h.env,
		expectedDeletingAt: '2098-12-31 00:00:00',
	})
	await expectFence(fence)

	await abortAccountDeleting({
		db: h.db,
		dbUserId: 1,
		now: atMinute(1),
		env: h.env,
	})
	await expectFence(null)
	await expect(h.lease(async () => 'ok')).resolves.toBe('ok')

	await h.markDeleting()
	await abortAccountDeletingByStableUserId({
		db: h.db,
		stableUserId: ownerIdFromStored('user-a'),
		now: atMinute(2),
		env: h.env,
	})
	await expectFence(null)

	await expect(
		abortAccountDeletingByStableUserId({
			db: h.db,
			stableUserId: ownerIdFromStored('missing-user'),
			env: h.env,
		}),
	).rejects.toThrow('User not found.')
	await expect(
		clearUserMeterDeletionTombstone({
			env: {},
			stableUserId: ownerIdFromStored('user-a'),
		}),
	).resolves.toEqual({ cleared: false })
})

test('assertAccountWritableDb allows a live team org OwnerId with no users row', async () => {
	const h = createLeaseHarness()
	await expect(
		assertAccountWritableDb(h.db, ownerIdFromStored('team-org-a')),
	).resolves.toBeUndefined()
	await expect(
		assertAccountWritableDb(h.db, ownerIdFromStored('missing-id')),
	).rejects.toBeInstanceOf(AccountDeletionInProgressError)
	h.sqlite
		.prepare(`UPDATE orgs SET deleting_at = ? WHERE id = ?`)
		.run(fence, 'team-org-a')
	await expect(
		assertAccountWritableDb(h.db, ownerIdFromStored('team-org-a')),
	).rejects.toBeInstanceOf(AccountDeletionInProgressError)
})

test('assertAccountWritableDb rejects a soft-deleted person even when their personal org is live', async () => {
	const h = createLeaseHarness()
	h.sqlite
		.prepare(`UPDATE users SET deleted_at = ? WHERE stable_user_id = ?`)
		.run(fence, 'user-a')
	await expect(
		assertAccountWritableDb(h.db, ownerIdFromStored('user-a')),
	).rejects.toBeInstanceOf(AccountDeletionInProgressError)
	await expect(h.lease(async () => 'should-not-run')).rejects.toBeInstanceOf(
		AccountDeletionInProgressError,
	)
})

test('assertAccountWritableDb rejects a live person whose personal org is deleting', async () => {
	const h = createLeaseHarness()
	h.sqlite
		.prepare(`UPDATE orgs SET deleting_at = ? WHERE id = ?`)
		.run(fence, 'user-a')
	await expect(
		assertAccountWritableDb(h.db, ownerIdFromStored('user-a')),
	).rejects.toBeInstanceOf(AccountDeletionInProgressError)
})

test('withAccountWriteLease does not clear a leftover meter tombstone for a soft-deleted person', async () => {
	const h = createLeaseHarness()
	h.sqlite
		.prepare(`UPDATE users SET deleted_at = ? WHERE stable_user_id = ?`)
		.run(fence, 'user-a')
	await h.meterA.markDeleting({ deletingAt: '2026-08-31 15:22:12' })
	await expect(h.lease(async () => 'should-not-run')).rejects.toBeInstanceOf(
		AccountDeletionInProgressError,
	)
	expect(await h.meterA.readDeletionState()).toEqual({
		deletingAt: '2026-08-31 15:22:12',
	})
})

test('withAccountWriteLease leases package writes under a team org OwnerId', async () => {
	const h = createLeaseHarness()
	await expect(
		h.lease(async () => 'saved', {
			ownerId: ownerIdFromStored('team-org-a'),
		}),
	).resolves.toBe('saved')
})

test('withAccountWriteLease drops a leftover team-org meter tombstone when the org is live', async () => {
	const h = createLeaseHarness()
	const meterOrg = userMeterRpc({
		env: h.env,
		userId: ownerIdFromStored('team-org-a'),
	})
	await meterOrg.markDeleting({ deletingAt: '2026-08-31 15:22:12' })
	await expect(
		h.lease(async () => 'saved', {
			ownerId: ownerIdFromStored('team-org-a'),
		}),
	).resolves.toBe('saved')
	expect(await meterOrg.readDeletionState()).toEqual({ deletingAt: null })
})

test('withAccountWriteLease drops a leftover UserMeter tombstone when D1 is live', async () => {
	const h = createLeaseHarness()
	await h.meterA.markDeleting({ deletingAt: '2026-08-31 15:22:12' })
	expect(await h.meterA.readDeletionState()).toEqual({
		deletingAt: '2026-08-31 15:22:12',
	})

	await expect(h.lease(async () => 'ok')).resolves.toBe('ok')
	expect(await h.meterA.readDeletionState()).toEqual({ deletingAt: null })
})

test('withAccountWriteLease restores the meter tombstone when deletion starts during leftover heal', async () => {
	const deletingAt = '2026-08-31 16:04:00'
	let sqlite: DatabaseSync | null = null
	const h = createLeaseHarness(
		createWrappedMeterEnv((stub) => ({
			async clearDeleting(args) {
				sqlite!
					.prepare(`UPDATE users SET deleting_at = ? WHERE stable_user_id = ?`)
					.run(deletingAt, 'user-a')
				return stub.clearDeleting(args)
			},
		})),
	)
	sqlite = h.sqlite
	await h.meterA.markDeleting({ deletingAt: '2026-08-31 15:22:12' })

	await expect(h.lease(async () => 'ok')).rejects.toBeInstanceOf(
		AccountDeletionInProgressError,
	)
	expect(h.d1DeletingAt()).toEqual({ deleting_at: deletingAt })
	expect(await h.meterA.readDeletionState()).toEqual({ deletingAt })
})

test('markAccountDeleting does not roll back a fence another attempt owns', async () => {
	const h = createLeaseHarness()
	await h.markDeleting()

	await expect(
		h.markDeleting(
			5,
			failingMeterEnv({
				async markDeleting() {
					throw new Error('do mark failed')
				},
			}),
		),
	).rejects.toThrow('do mark failed')
	expect(h.d1DeletingAt()).toEqual({ deleting_at: fence })
	expect(await h.meterA.readDeletionState()).toEqual({ deletingAt: fence })
})

test('a running write keeps renewing its lease, so deletion stays refused past the TTL', async () => {
	vi.useFakeTimers()
	try {
		const h = createLeaseHarness()
		const held = holdDoWriteLease(h, 'packageSave')
		await held.started

		await vi.advanceTimersByTimeAsync(
			writeLeaseTtlMs + accountWriteLeaseHeartbeatMs,
		)

		const marked = await h.markDeleting()
		expect(marked.leaseCount).toBe(1)
		expect(marked.blockingLeases.map((lease) => lease.holder)).toEqual([
			'packageSave',
		])
		await abortAccountDeleting({
			db: h.db,
			dbUserId: 1,
			env: h.env,
			expectedDeletingAt: marked.deletingAt,
		})
		held.finish()
		await expect(held.operation).resolves.toBe('lost')
	} finally {
		vi.useRealTimers()
	}
})

test('a writer that stops renewing stops blocking deletion after the TTL and then loses its lease', async () => {
	vi.useFakeTimers()
	try {
		// The heartbeat never lands, as when the isolate holding the lease is killed.
		const env = createWrappedMeterEnv(() => ({
			renewWriteLease: async () => {
				throw new Error('writer is gone')
			},
		}))
		const h = createLeaseHarness(env)
		const held = holdDoWriteLease(h, 'packagePublish')
		await held.started

		await vi.advanceTimersByTimeAsync(writeLeaseTtlMs - 1_000)
		expect((await h.markDeleting()).leaseCount).toBe(1)

		await vi.advanceTimersByTimeAsync(2_000)
		const marked = await h.markDeleting(1)
		expect(marked.leaseCount).toBe(0)
		expect(marked.blockingLeases).toEqual([])

		held.finish()
		await expect(held.operation).rejects.toBeInstanceOf(
			AccountWriteLeaseLostError,
		)
	} finally {
		vi.useRealTimers()
	}
})

test('a nested write does not reuse a lease that a deletion dropped', async () => {
	vi.useFakeTimers()
	try {
		// Renewals fail until the lease has lapsed, as in a stalled isolate.
		let renewalsLand = false
		const env = createWrappedMeterEnv((stub) => ({
			renewWriteLease: async (args) => {
				if (!renewalsLand) throw new Error('renewal did not land')
				return stub.renewWriteLease(args)
			},
		}))
		const h = createLeaseHarness(env)
		let nested: Promise<unknown> | undefined
		let resume!: () => void
		const resumed = new Promise<void>((resolve) => {
			resume = resolve
		})
		const outer = h.lease(
			async () => {
				await resumed
				nested = h.lease(async () => 'nested write ran', {
					holder: 'test:nested',
				})
				await nested.catch(() => {})
				return 'outer'
			},
			{ holder: 'test:outer' },
		)
		await vi.advanceTimersByTimeAsync(writeLeaseTtlMs + 1_000)
		expect((await h.markDeleting()).leaseCount).toBe(0)

		renewalsLand = true
		await vi.advanceTimersByTimeAsync(accountWriteLeaseHeartbeatMs)
		resume()

		await expect(outer).rejects.toBeInstanceOf(AccountWriteLeaseLostError)
		await expect(nested).rejects.toBeInstanceOf(AccountDeletionInProgressError)
	} finally {
		vi.useRealTimers()
	}
})

test('the heartbeat stops once the write finishes', async () => {
	vi.useFakeTimers()
	try {
		let renewals = 0
		const env = createWrappedMeterEnv((stub) => ({
			renewWriteLease: async (args) => {
				renewals += 1
				return stub.renewWriteLease(args)
			},
		}))
		const h = createLeaseHarness(env)
		const held = holdDoWriteLease(h, 'packageSave')
		await held.started
		await vi.advanceTimersByTimeAsync(accountWriteLeaseHeartbeatMs * 2)
		expect(renewals).toBe(2)

		held.finish()
		await held.operation
		await vi.advanceTimersByTimeAsync(accountWriteLeaseHeartbeatMs * 3)
		expect(renewals).toBe(2)
	} finally {
		vi.useRealTimers()
	}
})

test('write hops of one run share one lease, held in one UserMeter call per hop', async () => {
	const calls: Array<string> = []
	const env = createWrappedMeterEnv((stub) => ({
		holdRunWriteLease: async (input) => {
			calls.push('hold')
			return await stub.holdRunWriteLease(input)
		},
		acquireWriteLease: async (input) => {
			calls.push('acquire')
			return await stub.acquireWriteLease(input)
		},
		releaseWriteLease: async (input) => {
			calls.push('release')
			return await stub.releaseWriteLease(input)
		},
	}))
	const h = createLeaseHarness(env)

	await expect(h.runLease(async () => 'first')).resolves.toBe('first')
	await expect(
		h.runLease(async () => {
			// A nested write rides the hop's lease.
			return await h.lease(async () => 'nested')
		}),
	).resolves.toBe('nested')
	await h.runLease(async () => 'other run', 'ec_1:run_2')

	expect(calls).toEqual(['hold', 'hold', 'hold'])
	expect(await h.activeHolders()).toEqual([
		'execution-context run',
		'execution-context run',
	])
})

test('once a deletion starts, the next write hop of a running run is refused', async () => {
	const h = createLeaseHarness()
	await h.runLease(async () => 'before')

	const marked = await h.markDeleting()
	expect(marked.blockingLeases.map((lease) => lease.holder)).toEqual([
		'execution-context run',
	])

	const write = vi.fn(async () => 'after')
	await expect(h.runLease(write)).rejects.toBeInstanceOf(
		AccountDeletionInProgressError,
	)
	expect(write).not.toHaveBeenCalled()
})

test('a hop already writing when a deletion starts keeps its lease until it finishes', async () => {
	vi.useFakeTimers()
	try {
		const h = createLeaseHarness()
		let finish: () => void = () => undefined
		const finished = new Promise<void>((resolve) => {
			finish = resolve
		})
		let started: () => void = () => undefined
		const writing = new Promise<void>((resolve) => {
			started = resolve
		})
		const hop = h.runLease(async () => {
			started()
			await finished
			return 'done'
		})
		await writing
		await h.markDeleting()
		await vi.advanceTimersByTimeAsync(
			writeLeaseTtlMs + accountWriteLeaseHeartbeatMs,
		)
		expect((await h.markDeleting(1)).leaseCount).toBe(1)
		finish()
		await expect(hop).resolves.toBe('done')
	} finally {
		vi.useRealTimers()
	}
})

test('a run lease lapses after its last write hop and then stops blocking deletion', async () => {
	vi.useFakeTimers()
	try {
		const h = createLeaseHarness()
		await h.runLease(async () => 'write')
		expect(await h.countA()).toBe(1)

		await vi.advanceTimersByTimeAsync(writeLeaseTtlMs + 1_000)
		const marked = await h.markDeleting()
		expect(marked.leaseCount).toBe(0)
		expect(marked.blockingLeases).toEqual([])
	} finally {
		vi.useRealTimers()
	}
})

test('ending a run shortens its lease, so deletion proceeds after a short grace', async () => {
	vi.useFakeTimers()
	try {
		const h = createLeaseHarness()
		await h.runLease(async () => 'write', 'ec_1:run_9')
		await endRunAccountWriteLease({
			env: h.env,
			ownerId: ownerIdFromStored('user-a'),
			runKey: 'ec_1:run_9',
		})
		await vi.advanceTimersByTimeAsync(endedRunWriteLeaseGraceMs + 1_000)
		expect((await h.markDeleting()).leaseCount).toBe(0)
	} finally {
		vi.useRealTimers()
	}
})

test('a hop still writing when its run is cancelled keeps blocking deletion until it finishes', async () => {
	vi.useFakeTimers()
	try {
		const h = createLeaseHarness()
		let finish: () => void = () => undefined
		const finished = new Promise<void>((resolve) => {
			finish = resolve
		})
		let started: () => void = () => undefined
		const writing = new Promise<void>((resolve) => {
			started = resolve
		})
		const hop = h.runLease(async () => {
			started()
			await finished
			return 'done'
		}, 'ec_1:run_9')
		await writing
		await endRunAccountWriteLease({
			env: h.env,
			ownerId: ownerIdFromStored('user-a'),
			runKey: 'ec_1:run_9',
		})
		await vi.advanceTimersByTimeAsync(
			endedRunWriteLeaseGraceMs + accountWriteLeaseHeartbeatMs,
		)
		expect((await h.markDeleting()).leaseCount).toBe(1)
		finish()
		await expect(hop).resolves.toBe('done')
		await vi.advanceTimersByTimeAsync(endedRunWriteLeaseGraceMs + 1_000)
		expect((await h.markDeleting()).leaseCount).toBe(0)
	} finally {
		vi.useRealTimers()
	}
})

test('a deletion refused by active writes names the holders and is a caller conflict', () => {
	const nowMs = Date.UTC(2099, 0, 1, 0, 1, 0)
	const error = accountDeletionWritersActive(
		{
			leaseCount: 3,
			blockingLeases: [
				{ holder: 'packagePublish', acquiredAt: '2099-01-01 00:00:48' },
				{ holder: 'packageSave', acquiredAt: '2099-01-01T00:00:55.000Z' },
			],
		},
		nowMs,
	)
	expect(error.message).toBe(
		'Deletion is waiting for 3 write(s) on this account to finish. Held by: packagePublish (started 12s ago), packageSave (started 5s ago), and 1 more. The delete did not finish. Retry in a few seconds; a write that stopped without finishing stops blocking within 2 minutes.',
	)
	expect(isMcpCallerError(error)).toBe(true)
})
