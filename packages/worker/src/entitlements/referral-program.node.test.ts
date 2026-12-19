import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { ensureUsersTestSchema } from '#worker/users-test-schema.ts'
import { ensureReferralProgramTestSchema } from './test-schema.ts'
import {
	consoleError,
	consoleWarn,
} from '#worker/test-support/console-spies.ts'
import {
	resolveUserEntitlementFromRow,
	userEntitlementColumnsSql,
	type UserEntitlementRow,
} from './service.ts'
import { parseReferrerInput } from '#universal/referral-program.ts'
import {
	attributeReferralAtSignup,
	attributeReferralBeforeFirstPayment,
	personHasPaidKodyInvoice,
	isQualifyingPaidReferralInvoice,
	loadReferralProgramSummary,
	readStripeInvoicePeriodEndIso,
	maybeRewardHeldReferralAfterEmailVerified,
	rewardReferralForPaidInvoice,
} from './referral-program.ts'

const now = new Date('2026-09-07T12:00:00.000Z')
const firstCreditExpiresAt = '2026-10-07T12:00:00.000Z'
const secondCreditExpiresAt = '2026-11-06T12:00:00.000Z'

async function ensureReferralSchema(db: D1Database) {
	await ensureUsersTestSchema({
		db,
		columns: ['email_verified_at'],
	})
	await ensureReferralProgramTestSchema(db)
}

async function createDb() {
	const db = createD1FromSqlite(new DatabaseSync(':memory:'))
	await ensureReferralSchema(db)
	return db
}

type TestUser = { email: string; username: string; stableUserId: string }

async function insertUser(
	db: D1Database,
	username: string,
	input: { email?: string; verified?: boolean; createdAt?: string } = {},
): Promise<TestUser> {
	const email = input.email ?? `${username}@example.com`
	const stableUserId = testStableUserIdFromEmail(email)
	await db
		.prepare(
			`INSERT INTO users (
				username, email, password_hash, stable_user_id,
				email_verified_at, created_at
			) VALUES (?, ?, 'hash', ?, ?, ?)`,
		)
		.bind(
			username,
			email,
			stableUserId,
			input.verified === false ? null : now.toISOString(),
			input.createdAt ?? now.toISOString(),
		)
		.run()
	await provisionPersonalOrg(db, {
		stableUserId,
		username,
		plan: 'free',
		createdAt: now.toISOString(),
	})
	return { email, username, stableUserId }
}

async function creditExpiry(db: D1Database, user: TestUser) {
	const row = await db
		.prepare(
			`SELECT referral_standard_credit_expires_at
			 FROM orgs WHERE id = ?`,
		)
		.bind(user.stableUserId)
		.first<{ referral_standard_credit_expires_at: string | null }>()
	return row?.referral_standard_credit_expires_at ?? null
}

/** Entitlement at the test's frozen `now` (not wall clock). */
async function entitlementAt(db: D1Database, user: TestUser) {
	const row = await db
		.prepare(
			`SELECT ${userEntitlementColumnsSql()}
			 FROM orgs WHERE id = ?`,
		)
		.bind(user.stableUserId)
		.first<UserEntitlementRow>()
	if (!row) throw new Error(`Missing user ${user.stableUserId}`)
	return resolveUserEntitlementFromRow({
		db,
		stableUserId: user.stableUserId,
		row,
		now,
	})
}

function referralRow(db: D1Database, referee: TestUser) {
	return db
		.prepare(`SELECT * FROM referrals WHERE referee_stable_user_id = ?`)
		.bind(referee.stableUserId)
		.first()
}

function attribute(db: D1Database, referee: TestUser, referralCode: string) {
	return attributeReferralAtSignup({
		db,
		refereeStableUserId: referee.stableUserId,
		refereeUsername: referee.username,
		referralCode,
		now,
	})
}

function reward(
	db: D1Database,
	referee: TestUser,
	invoiceId: string,
	invoiceQualifies = true,
) {
	return rewardReferralForPaidInvoice({
		db,
		refereeStableUserId: referee.stableUserId,
		invoiceId,
		invoiceQualifies,
		now,
	})
}

test('concurrent referral rejection wins over a stale reward read', async () => {
	const db = await createDb()
	const referrer = await insertUser(db, 'race-referrer')
	const referee = await insertUser(db, 'race-referee')
	await attribute(db, referee, referrer.username)
	const batch = db.batch.bind(db)
	vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
		await db
			.prepare(
				"UPDATE referrals SET status = 'rejected', reject_reason = 'self_referral' WHERE referee_stable_user_id = ?",
			)
			.bind(referee.stableUserId)
			.run()
		return batch(statements)
	})
	await reward(db, referee, 'in_race')
	expect(await referralRow(db, referee)).toMatchObject({
		status: 'rejected',
		credits_granted_at: null,
		reward_invoice_id: null,
	})
	expect(await creditExpiry(db, referrer)).toBeNull()
	expect(await creditExpiry(db, referee)).toBeNull()
})

