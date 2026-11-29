import * as Effect from 'effect/Effect'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'

export function repoSessionMockEffect<Args extends Array<unknown>>(
	read: (...args: Args) => unknown,
) {
	return (...args: Args) =>
		Effect.suspend(() => {
			const result = read(...args) as
				| Effect.Effect<unknown, unknown>
				| PromiseLike<unknown>
			return Effect.isEffect(result)
				? result
				: outbound('repoSession.testFixture', () => Promise.resolve(result), {
						timeout: Number.POSITIVE_INFINITY,
					}).pipe(Effect.mapError(outboundCause))
		})
}

export function repoSessionMockArtifactRepo<Args extends Array<unknown>>(
	read: (...args: Args) => unknown,
) {
	const load = repoSessionMockEffect(read)
	return (...args: Args) =>
		load(...args).pipe(
			Effect.map((value) => {
				if (value == null) return value
				const repo = value as {
					info: () => unknown
					createToken: (...args: Array<unknown>) => unknown
				}
				return {
					...repo,
					info: repoSessionMockEffect(() => repo.info()),
					createToken: repoSessionMockEffect((...request: Array<unknown>) =>
						repo.createToken(...request),
					),
				}
			}),
		)
}

export function repoSessionMockClone<Args extends Array<unknown>>(
	read: (...args: Args) => unknown,
) {
	const load = repoSessionMockEffect(read)
	return (...args: Args) =>
		load(...args).pipe(
			Effect.map((value) => {
				const clone = value as {
					isAncestorCommit: (...args: Array<unknown>) => unknown
					releaseGitObjects: () => unknown
					collectFiles: (...args: Array<unknown>) => unknown
				}
				return {
					...clone,
					isAncestorCommit: repoSessionMockEffect(clone.isAncestorCommit),
					releaseGitObjects: repoSessionMockEffect(clone.releaseGitObjects),
					collectFiles: repoSessionMockEffect(clone.collectFiles),
				}
			}),
		)
}
