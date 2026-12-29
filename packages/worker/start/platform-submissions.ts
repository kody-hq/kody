import { z } from 'zod'
import { parseJsonWithFallback } from '@kody-internal/shared/json-parsing.ts'

export const previousGrantNotice =
	'Your previous authorization may still be active. Check the previous account’s connected apps and remove any old approval for Kody. Removing access may also disconnect this sign-in.'

export type SubmissionScope = {
	actorKey: string | null
	orgSlug: string | null
}
const submission = z.object({
	attemptId: z.uuid(),
	name: z.string().min(1).max(512),
	platformAppSlug: z.string().min(1).max(512),
	expiresAt: z.number(),
})
export type PlatformSubmission = z.infer<typeof submission>
const changed = 'kody:connect-submissions'

function storageKey(scope: SubmissionScope) {
	return (
		'connect-oauth:checks:' + JSON.stringify([scope.actorKey, scope.orgSlug])
	)
}

export function subscribeToSubmissions(notify: () => void) {
	window.addEventListener(changed, notify)
	return () => window.removeEventListener(changed, notify)
}

export function readSubmissions(scope: SubmissionScope) {
	if (!scope.actorKey || !scope.orgSlug) return null
	try {
		return sessionStorage.getItem(storageKey(scope))
	} catch {
		return null
	}
}

export function pendingSubmissions(raw: string | null, now = Date.now()) {
	const result = submission
		.array()
		.safeParse(parseJsonWithFallback<unknown>(raw, []))
	return result.success
		? result.data.filter((item) => item.expiresAt > now)
		: []
}

function write(scope: SubmissionScope, items: Array<PlatformSubmission>) {
	try {
		if (items.length)
			sessionStorage.setItem(storageKey(scope), JSON.stringify(items))
		else sessionStorage.removeItem(storageKey(scope))
	} catch {
		// An unavailable browser store must not turn a committed save into a failure.
		return
	}
	window.dispatchEvent(new Event(changed))
}

// Keep only confirmation metadata in this tab. Never store the OAuth code,
// verifier, token response or the caller's full connection config here.
export function beginSubmission(
	scope: SubmissionScope,
	name: string,
	platformAppSlug: string,
) {
	if (!scope.actorKey || !scope.orgSlug) return
	const attemptId = crypto.randomUUID()
	const expiresAt = Date.now() + 60 * 60 * 1000
	const pending = pendingSubmissions(readSubmissions(scope))
	write(scope, [
		...pending.slice(-9),
		{ attemptId, name, platformAppSlug, expiresAt },
	])
	return attemptId
}

export function forgetSubmission(scope: SubmissionScope, attemptId: string) {
	const pending = pendingSubmissions(readSubmissions(scope))
	write(
		scope,
		pending.filter((item) => item.attemptId !== attemptId),
	)
}