test.each([
	'referrer org',
	'referee org',
	'referrer account',
	'referee account',
])(
	'a competing deletion of the %s leaves both credits on hold until recovery',
	async (party) => {
		const db = await createDb()
		const owner = await insertUser(db, 'referralowner')
		const team = await insertTeamOrg(db, 'referralteam', [
			{ user: owner, role: 'owner' },
		])
		const referee = await insertUser(db, 'referralbuyer')
		await attribute(db, referee, 'referralteam')
		const setDeletion = (at: string | null) =>
			party.endsWith('org')
				? db
						.prepare('UPDATE orgs SET deleted_at = ? WHERE id = ?')
						.bind(at, party === 'referrer org' ? team : referee.stableUserId)
						.run()
				: db
						.prepare(
							'UPDATE users SET deleting_at = ? WHERE stable_user_id = ?',
						)
						.bind(
							at,
							party === 'referrer account'
								? owner.stableUserId
								: referee.stableUserId,
						)
						.run()
		const batch = db.batch.bind(db)
		vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
			await setDeletion(now.toISOString())
			return batch(statements)
		})
		expect(await reward(db, referee, 'in_original')).toEqual({
			outcome: 'ignored',
			reason: 'no_pending',
		})
		expect(await orgCreditExpiry(db, team)).toBeNull()
		expect(await creditExpiry(db, referee)).toBeNull()
		expect(await referralRow(db, referee)).toMatchObject({
			status: 'pending',
			held_invoice_id: 'in_original',
			reward_invoice_id: null,
			credits_granted_at: null,
		})

		await setDeletion(null)
		expect(await reward(db, referee, 'in_retry')).toEqual({
			outcome: 'rewarded',
		})
		expect(await reward(db, referee, 'in_retry')).toEqual({
			outcome: 'already_rewarded',
		})
		expect(await orgCreditExpiry(db, team)).toBe(firstCreditExpiresAt)
		expect(await creditExpiry(db, referee)).toBe(firstCreditExpiresAt)
		expect(await referralRow(db, referee)).toMatchObject({
			status: 'rewarded',
			reward_invoice_id: 'in_original',
			held_invoice_id: null,
			credits_granted_at: now.toISOString(),
		})
	},
)

test('the credit claim can use a different verified team owner after the initial read', async () => {
	const db = await createDb()
	const departing = await insertUser(db, 'departing')
	const remaining = await insertUser(db, 'remaining', { verified: false })
	const team = await insertTeamOrg(db, 'owners', [
		{ user: departing, role: 'owner' },
		{ user: remaining, role: 'owner' },
	])
	const referee = await insertUser(db, 'buyer')
	await attribute(db, referee, 'owners')
	const batch = db.batch.bind(db)
	vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
		await verifyEmail(db, remaining)
		await db
			.prepare('UPDATE users SET deleting_at = ? WHERE stable_user_id = ?')
			.bind(now.toISOString(), departing.stableUserId)
			.run()
		return batch(statements)
	})
	expect(await reward(db, referee, 'in_team')).toEqual({ outcome: 'rewarded' })
	expect(await reward(db, referee, 'in_team')).toEqual({
		outcome: 'already_rewarded',
	})
	expect(await orgCreditExpiry(db, team)).toBe(firstCreditExpiresAt)
	expect(await creditExpiry(db, referee)).toBe(firstCreditExpiresAt)
})

test('a failed credit update rolls back the claim and preserves the invoice for retry', async () => {
	const db = await createDb()
	const referrer = await insertUser(db, 'rollbackowner')
	const referee = await insertUser(db, 'rollbackbuyer')
	await attribute(db, referee, referrer.username)
	await db
		.prepare(`CREATE TRIGGER fail_referral_credit
		BEFORE UPDATE OF referral_standard_credit_expires_at ON orgs
		WHEN NEW.slug = 'rollbackbuyer'
		BEGIN SELECT RAISE(ABORT, 'failed credit'); END`)
		.run()
	await expect(reward(db, referee, 'in_first')).rejects.toThrow('failed credit')
	expect(await referralRow(db, referee)).toMatchObject({
		status: 'pending',
		held_invoice_id: 'in_first',
		credits_granted_at: null,
	})
	expect(await creditExpiry(db, referrer)).toBeNull()
	expect(await creditExpiry(db, referee)).toBeNull()
	await db.prepare('DROP TRIGGER fail_referral_credit').run()
	expect(await reward(db, referee, 'in_retry')).toEqual({ outcome: 'rewarded' })
	expect(await creditExpiry(db, referrer)).toBe(firstCreditExpiresAt)
	expect(await creditExpiry(db, referee)).toBe(firstCreditExpiresAt)
})

test('a rewarded referral with undelivered credits retries once without replacing its invoice', async () => {
	const db = await createDb()
	const referrer = await insertUser(db, 'retry-referrer')
	const referee = await insertUser(db, 'retry-referee')
	await attribute(db, referee, referrer.username)
	await db
		.prepare(
			"UPDATE referrals SET status = 'rewarded', reward_invoice_id = 'in_original', rewarded_at = ? WHERE referee_stable_user_id = ?",
		)
		.bind(now.toISOString(), referee.stableUserId)
		.run()
	expect(await reward(db, referee, 'in_retry')).toEqual({
		outcome: 'ignored',
		reason: 'invoice_unqualified',
	})
	expect(await creditExpiry(db, referrer)).toBeNull()
	expect(await creditExpiry(db, referee)).toBeNull()
	expect(await reward(db, referee, 'in_original')).toEqual({
		outcome: 'rewarded',
	})
	expect(await referralRow(db, referee)).toMatchObject({
		status: 'rewarded',
		reward_invoice_id: 'in_original',
		credits_granted_at: now.toISOString(),
	})
	expect(await creditExpiry(db, referrer)).not.toBeNull()
	const expiry = await creditExpiry(db, referee)
	expect(expiry).not.toBeNull()
	expect(await reward(db, referee, 'in_retry_again')).toEqual({
		outcome: 'already_rewarded',
	})
	expect(await creditExpiry(db, referee)).toBe(expiry)
})

async function verifyEmail(db: D1Database, user: TestUser) {
	await db
		.prepare(`UPDATE users SET email_verified_at = ? WHERE stable_user_id = ?`)
		.bind(now.toISOString(), user.stableUserId)
		.run()
}

