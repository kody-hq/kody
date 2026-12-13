import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import {
	isPackageCredentialSuppliersEnabled,
	packageCredentialSuppliersFlagCacheVersion,
	packageCredentialSuppliersFlagTtlMs,
} from './credential-suppliers-flag.ts'

const readFlag = vi.fn<() => Promise<boolean>>()

function flagRow(enabled: boolean, id: number | null = 42) {
	return JSON.stringify({
		owner_id: id,
		experiments_opt_in: 0,
		user_enabled: null,
		org_enabled: null,
		global_enabled: enabled ? 1 : 0,
		rollout_percent: null,
		audience: 'everyone',
	})
}

function dbForOwner(id: number | null) {
	return {
		prepare: (sql: string) => ({
			bind: (orgId: string, key: string) => ({
				first: async () => {
					expect(sql).toContain('FROM org_memberships')
					expect(sql).toContain('ORDER BY u.id LIMIT 1')
					expect(orgId).toBe('org-fixture')
					expect(key).toBe('package-credential-suppliers')
					return { flag: flagRow(await readFlag(), id) }
				},
			}),
		}),
	} as unknown as D1Database
}

beforeEach(() => {
	vi.useRealTimers()
	resetIsolateState()
	readFlag.mockReset().mockResolvedValue(true)
})

test('evaluates the supplier flag for the publisher owner numeric user id once per request', async () => {
	const request = new Request('https://app.example.test/')
	const db = dbForOwner(42)

	await expect(
		isPackageCredentialSuppliersEnabled({
			db,
			orgId: 'org-fixture',
			request,
		}),
	).resolves.toBe(true)
	await expect(
		isPackageCredentialSuppliersEnabled({
			db,
			orgId: 'org-fixture',
			request,
		}),
	).resolves.toBe(true)

	expect(readFlag).toHaveBeenCalledTimes(1)
})

test('concurrent evaluations for the same org share one in-flight lookup', async () => {
	const request = new Request('https://app.example.test/concurrent')
	const db = dbForOwner(42)
	let resolveFlag: (value: boolean) => void = () => undefined
	readFlag.mockImplementationOnce(
		() =>
			new Promise<boolean>((resolve) => {
				resolveFlag = resolve
			}),
	)

	const pending = Promise.all([
		isPackageCredentialSuppliersEnabled({
			db,
			orgId: 'org-fixture',
			request,
		}),
		isPackageCredentialSuppliersEnabled({
			db,
			orgId: 'org-fixture',
			request,
		}),
		isPackageCredentialSuppliersEnabled({
			db,
			orgId: 'org-fixture',
			request,
		}),
	])
	await Promise.resolve()
	expect(readFlag).toHaveBeenCalledTimes(1)
	resolveFlag(true)
	await expect(pending).resolves.toEqual([true, true, true])
	expect(readFlag).toHaveBeenCalledTimes(1)
})

test('a missing feature flags table keeps supplier behavior disabled', async () => {
	const db = dbForOwner(42)
	readFlag.mockRejectedValue(new Error('no such table: feature_flags'))

	await expect(
		isPackageCredentialSuppliersEnabled({
			db,
			orgId: 'org-fixture',
		}),
	).resolves.toBe(false)
})

test('reuses one org answer across requests until the TTL expires', async () => {
	vi.useFakeTimers({ now: new Date('2026-10-31T00:00:00Z') })
	const db = dbForOwner(42)
	const evaluate = () =>
		isPackageCredentialSuppliersEnabled({
			db,
			orgId: 'org-fixture',
			request: new Request('https://app.example.test/'),
		})

	await expect(evaluate()).resolves.toBe(true)
	readFlag.mockResolvedValue(false)
	await expect(evaluate()).resolves.toBe(true)
	expect(readFlag).toHaveBeenCalledTimes(1)

	vi.advanceTimersByTime(packageCredentialSuppliersFlagTtlMs + 1)
	await expect(evaluate()).resolves.toBe(false)
	expect(readFlag).toHaveBeenCalledTimes(2)
	vi.useRealTimers()
})

test('does not cache a failed evaluation across requests', async () => {
	const db = dbForOwner(42)
	readFlag.mockRejectedValueOnce(new Error('d1 down'))
	await expect(
		isPackageCredentialSuppliersEnabled({ db, orgId: 'org-fixture' }),
	).rejects.toThrow('d1 down')
	await expect(
		isPackageCredentialSuppliersEnabled({ db, orgId: 'org-fixture' }),
	).resolves.toBe(true)
	expect(readFlag).toHaveBeenCalledTimes(2)
})

test('an admission snapshot only seeds its owner’s flag through the original read expiry', async () => {
	vi.useFakeTimers()
	const db = dbForOwner(42)
	const orgId = 'org-fixture'
	const admissionFlag = {
		orgId,
		startedAt: Date.now(),
		cacheVersion: packageCredentialSuppliersFlagCacheVersion(),
		value: flagRow(false),
	}
	vi.advanceTimersByTime(packageCredentialSuppliersFlagTtlMs - 1)
	await expect(
		isPackageCredentialSuppliersEnabled({ db, orgId, admissionFlag }),
	).resolves.toBe(false)
	await expect(
		isPackageCredentialSuppliersEnabled({ db, orgId }),
	).resolves.toBe(false)
	expect(readFlag).not.toHaveBeenCalled()
	vi.advanceTimersByTime(1)
	await expect(
		isPackageCredentialSuppliersEnabled({ db, orgId, admissionFlag }),
	).resolves.toBe(true)
	expect(readFlag).toHaveBeenCalledTimes(1)
})

test('an admission snapshot belonging to another org does not supply the flag', async () => {
	await expect(
		isPackageCredentialSuppliersEnabled({
			db: dbForOwner(42),
			orgId: 'org-fixture',
			admissionFlag: {
				orgId: 'different-org',
				startedAt: Date.now(),
				cacheVersion: packageCredentialSuppliersFlagCacheVersion(),
				value: flagRow(false),
			},
		}),
	).resolves.toBe(true)
	expect(readFlag).toHaveBeenCalledTimes(1)
})

test('an admission snapshot does not take precedence over a newer supplier read', async () => {
	const db = dbForOwner(42)
	const orgId = 'org-fixture'
	const admissionFlag = {
		orgId,
		startedAt: Date.now(),
		cacheVersion: packageCredentialSuppliersFlagCacheVersion(),
		value: flagRow(true),
	}
	const next = Promise.withResolvers<boolean>()
	readFlag.mockReturnValueOnce(next.promise)
	const newer = isPackageCredentialSuppliersEnabled({ db, orgId })
	const admitted = isPackageCredentialSuppliersEnabled({
		db,
		orgId,
		admissionFlag,
	})
	next.resolve(false)
	await expect(Promise.all([newer, admitted])).resolves.toEqual([false, false])
	expect(readFlag).toHaveBeenCalledTimes(1)
})
