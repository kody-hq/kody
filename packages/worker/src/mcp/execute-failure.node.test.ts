import { expect, test } from 'vitest'
import { d1DbOverloadedResourceWindowMessage } from '#worker/d1-retry.ts'
import {
	classifyExecuteFailure,
	executeFailureSchema,
} from './execute-failure.ts'

test.each([
	[
		'Durable Object reset because its code was updated.',
		false,
		'durable_object_transient',
	],
	[
		'Artifacts git request timed out after 1000ms',
		true,
		'artifact_preparation_failed',
	],
] as const)(
	'classifies a pre-start platform failure: %s',
	(message, artifact, kind) => {
		const failure = classifyExecuteFailure(false, new Error(message), artifact)
		expect(failure).toMatchObject({ started: false, safe_to_retry: true, kind })
		expect(executeFailureSchema.parse(failure)).toEqual(failure)
	},
)

test('does not promise a safe retry without pre-start platform evidence', () => {
	expect(
		classifyExecuteFailure(false, new SyntaxError('Unexpected token'), true),
	).toBeUndefined()
	const failure = classifyExecuteFailure(
		null,
		new Error(`D1_ERROR: ${d1DbOverloadedResourceWindowMessage}.`),
	)
	expect(failure).toMatchObject({
		started: null,
		safe_to_retry: false,
		message: expect.stringContaining('Side effects may have happened.'),
	})
	expect(
		executeFailureSchema.safeParse({ ...failure, safe_to_retry: true }).success,
	).toBe(false)
})
