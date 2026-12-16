import * as Sentry from '@sentry/cloudflare'

type FailureKind =
	| 'admission-projection'
	| 'revision-read'
	| 'revision-unavailable'
	| 'invalid-payload'
	| 'writer-read'
	| 'writer-lease-acquire'
	| 'writer-lease-release'
	| 'writer-prepare'
	| 'writer-complete'

export function reportCredentialNeedsD1Failure(kind: FailureKind) {
	try {
		if (!Sentry.isInitialized()) return
		Sentry.captureException(new Error(`Credential-needs D1 failure: ${kind}`), {
			tags: { 'kody.path': 'credential-needs-d1', 'kody.failure_kind': kind },
		})
	} catch {
		// Telemetry must not alter fallback or the original write error.
	}
}

export async function observeCredentialNeedsD1<T>(
	kind: FailureKind,
	run: () => Promise<T>,
): Promise<T> {
	try {
		return await run()
	} catch (error) {
		reportCredentialNeedsD1Failure(kind)
		throw error
	}
}
