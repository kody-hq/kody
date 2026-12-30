import { expect, test, vi } from 'vitest'
import { migrate } from './free-plan-migration.ts'

const row = {
	orgId: 'org',
	customer: 'customer',
	subscription: null,
	subscriptionRefundCents: 0,
	paidRefundCents: 0,
	houseMicroUsd: 0,
	balanceMicroUsd: 0,
	ledgerEntries: 0,
}

const approval = ['--execute', '--confirm=migrate-paid-to-free']

test('rejects even the former full approval flags before any requests', async () => {
	const read = vi.fn()
	await expect(migrate(approval, read)).rejects.toThrow('Only the dry run')
	expect(read).not.toHaveBeenCalled()
})

test('reports blockers from later pages and only requests previews', async () => {
	const read = vi
		.fn()
		.mockResolvedValueOnce({ execute: false, rows: [row], next: 'cursor' })
		.mockResolvedValueOnce({
			execute: false,
			rows: [{ ...row, subscription: 'second', blocker: 'unlinked' }],
			next: null,
		})
		.mockResolvedValueOnce({ execute: false, rows: [], next: null })
	expect((await migrate([], read)).blockers).toEqual([
		{ subscription: 'second', reason: 'unlinked' },
	])
	expect(
		read.mock.calls.every(
			([input]) => input.execute === false && !input.confirm,
		),
	).toBe(true)
})

test('joins subscription and wallet pages and includes paid non-subscribers', async () => {
	const read = vi
		.fn()
		.mockResolvedValueOnce({ execute: false, rows: [], next: 'sub_cursor' })
		.mockResolvedValueOnce({
			execute: false,
			rows: [{ ...row, subscription: 'sub', subscriptionRefundCents: 450 }],
			next: null,
		})
		.mockResolvedValueOnce({
			execute: false,
			rows: [{ ...row, paidRefundCents: 100, ledgerEntries: 2 }],
			next: 'wallet_cursor',
		})
		.mockResolvedValueOnce({
			execute: false,
			rows: [
				{
					...row,
					orgId: 'other',
					customer: null,
					paidRefundCents: 300,
					houseMicroUsd: 50000,
					ledgerEntries: 4,
				},
			],
			next: null,
		})
	expect(await migrate([], read)).toMatchObject({
		execute: false,
		totals: {
			subscriptions: 1,
			subscriptionRefundCents: 450,
			paidRefundCents: 400,
			houseMicroUsd: 50000,
			ledgerEntries: 6,
		},
		customers: {
			customer: { subscriptionRefundCents: 450, paidRefundCents: 100 },
			'org:other': { paidRefundCents: 300 },
		},
	})
	expect(
		read.mock.calls.map(([args]) => [args.phase, args.after, args.execute]),
	).toEqual([
		['subscriptions', undefined, false],
		['subscriptions', 'sub_cursor', false],
		['wallets', undefined, false],
		['wallets', 'wallet_cursor', false],
	])
})

test('refuses incomplete execution flags and stops on a repeating page', async () => {
	const read = vi
		.fn()
		.mockResolvedValue({ execute: false, rows: [], next: 'same' })
	await expect(migrate(['--execute'], read)).rejects.toThrow(
		'Invalid migration flags',
	)
	expect(read).not.toHaveBeenCalled()
	await expect(migrate([], read)).rejects.toThrow('Repeated migration cursor')
})
