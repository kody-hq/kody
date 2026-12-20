import * as Sentry from '@sentry/cloudflare'
import {
	classifyRetryableD1Error,
	isRetryableD1StorageUnavailabilityError,
	readD1RetryAttempts,
} from '#worker/d1-retry.ts'
import { captureInfraHiccup } from '#worker/infra-hiccup-sentry.ts'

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

export function reportCredentialNeedsD1Failure(
	kind: FailureKind,
	error?: unknown,
) {
	try {
		if (!Sentry.isInitialized()) return
		if (error !== undefined && isRetryableD1StorageUnavailabilityError(error)) {
			captureInfraHiccup({
				kind: 'd1_transient',
				operation: `credential-needs-d1:${kind}`,
				attempts: readD1RetryAttempts(error),
				errorClass: classifyRetryableD1Error(error) ?? 'unknown',
			})
			return
		}
		Sentry.captureException(
			new Error(
				`Credential-needs D1 failure: ${kind}`,
				error !== undefined ? { cause: error } : undefined,
			),
			{
				tags: { 'kody.path': 'credential-needs-d1', 'kody.failure_kind': kind },
			},
		)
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
		reportCredentialNeedsD1Failure(kind, error)
		throw error
	}
}
