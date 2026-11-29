import * as Effect from 'effect/Effect'
import { CloudflareApiError } from '#mcp/cloudflare/cloudflare-rest-client.ts'
import { resolveArtifactSourceRepo } from './artifacts.ts'

export const revokeStaleArtifactsTokens = Effect.fn(
	'repo.revokeStaleArtifactsTokens',
)(function* (
	env: Env,
	repoName: string,
	input: {
		keepAfter: Date
	},
) {
	const repo = yield* resolveArtifactSourceRepo(env, repoName)
	if (!repo.listTokens || !repo.revokeToken) {
		return {
			checked: 0,
			revoked: 0,
		}
	}
	const tokens = yield* repo.listTokens()
	let revoked = 0
	for (const token of tokens) {
		if (new Date(token.expiresAt) >= input.keepAfter) {
			continue
		}
		const didRevoke = yield* repo.revokeToken(token.id).pipe(
			Effect.as(true),
			Effect.catch((error) => {
				if (error instanceof CloudflareApiError && error.status === 404) {
					return Effect.succeed(false)
				}
				return Effect.fail(error)
			}),
		)
		if (didRevoke) revoked += 1
	}
	return {
		checked: tokens.length,
		revoked,
	}
})
