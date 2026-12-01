import { beforeEach, expect, test, vi } from 'vitest'
import {
	consoleError,
	consoleWarn,
} from '#worker/test-support/console-spies.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { countLiveAdminUsers } from '#worker/admin/users-data.ts'
import {
	checkVectorizeAccountsAndAlert,
	vectorizeAccountAlertLevel,
} from './vectorize-account-alert.ts'
import {
	isVectorNamespaceLimitError,
	reportVectorUpsertFailure,
} from './vector-namespace-limit-alert.ts'

const dispatch = vi.hoisted(() => vi.fn())
vi.mock('#worker/package-invocations/admin-package-subscriptions.ts', () => ({
	dispatchAdminPackageSubscriptionEvent: dispatch,
}))

const now = new Date('2026-12-01T15:35:00Z')
const hours = (count: number) => count * 60 * 60_000

type SentEvent = {
	alert: string
	threshold: string
	current_value: string
	first_action: string
	card: { idempotencyKey: string; body: string; priority: number }
}

function sentEvents(): Array<SentEvent> {
	return dispatch.mock.calls.map(([call]) =>
		(call as { getParams: () => SentEvent }).getParams(),
	)
}

function buildEnv(accounts: number, kv = createMemoryKvNamespace().kv) {
	const sql: Array<string> = []
	const env = {
		APP_BASE_URL: 'https://kody.test',
		BUNDLE_ARTIFACTS_KV: kv,
		APP_DB: {
			prepare(query: string) {
				sql.push(query)
				return {
					bind: () => ({ first: async () => ({ total: accounts }) }),
				}
			},
		},
	} as unknown as Env
	return { env, sql, kv }
}

beforeEach(() => {
	dispatch.mockReset()
	dispatch.mockResolvedValue([{ status: 200 }])
})

test('account count is adminUserList.total over live accounts', async () => {
	const { env, sql } = buildEnv(42)
	expect(await countLiveAdminUsers(env, now)).toBe(42)
	expect(sql).toEqual([
		'SELECT COUNT(*) AS total FROM users u WHERE u.deleted_at IS NULL',
	])
})

test('account levels: nothing, warn at 2,500, split at 5,000', () => {
	expect(vectorizeAccountAlertLevel(2_499)).toBeNull()
	expect(vectorizeAccountAlertLevel(2_500)).toMatchObject({
		level: 'warn',
		priority: 2,
	})
	expect(vectorizeAccountAlertLevel(4_999)?.level).toBe('warn')
	expect(vectorizeAccountAlertLevel(5_000)).toMatchObject({
		level: 'split',
		priority: 1,
	})
})

test('account alert files one card per level and cools down a steady count', async () => {
	const below = buildEnv(2_000)
	expect(await checkVectorizeAccountsAndAlert({ env: below.env, now })).toEqual(
		{ status: 'below_threshold', accounts: 2_000 },
	)
	expect(dispatch).not.toHaveBeenCalled()

	const kv = createMemoryKvNamespace().kv
	const warn = buildEnv(2_600, kv)
	expect(await checkVectorizeAccountsAndAlert({ env: warn.env, now })).toEqual({
		status: 'notified',
		accounts: 2_600,
	})
	const [event] = sentEvents()
	expect(event).toMatchObject({
		alert: 'vectorize_accounts',
		current_value: '2,600 live person accounts',
		card: {
			idempotencyKey: 'ops-alert-vectorize_accounts-warn_2500',
			priority: 2,
		},
	})
	expect(event!.threshold).toContain('2,500 live person accounts')
	expect(event!.card.body).toContain('First thing to do: Rehearse the split')

	expect(
		await checkVectorizeAccountsAndAlert({
			env: warn.env,
			now: new Date(now.getTime() + hours(1)),
		}),
	).toEqual({ status: 'cooldown', accounts: 2_600 })
	expect(dispatch).toHaveBeenCalledTimes(1)

	// Crossing 5,000 is a new level with its own cooldown and card.
	const split = buildEnv(5_100, kv)
	expect(
		await checkVectorizeAccountsAndAlert({
			env: split.env,
			now: new Date(now.getTime() + hours(2)),
		}),
	).toMatchObject({ status: 'notified' })
	expect(sentEvents()[1]).toMatchObject({
		card: {
			idempotencyKey: 'ops-alert-vectorize_accounts-split_5000',
			priority: 1,
		},
	})
	expect(sentEvents()[1]!.first_action).toContain(
		'CAPABILITY_VECTOR_INDEX_LAYOUT to backfill',
	)
})

