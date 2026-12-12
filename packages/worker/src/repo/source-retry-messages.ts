import { isCloudflareOpaqueInternalErrorMessage } from '#worker/cloudflare-opaque-internal-error.ts'

/**
 * Stable phrase for Artifacts git HEAD / listServerRefs timeouts. Distinct
 * from repository *lookup* timeouts (`resolveExistingArtifactSourceRepo`),
 * which never reached the git remote.
 */
export const artifactsGitReadTimeoutMessagePhrase =
	'timed out reading the Artifacts git remote.'

/**
 * Stable phrase for Artifacts repository lookup timeouts
 * (`resolveExistingArtifactSourceRepo` / binding `get` / REST). Not a git
 * protocol failure — do not suggest packageSave as a git-remote fallback.
 */
export const artifactsRepoLookupTimeoutMessagePhrase =
	'timed out looking up the Artifacts repository.'

export function buildArtifactsGitReadTimeoutMessage(input: {
	operation: string
	reason: string
}) {
	const lines = [
		`${input.operation} ${artifactsGitReadTimeoutMessagePhrase}`,
		'Retry the call.',
	]
	// packageSave is the authoring fallback for a hung packageGetGitRemote.
	// repoOpenSession has no overwrite lane, so that sentence would send an
	// agent away from the session it was opening.
	if (input.operation === 'packageGetGitRemote') {
		lines.push(
			'Package authoring can use packageSave when packageGetGitRemote keeps timing out.',
		)
	}
	lines.push(input.reason)
	return lines.join(' ')
}

export function buildArtifactsRepoLookupTimeoutMessage(input: {
	operation: string
	reason: string
}) {
	return [
		`${input.operation} ${artifactsRepoLookupTimeoutMessagePhrase}`,
		'Retry the call.',
		input.reason,
	].join(' ')
}

export function isArtifactsGitReadTimeoutMessage(message: string) {
	return (
		message.includes(artifactsGitReadTimeoutMessagePhrase) &&
		message.includes('Retry the call.')
	)
}

export function isArtifactsRepoLookupTimeoutMessage(message: string) {
	return (
		message.includes(artifactsRepoLookupTimeoutMessagePhrase) &&
		message.includes('Retry the call.')
	)
}

/**
 * Stable phrase for Artifacts REST opaque internal errors (KODY-8F). Same
 * retry-oriented class as `buildArtifactsGitReadTimeoutMessage` — not a
 * source-recovery problem. Matched by MCP observability and Sentry beforeSend.
 */
export const artifactsOpaqueInternalRetryMessagePhrase =
	'hit a transient Cloudflare Artifacts internal error.'

export function buildArtifactsOpaqueInternalErrorMessage(input: {
	operation: string
	reason: string
}) {
	const lines = [
		`${input.operation} ${artifactsOpaqueInternalRetryMessagePhrase}`,
		'Retry the call.',
	]
	if (input.operation === 'packageGetGitRemote') {
		lines.push(
			'Package authoring can use packageSave when packageGetGitRemote keeps hitting this Artifacts platform error.',
		)
	}
	lines.push(input.reason)
	return lines.join(' ')
}

export function isArtifactsOpaqueInternalRetryMessage(message: string) {
	return (
		message.includes(artifactsOpaqueInternalRetryMessagePhrase) &&
		message.includes('Retry the call.')
	)
}

/**
 * Source-safety recovery wraps whose reason is the bare opaque Cloudflare /
 * Artifacts internal-error sentence. Real recovery failures (missing
 * snapshot, HEAD mismatch, repo not found, …) stay unmatched so Sentry still
 * sees them. Backstop for paths that wrapped before the retry branch existed
 * (KODY-8F).
 */
export function isSourceRecoveryOpaqueInternalErrorMessage(message: string) {
	if (
		!message.includes('stopped by the production package source safety policy.')
	) {
		return false
	}
	if (!message.includes('Stop and report this source recovery problem')) {
		return false
	}
	const match =
		/at published commit "[^"]*": (.+) Stop and report this source recovery problem/.exec(
			message,
		)
	const reason = match?.[1]
	return (
		typeof reason === 'string' && isCloudflareOpaqueInternalErrorMessage(reason)
	)
}