test('referral rewards both parties once on first paid invoice, skips trial, rejects fraud, and stacks without a cap', async ({
	onTestFinished,
}) => {
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(now)
	onTestFinished(() => {
		vi.useRealTimers()
	})
	const db = await createDb()
	const referrer = await insertUser(db, 'referrer')
	const referee = await insertUser(db, 'referee')
	const unpaid = await insertUser(db, 'unpaid')
	const plusTag = await insertUser(db, 'plustag', {
		email: 'referrer+alt@example.com',
	})
	const self = await insertUser(db, 'selfuser')
	const unverified = await insertUser(db, 'unverified', { verified: false })
	const ghost = {
		email: 'ghost@example.com',
		username: 'ghost',
		stableUserId: testStableUserIdFromEmail('ghost@example.com'),
	}

	const attributions: Array<[TestUser, string, unknown]> = [
		[referee, 'referrer', { outcome: 'attributed' }],
		[referee, 'referrer', { outcome: 'already_attributed' }],
		[unpaid, 'referrer', { outcome: 'attributed' }],
		[plusTag, 'referrer', { outcome: 'attributed' }],
		[self, 'selfuser', { outcome: 'ignored', reason: 'self' }],
		[unverified, 'referrer', { outcome: 'attributed' }],
		[ghost, 'nobody', { outcome: 'ignored', reason: 'unknown_referrer' }],
	]
	const attributed = []
	for (const [user, code] of attributions) {
		attributed.push(await attribute(db, user, code))
	}
	expect(attributed).toEqual(attributions.map(([, , want]) => want))

	const invoices: Array<
		[Parameters<typeof isQualifyingPaidReferralInvoice>[0], boolean]
	> = [
		[
			{
				status: 'paid',
				amount_paid: 0,
				billing_reason: 'subscription_create',
				subscription: 'sub_trial',
			},
			false,
		],
		[
			{
				status: 'paid',
				amount_paid: 1200,
				billing_reason: 'subscription_create',
				subscription: 'sub_paid',
			},
			true,
		],
		[
			{
				status: 'paid',
				amount_paid: 250,
				billing_reason: 'manual',
				metadata: { kody_compute_overage: '1' },
			},
			false,
		],
	]
	expect(
		invoices.map(([invoice]) => isQualifyingPaidReferralInvoice(invoice)),
	).toEqual(invoices.map(([, want]) => want))
	expect(
		readStripeInvoicePeriodEndIso({
			lines: {
				data: [
					{ period: { end: 1_778_000_000 } },
					{ period: { end: 1_780_588_800 } },
				],
			},
		}),
	).toBe('2026-06-04T16:00:00.000Z')

	expect(await reward(db, unpaid, 'in_trial', false)).toEqual({
		outcome: 'ignored',
		reason: 'invoice_unqualified',
	})
	expect(await referralRow(db, unpaid)).toMatchObject({
		status: 'pending',
		reward_invoice_id: null,
	})

	expect(await reward(db, referee, 'in_first')).toEqual({ outcome: 'rewarded' })
	for (const user of [referrer, referee]) {
		expect(await creditExpiry(db, user)).toBe(firstCreditExpiresAt)
		expect(await entitlementAt(db, user)).toEqual({
			plan: 'pro',
			ladder: 'public',
			creditWallet: 'none',
			seats: 1,
			limitOverrides: [],
		})
	}
	expect(await referralRow(db, referee)).toMatchObject({
		status: 'rewarded',
		reward_invoice_id: 'in_first',
	})

	expect(await reward(db, referee, 'in_second_cycle')).toEqual({
		outcome: 'already_rewarded',
	})
	expect(await creditExpiry(db, referrer)).toBe(firstCreditExpiresAt)
	expect(await creditExpiry(db, referee)).toBe(firstCreditExpiresAt)

	const secondReferee = await insertUser(db, 'refereetwo')
	expect(await attribute(db, secondReferee, 'referrer')).toEqual({
		outcome: 'attributed',
	})
	expect(await reward(db, secondReferee, 'in_second_friend')).toEqual({
		outcome: 'rewarded',
	})
	expect(await creditExpiry(db, referrer)).toBe(secondCreditExpiresAt)
	expect(await creditExpiry(db, secondReferee)).toBe(firstCreditExpiresAt)

	expect(await reward(db, plusTag, 'in_plus')).toEqual({
		outcome: 'rejected',
		reason: 'same_email',
	})
	expect(await referralRow(db, plusTag)).toMatchObject({
		status: 'rejected',
		reject_reason: 'same_email',
	})
	expect(await creditExpiry(db, plusTag)).toBeNull()

	expect(await reward(db, unverified, 'in_held')).toEqual({
		outcome: 'held_unverified',
	})
	expect(await referralRow(db, unverified)).toMatchObject({
		status: 'pending',
		held_invoice_id: 'in_held',
	})
	expect(await creditExpiry(db, unverified)).toBeNull()

	await verifyEmail(db, unverified)
	expect(
		await maybeRewardHeldReferralAfterEmailVerified({
			db,
			stableUserId: unverified.stableUserId,
			now,
		}),
	).toEqual({ outcome: 'rewarded' })
	expect(await creditExpiry(db, unverified)).toBe(firstCreditExpiresAt)
	expect(await referralRow(db, unverified)).toMatchObject({
		status: 'rewarded',
		reward_invoice_id: 'in_held',
	})
})

