import { expect, test } from 'vitest'
import {
	computeIncludeHeadsUpKvKey,
	formatComputeIncludeHeadsUp,
} from '#mcp/compute-include-heads-up.ts'

const usageUrl = 'https://kody.codes/@acme/-/usage'

test('heads-up starts at 80% of the include', () => {
	expect(
		formatComputeIncludeHeadsUp({
			used: 1_599,
			include: 2_000,
			creditWallet: 'empty',
			usageUrl,
		}),
	).toBeNull()
	const text = formatComputeIncludeHeadsUp({
		used: 1_600,
		include: 2_000,
		creditWallet: 'empty',
		usageUrl,
	})
	expect(text).toContain('used 1,600 of 2,000 included unique worker-days')
	expect(text).toContain('(80%)')
	expect(text).toContain('stop until credits are added')
	expect(text).toContain(`${usageUrl}#where-it-went`)
})

test('funded wallets hear that past-include units spend credits', () => {
	expect(
		formatComputeIncludeHeadsUp({
			used: 3_194,
			include: 2_000,
			creditWallet: 'funded',
			usageUrl,
		}),
	).toContain('used 3,194 of 2,000')
	expect(
		formatComputeIncludeHeadsUp({
			used: 3_194,
			include: 2_000,
			creditWallet: 'funded',
			usageUrl,
		}),
	).toContain('spend credits')
})

test('wallet-less plans and empty includes get no heads-up', () => {
	expect(
		formatComputeIncludeHeadsUp({
			used: 500,
			include: 2_000,
			creditWallet: 'none',
			usageUrl,
		}),
	).toBeNull()
	expect(
		formatComputeIncludeHeadsUp({
			used: 5,
			include: 0,
			creditWallet: 'empty',
			usageUrl,
		}),
	).toBeNull()
})

test('claim key is per org and per UTC month', () => {
	expect(
		computeIncludeHeadsUpKvKey('org-1', new Date('2026-10-31T23:59:59Z')),
	).not.toBe(
		computeIncludeHeadsUpKvKey('org-1', new Date('2026-11-01T00:00:00Z')),
	)
	expect(
		computeIncludeHeadsUpKvKey('org-1', new Date('2026-10-15T12:00:00Z')),
	).toBe('execute-compute-include-heads-up:v1:org-1:2026-10')
})
