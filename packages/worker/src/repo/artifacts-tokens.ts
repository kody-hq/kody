import { CloudflareApiError } from '#mcp/cloudflare/cloudflare-rest-client.ts'
import { resolveArtifactSourceRepo } from './artifacts.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

export async function revokeStaleArtifactsTokens(
	env: Env,
	repoName: string,
	input: {
		keepAfter: Date
	},
) {
	const repo = await withDeadline(
		{ label: 'artifacts.source_repo', timeoutMs: outboundTimeoutMs.artifacts },
		() => resolveArtifactSourceRepo(env, repoName),
	)
	if (!repo.listTokens || !repo.revokeToken) {
		return {
			checked: 0,
			revoked: 0,
		}
	}
	const tokens = await withDeadline(
		{ label: 'artifacts.list_tokens', timeoutMs: outboundTimeoutMs.artifacts },
		() => repo.listTokens!(),
	)
	let revoked = 0
	for (const token of tokens) {
		if (new Date(token.expiresAt) >= input.keepAfter) {
			continue
		}
		try {
			await withDeadline(
				{
					label: 'artifacts.revoke_token',
					timeoutMs: outboundTimeoutMs.artifacts,
				},
				() => repo.revokeToken!(token.id),
			)
			revoked += 1
		} catch (error) {
			if (!(error instanceof CloudflareApiError && error.status === 404)) {
				throw error
			}
		}
	}
	return {
		checked: tokens.length,
		revoked,
	}
}

/** Revoke write tokens expiring more than 61 minutes from now, or count them in a dry run. */
export async function revokeLongLivedArtifactsWriteTokens(
	env: Env,
	repoName: string,
	input: {
		now: Date
		dryRun?: boolean
	},
): Promise<{ checked: number; revoked: number; wouldRevoke: number }> {
	const repo = await withDeadline(
		{ label: 'artifacts.source_repo', timeoutMs: outboundTimeoutMs.artifacts },
		() => resolveArtifactSourceRepo(env, repoName),
	)
	if (!repo.listTokens || !repo.revokeToken) {
		return {
			checked: 0,
			revoked: 0,
			wouldRevoke: 0,
		}
	}
	const tokens = await withDeadline(
		{ label: 'artifacts.list_tokens', timeoutMs: outboundTimeoutMs.artifacts },
		() => repo.listTokens!(),
	)
	const minimumExpiry = input.now.getTime() + 3660 * 1000
	let revoked = 0
	let wouldRevoke = 0
	for (const token of tokens) {
		const expiry = new Date(token.expiresAt).getTime()
		if (
			token.scope !== 'write' ||
			!Number.isFinite(expiry) ||
			expiry <= minimumExpiry
		) {
			continue
		}
		wouldRevoke += 1
		if (input.dryRun) continue
		try {
			await withDeadline(
				{
					label: 'artifacts.revoke_token',
					timeoutMs: outboundTimeoutMs.artifacts,
				},
				() => repo.revokeToken!(token.id),
			)
			revoked += 1
		} catch (error) {
			if (!(error instanceof CloudflareApiError && error.status === 404)) {
				throw error
			}
		}
	}
	return {
		checked: tokens.length,
		revoked,
		wouldRevoke,
	}
}
