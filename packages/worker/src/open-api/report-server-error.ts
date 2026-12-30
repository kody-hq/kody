import * as Sentry from '@sentry/cloudflare'
import {
	d1OverloadHeaderValue,
	transientOverloadHeader,
} from '@kody-internal/shared/d1-retry.ts'
import { apiRequestIdHeader } from '@kody-internal/shared/api-request-progress.ts'
import { findOrgHostError } from '../org-host/error.ts'
import { ApiError, wasReportedAsTransientD1 } from './errors.ts'
import { currentApiRequestId } from './request-progress.ts'

const reported = new WeakSet<object>()

/**
 * Report a 5xx answer once per error: one structured log line with the edge's
 * request id, plus a Sentry event for unexpected failures not already
 * reported as transient D1. Puts the request id on the response so the caller
 * can quote it.
 */
export function reportApiServerError(input: {
	label: 'open-api-operation-failed' | 'open-api-request-failed'
	apiError: ApiError
	error: unknown
	operationId?: string
	path?: string
}) {
	const { apiError, error } = input
	if (apiError.status < 500) return
	const requestId = currentApiRequestId()
	if (requestId) apiError.headers[apiRequestIdHeader] = requestId
	if (reported.has(apiError) || (isObject(error) && reported.has(error))) {
		return
	}
	reported.add(apiError)
	if (isObject(error)) reported.add(error)
	const unexpected = !(error instanceof ApiError)
	const captureUnexpected = unexpected && !wasReportedAsTransientD1(apiError)
	const orgHostError = findOrgHostError(error) ?? findOrgHostError(apiError)
	if (orgHostError) {
		console.error(
			JSON.stringify({
				event: input.label,
				requestId,
				operationId: input.operationId ?? null,
				status: apiError.status,
				code: apiError.code,
				errorName: orgHostError.name,
				errorMessage: orgHostError.message,
				orgHostStage: orgHostError.stage,
				orgHostKind: orgHostError.kind,
			}),
		)
		if (!captureUnexpected) return
		Sentry.withScope((scope) => {
			scope.setFingerprint(['org-host', orgHostError.stage, orgHostError.kind])
			if (requestId) scope.setTag('request_id', requestId)
			if (input.operationId) scope.setTag('operation', input.operationId)
			scope.setTag('org_host.stage', orgHostError.stage)
			scope.setTag('org_host.kind', orgHostError.kind)
			scope.setContext('org_host', {
				stage: orgHostError.stage,
				kind: orgHostError.kind,
				requestId,
				operationId: input.operationId ?? null,
				status: apiError.status,
			})
			Sentry.captureException(orgHostError)
		})
		return
	}
	console.error(
		JSON.stringify({
			event: input.label,
			requestId,
			operationId: input.operationId ?? null,
			path: input.path ?? null,
			status: apiError.status,
			code: apiError.code,
			// The proxy can log a sanitized ApiError. Only the D1 overload
			// marker from toApiError distinguishes it from other storage 503s.
			errorClass:
				apiError.status === 503 &&
				apiError.headers[transientOverloadHeader] === d1OverloadHeaderValue
					? 'overloaded'
					: undefined,
			errorName: error instanceof Error ? error.name : typeof error,
			errorMessage: error instanceof Error ? error.message : String(error),
		}),
		...(unexpected ? [error] : []),
	)
	if (!captureUnexpected) return
	Sentry.withScope((scope) => {
		if (requestId) scope.setTag('request_id', requestId)
		if (input.operationId) scope.setTag('operation', input.operationId)
		scope.setContext('open_api', {
			requestId,
			operationId: input.operationId ?? null,
			path: input.path ?? null,
			status: apiError.status,
		})
		Sentry.captureException(error)
	})
}

function isObject(value: unknown): value is object {
	return typeof value === 'object' && value !== null
}
