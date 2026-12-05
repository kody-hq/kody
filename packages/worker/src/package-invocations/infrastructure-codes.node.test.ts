import { expect, test } from 'vitest'
import {
	isRetryablePackageInvocationInfrastructureCode,
	readPreExecutionPackageInvocationInfrastructureCode,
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