function beforeInvoiceHold(
	db: D1Database,
	before: () => Promise<void>,
): D1Database {
	return Object.assign({}, db, {
		prepare(query: string) {
			const statement = db.prepare(query)
			if (!query.includes('SET held_invoice_id = COALESCE')) return statement
			return Object.assign({}, statement, {
				bind(...values: Array<unknown>) {
					const bound = statement.bind(...values)
					return Object.assign({}, bound, {
						async first<T>() {
							await before()
							return bound.first<T>()
						},
						async run<T>() {
							await before()
							return bound.run<T>()
						},
					})
				},
			})
		},
	})
}

for (const party of ['referrer', 'referee'] as const) {
	test(`the ${party} verifying immediately before the hold still releases the invoice once`, async () => {
		const db = await createDb()
		const referrer = await insertUser(db, 'firstowner', {
			verified: party !== 'referrer',
		})
		const referee = await insertUser(db, 'firstbuyer', {
			verified: party !== 'referee',
		})
		await attribute(db, referee, referrer.username)
		const last = party === 'referrer' ? referrer : referee
		const delayed = beforeInvoiceHold(db, async () => {
			await verifyEmail(db, last)
			expect(
				await maybeRewardHeldReferralAfterEmailVerified({
					db,
					stableUserId: last.stableUserId,
					now,
				}),
			).toEqual({ outcome: 'ignored', reason: 'no_held' })
		})
		expect(await reward(delayed, referee, 'in_final')).toEqual({
			outcome: 'rewarded',
		})
		expect(await referralRow(db, referee)).toMatchObject({
			status: 'rewarded',
			reward_invoice_id: 'in_final',
			held_invoice_id: null,
		})
		expect(await reward(db, referee, 'in_final')).toEqual({
			outcome: 'already_rewarded',
		})
		expect(await creditExpiry(db, referrer)).toBe(firstCreditExpiresAt)
		expect(await creditExpiry(db, referee)).toBe(firstCreditExpiresAt)
	})
}

test('racing invoices retain the first held invoice and its own period, including a missing end', async () => {
	for (const firstPeriod of [null, firstCreditExpiresAt]) {
		const db = await createDb()
		const referrer = await insertUser(db, 'periodowner')
		const referee = await insertUser(db, 'periodbuyer', { verified: false })
		await attribute(db, referee, referrer.username)
		const invoice = (
			db: D1Database,
			invoiceId: string,
			paidPeriodEndAt: string | null,
		) =>
			rewardReferralForPaidInvoice({
				db,
				refereeStableUserId: referee.stableUserId,
				invoiceId,
				invoiceQualifies: true,
				paidPeriodEndAt,
				now,
			})
		const delayed = beforeInvoiceHold(db, async () => {
			expect(await invoice(db, 'in_first', firstPeriod)).toEqual({
				outcome: 'held_unverified',
			})
		})
		expect(await invoice(delayed, 'in_second', secondCreditExpiresAt)).toEqual({
			outcome: 'held_unverified',
		})
		expect(await referralRow(db, referee)).toMatchObject({
			held_invoice_id: 'in_first',
			held_period_end_at: firstPeriod,
		})
		await verifyEmail(db, referee)
		expect(await invoice(db, 'in_retry', secondCreditExpiresAt)).toEqual({
			outcome: 'rewarded',
		})
		expect(await invoice(db, 'in_retry', secondCreditExpiresAt)).toEqual({
			outcome: 'already_rewarded',
		})
		expect(await referralRow(db, referee)).toMatchObject({
			reward_invoice_id: 'in_first',
			held_invoice_id: null,
			held_period_end_at: null,
		})
		expect(await creditExpiry(db, referee)).toBe(
			firstPeriod ? secondCreditExpiresAt : firstCreditExpiresAt,
		)
		expect(await creditExpiry(db, referrer)).toBe(firstCreditExpiresAt)
	}
})

test('held rewards release for every pending referee when the referrer verifies', async () => {
	const db = await createDb()
	const referrer = await insertUser(db, 'heldreferrer', { verified: false })
	const referees = [
		[await insertUser(db, 'heldone'), 'in_held_one'],
		[await insertUser(db, 'heldtwo'), 'in_held_two'],
	] as const
	for (const [referee, invoiceId] of referees) {
		await attribute(db, referee, 'heldreferrer')
		expect(await reward(db, referee, invoiceId)).toEqual({
			outcome: 'held_unverified',
		})
	}

	await verifyEmail(db, referrer)
	expect(
		await maybeRewardHeldReferralAfterEmailVerified({
			db,
			stableUserId: referrer.stableUserId,
			now,
		}),
	).toEqual({ outcome: 'rewarded' })
	for (const [referee, invoiceId] of referees) {
		expect(await referralRow(db, referee)).toMatchObject({
			status: 'rewarded',
			reward_invoice_id: invoiceId,
		})
	}
	expect(await creditExpiry(db, referrer)).toBe(secondCreditExpiresAt)
})

test('concurrent and repeated held-reward releases grant one month each', async () => {
	const db = await createDb()
	const owner = await insertUser(db, 'raceowner', { verified: false })
	const team = await insertTeamOrg(db, 'raceteam', [
		{ user: owner, role: 'owner' },
	])
	const referee = await insertUser(db, 'racereferee', { verified: false })
	await attribute(db, referee, 'raceteam')
	expect(await reward(db, referee, 'in_race')).toEqual({
		outcome: 'held_unverified',
	})

	await verifyEmail(db, owner)
	await verifyEmail(db, referee)
	// The owner and the referee verify at once (two tabs, two providers).
	const results = await Promise.all(
		[owner, referee, owner, referee].map((user) =>
			maybeRewardHeldReferralAfterEmailVerified({
				db,
				stableUserId: user.stableUserId,
				now,
			}),
		),
	)
	expect(
		results.filter((result) => result.outcome === 'rewarded'),
	).toHaveLength(1)
	await maybeRewardHeldReferralAfterEmailVerified({
		db,
		stableUserId: referee.stableUserId,
		now,
	})

	expect(await referralRow(db, referee)).toMatchObject({
		status: 'rewarded',
		reward_invoice_id: 'in_race',
		held_invoice_id: null,
	})
	expect(await orgCreditExpiry(db, team)).toBe(firstCreditExpiresAt)
	expect(await creditExpiry(db, referee)).toBe(firstCreditExpiresAt)
})

