import { expect, test } from 'vitest'
import {
	listAllWalkthroughHosts,
	pickWalkthroughHostPair,
} from './walkthrough-hosts.ts'

test('the Files hero pair is two hosts from different companies', () => {
	const count = listAllWalkthroughHosts().length
	for (let seed = 0; seed < count; seed++) {
		const [first, second] = pickWalkthroughHostPair((max) => (seed + max) % max)
		expect(first.company).not.toBe(second.company)
	}
})
