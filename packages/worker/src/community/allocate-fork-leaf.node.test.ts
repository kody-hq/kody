import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { expect, test } from 'vitest'
import { resolveCommunityForkAlternateLeaf } from './allocate-fork-leaf.ts'

test('resolveCommunityForkAlternateLeaf skips reserved and taken leaves', async () => {
	expect(
		await runEdge(
			resolveCommunityForkAlternateLeaf({
				preferredLeaf: 'discord-gateway',
				reservedLeaves: new Set(['discord-gateway-2']),
				isLeafTaken: (leaf) => Effect.succeed(leaf === 'discord-gateway-3'),
			}),
		),
	).toBe('discord-gateway-4')

	expect(
		await runEdge(
			resolveCommunityForkAlternateLeaf({
				preferredLeaf: 'demo',
				reservedLeaves: new Set(['demo-2']),
				isLeafTaken: () => Effect.succeed(true),
				maxAttempts: 2,
			}),
		),
	).toBeNull()
})
