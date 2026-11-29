import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { expect, test, vi } from 'vitest'
import {
	confirmRemoteRefAtCommit,
	RemoteRefNotConfirmedError,
	toFullBranchRef,
} from './confirm-remote-ref.ts'

const remote = 'https://acct.artifacts.cloudflare.net/git/default/repo.git'

test('toFullBranchRef keeps full refs and prefixes branch names', () => {
	expect(toFullBranchRef('main')).toBe('refs/heads/main')
	expect(toFullBranchRef('refs/heads/main')).toBe('refs/heads/main')
})

test('confirmRemoteRefAtCommit resolves once the ref shows the commit, retrying read-after-write lag', async () => {
	const listRefs = vi
		.fn()
		.mockReturnValueOnce(
			Effect.succeed([{ ref: 'refs/heads/main', oid: 'old' }]),
		)
		.mockReturnValueOnce(
			Effect.succeed([{ ref: 'refs/heads/main', oid: 'new' }]),
		)
	const sleep = vi.fn(() => Effect.void)
	await expect(
		runEdge(
			confirmRemoteRefAtCommit({
				remote,
				token: 'token',
				ref: 'main',
				commit: 'new',
				delaysMs: [5, 5],
				sleep,
				listRefs,
			}),
		),
	).resolves.toBeUndefined()
	expect(listRefs).toHaveBeenCalledTimes(2)
	expect(listRefs).toHaveBeenCalledWith({
		remote,
		token: 'token',
		prefix: 'refs/heads/main',
	})
	expect(sleep).toHaveBeenCalledTimes(1)
})

test('confirmRemoteRefAtCommit throws with the observed tip when the ref never reaches the commit', async () => {
	const listRefs = vi.fn(() =>
		Effect.succeed([
			{ ref: 'refs/heads/main', oid: 'old' },
			{ ref: 'refs/heads/main-other', oid: 'new' },
		]),
	)
	const error = await runEdge(
		confirmRemoteRefAtCommit({
			remote,
			token: 'token',
			ref: 'main',
			commit: 'new',
			delaysMs: [1, 1],
			sleep: () => Effect.void,
			listRefs,
		}),
	).catch((caught: unknown) => caught)
	expect(error).toBeInstanceOf(RemoteRefNotConfirmedError)
	expect(error).toMatchObject({
		ref: 'refs/heads/main',
		expectedCommit: 'new',
		observedCommit: 'old',
	})
	expect(listRefs).toHaveBeenCalledTimes(3)
})

test('confirmRemoteRefAtCommit fails closed when the ref listing keeps failing or the ref is missing', async () => {
	const failing = vi.fn(() => Effect.fail(new Error('HTTP Error: 500')))
	const failed = await runEdge(
		confirmRemoteRefAtCommit({
			remote,
			token: 'token',
			ref: 'main',
			commit: 'new',
			delaysMs: [1],
			sleep: () => Effect.void,
			listRefs: failing,
		}),
	).catch((caught: unknown) => caught)
	expect(failed).toBeInstanceOf(RemoteRefNotConfirmedError)
	expect((failed as Error).cause).toBeInstanceOf(Error)
	expect(((failed as Error).cause as Error).message).toContain(
		'HTTP Error: 500',
	)

	const missing = await runEdge(
		confirmRemoteRefAtCommit({
			remote,
			token: 'token',
			ref: 'main',
			commit: 'new',
			delaysMs: [],
			sleep: () => Effect.void,
			listRefs: vi.fn(() => Effect.succeed([])),
		}),
	).catch((caught: unknown) => caught)
	expect(missing).toMatchObject({ observedCommit: null })
})
