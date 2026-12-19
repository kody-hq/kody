import { getErrorCauseChain } from '@kody-internal/shared/error-message.ts'
import type { PlatformHostEventKind } from './telemetry.ts'

export type OrgHostStage =
	| 'identity'
	| 'inspectBatchQueries'
	| 'inspectWorkflowParams'
	| 'selectMcpTool'
	| 'inspectJsonAuthFailure'
	| 'redact'
	| 'serialize'

export type OrgHostFailureKind = Extract<
	PlatformHostEventKind,
	'loader_error' | 'rpc_error' | 'identity_mismatch'
>

function orgHostErrorMessage(
	stage: OrgHostStage,
	kind: OrgHostFailureKind,
): string {
	if (kind === 'identity_mismatch') return 'Org host identity mismatch.'
	return `Org host ${stage} failed (${kind}).`
}

/**
 * Sanitized infrastructure failure from the OrgHost boundary.
 *
 * Intentionally carries only static stage and kind classifications — never the
 * original exception message, stack, cause, request path, headers, payloads, or
 * customer content — so callers, logs, and Sentry cannot leak arbitrary data
 * thrown across the dynamic-worker or buffered-proxy boundary.
 */
export class OrgHostError extends Error {
	readonly stage: OrgHostStage
	readonly kind: OrgHostFailureKind

	constructor(input: { stage: OrgHostStage; kind: OrgHostFailureKind }) {
		super(orgHostErrorMessage(input.stage, input.kind))
		this.name = 'OrgHostError'
		this.stage = input.stage
		this.kind = input.kind
	}
}

function isOrgHostError(value: unknown): value is OrgHostError {
	return value instanceof OrgHostError
}

export function findOrgHostError(error: unknown): OrgHostError | null {
	return getErrorCauseChain(error).find(isOrgHostError) ?? null
}

export function sanitizeOrgHostError(
	error: unknown,
	stage: OrgHostStage,
	kind: OrgHostFailureKind,
): OrgHostError {
	return findOrgHostError(error) ?? new OrgHostError({ stage, kind })
}