test('held rewards stay pending when the referrer period resolver fails', async () => {
	const db = await createDb()
	const referrer = await insertUser(db, 'heldfailref', { verified: false })
	const referee = await insertUser(db, 'heldfailree')
	await attribute(db, referee, 'heldfailref')
	expect(await reward(db, referee, 'in_held_fail')).toEqual({
		outcome: 'held_unverified',
	})
	await verifyEmail(db, referrer)
	consoleWarn.mockImplementation(() => {})
	expect(
		await maybeRewardHeldReferralAfterEmailVerified({
			db,
			stableUserId: referrer.stableUserId,
			resolveReferrerPaidPeriodEnd: async () => {
				throw new Error('stripe down')
			},
			now,
		}),
	).toEqual({ outcome: 'ignored', reason: 'no_pending' })
	expect(consoleWarn).toHaveBeenCalledWith(
		'referral-held-referrer-period-end-failed',
		expect.any(Error),
	)
	expect(await referralRow(db, referee)).toMatchObject({
		status: 'pending',
		held_invoice_id: 'in_held_fail',
		credits_granted_at: null,
	})
	expect(await creditExpiry(db, referrer)).toBeNull()
})

test('referral billing summary counts every row, not only the displayed page', async () => {
	const db = await createDb()
	const referrer = await insertUser(db, 'countreferrer')
	for (let index = 0; index < 52; index += 1) {
		const referee = await insertUser(db, `countref${index}`)
		await db
			.prepare(
				`INSERT INTO referrals (
					referrer_org_id, referee_stable_user_id, created_at, status
				) VALUES (?, ?, ?, ?)`,
			)
			.bind(
				referrer.stableUserId,
				referee.stableUserId,
				now.toISOString(),
				index < 3 ? 'rewarded' : 'pending',
			)
			.run()
	}
	const summary = await loadReferralProgramSummary({
		db,
		orgId: referrer.stableUserId,
		handle: 'countreferrer',
		origin: 'https://kody.codes',
		now,
	})
	expect(summary.rewardedCount).toBe(3)
	expect(summary.pendingCount).toBe(49)
	expect(summary.referrals).toHaveLength(50)
})

const noPaidInvoices = async () => ({ invoices: [], hasMore: false })

test('existing Free user can add a referrer once, before first payment, and the reward pipeline pays both', async () => {
	const db = await createDb()
	const referrer = await insertUser(db, 'alice')
	const referee = await insertUser(db, 'bob')
	const other = await insertUser(db, 'carol')

	await expect(
		attributeReferralBeforeFirstPayment({
			db,
			refereeStableUserId: referee.stableUserId,
			referrerInput: 'https://kody.codes/?ref=Alice',
			listPaidInvoices: noPaidInvoices,
			now,
		}),
	).resolves.toEqual({ outcome: 'attributed', referrerHandle: 'alice' })
	await expect(
		attributeReferralBeforeFirstPayment({
			db,
			refereeStableUserId: referee.stableUserId,
			referrerInput: '@carol',
			listPaidInvoices: noPaidInvoices,
			now,
		}),
	).resolves.toEqual({ outcome: 'rejected', reason: 'already_attributed' })
	void other

	await expect(
		rewardReferralForPaidInvoice({
			db,
			refereeStableUserId: referee.stableUserId,
			invoiceId: 'in_late_1',
			invoiceQualifies: true,
			now,
		}),
	).resolves.toEqual({ outcome: 'rewarded' })
	expect(await creditExpiry(db, referrer)).toBe(firstCreditExpiresAt)
	expect(await creditExpiry(db, referee)).toBe(firstCreditExpiresAt)
})

test('billing-page referrer never replaces signup attribution', async () => {
	const db = await createDb()
	const alice = await insertUser(db, 'alice')
	await insertUser(db, 'carol')
	const referee = await insertUser(db, 'bob')
	await attributeReferralAtSignup({
		db,
		refereeStableUserId: referee.stableUserId,
		refereeUsername: referee.username,
		referralCode: 'alice',
		now,
	})
	await expect(
		attributeReferralBeforeFirstPayment({
			db,
			refereeStableUserId: referee.stableUserId,
			referrerInput: 'carol',
			listPaidInvoices: noPaidInvoices,
			now,
		}),
	).resolves.toEqual({ outcome: 'rejected', reason: 'already_attributed' })
	const row = await db
		.prepare(
			`SELECT referrer_org_id FROM referrals WHERE referee_stable_user_id = ?`,
		)
		.bind(referee.stableUserId)
		.first<{ referrer_org_id: string }>()
	expect(row?.referrer_org_id).toBe(alice.stableUserId)
})