test('the account alert stays quiet once the split layout serves reads', async () => {
	const { env, sql } = buildEnv(6_000)
	;(
		env as { CAPABILITY_VECTOR_INDEX_LAYOUT?: string }
	).CAPABILITY_VECTOR_INDEX_LAYOUT = 'split'
	expect(await checkVectorizeAccountsAndAlert({ env, now })).toEqual({
		status: 'skipped',
		reason: 'split_active',
	})
	expect(sql).toEqual([])
	expect(dispatch).not.toHaveBeenCalled()
})

test('an undelivered account alert does not start the cooldown', async () => {
	const { env } = buildEnv(5_000)
	dispatch.mockResolvedValueOnce([])
	consoleWarn.mockImplementation(() => {})
	expect(await checkVectorizeAccountsAndAlert({ env, now })).toEqual({
		status: 'skipped',
		reason: 'notify_failed',
	})
	expect(await checkVectorizeAccountsAndAlert({ env, now })).toMatchObject({
		status: 'notified',
	})
})

test('namespace-limit errors are recognized by wording', () => {
	expect(
		isVectorNamespaceLimitError(
			new Error('VECTOR_UPSERT_ERROR: namespace limit exceeded for index'),
		),
	).toBe(true)
	expect(
		isVectorNamespaceLimitError('Maximum number of namespaces reached'),
	).toBe(true)
	expect(isVectorNamespaceLimitError(new Error('dimension mismatch'))).toBe(
		false,
	)
	expect(isVectorNamespaceLimitError(new Error('rate limit exceeded'))).toBe(
		false,
	)
})

test('a failed namespace-limit upsert files a cooled-down ops alert', async () => {
	consoleError.mockImplementation(() => {})
	const { env } = buildEnv(0)
	const error = new Error(
		'VECTOR_UPSERT_ERROR (code = 40024): namespace limit of 50000 exceeded',
	)
	await reportVectorUpsertFailure({ env, error, layout: 'single', now })
	expect(sentEvents()).toHaveLength(1)
	expect(sentEvents()[0]).toMatchObject({
		alert: 'vectorize_namespace_limit',
		card: {
			idempotencyKey: 'ops-alert-vectorize_namespace_limit-2026-12-01',
			priority: 1,
		},
	})
	expect(sentEvents()[0]!.threshold).toContain('50,000 namespaces per index')
	expect(sentEvents()[0]!.current_value).toContain('namespace limit of 50000')
	expect(sentEvents()[0]!.first_action).toContain('backfill')

	await reportVectorUpsertFailure({
		env,
		error,
		layout: 'single',
		now: new Date(now.getTime() + hours(1)),
	})
	expect(dispatch).toHaveBeenCalledTimes(1)

	await reportVectorUpsertFailure({
		env,
		error,
		layout: 'split',
		now: new Date(now.getTime() + hours(7)),
	})
	expect(dispatch).toHaveBeenCalledTimes(2)
	expect(sentEvents()[1]!.first_action).toContain('raise the split count')
	expect(consoleError).toHaveBeenCalledWith(
		'vectorize-namespace-limit-upsert-failed',
		expect.objectContaining({ layout: 'split' }),
	)
})

test('other upsert failures do not alert, and alert failures never throw', async () => {
	consoleError.mockImplementation(() => {})
	const { env } = buildEnv(0)
	await reportVectorUpsertFailure({
		env,
		error: new Error('dimension mismatch'),
		layout: 'single',
		now,
	})
	expect(dispatch).not.toHaveBeenCalled()
	expect(consoleError).not.toHaveBeenCalled()

	dispatch.mockRejectedValueOnce(new Error('dispatch down'))
	consoleWarn.mockImplementation(() => {})
	await expect(
		reportVectorUpsertFailure({
			env,
			error: new Error('namespace limit exceeded'),
			layout: 'single',
			now,
		}),
	).resolves.toBeUndefined()
})
