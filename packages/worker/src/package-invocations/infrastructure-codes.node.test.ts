import { expect, test } from 'vitest'
import {
	isPreExecutionPackageInvocationInfrastructureCode,
	isRetryablePackageInvocationInfrastructureCode,
	PreExecutionPackageInvocationInfrastructureError,
	readPreExecutionPackageInvocationInfrastructureCode,
	readPreExecutionPackageInvocationInfrastructureErrorCode,
	readRetryablePackageInvocationInfrastructureCode,
} from './infrastructure-codes.ts'

test('platform-event retries cover artifact preparation failures', () => {
	expect(
		readRetryablePackageInvocationInfrastructureCode({
			status: 503,
			body: { error: { code: 'artifact_preparation_failed' } },
		}),
	).toBe('artifact_preparation_failed')
	expect(
		readRetryablePackageInvocationInfrastructureCode({
			status: 500,
			body: { error: { code: 'execution_failed' } },
		}),
	).toBeNull()
})

test('authorization_unavailable retries and frees its key; a real denial does neither', () => {
	const unavailable = {
		status: 503,
		body: { error: { code: 'authorization_unavailable' } },
	}
	expect(readRetryablePackageInvocationInfrastructureCode(unavailable)).toBe(
		'authorization_unavailable',
	)
	expect(readPreExecutionPackageInvocationInfrastructureCode(unavailable)).toBe(
		'authorization_unavailable',
	)
	expect(
		isRetryablePackageInvocationInfrastructureCode('authorization_unavailable'),
	).toBe(true)
	const denied = {
		status: 403,
		body: { error: { code: 'insufficient_scope' } },
	}
	expect(readRetryablePackageInvocationInfrastructureCode(denied)).toBeNull()
	expect(readPreExecutionPackageInvocationInfrastructureCode(denied)).toBeNull()
	expect(
		isRetryablePackageInvocationInfrastructureCode('execution_failed'),
	).toBe(false)
})

test('PreExecutionPackageInvocationInfrastructureError is readable through cause chains', () => {
	const inner = new PreExecutionPackageInvocationInfrastructureError(
		'artifact_preparation_failed',
	)
	const wrapped = new Error('dispatch incomplete', { cause: inner })
	expect(
		isPreExecutionPackageInvocationInfrastructureCode(
			'artifact_preparation_failed',
		),
	).toBe(true)
	expect(
		isPreExecutionPackageInvocationInfrastructureCode('durable_object_reset'),
	).toBe(false)
	expect(readPreExecutionPackageInvocationInfrastructureErrorCode(inner)).toBe(
		'artifact_preparation_failed',
	)
	expect(
		readPreExecutionPackageInvocationInfrastructureErrorCode(wrapped),
	).toBe('artifact_preparation_failed')
	expect(
		readPreExecutionPackageInvocationInfrastructureErrorCode(
			new Error('plain failure'),
		),
	).toBeNull()
})