test('billing-page referrer rejects invalid, unknown, self, and same-person referrers', async () => {
	const db = await createDb()
	const referee = await insertUser(db, 'bob', { email: 'bob@gmail.com' })
	await insertUser(db, 'bobalt', { email: 'b.o.b+alt@gmail.com' })
	const attempt = (referrerInput: string) =>
		attributeReferralBeforeFirstPayment({
			db,
			refereeStableUserId: referee.stableUserId,
			referrerInput,
			listPaidInvoices: noPaidInvoices,
			now,
		})
	await expect(attempt('not a name!')).resolves.toEqual({
		outcome: 'rejected',
		reason: 'invalid_code',
	})
	await expect(attempt('nobody')).resolves.toEqual({
		outcome: 'rejected',
		reason: 'unknown_referrer',
	})
	await expect(attempt('kody.codes/?ref=bob')).resolves.toEqual({
		outcome: 'rejected',
		reason: 'self',
	})
	await expect(attempt('bobalt')).resolves.toEqual({
		outcome: 'rejected',
		reason: 'self',
	})
	const count = await db
		.prepare(`SELECT COUNT(*) AS total FROM referrals`)
		.first<{ total: number }>()
	expect(count?.total).toBe(0)
})

test('billing-page referrer is refused once the person has paid', async () => {
	const db = await createDb()
	await insertUser(db, 'alice')
	const marked = await insertUser(db, 'bob')
	await db
		.prepare(`UPDATE orgs SET referral_first_paid_at = ? WHERE id = ?`)
		.bind(now.toISOString(), marked.stableUserId)
		.run()
	await expect(
		attributeReferralBeforeFirstPayment({
			db,
			refereeStableUserId: marked.stableUserId,
			referrerInput: 'alice',
			listPaidInvoices: noPaidInvoices,
			now,
		}),
	).resolves.toEqual({ outcome: 'rejected', reason: 'already_paid' })

	const stripePaid = await insertUser(db, 'dana')
	await db
		.prepare(`UPDATE orgs SET stripe_customer_id = 'cus_dana' WHERE id = ?`)
		.bind(stripePaid.stableUserId)
		.run()
	const listPaidInvoices = vi.fn(async () => ({
		invoices: [
			{
				id: 'in_old',
				status: 'paid',
				amount_paid: 900,
				billing_reason: 'subscription_create',
				subscription: 'sub_old',
			},
		],
		hasMore: false,
	}))
	await expect(
		attributeReferralBeforeFirstPayment({
			db,
			refereeStableUserId: stripePaid.stableUserId,
			referrerInput: 'alice',
			listPaidInvoices,
			now,
		}),
	).resolves.toEqual({ outcome: 'rejected', reason: 'already_paid' })
	expect(listPaidInvoices).toHaveBeenCalledWith('cus_dana')

	await expect(
		personHasPaidKodyInvoice({
			db,
			stableUserId: stripePaid.stableUserId,
			listPaidInvoices: async () => ({
				invoices: [{ id: 'in_zero', status: 'paid', amount_paid: 0 }],
				hasMore: false,
			}),
		}),
	).resolves.toBe(false)
	await expect(
		personHasPaidKodyInvoice({
			db,
			stableUserId: stripePaid.stableUserId,
			listPaidInvoices: async () => ({ invoices: [], hasMore: true }),
		}),
	).resolves.toBe(true)
})

