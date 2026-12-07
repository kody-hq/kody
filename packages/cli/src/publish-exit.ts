/**
 * Exit codes for `kody package publish`, npm-like: success (0) only for a
 * completed publish or true no-op tip; refusals/rejections exit 1. A publish
 * held for capability approval (`held_for_approval`) exits 1 too: its commit
 * is built but not live until the owner approves it.
 *
 * Statuses come from `packagePublishExternalPush` /
 * `RepoExternalPublishResult` (worker repo types + publish-external-push).
 */

/** Terminal success: tip advanced or true no-op (incl. artifacts_rebuilt). */
const publishCliSuccessStatuses = ['published', 'already_published'] as const

/**
 * Async handoff is not a refusal — the durable run is accepted. Poll
 * packageRunResult({ workflow_id }) for the terminal publish status.
 */
const publishCliAcceptedStatuses = ['dispatched', 'deduped'] as const

type PublishCliSuccessStatus = (typeof publishCliSuccessStatuses)[number]
type PublishCliAcceptedStatus = (typeof publishCliAcceptedStatuses)[number]

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readPublishStatus(result: unknown): string | null {
	if (!isRecord(result)) return null
	return typeof result.status === 'string' ? result.status : null
}

function isPublishCliSuccessStatus(
	status: string | null,
): status is PublishCliSuccessStatus | PublishCliAcceptedStatus {
	return (
		status === 'published' ||
		status === 'already_published' ||
		status === 'dispatched' ||
		status === 'deduped'
	)
}

/** Exit 0 for a published commit or an accepted publish handoff. */
export function publishCliExitCode(result: unknown): 0 | 1 {
	return isPublishCliSuccessStatus(readPublishStatus(result)) ? 0 : 1
}

export function publishDeduplicationMessage(result: unknown): string | null {
	if (!isRecord(result) || result.status !== 'deduped') return null
	return typeof result.message === 'string' ? result.message : null
}

function failedCheckMessages(result: Record<string, unknown>): Array<string> {
	const failed = result.failed_checks
	if (!Array.isArray(failed)) return []
	const messages: Array<string> = []
	for (const check of failed) {
		if (!isRecord(check)) continue
		const kind = typeof check.kind === 'string' ? check.kind : 'check'
		const message =
			typeof check.message === 'string' && check.message.trim()
				? check.message.trim()
				: null
		messages.push(message ? `${kind}: ${message}` : kind)
	}
	return messages
}

/** Statuses that wait on an owner click at `approval_url`. */
function withApprovalUrl(message: string, result: Record<string, unknown>) {
	const url =
		typeof result.approval_url === 'string' ? result.approval_url.trim() : ''
	return url && !message.includes(url) ? `${message}\nApprove: ${url}` : message
}

/**
 * Human error line(s) for stderr on refusal. Prefer the API `message` when
 * present; for `checks_failed`, summarize failed_checks.
 */
export function publishRefusalMessage(result: unknown): string {
	const status = readPublishStatus(result)
	if (status === null) {
		return 'Publish refused: response had no status.'
	}
	if (isRecord(result) && typeof result.message === 'string') {
		const trimmed = result.message.trim()
		if (trimmed) return withApprovalUrl(trimmed, result)
	}
	if (status === 'checks_failed' && isRecord(result)) {
		const details = failedCheckMessages(result)
		if (details.length > 0) {
			return `Publish checks failed.\n${details.map((line) => `- ${line}`).join('\n')}`
		}
		return 'Publish checks failed.'
	}
	return `Publish refused (${status}).`
}