test('billing-page referrer counts payments on orgs the person owns', async () => {
	const db = await createDb()
	await insertUser(db, 'alice')
	const referee = await insertUser(db, 'bob')
	await db
		.prepare(
			`INSERT INTO orgs (
				id, slug, display_name, created_by_user_id, created_at, updated_at,
				referral_first_paid_at
			) VALUES ('org_team', 'team', 'Team', ?, ?, ?, ?)`,
		)
		.bind(
			referee.stableUserId,
			now.toISOString(),
			now.toISOString(),
			now.toISOString(),
		)
		.run()
	await db
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES ('org_team', ?, 'owner', ?)`,
		)
		.bind(referee.stableUserId, now.toISOString())
		.run()
	await expect(
		attributeReferralBeforeFirstPayment({
			db,
			refereeStableUserId: referee.stableUserId,
			referrerInput: 'alice',
			listPaidInvoices: noPaidInvoices,
			now,
		}),
	).resolves.toEqual({ outcome: 'rejected', reason: 'already_paid' })
})

test('billing-page referrer insert loses to an invoice paid mid-request', async () => {
	const db = await createDb()
	await insertUser(db, 'alice')
	const referee = await insertUser(db, 'bob')
	await db
		.prepare(`UPDATE orgs SET stripe_customer_id = 'cus_bob' WHERE id = ?`)
		.bind(referee.stableUserId)
		.run()
	await expect(
		attributeReferralBeforeFirstPayment({
			db,
			refereeStableUserId: referee.stableUserId,
			referrerInput: 'alice',
			listPaidInvoices: async () => {
				await db
					.prepare(`UPDATE orgs SET referral_first_paid_at = ? WHERE id = ?`)
					.bind(now.toISOString(), referee.stableUserId)
					.run()
				return { invoices: [], hasMore: false }
			},
			now,
		}),
	).resolves.toEqual({ outcome: 'rejected', reason: 'already_paid' })
	const count = await db
		.prepare(`SELECT COUNT(*) AS total FROM referrals`)
		.first<{ total: number }>()
	expect(count?.total).toBe(0)
})

test('billing summary reports the Referred by state', async () => {
	const db = await createDb()
	await insertUser(db, 'alice')
	const referee = await insertUser(db, 'bob')
	const summary = (personHasPaid?: () => Promise<boolean>) =>
		loadReferralProgramSummary({
			db,
			orgId: referee.stableUserId,
			handle: referee.username,
			origin: 'https://kody.codes',
			referee: { stableUserId: referee.stableUserId, personHasPaid },
			now,
		}).then((result) => result.referredBy)
	await expect(summary(async () => false)).resolves.toEqual({ state: 'open' })
	await expect(summary(async () => true)).resolves.toEqual({ state: 'closed' })
	await expect(summary()).resolves.toEqual({ state: 'closed' })
	consoleError.mockImplementation(() => {})
	await expect(
		summary(async () => {
			throw new Error('stripe down')
		}),
	).resolves.toEqual({ state: 'closed' })
	expect(consoleError).toHaveBeenCalledWith(
		'referral_referred_by_state_failed',
		{ message: 'stripe down' },
	)
	await attributeReferralBeforeFirstPayment({
		db,
		refereeStableUserId: referee.stableUserId,
		referrerInput: 'alice',
		listPaidInvoices: noPaidInvoices,
		now,
	})
	await expect(summary(async () => true)).resolves.toEqual({
		state: 'attributed',
		referrerHandle: 'alice',
		status: 'pending',
	})
})

test('billing-page referrer is only open within 72 hours of signup', async () => {
	const db = await createDb()
	await insertUser(db, 'alice')
	await insertUser(db, 'carol')
	const hour = 60 * 60 * 1000
	const inside = await insertUser(db, 'bob', {
		createdAt: '2026-09-04 12:00:01',
	})
	const outside = await insertUser(db, 'dana', {
		createdAt: new Date(now.getTime() - 72 * hour).toISOString(),
	})
	const paidInside = await insertUser(db, 'erin', {
		createdAt: new Date(now.getTime() - hour).toISOString(),
	})
	await db
		.prepare(`UPDATE orgs SET referral_first_paid_at = ? WHERE id = ?`)
		.bind(now.toISOString(), paidInside.stableUserId)
		.run()
	const attributedOutside = await insertUser(db, 'fran', {
		createdAt: new Date(now.getTime() - 100 * hour).toISOString(),
	})
	await attributeReferralAtSignup({
		db,
		refereeStableUserId: attributedOutside.stableUserId,
		refereeUsername: attributedOutside.username,
		referralCode: 'carol',
		now,
	})
	const attempt = (user: TestUser) =>
		attributeReferralBeforeFirstPayment({
			db,
			refereeStableUserId: user.stableUserId,
			referrerInput: 'alice',
			listPaidInvoices: noPaidInvoices,
			now,
		})
	const referredBy = (user: TestUser) =>
		loadReferralProgramSummary({
			db,
			orgId: user.stableUserId,
			handle: user.username,
			origin: 'https://kody.codes',
			referee: {
				stableUserId: user.stableUserId,
				personHasPaid: async () => false,
			},
			now,
		}).then((result) => result.referredBy)

	await expect(referredBy(inside)).resolves.toEqual({ state: 'open' })
	await expect(referredBy(outside)).resolves.toEqual({ state: 'closed' })
	await expect(attempt(outside)).resolves.toEqual({
		outcome: 'rejected',
		reason: 'window_closed',
	})
	await expect(attempt(paidInside)).resolves.toEqual({
		outcome: 'rejected',
		reason: 'already_paid',
	})
	await expect(attempt(attributedOutside)).resolves.toEqual({
		outcome: 'rejected',
		reason: 'already_attributed',
	})
	await expect(attempt(inside)).resolves.toEqual({
		outcome: 'attributed',
		referrerHandle: 'alice',
	})
	const count = await db
		.prepare(`SELECT COUNT(*) AS total FROM referrals`)
		.first<{ total: number }>()
	expect(count?.total).toBe(2)
})

test('parseReferrerInput accepts usernames, @handles, and share links', () => {
	expect(parseReferrerInput(' Alice ')).toBe('alice')
	expect(parseReferrerInput('@alice')).toBe('alice')
	expect(parseReferrerInput('https://kody.codes/?ref=alice')).toBe('alice')
	expect(parseReferrerInput('kody.codes/?ref=alice')).toBe('alice')
	expect(parseReferrerInput('kody.codes/pricing')).toBeNull()
	expect(parseReferrerInput('')).toBeNull()
	expect(parseReferrerInput(42)).toBeNull()
})

async function insertTeamOrg(
	db: D1Database,
	slug: string,
	members: Array<{ user: TestUser; role: 'owner' | 'admin' | 'member' }>,
) {
	const orgId = `org-${slug}`
	await db
		.prepare(
			`INSERT INTO orgs (id, slug, display_name, plan, created_at, updated_at)
			 VALUES (?, ?, ?, 'free', ?, ?)`,
		)
		.bind(orgId, slug, slug, now.toISOString(), now.toISOString())
		.run()
	for (const member of members) {
		await db
			.prepare(
				`INSERT INTO org_memberships (org_id, user_id, role, created_at)
				 VALUES (?, ?, ?, ?)`,
			)
			.bind(orgId, member.user.stableUserId, member.role, now.toISOString())
			.run()
	}
	return orgId
}

async function orgCreditExpiry(db: D1Database, orgId: string) {
	const row = await db
		.prepare(
			`SELECT referral_standard_credit_expires_at FROM orgs WHERE id = ?`,
		)
		.bind(orgId)
		.first<{ referral_standard_credit_expires_at: string | null }>()
	return row?.referral_standard_credit_expires_at ?? null
}

test('an org referral link credits that org, not the sharer’s personal account', async () => {
	const db = await createDb()
	const alice = await insertUser(db, 'alice')
	const acme = await insertTeamOrg(db, 'acme', [{ user: alice, role: 'owner' }])
	const bob = await insertUser(db, 'bob')

	await expect(attribute(db, bob, 'acme')).resolves.toEqual({
		outcome: 'attributed',
	})
	await expect(reward(db, bob, 'in_org_link')).resolves.toEqual({
		outcome: 'rewarded',
	})
	expect(await orgCreditExpiry(db, acme)).toBe(firstCreditExpiresAt)
	expect(await creditExpiry(db, bob)).toBe(firstCreditExpiresAt)
	expect(await creditExpiry(db, alice)).toBeNull()

	const orgSummary = await loadReferralProgramSummary({
		db,
		orgId: acme,
		handle: 'acme',
		origin: 'https://kody.codes',
		now,
	})
	expect(orgSummary).toMatchObject({
		shareUrl: 'https://kody.codes/?ref=acme',
		rewardedCount: 1,
		pendingCount: 0,
		creditExpiresAt: firstCreditExpiresAt,
		creditActive: true,
		referredBy: { state: 'closed' },
		referrals: [{ refereeUsername: 'bob', status: 'rewarded' }],
	})
	const personalSummary = await loadReferralProgramSummary({
		db,
		orgId: alice.stableUserId,
		handle: alice.username,
		origin: 'https://kody.codes',
		now,
	})
	expect(personalSummary).toMatchObject({
		shareUrl: 'https://kody.codes/?ref=alice',
		rewardedCount: 0,
		creditExpiresAt: null,
	})
})

test('a Free user can add an org as referrer after signup, but not an org they belong to', async () => {
	const db = await createDb()
	const alice = await insertUser(db, 'alice')
	const carol = await insertUser(db, 'carol')
	await insertTeamOrg(db, 'acme', [
		{ user: alice, role: 'owner' },
		{ user: carol, role: 'member' },
	])
	const bob = await insertUser(db, 'bob')
	const attempt = (user: TestUser, referrerInput: string) =>
		attributeReferralBeforeFirstPayment({
			db,
			refereeStableUserId: user.stableUserId,
			referrerInput,
			listPaidInvoices: async () => ({ invoices: [], hasMore: false }),
			now,
		})

	await expect(attempt(carol, '@acme')).resolves.toEqual({
		outcome: 'rejected',
		reason: 'self',
	})
	await expect(attempt(bob, 'kody.codes/?ref=acme')).resolves.toEqual({
		outcome: 'attributed',
		referrerHandle: 'acme',
	})
	const summary = await loadReferralProgramSummary({
		db,
		orgId: bob.stableUserId,
		handle: bob.username,
		origin: 'https://kody.codes',
		referee: {
			stableUserId: bob.stableUserId,
			personHasPaid: async () => false,
		},
		now,
	})
	expect(summary.referredBy).toEqual({
		state: 'attributed',
		referrerHandle: 'acme',
		status: 'pending',
	})
})

test('org referrals reject members at payment time and wait for a verified owner', async () => {
	const db = await createDb()
	const owner = await insertUser(db, 'owner', { verified: false })
	const beta = await insertTeamOrg(db, 'beta', [{ user: owner, role: 'owner' }])
	const erin = await insertUser(db, 'erin')
	await attribute(db, erin, 'beta')

	await expect(reward(db, erin, 'in_held')).resolves.toEqual({
		outcome: 'held_unverified',
	})
	expect(await orgCreditExpiry(db, beta)).toBeNull()

	await db
		.prepare(`UPDATE users SET email_verified_at = ? WHERE stable_user_id = ?`)
		.bind(now.toISOString(), owner.stableUserId)
		.run()
	await expect(
		maybeRewardHeldReferralAfterEmailVerified({
			db,
			stableUserId: owner.stableUserId,
			now,
		}),
	).resolves.toEqual({ outcome: 'rewarded' })
	expect(await orgCreditExpiry(db, beta)).toBe(firstCreditExpiresAt)
	expect(await creditExpiry(db, erin)).toBe(firstCreditExpiresAt)

	const frank = await insertUser(db, 'frank')
	await attribute(db, frank, 'beta')
	await db
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', ?)`,
		)
		.bind(beta, frank.stableUserId, now.toISOString())
		.run()
	await expect(reward(db, frank, 'in_member')).resolves.toEqual({
		outcome: 'rejected',
		reason: 'self_referral',
	})
})

test('personal links credit the personal org when its id differs from the person', async () => {
	const db = await createDb()
	const email = 'distinct@example.com'
	const stableUserId = testStableUserIdFromEmail(email)
	const personalOrgId = 'org-distinct-personal'
	await db
		.prepare(
			`INSERT INTO users (
				username, email, password_hash, stable_user_id, personal_org_id,
				email_verified_at, created_at
			) VALUES ('distinct', ?, 'hash', ?, ?, ?, ?)`,
		)
		.bind(
			email,
			stableUserId,
			personalOrgId,
			now.toISOString(),
			now.toISOString(),
		)
		.run()
	await provisionPersonalOrg(db, {
		stableUserId,
		orgId: personalOrgId,
		username: 'distinct',
		plan: 'free',
		createdAt: now.toISOString(),
	})
	const bob = await insertUser(db, 'bob')
	await attribute(db, bob, 'distinct')
	await expect(reward(db, bob, 'in_distinct')).resolves.toEqual({
		outcome: 'rewarded',
	})
	expect(await orgCreditExpiry(db, personalOrgId)).toBe(firstCreditExpiresAt)
	const summary = await loadReferralProgramSummary({
		db,
		orgId: personalOrgId,
		handle: 'distinct',
		origin: 'https://kody.codes',
		now,
	})
	expect(summary).toMatchObject({
		shareUrl: 'https://kody.codes/?ref=distinct',
		rewardedCount: 1,
		creditExpiresAt: firstCreditExpiresAt,
	})
})
